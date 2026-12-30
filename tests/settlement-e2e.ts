// Disposable local database + actual release Admin client, gateway and Rust.
// bun --no-env-file tests/settlement-e2e.ts [path-to-admin-browser]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startApi } from '../scripts/point-api';
import { liveBridge } from '../scripts/live';
import { rustBridge } from '../scripts/rust-bridge';
import { adminOtp, enrollAdmin } from './admin-totp';
import { gatewayOrigin, releaseAdminOrigins } from '../src/wallet-origins';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const key = () => crypto.randomUUID().replaceAll('-', '');
const root = resolve(Bun.argv[2] || 'dist/release/admin/browser');
const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true }));
assert(files.has('main.js'), 'Compila primero Admin con POINT_RELEASE=true');
const directory = mkdtempSync(join(tmpdir(), 'cobrario-settlement-'));
const database = join(directory, 'data.sqlite');
const admin = { tenant: 'operador', login: 'titular', password: key() };
const owner = { tenant: 'tienda', login: 'propietario', password: key() };
let api: Awaited<ReturnType<typeof startApi>> | undefined;
const teardown: (() => void)[] = [];
try {
  api = await startApi({ database, demo: true });
  for (const who of [admin, owner]) {
    const r = await fetch('http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/pos/register', {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + api.env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...who, branchName: 'Centro', name: 'Prueba' }),
    });
    assert.equal(r.status, 200);
    const { scope } = await r.json();
    if (who === admin) process.env.POINT_SUPER_ADMIN = scope.tenant + '/' + scope.user;
  }
  api.api.kill();
  await api.api.exited;
  process.env.POINT_TOTP_KEY = key() + key();
  process.env.POINT_RELEASE = '1';
  process.env.POINT_MEMBERSHIP_SETTLEMENTS = '1';
  api = await startApi({ database, requireExisting: true });
  const port = Number(api.env.POINT_API_PORT);
  const token = api.env.POINT_API_TOKEN;
  const { secret } = await enrollAdmin(port, token, admin);
  const bridge = rustBridge(port, token, true, undefined, undefined, true);
  const live = liveBridge(port, token, true);
  const local = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    websocket: live.websocket,
    fetch(req, s) {
      return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, s) : bridge(req);
    },
  });
  teardown.push(() => local.stop(true));
  const site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname.slice(1) || 'index.html';
      if (!files.has(path)) return new Response(null, { status: 404 });
      const file = Bun.file(join(root, path));
      return path.endsWith('.js')
        ? new Response((await file.text()).replaceAll(gatewayOrigin, local.url.origin), {
            headers: { 'Content-Type': 'text/javascript' },
          })
        : new Response(file);
    },
  });
  teardown.push(() => site.stop(true));
  releaseAdminOrigins.splice(0, releaseAdminOrigins.length, site.url.origin);
  const wait = 30000 - (Date.now() % 30000);
  if (wait < 7000) await Bun.sleep(wait + 50);
  const test = Bun.spawn(['node', 'tests/settlement-ui.cjs'], {
    stdin: new Blob([
      JSON.stringify({
        admin,
        tenant: owner.tenant,
        otp: adminOtp(secret),
        site: site.url.origin,
        api: local.url.origin,
      }),
    ]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  assert.equal(await test.exited, 0);
} finally {
  for (const close of teardown) close();
  if (api && api.api.exitCode === null) {
    api.api.kill();
    await api.api.exited;
  }
  rmSync(directory, { recursive: true, force: true });
}
