import { createHash } from 'node:crypto';
import { adminOrigin, pointOrigin, walletOrigin } from './origins';
import { storefrontSlug } from '../../scripts/store-domain';

const roots = new Map<string, Map<string, string>>();
// Compress static text once per deploy. API responses and user data are never cached here.
const compressed = new Map<string, Uint8Array>();
const pointHost = new URL(pointOrigin).hostname;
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
  for (const path of files.values()) {
    if (/\.(html|js|css|svg|webmanifest)$/.test(path) && Bun.file(path).size >= 1024) {
      compressed.set(path, Bun.gzipSync(await Bun.file(path).arrayBuffer()));
    }
  }
}

// Only the public Astro build is indexable. Hash its inline module for CSP.
const site = new Map<string, string>();
for (const path of new Bun.Glob('**/*').scanSync({ cwd: 'marketing/dist', onlyFiles: true })) {
  if (/\.(html|js|css|png|webp|svg|woff2|txt|xml)$/.test(path))
    site.set('/' + path, 'marketing/dist/' + path);
}
const home = await Bun.file('marketing/dist/index.html').text();
const hashes = Array.from(
  home.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g),
  ([, code]) => "'sha256-" + createHash('sha256').update(code).digest('base64') + "'",
);
const zipped = Bun.gzipSync(home);
const previous = new Map([
  ['point-staging.asaedrm.com', pointOrigin],
  ['admin-point-staging.asaedrm.com', adminOrigin],
  ['wallet-staging.asaedrm.com', walletOrigin],
]);
const headers = {
  'Cache-Control': 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; connect-src 'self' https://api.cobrario.com wss://api.cobrario.com; object-src 'none'; form-action 'self'",
};

Bun.serve({
  hostname: '0.0.0.0',
  port: 8080,
  maxRequestBodySize: 1024,
  fetch(req) {
    if (!['GET', 'HEAD'].includes(req.method)) return new Response(null, { status: 405 });
    const { pathname } = new URL(req.url);
    const host = req.headers.get('host')?.toLowerCase().replace(/:443$/, '') ?? '';
    if (!/^[a-z0-9.-]{1,253}$/.test(host)) return new Response(null, { status: 400, headers });
    if (host === 'www.cobrario.com' || (host === 'cobrario.com' && pathname === '/index.html')) {
      return Response.redirect(
        'https://cobrario.com' + (pathname === '/index.html' ? '/' : pathname) + new URL(req.url).search,
        308,
      );
    }
    if (host === 'cobrario.com') {
      const path = site.get(pathname === '/' ? '/index.html' : pathname);
      if (!path) return new Response('Página no encontrada', { status: 404, headers });
      const gzip = pathname === '/' && /\bgzip\b/.test(req.headers.get('accept-encoding') ?? '');
      const file = Bun.file(path);
      return new Response(gzip ? zipped : file, {
        headers: {
          'Content-Type': pathname.endsWith('.xml') ? 'application/xml' : file.type,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self' " +
            hashes.join(' ') +
            "; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
          'Cache-Control': pathname.startsWith('/_astro/')
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=300, must-revalidate',
          Vary: 'Accept-Encoding',
          ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        },
      });
    }
    const destination = previous.get(host);
    if (destination && (pathname === '/' || pathname === '/index.html'))
      return Response.redirect(destination + '/' + new URL(req.url).search, 302);
    const target = storefrontSlug('https://' + host) ? new URL(walletOrigin).hostname : host;
    const file = roots.get(target)?.get(pathname === '/' ? '/index.html' : pathname);
    if (!file) return new Response(null, { status: 404, headers });
    const asset = Bun.file(file);
    const gzip = compressed.has(file) && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers.get('accept-encoding') ?? '');
    return new Response(gzip ? compressed.get(file) : asset, {
      headers: {
        ...headers,
        'Content-Type': asset.type,
        Vary: 'Accept-Encoding',
        ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        ...(/\/chunk-[A-Z0-9]{8}\.js$/.test(file)
          ? { 'Cache-Control': 'public, max-age=31536000, immutable' } : {}),
        ...(host === pointHost ? {
          'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)',
          'Content-Security-Policy': headers['Content-Security-Policy'].replace(
            'wss://api.cobrario.com;',
            'wss://api.cobrario.com https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com;',
          ),
        } : {}),
      },
    });
  },
});
