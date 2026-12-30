// Container-only production entry point. serve-release.ts stays on loopback for local use.
import { existsSync } from 'node:fs';
import { apiReady, serveUntilShutdown, startApi } from '../../scripts/point-api';
import { liveBridge } from '../../scripts/live';
import { rustBridge } from '../../scripts/rust-bridge';
import { stagingImage, gatewayOrigin } from '../../src/wallet-origins';

const database = process.env.POINT_API_DB;
const revision = process.env.SOURCE_COMMIT;
if (
  stagingImage ||
  gatewayOrigin !== 'https://api.cobrario.com' ||
  database !== '/data/point.sqlite' ||
  existsSync('/data/pilot') ||
  !/^[a-f0-9]{40}$/.test(revision ?? '') ||
  !/^[a-f0-9]{64}$/.test(process.env.POINT_TOTP_KEY ?? '') ||
  Object.keys(process.env).some((key) =>
    /^POINT_(WALLET_DEMO|IDENTITY_LOCAL|MP_|TRIALS|COUPON_ADMIN|MARKET_RUST|PAUSE_WALLET_CASES|APP_TENANTS)/.test(
      key,
    ),
  )
)
  throw Error('Perfil de producción incompleto o con datos de ensayo.');

process.umask(0o077);
process.env.POINT_RELEASE = '1';
const { api, env } = await startApi({ database, requireExisting: true, liveCards: true });
try {
  const port = Number(env.POINT_API_PORT);
  const bridge = rustBridge(port, env.POINT_API_TOKEN, true, undefined, undefined, true);
  const live = liveBridge(port, env.POINT_API_TOKEN, true);
  const server = Bun.serve({
    hostname: '0.0.0.0',
    port: 4303,
    maxRequestBodySize: 256 * 1024,
    websocket: live.websocket,
    async fetch(req, server) {
      const { pathname } = new URL(req.url);
      if (pathname === '/api/pos/live') return live.upgrade(req, server);
      if (pathname.startsWith('/api/pos/') || pathname.startsWith('/mock/'))
        return bridge(req, server.requestIP(req)?.address);
      if (pathname !== '/readyz' || !['GET', 'HEAD'].includes(req.method))
        return new Response(null, { status: 404 });
      const ready = await apiReady(env);
      return Response.json(
        { service: 'point-api', environment: 'production', revision, ready },
        {
          status: ready ? 200 : 503,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    },
  });
  process.exit(await serveUntilShutdown(api, [server], live));
} finally {
  api.kill();
}
