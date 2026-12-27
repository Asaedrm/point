// Local release smoke test. Capture Bun's handler without binding a socket.
import assert from 'node:assert/strict';
import { adminOrigin, pointOrigin, walletOrigin } from '../deploy/staging/origins';

let request!: (req: Request) => Response;
const serve = Bun.serve;
try {
  Bun.serve = ((options: { fetch: typeof request }) => {
    request = options.fetch;
  }) as unknown as typeof Bun.serve;
  await import('../deploy/staging/web');
} finally {
  Bun.serve = serve;
}

for (const [app, origin] of [
  ['point', pointOrigin],
  ['wallet', walletOrigin],
  ['admin', adminOrigin],
]) {
  const root = 'dist/staging/' + app + '/browser/';
  const paths = Array.from(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true }));
  for (const asset of ['main.js', 'index.html', 'manifest.webmanifest', 'sw.js'])
    assert(paths.includes(asset), app + ' ' + asset);
  if (app === 'point') assert(paths.includes('firebase-messaging-sw.js'));
  let bytes = 0;
  let transferred = 0;
  const read = (path: string, accept: string) =>
    request(
      new Request(origin + '/' + path, {
        headers: { host: new URL(origin).hostname, 'accept-encoding': accept },
      }),
    );
  for (const path of paths) {
    const plain = read(path, 'gzip;q=0');
    const response = read(path, 'gzip, deflate, br');
    assert.equal(response.status, 200, path);
    assert.equal(plain.status, 200, path);
    assert.equal(plain.headers.get('Content-Encoding'), null);
    const content = Buffer.from(await response.arrayBuffer());
    const compressed = response.headers.get('Content-Encoding') === 'gzip';
    const body = compressed ? Bun.gunzipSync(content) : content;
    const local = Buffer.from(await Bun.file(root + path).arrayBuffer());
    assert.ok(local.equals(body), app + '/' + path);
    assert.ok(local.equals(Buffer.from(await plain.arrayBuffer())));
    if (/\.(html|js|css|svg|webmanifest)$/.test(path) && local.length >= 1024) assert(compressed);
    if (path.endsWith('.js')) assert.match(response.headers.get('Content-Type') || '', /javascript/);
    assert.equal(
      response.headers.get('Permissions-Policy')?.includes('geolocation=(self)'),
      app === 'point',
    );
    for (const domain of ['firebaseinstallations.googleapis.com', 'fcmregistrations.googleapis.com']) {
      assert.equal(response.headers.get('Content-Security-Policy')?.includes(domain), app === 'point');
    }
    assert.equal(
      response.headers.get('Cache-Control')?.includes('immutable'),
      /^chunk-[A-Z0-9]{8}\.js$/.test(path),
    );
    bytes += local.length;
    transferred += content.length;
  }
  assert.equal(read('api/pos/me', 'gzip').status, 404);
  console.log(app, paths.length, 'assets integrity OK', bytes, '→', transferred, 'bytes');
}
