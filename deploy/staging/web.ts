import { adminOrigin, pointOrigin, walletOrigin } from './origins';

const roots = new Map<string, Map<string, string>>();
for (const [app, origin] of [
  ['point', pointOrigin],
  ['wallet', walletOrigin],
  ['admin', adminOrigin],
]) {
  const root = 'dist/staging/' + app + '/browser/';
  const files = new Map<string, string>();
  for (const path of new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true })) {
    if (/\.(html|js|css|png|svg|webmanifest|woff2|txt)$/.test(path)) files.set('/' + path, root + path);
  }
  if (
    !files.has('/main.js') ||
    !(await Bun.file(root + 'index.html').text()).includes('<title>Staging · ')
  )
    throw Error('Compilación de staging incompleta para ' + app);
  roots.set(new URL(origin).hostname, files);
}

const headers = {
  'Cache-Control': 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; connect-src 'self' https://api-point-staging.asaedrm.com wss://api-point-staging.asaedrm.com; object-src 'none'; form-action 'self'",
};

Bun.serve({
  hostname: '0.0.0.0',
  port: 8080,
  maxRequestBodySize: 1024,
  fetch(req) {
    if (!['GET', 'HEAD'].includes(req.method)) return new Response(null, { status: 405 });
    const { pathname } = new URL(req.url);
    const host = req.headers.get('host')?.toLowerCase().split(':')[0] ?? '';
    const file = roots.get(host)?.get(pathname === '/' ? '/index.html' : pathname);
    if (!file) return new Response(null, { status: 404, headers });
    return new Response(Bun.file(file), { headers });
  },
});
