// Local only. Prepare from the project root with:
// cargo build --manifest-path backend/Cargo.toml --locked --release
// bun run ng build point --output-path dist/evolution/point
// bun run ng build admin --browser=admin/src/production.ts --output-path dist/evolution/admin
// bun tests/subscription-e2e.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveBridge } from '../scripts/live';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';

const key = () => crypto.randomUUID().replaceAll('-', '');
for (const name of Object.keys(process.env)) if (name.startsWith('POINT_')) delete process.env[name];
const dir = mkdtempSync(join(tmpdir(), 'cobrario-subscription-'));
const database = join(dir, 'merchant.sqlite');
const stop: (() => void)[] = [];
let server: Awaited<ReturnType<typeof startApi>> | undefined;
const credentials = { tenant: 'tienda-ejemplo', login: 'owner', password: key() };

function staticApp(app: 'point' | 'admin', port: number) {
  const dir = 'dist/evolution/' + app + '/browser/';
  const files = new Set(Array.from(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true })));
  assert(files.has('index.html'), 'Falta compilar ' + app);
  const local = Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch(req) {
      const file = new URL(req.url).pathname.slice(1) || 'index.html';
      return files.has(file) ? new Response(Bun.file(dir + file)) : new Response(null, { status: 404 });
    },
  });
  stop.push(() => local.stop(true));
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
  const owner = await seed('register', { ...credentials, name: 'Ana', branchName: 'Centro' });
  session = owner.session;
  await seed('branches', { name: 'Norte' });
  const product = await seed('products', {
    requestId: key(),
    name: 'Pan de prueba',
    category: 'Pan',
    price: 2400,
    cost: 700,
    stock: 4,
    code: '10000',
  });
  await seed('tills', { requestId: key(), box: 'Caja 01', action: 'open', amount: 0 });
  await seed('sales', {
    requestId: key(),
    box: 'Caja 01',
    lines: [{ id: product.id, price: 2400, qty: 2 }],
    payments: { Efectivo: 4800 },
    received: 4800,
  });
  await seed('logout', {});
  session = '';
  const other = { tenant: 'otro-negocio', login: 'owner', password: key() };
  await seed('register', { ...other, name: 'Bruno', branchName: 'Mercado' });
  server.api.kill();
  await server.api.exited;
  const trialAdmin = credentials.tenant + '/' + owner.scope.user;
  server = await startApi({ database, demo: true, trialAdmin });
  const port = Number(server.env.POINT_API_PORT);
  const bridge = rustBridge(port, server.env.POINT_API_TOKEN);
  const live = liveBridge(port, server.env.POINT_API_TOKEN);
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 4303,
    websocket: live.websocket,
    fetch(req, s) {
      return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, s) : bridge(req);
    },
  });
  stop.push(() => gateway.stop(true));
  staticApp('point', 4301);
  staticApp('admin', 4304);
  const test = Bun.spawn(['node', 'tests/subscription-ui.cjs'], {
    stdin: new Blob([JSON.stringify({ credentials, other })]),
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
