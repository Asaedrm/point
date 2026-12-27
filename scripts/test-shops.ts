// Staging builds + disposable SQLite + local TLS. Chrome resolves only the test
// names to loopback, blocks other DNS and never uses an existing profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startApi } from './point-api';
import { rustBridge } from './rust-bridge';
import { liveBridge } from './live';
import { testFcm } from '../tests/push-fixture';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
process.env.POINT_RELEASE = '1';
process.env.POINT_STOREFRONT_DNS = '1';
const root = Bun.argv.includes('--isolated-build') ? 'dist/shops-test/' : 'dist/staging/';
const apps = new Map([
  ['caja.cobrario.com', 'point'],
  ['laveracruzana.cobrario.com', 'wallet'],
]);
for (const app of apps.values()) {
  assert.ok(await Bun.file(root + app + '/browser/main.js').exists(), 'Compila staging antes de probar');
}
const folder = mkdtempSync(join(tmpdir(), 'cobrario-shop-'));
const { api, env } = await startApi({
  database: join(folder, 'catalog.sqlite'),
  trialAdmin: 'test/' + 'f'.repeat(32),
});
const port = Number(env.POINT_API_PORT);
const checkPush = Bun.argv.includes('--push') ? testFcm(port) : null;
const shutdown = new AbortController();
const bridge = rustBridge(port, env.POINT_API_TOKEN, true, shutdown.signal);
const live = liveBridge(port, env.POINT_API_TOKEN, true);
const uid = () => crypto.randomUUID().replaceAll('-', '');
const creds = { tenant: 'tienda-' + uid().slice(0, 8), login: 'maria', password: uid() };
let server: ReturnType<typeof Bun.serve> | undefined;
try {
  const key = join(folder, 'key.pem'),
    cert = join(folder, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-days',
      '1',
      '-subj',
      '/CN=*.cobrario.com',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  let session = '';
  const pos = async (path: string, data?: object) => {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/pos/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
        ...(session ? { 'X-Point-Session': session } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  session = (await pos('register', { ...creds, name: 'María', branchName: 'La Veracruzana' })).session;
  const quote = await pos('subscription/quote', { plan: 'Plus', code: '' });
  await pos('subscription/activate', {
    plan: 'Plus',
    code: '',
    due: quote.due,
    months: quote.months,
    requestId: uid(),
  });
  const product = await pos('products', {
    requestId: uid(),
    name: 'Café de altura',
    category: 'Café',
    code: '0123456789012',
    price: 10500,
    cost: 6500,
    stock: 3,
  });
  const other = await pos('products', {
    requestId: uid(),
    name: 'Bolsa de uso interno',
    category: 'Empaque',
    code: 'P001',
    price: 400,
    cost: 100,
    stock: 10,
  });
  await pos('tills', { requestId: uid(), box: 'Caja 01', action: 'open', amount: 0 });
  await pos('settings', {
    version: 0,
    pickup: 'Recoge en el mostrador del centro',
    open: true,
    hidden: [other.id],
  });
  const publication = await bridge(
    new Request('https://api.cobrario.com/api/pos/publish', {
      method: 'POST',
      headers: { 'X-Point-Client': 'flutter', 'X-Point-Session': session },
      body: '{}',
    }),
  );
  const link = await publication.json();
  const origin = 'https://laveracruzana.cobrario.com';
  assert.equal(link.url, origin + '/');
  const fresh = await pos('products', {
    requestId: uid(),
    name: 'Chocolate de mesa',
    category: 'Cacao',
    code: 'C110',
    price: 4200,
    cost: 2500,
    stock: 7,
  });
  for (const path of ['/api/pos/me', '/mock/read', '/mock/login', '/mock/identity']) {
    const res = await bridge(
      new Request('https://api.cobrario.com' + path, {
        method: 'POST',
        headers: { Origin: origin },
        body: '{}',
      }),
    );
    assert.equal(res.status, 403, path);
  }
  const lookup = await bridge(
    new Request('https://api.cobrario.com/mock/store-domain', {
      method: 'POST',
      headers: { Origin: origin },
      body: '{"slug":"api"}',
    }),
  );
  assert.equal((await lookup.json()).code, link.code);
  assert.equal(lookup.headers.get('Access-Control-Allow-Credentials'), null);
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    websocket: live.websocket,
    async fetch(req, s) {
      const { hostname, pathname } = new URL(req.url);
      if (hostname === 'api.cobrario.com') {
        if (pathname === '/api/pos/live') return live.upgrade(req, s);
        return bridge(req);
      }
      const app = apps.get(hostname);
      if (!app || !/^[a-zA-Z0-9_./-]+$/.test(pathname) || pathname.includes('..'))
        return new Response(null, { status: 404 });
      const file = Bun.file(root + app + '/browser' + (pathname === '/' ? '/index.html' : pathname));
      if (!(await file.exists())) return new Response(null, { status: 404 });
      return new Response(file);
    },
  });
  server = gateway;
  const publicKey = new X509Certificate(await Bun.file(cert).text()).publicKey;
  const spki = createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');
  const client = Bun.spawn(['node', 'tests/shop-flow.cjs'], {
    stdin: new Blob([JSON.stringify({ port: gateway.port, creds, push: !!checkPush, spki })]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  assert.equal(await client.exited, 0);
  checkPush?.();
  const { branch } = await pos('snapshot');
  const item = branch.products.find((p: any) => p.id === product.id);
  assert.equal(item.stock, 1);
  assert.equal(item.pickupHeld, 0);
  assert.equal(branch.sales.length, 1);
  assert.equal(branch.sales[0].total, 21000);
  assert.equal(branch.customerOrders[0].status, 'Entregado');
  assert.ok(branch.storefront.visible.includes(fresh.id));
  assert.ok(!branch.storefront.visible.includes(other.id));
  console.log(
    'OK · Una venta por $210 MXN, dos unidades descontadas, reserva liberada y pedido entregado.',
  );
} finally {
  shutdown.abort();
  server?.stop(true);
  api.kill();
  await api.exited;
  rmSync(folder, { recursive: true, force: true });
}
