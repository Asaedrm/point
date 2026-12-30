// With the staging builds already present, verify both sides of the DNS cutover.
import assert from 'node:assert/strict';
import { adminOrigin, pointOrigin, legacyPointOrigin, walletOrigin } from './origins';

for (const pending of [true, false]) {
  const server = Bun.spawn(['bun', '--no-env-file', 'deploy/staging/web.ts'], {
    env: { PATH: process.env.PATH, POINT_APP_PENDING: pending ? '1' : '0' },
    stderr: 'inherit',
  });
  const get = (origin: string, path = '/') =>
    fetch('http://127.0.0.1:8080' + path, {
      headers: { Host: new URL(origin).host },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
  try {
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      await Bun.sleep(80);
      assert.equal(server.exitCode, null);
      ready = await get(pointOrigin)
        .then((r) => r.ok)
        .catch(() => false);
    }
    assert(ready);
    const site = await (await get('https://cobrario.com')).text();
    assert(!site.includes(adminOrigin));
    assert(site.includes(walletOrigin + '/'));
    assert(site.includes((pending ? legacyPointOrigin : pointOrigin) + '/'));
    assert(!site.includes((pending ? pointOrigin : legacyPointOrigin) + '/'));
    const app = await get(pointOrigin),
      legacy = await get(legacyPointOrigin);
    assert.equal(await app.text(), await legacy.text());
    assert(legacy.headers.get('content-security-policy')?.includes(pointOrigin));
    const manifest = await get(pointOrigin, '/manifest.webmanifest');
    assert.equal(manifest.headers.get('access-control-allow-origin'), legacyPointOrigin);
    assert.equal((await manifest.json()).name, 'Cobrario App Staging');
    for (const origin of [pointOrigin, legacyPointOrigin, walletOrigin, adminOrigin]) {
      assert.equal((await get(origin, '/api/pos/me')).status, 404);
      assert.equal((await get(origin, '/mock/support/cases')).status, 404);
    }
    console.log('OK · App, Caja, Admin, Wallet y portada · DNS ' + (pending ? 'pendiente' : 'listo'));
  } finally {
    server.kill();
    await server.exited;
  }
}
