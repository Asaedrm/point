// Loopback only. Terminate TLS and forward WS Upgrade on a trusted proxy.
import { isAbsolute } from 'node:path';
import { apiReady, serveUntilShutdown, startApi } from './point-api';
import { rustBridge } from './rust-bridge';
import { liveBridge } from './live';

const database = process.env.POINT_API_DB;
if (
  !database ||
  !isAbsolute(database) ||
  process.env.POINT_WALLET_DEMO === '1' ||
  process.env.POINT_IDENTITY_LOCAL === '1' ||
  process.env.POINT_MP_TEST_TOKEN ||
  process.env.POINT_MP_TENANT
)
  throw Error('Se requiere una base privada absoluta y un entorno sin credenciales de prueba ni demo.');
process.umask(0o077);
process.env.POINT_RELEASE = '1';
const { api, env } = await startApi({ database, requireExisting: true });
const port = Number(env.POINT_API_PORT);
const bridge = rustBridge(port, env.POINT_API_TOKEN, true);
const live = liveBridge(port, env.POINT_API_TOKEN, true);
const servers = [];
try {
  for (const [name, listen] of [
    ['point', 4301],
    ['wallet', 4303],
    ['admin', 4304],
  ] as const) {
    const root = 'dist/release/' + name + '/browser';
    const files = new Set(
      Array.from(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true })).map(
        (path) => '/' + path,
      ),
    );
    if (!files.has('/index.html')) throw Error('Falta compilar ' + name);
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: listen,
      maxRequestBodySize: 256 * 1024,
      websocket: live.websocket,
      async fetch(req, server) {
        const { pathname } = new URL(req.url);
        if (name === 'wallet') {
          if (pathname === '/readyz' && ['GET', 'HEAD'].includes(req.method)) {
            const ready = await apiReady(env);
            return Response.json(
              { ready },
              {
                status: ready ? 200 : 503,
                headers: { 'Cache-Control': 'no-store' },
              },
            );
          }
          if (pathname === '/api/pos/live') return live.upgrade(req, server);
          if (pathname.startsWith('/api/pos/') || pathname.startsWith('/mock/'))
            return bridge(req, server.requestIP(req)?.address);
        }
        const path = pathname === '/' ? '/index.html' : pathname;
        if (!['GET', 'HEAD'].includes(req.method) || !files.has(path))
          return new Response(null, { status: 404 });
        return new Response(Bun.file(root + path), {
          headers: {
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer',
            'Permissions-Policy':
              name === 'point'
                ? 'camera=(self), microphone=(), geolocation=(self)'
                : 'camera=(self), microphone=(), geolocation=()',
            'Content-Security-Policy':
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; connect-src 'self' https://api.cobrario.com wss://api.cobrario.com" +
              (name === 'point'
                ? ' https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com'
                : '') +
              "; object-src 'none'; form-action 'self'",
          },
        });
      },
    });
    servers.push(server);
  }
  console.log('Cobrario local · 4301, 4303, 4304 · requiere proxy HTTPS');
  process.exit(await serveUntilShutdown(api, servers, live));
} finally {
  api.kill();
}
