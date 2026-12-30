// bun --no-env-file tests/candidate-access.ts
// Exercise the staging bundle with a disposable release API and no real providers.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { startApi } from '../scripts/point-api';
import { liveBridge } from '../scripts/live';
import { rustBridge } from '../scripts/rust-bridge';
import {
  gatewayOrigin,
  pointOrigin,
  adminOrigin,
  releasePointOrigins,
  releaseAdminOrigins,
} from '../src/wallet-origins';

for (const name of Object.keys(process.env)) if (name.startsWith('POINT_')) delete process.env[name];
const nonce = () => crypto.randomUUID().replaceAll('-', '');
const email = 'caja-' + nonce() + '@example.test';
Object.assign(process.env, {
  POINT_RELEASE: '1',
  POINT_TOTP_KEY: nonce() + nonce(),
  POINT_MAIL_FROM: 'cobrario@example.test',
  POINT_BREVO_USER: 'fixture@smtp-brevo.com',
  POINT_BREVO_PASSWORD: nonce(),
  POINT_MAIL_ALLOWLIST: email,
});
const localFetch = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== '127.0.0.1') throw Error('Servicio externo bloqueado');
  return localFetch(input, init);
}, localFetch);
const base = mkdtempSync(join(tmpdir(), 'cobrario-caja-'));
const inbox = join(base, 'correo');
let deliveries = 0,
  confirmations = 0;
nodemailer.createTransport = ((config: any) => ({
  async sendMail(mail: any) {
    assert.equal(config.host, 'smtp-relay.brevo.com');
    assert.ok(config.requireTLS && config.tls.rejectUnauthorized);
    assert.equal(mail.to, email);
    assert.equal(mail.from.address, 'cobrario@example.test');
    const code = mail.text.match(/^\d{6}$/m)?.[0];
    if (!code && mail.subject.includes('contraseña cambió')) {
      confirmations++;
      return;
    }
    assert.ok(code);
    writeFileSync(inbox, code, { flag: 'wx', mode: 0o600 });
    deliveries++;
  },
})) as any;
const teardown: (() => void)[] = [];
let api: Awaited<ReturnType<typeof startApi>> | undefined;
try {
  api = await startApi({ database: join(base, 'ephemeral.sqlite') });
  const { POINT_API_PORT: port, POINT_API_TOKEN: token } = api.env;
  const client = async (kind: 'point' | 'admin', remote: string, origins: string[]) => {
    const dir = join(Bun.argv[2] ?? 'dist/staging', kind, 'browser') + '/';
    const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
    assert(
      (await Bun.file(dir + 'index.html').text()).includes('<title>Staging · '),
      'Compila staging primero',
    );
    const app = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req, server) {
        if (req.headers.get('host') !== server.url.host || req.method !== 'GET')
          return new Response(null, { status: 403 });
        const file = new URL(req.url).pathname.slice(1) || 'index.html';
        if (!files.has(file)) return new Response(null, { status: 404 });
        const bytes = Bun.file(dir + file);
        const result = file.endsWith('.js')
          ? new Response(
              (await bytes.text())
                .replaceAll(gatewayOrigin, gateway.url.origin)
                .replaceAll(remote, server.url.origin),
              { headers: { 'Content-Type': 'application/javascript' } },
            )
          : new Response(bytes);
        result.headers.set(
          'Permissions-Policy',
          kind === 'point'
            ? 'camera=(self), microphone=(), geolocation=(self)'
            : 'camera=(), microphone=(), geolocation=()',
        );
        result.headers.set(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; connect-src 'self' " +
            gateway.url.origin +
            ' ' +
            gateway.url.origin.replace('http:', 'ws:') +
            "; object-src 'none'; form-action 'self'",
        );
        return result;
      },
    });
    teardown.push(() => app.stop(true));
    origins.splice(0, origins.length, app.url.origin);
    return app.url.origin;
  };
  const origin = await client('point', pointOrigin, releasePointOrigins);
  const panel = await client('admin', adminOrigin, releaseAdminOrigins);
  const live = liveBridge(Number(port), token, true);
  const bridge = rustBridge(Number(port), token, true);
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    websocket: live.websocket,
    fetch(req, server) {
      return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, server) : bridge(req);
    },
  });
  teardown.push(() => gateway.stop(true));
  const browser = Bun.spawn(['node', 'tests/candidate-access-ui.cjs'], {
    stdin: new Blob([JSON.stringify({ origin, panel, apiOrigin: gateway.url.origin, inbox, email })]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await browser.exited;
  if (process.exitCode === 0) {
    assert.equal(deliveries, 1, 'Solo debe enviarse un código.');
    assert.equal(confirmations, 1, 'El cambio de contraseña debe avisarse al correo verificado.');
  }
} finally {
  for (const close of teardown) close();
  if (api && api.api.exitCode === null) {
    api.api.kill();
    await api.api.exited;
  }
  rmSync(base, { recursive: true, force: true });
}
