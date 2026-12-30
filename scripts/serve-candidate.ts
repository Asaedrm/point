// Start the synthetic local candidate only. Never proxy to a hosted app. The
// production origin lists here are process-local, never written to the build.
import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { apiReady, serveUntilShutdown, startApi } from './point-api';
import { liveBridge } from './live';
import { rustBridge } from './rust-bridge';
import { brevoConfig } from './identity-codes';
import {
  adminOrigin,
  gatewayOrigin,
  pointOrigin,
  walletOrigin,
  releaseAdminOrigins,
  releasePointOrigins,
  releaseWalletOrigins,
  stagingImage,
} from '../src/wallet-origins';

const root = resolve(import.meta.dir, '..');
const folder = join(root, '.tools/point-staging/candidate');
const database = join(folder, 'point.sqlite');
const runtime = join(folder, 'runtime.json');
process.umask(0o077);
if (stagingImage || realpathSync(folder) !== folder || (lstatSync(folder).mode & 0o077) !== 0)
  throw Error('Se requiere la carpeta privada del candidato local.');
for (const name of [runtime, database]) {
  const info = lstatSync(name);
  if (!info.isFile() || (info.mode & 0o077) !== 0)
    throw Error('Protege los archivos privados del candidato local.');
}
const cfg = await Bun.file(runtime).json();
if (
  cfg.environment !== 'local-staging' ||
  !/^operacion-cobrario\/[0-9a-f]{32}$/.test(cfg.POINT_SUPER_ADMIN) ||
  !/^[a-f0-9]{64}$/.test(cfg.POINT_TOTP_KEY)
)
  throw Error('Perfil de staging local no válido.');
const mail = new Set([
  'POINT_BREVO_USER',
  'POINT_BREVO_PASSWORD',
  'POINT_MAIL_FROM',
  'POINT_MAIL_ALLOWLIST',
]);
for (const key of Object.keys(process.env))
  if (key.startsWith('POINT_') && !mail.has(key)) delete process.env[key];
if (
  (process.env.POINT_BREVO_USER || process.env.POINT_BREVO_PASSWORD) &&
  (!brevoConfig(process.env) || !process.env.POINT_MAIL_ALLOWLIST?.trim())
)
  throw Error('Brevo requiere usuario, clave, remitente y una lista de destinatarios de prueba.');
process.env.POINT_RELEASE = '1';
process.env.POINT_SUPER_ADMIN = cfg.POINT_SUPER_ADMIN;
process.env.POINT_TOTP_KEY = cfg.POINT_TOTP_KEY;
process.env.TZ = 'America/Mexico_City';
const host = '127.0.0.1';
const local = (port: number) => 'http://' + host + ':' + port;
const ports = { point: 4601, api: 4602, wallet: 4603, admin: 4604 };
const origins = [local(ports.point), local(ports.wallet), local(ports.admin)];
releasePointOrigins.splice(0, releasePointOrigins.length, local(ports.point));
releaseWalletOrigins.splice(0, releaseWalletOrigins.length, local(ports.wallet));
releaseAdminOrigins.splice(0, releaseAdminOrigins.length, local(ports.admin));
const adapt = (text: string) =>
  text
    .replaceAll(gatewayOrigin, local(ports.api))
    .replaceAll(walletOrigin, local(ports.wallet))
    .replaceAll(pointOrigin, local(ports.point))
    .replaceAll(adminOrigin, local(ports.admin));
const allowed = async (app: 'point' | 'wallet' | 'admin') => {
  const dir = join(root, 'dist/staging', app, 'browser');
  const assets = new Map<string, string | Response>();
  let linked = false;
  for (const name of new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true })) {
    if (!/\.(js|html|svg|css|png|txt|woff2|webmanifest)$/.test(name)) continue;
    const file = join(dir, name);
    if (name.endsWith('.js')) {
      const raw = await Bun.file(file).text();
      if (raw.includes(gatewayOrigin)) linked = true;
      assets.set(
        '/' + name,
        new Response(adapt(raw), {
          headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
        }),
      );
    } else assets.set('/' + name, file);
  }
  if (
    !linked ||
    !(await Bun.file(join(dir, 'index.html')).text()).includes('<title>Staging · ') ||
    !assets.has('/manifest.webmanifest') ||
    !assets.has('/sw.js')
  )
    throw Error('Compila staging antes de iniciar ' + app);
  return { app, assets };
};
const builds = await Promise.all([allowed('point'), allowed('wallet'), allowed('admin')]);
const { api, env } = await startApi({
  database,
  requireExisting: true,
  trialAdmin: cfg.POINT_SUPER_ADMIN,
});
const bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN, true);
const live = liveBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN, true);
const servers = [];
const denied = () => new Response(null, { status: 403 });
try {
  const service = Bun.serve({
    hostname: host,
    port: ports.api,
    maxRequestBodySize: 256 * 1024,
    websocket: live.websocket,
    async fetch(req, server) {
      const { pathname } = new URL(req.url);
      if (req.headers.get('host') !== host + ':' + ports.api) return denied();
      const origin = req.headers.get('Origin');
      if (origin && !origins.includes(origin)) return denied();
      if (pathname === '/readyz' && ['GET', 'HEAD'].includes(req.method)) {
        const ready = await apiReady(env);
        return Response.json(
          { environment: 'local-staging', ready },
          {
            status: ready ? 200 : 503,
            headers: { 'Cache-Control': 'no-store' },
          },
        );
      }
      if (pathname === '/api/pos/live') return live.upgrade(req, server);
      if (pathname.startsWith('/api/pos/') || pathname.startsWith('/mock/')) return bridge(req);
      return new Response(null, { status: 404 });
    },
  });
  servers.push(service);
  for (const { app, assets } of builds) {
    const port = ports[app];
    const client = Bun.serve({
      hostname: host,
      port,
      maxRequestBodySize: 1024,
      fetch(req) {
        if (req.headers.get('host') !== host + ':' + port || !['GET', 'HEAD'].includes(req.method))
          return denied();
        const name = new URL(req.url).pathname;
        const item = assets.get(name === '/' ? '/index.html' : name);
        if (!item) return new Response(null, { status: 404 });
        const result = typeof item === 'string' ? new Response(Bun.file(item)) : item.clone();
        result.headers.set('Cache-Control', 'no-cache');
        result.headers.set('X-Content-Type-Options', 'nosniff');
        result.headers.set('X-Frame-Options', 'DENY');
        result.headers.set('Referrer-Policy', 'no-referrer');
        result.headers.set(
          'Permissions-Policy',
          app === 'point'
            ? 'camera=(self), microphone=(), geolocation=(self)'
            : 'camera=(), microphone=(), geolocation=()',
        );
        result.headers.set(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; connect-src 'self' " +
            local(ports.api) +
            ' ' +
            local(ports.api).replace('http:', 'ws:') +
            "; object-src 'none'; form-action 'self'",
        );
        return result;
      },
    });
    servers.push(client);
    console.log(app, local(port) + '/');
  }
  console.log(
    'Staging local en 127.0.0.1. API en ' +
      local(ports.api) +
      '. Correo de prueba ' +
      (brevoConfig(process.env) ? 'configurado.' : 'desactivado.'),
  );
  process.exitCode = await serveUntilShutdown(api, servers, live);
} finally {
  for (const server of servers) void server.stop(true);
  if (api.exitCode === null) {
    api.kill();
    await api.exited;
  }
}
