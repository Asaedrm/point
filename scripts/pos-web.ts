// Serve only the compiled checkout. Never put the database, the private API
// credential or a dynamic API response in the offline app cache.
const dir = 'dist/point-rust/browser';
const build = Bun.spawn(['bun', 'run', 'ng', 'build', 'point', '--output-path', 'dist/point-rust'], {
  stdout: 'inherit',
  stderr: 'inherit',
});
process.on('SIGTERM', () => {
  build.kill();
  process.exit(0);
});
if (await build.exited) process.exit(1);
const files = new Set(
  Array.from(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }))
    .filter((p) => p !== 'sw.js' && !p.endsWith('.map'))
    .map((p) => '/' + p),
);
const worker = (await Bun.file('wallet/sw.js').text())
  .replaceAll('point-wallet-', 'point-register-')
  .replace('__VERSION__', String(Date.now()))
  .replace('__ASSETS__', JSON.stringify([...files]));
Bun.serve({
  hostname: '127.0.0.1',
  port: 4301,
  fetch(request) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const { pathname, hostname } = new URL(request.url);
    if (!['127.0.0.1', 'localhost'].includes(hostname)) return new Response(null, { status: 403 });
    const path = pathname === '/' ? '/index.html' : pathname;
    const headers = new Headers({
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    if (path === '/sw.js') {
      headers.set('Content-Type', 'text/javascript');
      return new Response(worker, { headers });
    }
    if (!files.has(path)) return new Response(null, { status: 404 });
    return new Response(Bun.file(dir + path), { headers });
  },
});
console.log('Caja Point · http://localhost:4301');
export {};
