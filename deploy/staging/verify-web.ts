// Compare the HTTPS sites with the local release. No credentials required.
import assert from 'node:assert/strict';
import { adminOrigin, pointOrigin, walletOrigin } from './origins';

for (const [app, origin] of [
  ['point', pointOrigin],
  ['wallet', walletOrigin],
  ['admin', adminOrigin],
]) {
  const root = 'dist/staging/' + app + '/browser/';
  const paths = Array.from(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true }));
  assert.ok(paths.includes('index.html') && paths.includes('main.js'));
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
        assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);
        const policy = response.headers.get('content-security-policy') ?? '';
        assert.ok(
          policy.includes("connect-src 'self' https://api.cobrario.com wss://api.cobrario.com;"),
        );
        if (path.endsWith('.js')) assert.match(response.headers.get('content-type') ?? '', /javascript/);
        const local = await Bun.file(root + (path || 'index.html')).arrayBuffer();
        assert.ok(Buffer.from(local).equals(Buffer.from(await response.arrayBuffer())), url);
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
const assets = Array.from(new Bun.Glob('**/*').scanSync({ cwd: 'marketing/dist', onlyFiles: true }));
assert.ok(
  assets.includes('robots.txt') && assets.includes('sitemap.xml') && assets.includes('index.html'),
);
for (const file of assets) {
  const url = site + '/' + (file === 'index.html' ? '' : file);
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(res.status, 200, url);
  assert.doesNotMatch(res.headers.get('x-robots-tag') ?? '', /noindex/i);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.ok(bytes.equals(Buffer.from(await Bun.file('marketing/dist/' + file).arrayBuffer())), url);
  if (file === 'index.html') {
    const html = bytes.toString();
    assert.ok(html.includes('rel="canonical" href="' + site + '/"'));
    assert.doesNotMatch(html, /noindex/i);
    for (const target of [pointOrigin, walletOrigin, adminOrigin])
      assert.ok(html.includes(target + '/'));
  }
}
for (const [from, to] of [
  ['www.cobrario.com', site],
  ['point.asaedrm.com', pointOrigin],
  ['point-staging.asaedrm.com', pointOrigin],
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
