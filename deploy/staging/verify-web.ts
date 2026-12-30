// Compare the HTTPS sites with the local release. No credentials required.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { adminOrigin, pointOrigin, legacyPointOrigin, walletOrigin } from './origins';

const pending = process.env.POINT_APP_PENDING === '1';
const pilot = process.argv.includes('--pilot');
assert.ok(
  process.argv.slice(2).every((arg) => arg === '--pilot'),
  'Solo se admite --pilot.',
);
assert.ok(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Se requiere validación TLS.');
assert.equal(adminOrigin, 'https://admin.cobrario.com');
assert.equal(pointOrigin, 'https://app.cobrario.com');
assert.equal(legacyPointOrigin, 'https://caja.cobrario.com');
assert.equal(walletOrigin, 'https://wallet.cobrario.com');
function artifacts(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    assert.ok(
      !entry.isSymbolicLink() && !entry.name.startsWith('.'),
      'Revisa los archivos de distribución.',
    );
    const name = prefix + entry.name;
    return entry.isDirectory() ? artifacts(dir + '/' + entry.name, name + '/') : [name];
  });
}

for (const [app, origin] of [
  ['point', pointOrigin],
  ['point', legacyPointOrigin],
  ['wallet', walletOrigin],
  ['admin', adminOrigin],
]) {
  if (pending && origin === pointOrigin) continue;
  const root = 'dist/staging/' + app + '/browser/';
  const paths = artifacts(root);
  assert.ok(paths.includes('index.html') && paths.includes('main.js'));
  if (pilot) {
    assert.ok(paths.includes('manifest.webmanifest') && paths.includes('sw.js'));
    assert.equal(paths.includes('firebase-messaging-sw.js'), app === 'point');
    assert.ok(!paths.some((path) => path.endsWith('.map')));
    assert.ok((await readFile(root + 'index.html', 'utf8')).includes('<title>Staging · '));
    if (app === 'admin') {
      const manifest = JSON.parse(await readFile(root + 'manifest.webmanifest', 'utf8'));
      assert.ok(
        manifest.display === 'standalone' && manifest.start_url === '/' && manifest.scope === '/',
      );
      assert.equal(manifest.name, 'Cobrario Admin Staging');
    }
  }
  const files = [...paths, ''];
  // Keep concurrency low on the shared VPS.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (files.length) {
        const path = files.pop();
        if (path === undefined) break;
        const url = origin + '/' + path;
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
        assert.equal(response.status, 200, url);
        if (origin === pointOrigin && path === 'manifest.webmanifest') {
          assert.equal(response.headers.get('access-control-allow-origin'), legacyPointOrigin);
          assert.equal(response.headers.get('access-control-allow-credentials'), null);
        }
        assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);
        const policy = response.headers.get('content-security-policy') ?? '';
        const extra =
          app === 'point' && (pilot || policy.includes('firebaseinstallations.googleapis.com'))
            ? (origin === legacyPointOrigin ? ' ' + pointOrigin : '') +
              ' https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com'
            : '';
        assert.ok(
          policy.includes(
            "connect-src 'self' https://api.cobrario.com wss://api.cobrario.com" + extra + ';',
          ),
        );
        if (pilot) {
          const permissions = response.headers.get('permissions-policy') ?? '';
          assert.ok(
            permissions.includes(app === 'point' ? 'geolocation=(self)' : 'geolocation=()'),
            url,
          );
          assert.ok(permissions.includes('microphone=()'), url);
          assert.ok(policy.includes("frame-ancestors 'none'"), url);
          for (const host of ['firebaseinstallations.googleapis.com', 'fcmregistrations.googleapis.com'])
            assert.equal(policy.includes(host), app === 'point', url);
          assert.equal(response.headers.get('x-content-type-options'), 'nosniff', url);
          assert.equal(response.headers.get('x-frame-options'), 'DENY', url);
          const cache = response.headers.get('cache-control') ?? '';
          assert.equal(cache.includes('immutable'), /^chunk-[A-Z0-9]{8}\.js$/.test(path), url);
          if (
            [
              '',
              'index.html',
              'main.js',
              'sw.js',
              'firebase-messaging-sw.js',
              'manifest.webmanifest',
            ].includes(path)
          )
            assert.match(cache, /no-cache/i, url);
        }
        if (path.endsWith('.js')) assert.match(response.headers.get('content-type') ?? '', /javascript/);
        const local = await readFile(root + (path || 'index.html'));
        assert.ok(local.equals(Buffer.from(await response.arrayBuffer())), url);
      }
    }),
  );
  const api = await fetch(origin + '/api/pos/me', {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(api.status, 404);
  console.log('OK · ' + origin + ' · ' + paths.length + ' archivos idénticos y CSP de staging');
}

const site = 'https://cobrario.com';
const assets = artifacts('marketing/dist');
assert.ok(
  assets.includes('robots.txt') && assets.includes('sitemap.xml') && assets.includes('index.html'),
);
for (const file of assets) {
  const url = site + '/' + (file === 'index.html' ? '' : file);
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(res.status, 200, url);
  assert.doesNotMatch(res.headers.get('x-robots-tag') ?? '', /noindex/i);
  const bytes = Buffer.from(await res.arrayBuffer());
  const source = await readFile('marketing/dist/' + file);
  const expected =
    pending && file === 'index.html'
      ? Buffer.from(source.toString().replaceAll(pointOrigin + '/', legacyPointOrigin + '/'))
      : source;
  assert.ok(bytes.equals(expected), url);
  if (file === 'index.html') {
    const html = bytes.toString();
    assert.ok(html.includes('rel="canonical" href="' + site + '/"'));
    assert.doesNotMatch(html, /noindex/i);
    assert.ok(!html.includes(adminOrigin));
    for (const target of [pending ? legacyPointOrigin : pointOrigin, walletOrigin])
      assert.ok(html.includes(target + '/'));
  }
}
for (const [from, to] of [
  ['www.cobrario.com', site],
  ['point.asaedrm.com', legacyPointOrigin],
  ['point-staging.asaedrm.com', legacyPointOrigin],
  ['admin-point-staging.asaedrm.com', adminOrigin],
  ['wallet.asaedrm.com', walletOrigin],
  ['wallet-staging.asaedrm.com', walletOrigin],
]) {
  const res = await fetch('https://' + from + '/?origen=prueba', {
    method: 'HEAD',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
  assert.ok([302, 307, 308].includes(res.status), from);
  assert.equal(res.headers.get('location'), to + '/?origen=prueba');
}
console.log('OK · Portada, recursos, URLs canónicas y redirecciones');
