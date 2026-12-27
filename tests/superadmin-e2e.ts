// Isolated end-to-end test. Never loads remote credentials or uses staging.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApi } from '../scripts/point-api';
import { liveBridge } from '../scripts/live';
import { rustBridge } from '../scripts/rust-bridge';
import { rustAdminOrigins } from '../src/wallet-origins';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const random = () => crypto.randomUUID().replaceAll('-', '');
const base = mkdtempSync(join(tmpdir(), 'cobrario-admin-'));
const database = join(base, 'db.sqlite');
const admin = { tenant: 'plataforma', login: 'operador', password: random() };
const owner = { tenant: 'pan-del-barrio', login: 'propietaria', password: random() };
const other = { tenant: 'la-huerta', login: 'propietario', password: random() };
let api: Awaited<ReturnType<typeof startApi>> | undefined;
const teardown: (() => void)[] = [];
try {
  api = await startApi({ database, demo: true });
  for (const account of [admin, owner, other]) {
    const response = await fetch('http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/pos/register', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + api.env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...account, branchName: 'Centro', name: 'Pruebas' }),
    });
    assert.equal(response.status, 200, 'Alta temporal');
    const { scope } = await response.json();
    if (account === admin) process.env.POINT_SUPER_ADMIN = scope.tenant + '/' + scope.user;
  }
  api.api.kill();
  await api.api.exited;
  process.env.POINT_TOTP_KEY = random() + random();
  // Loading the operator in distribution must never switch on trial entitlements.
  process.env.POINT_RELEASE = '1';
  api = await startApi({ database });
  const root = 'http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/pos/';
  const auth = new Headers({
    Authorization: 'Bearer ' + api.env.POINT_API_TOKEN,
    'Content-Type': 'application/json',
    'X-Point-Client': 'flutter',
    'X-Point-Remember': '1',
  });
  const login = await fetch(root + 'login', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify(admin),
  });
  assert.equal(login.status, 200);
  const operator = await login.json();
  assert.ok(operator.session && !operator.deviceToken);
  assert.ok(operator.expires - Date.now() <= 3600000);
  auth.set('X-Point-Session', operator.session);
  const subscription = await (await fetch(root + 'subscription', { headers: auth })).json();
  assert.equal(subscription.superAdmin, true);
  assert.equal(subscription.sandbox, false);
  assert.equal(subscription.couponAdmin, false);
  assert.equal((await fetch(root + 'coupons', { headers: auth })).status, 403);
  assert.equal(
    (
      await fetch(root + 'subscription/quote', {
        headers: auth,
        method: 'POST',
        body: JSON.stringify({ plan: 'Plus', code: '' }),
      })
    ).status,
    403,
  );
  assert.equal(
    (await fetch(root + 'logout', { headers: auth, method: 'POST', body: '{}' })).status,
    200,
  );
  console.log(
    'OK · Superadmin sin cupones de prueba, plan simulado ni dispositivo recordado en distribución.',
  );
  api.api.kill();
  await api.api.exited;
  delete process.env.POINT_RELEASE;
  api = await startApi({ database, demo: true });
  const { env } = api;
  const dir = 'dist/evolution/admin/browser/';
  const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
  assert(files.has('manifest.webmanifest'), 'Compila primero el admin conectado');
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const file = new URL(req.url).pathname.slice(1) || 'index.html';
      if (!files.has(file)) return new Response(null, { status: 404 });
      const bytes = Bun.file(dir + file);
      if (file.endsWith('.js'))
        return new Response((await bytes.text()).replaceAll(':4303', ':' + gateway.port), {
          headers: { 'Content-Type': 'application/javascript' },
        });
      return new Response(bytes);
    },
  });
  teardown.push(() => app.stop(true));
  const origin = app.url.origin;
  rustAdminOrigins.push(origin);
  const live = liveBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
  const bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    websocket: live.websocket,
    fetch(req, server) {
      return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, server) : bridge(req);
    },
  });
  teardown.push(() => gateway.stop(true));
  const processTest = Bun.spawn(['node', 'tests/superadmin-ui.cjs'], {
    stdin: new Blob([JSON.stringify({ admin, owner, other, origin, apiOrigin: gateway.url.origin })]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await processTest.exited;
} finally {
  for (const close of teardown) close();
  if (api && api.api.exitCode === null) {
    api.api.kill();
    await api.api.exited;
  }
  rmSync(base, { recursive: true, force: true });
}
