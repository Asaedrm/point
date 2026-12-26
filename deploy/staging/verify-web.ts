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
          policy.includes(
            "connect-src 'self' https://api-point-staging.asaedrm.com wss://api-point-staging.asaedrm.com;",
          ),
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
