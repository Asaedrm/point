import { startApi } from './point-api';
import { rustBridge } from './rust-bridge';
import { liveBridge } from './live';
import { stagingImage, walletOrigin } from '../src/wallet-origins';

if (
  !stagingImage ||
  walletOrigin !== 'https://wallet.cobrario.com' ||
  process.env.POINT_API_DB !== '/data/point.sqlite' ||
  Object.keys(process.env).some((key) =>
    /^POINT_(WALLET_DEMO|IDENTITY_LOCAL|MP_|TWILIO_|RESEND_|MAIL_|APPLE_|GOOGLE_)/.test(key),
  )
)
  throw Error('Se requiere la imagen aislada de staging, sin proveedores externos.');

process.umask(0o077);
process.env.POINT_RELEASE = '1';
const { api, env } = await startApi({
  database: process.env.POINT_API_DB,
  trialAdmin: 'point-staging/3b6f823a8cd241e49840321ba432c69f',
});
const port = Number(env.POINT_API_PORT);
const bridge = rustBridge(port, env.POINT_API_TOKEN, true);
const live = liveBridge(port, env.POINT_API_TOKEN, true);

try {
  Bun.serve({
    hostname: '0.0.0.0',
    port: 4303,
    maxRequestBodySize: 256 * 1024,
    websocket: live.websocket,
    async fetch(req, server) {
      const { pathname } = new URL(req.url);
      if (pathname === '/api/pos/live') return live.upgrade(req, server);
      if (pathname.startsWith('/api/pos/') || pathname.startsWith('/mock/')) return bridge(req);
      if ((pathname === '/' || pathname === '/readyz') && ['GET', 'HEAD'].includes(req.method)) {
        const ready = await fetch('http://127.0.0.1:' + port + '/health', {
          headers: { Authorization: 'Bearer ' + env.POINT_API_TOKEN },
          signal: AbortSignal.timeout(2000),
          redirect: 'error',
        })
          .then((res) => res.status === 204)
          .catch(() => false);
        return Response.json(
          { service: 'point-api', environment: 'staging', ready },
          {
            status: ready ? 200 : 503,
            headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
          },
        );
      }
      return new Response(null, { status: 404 });
    },
  });
  process.on('SIGTERM', () => api.kill());
  process.on('SIGINT', () => api.kill());
  await api.exited;
  process.exit(api.exitCode ?? 1);
} finally {
  api.kill();
}
