// Local only. Prepare from the project root with:
// cargo build --manifest-path backend/Cargo.toml --locked --release
// bun run ng build point --output-path dist/evolution/point
// bun run ng build admin --browser=admin/src/production.ts --output-path dist/evolution/admin
// bun tests/subscription-e2e.ts
// bun --no-env-file tests/subscription-e2e.ts --studio [--shop-check]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveBridge } from '../scripts/live';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';
import { rustPointOrigins, rustAdminOrigins, rustWalletOrigins } from '../src/wallet-origins';
import { adminOtp, enrollAdmin } from './admin-totp';

const key = () => crypto.randomUUID().replaceAll('-', '');
for (const name of Object.keys(process.env)) if (name.startsWith('POINT_')) delete process.env[name];
const dir = mkdtempSync(join(tmpdir(), 'cobrario-subscription-'));
const database = join(dir, 'merchant.sqlite');
const stop: (() => void)[] = [];
let server: Awaited<ReturnType<typeof startApi>> | undefined;
const credentials = { tenant: 'tienda-ejemplo', login: 'owner', password: key() };
const studio = Bun.argv.includes('--studio');

function staticApp(app: 'point' | 'admin', gatewayPort: number) {
  const dir =
    (Bun.argv.includes('--shop-check') ? 'dist/shop-check/' : 'dist/evolution/') + app + '/browser/';
  const files = new Set(Array.from(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true })));
  assert(files.has('index.html'), 'Falta compilar ' + app);
  const local = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, server) {
      const file = new URL(req.url).pathname.slice(1) || 'index.html';
      if (!files.has(file)) return new Response(null, { status: 404 });
      const bytes = Bun.file(dir + file);
      if (file.endsWith('.js'))
        return new Response(
          (await bytes.text())
            .replaceAll(':4303', ':' + gatewayPort)
            .replaceAll(app === 'point' ? ':4301' : ':4304', ':' + server.port),
          {
            headers: { 'Content-Type': 'application/javascript' },
          },
        );
      return new Response(bytes);
    },
  });
  stop.push(() => local.stop(true));
  return local.url.origin;
}

try {
  server = await startApi({ database, demo: true });
  const { env } = server;
  let session = '';
  async function seed(action: string, body: object) {
    const res = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/pos/' + action, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + env.POINT_API_TOKEN,
        ...(session ? { 'X-Point-Session': session } : {}),
      },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, action);
    return res.json();
  }
  const owner = await seed('register', {
    ...credentials,
    name: 'Ana',
    branchName: 'Centro',
    ...(studio ? { business: { businessName: 'Pan de Centro', address: 'Dirección privada 1' } } : {}),
  });
  session = owner.session;
  await seed('branches', { name: 'Norte' });
  const inventory = async () => {
    const product = await seed('products', {
      requestId: key(),
      name: 'Pan de prueba',
      category: 'Pan',
      price: 2400,
      cost: 700,
      stock: 4,
      code: '10000',
    });
    const { shiftId } = await seed('tills', {
      requestId: key(),
      box: 'Caja 01',
      action: 'open',
      amount: 0,
    });
    await seed('sales', {
      requestId: key(),
      box: 'Caja 01',
      shiftId,
      lines: [{ id: product.id, price: 2400, qty: 2 }],
      payments: { Efectivo: 4800 },
      received: 4800,
    });
    await seed('logout', {});
    session = '';
    return product;
  };
  const product = await inventory();
  const other = { tenant: 'otro-negocio', login: 'owner', password: key() };
  const second = await seed('register', { ...other, name: 'Bruno', branchName: 'Mercado' });
  session = second.session;
  if (!studio) await inventory();
  else await seed('logout', {});
  session = '';
  const admin = { tenant: 'plataforma-pruebas', login: 'operador', password: key() };
  const operator = await seed('register', { ...admin, name: 'Titular', branchName: 'Sede' });
  session = operator.session;
  await seed('logout', {});
  server.api.kill();
  await server.api.exited;
  process.env.POINT_SUPER_ADMIN = admin.tenant + '/' + operator.scope.user;
  process.env.POINT_TOTP_KEY = key() + key();
  server = await startApi({ database, demo: true });
  const port = Number(server.env.POINT_API_PORT);
  const { secret } = await enrollAdmin(port, server.env.POINT_API_TOKEN, admin);
  let bridge: ReturnType<typeof rustBridge>;
  const live = liveBridge(port, server.env.POINT_API_TOKEN);
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    websocket: live.websocket,
    fetch(req, s) {
      return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, s) : bridge(req);
    },
  });
  stop.push(() => gateway.stop(true));
  const api = gateway.url.origin;
  const point = staticApp('point', gateway.port!);
  const panel = staticApp('admin', gateway.port!);
  rustPointOrigins.push(point);
  rustAdminOrigins.push(panel);
  rustWalletOrigins.unshift(api);
  bridge = rustBridge(port, server.env.POINT_API_TOKEN);
  const test = Bun.spawn(['node', studio ? 'tests/shop-studio-ui.cjs' : 'tests/subscription-ui.cjs'], {
    stdin: new Blob([
      JSON.stringify({
        credentials,
        other,
        admin,
        otp: adminOtp(secret),
        productId: product.id,
        api,
        point,
        panel,
      }),
    ]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await test.exited;
} finally {
  for (const close of stop) close();
  if (server && server.api.exitCode === null) {
    server.api.kill();
    await server.api.exited;
  }
  rmSync(dir, { recursive: true, force: true });
}
