// Build point and cargo build --locked --manifest-path backend/Cargo.toml first.
// Uses a temporary SQLite database, random loopback ports and a disposable browser.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { rustBridge } from '../scripts/rust-bridge';
import { liveBridge } from '../scripts/live';
import { rustPointOrigins } from '../src/wallet-origins';

export async function runRegisterUI(
  test:
    | 'card-web-ui.cjs'
    | 'providers-web-ui.cjs'
    | 'channels-web-ui.cjs'
    | 'continuity-web-ui.cjs'
    | 'retail-web-ui.cjs'
    | 'credit-web-ui.cjs'
    | 'counter-web-ui.cjs'
    | 'community-web-ui.cjs'
    | 'permissions-connected.cjs'
    | 'rust-stock.cjs',
  setupCard?: (base:string, port:number, token:string) => ReturnType<typeof rustBridge>,
) {
  const dir = (process.env.POINT_BUILD || 'dist/point/browser') + '/';
  const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
  if (!files.has('index.html')) throw Error('Primero compila Caja.');
  for (const key of Object.keys(process.env))
    if (key.startsWith('POINT_') && key !== 'POINT_BUILD') delete process.env[key];
  const base = mkdtempSync(join(tmpdir(), 'cobrario-fiado-web-'));
  const token = randomBytes(32).toString('hex');
  const providerTest = test === 'providers-web-ui.cjs';
  const api = Bun.spawn([resolve((providerTest && process.env.PROVIDER_TEST_BINARY) || 'backend/target/debug/point-api')], {
    env: {
      PATH: process.env.PATH,
      POINT_API_DB: join(base, 'cuentas.sqlite'),
      POINT_API_TOKEN: token,
      POINT_API_PORT: '0',
      POINT_WALLET_DEMO: '1',
      POINT_TRIALS: '1',
      POINT_PARENT_PIPE: '1',
      ...(setupCard?{POINT_MP_TENANT:'fase5'}:{}),
      ...(providerTest ? { POINT_PROVIDER_MODE: 'test', POINT_PROVIDER_TENANT: 'fase5' } : {}),
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const stop: (() => void)[] = [];
  try {
    const first = await api.stdout.getReader().read();
    const port = Number(new TextDecoder().decode(first.value).match(/127\.0\.0\.1:(\d+)/)?.[1]);
    if (!port) throw Error('No se inició la API de prueba.');
    const live = liveBridge(port, token);
    const bridge = setupCard ? setupCard(base,port,token) : rustBridge(port, token);
    const gateway = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      websocket: live.websocket,
      fetch(req, server) {
        return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, server) : bridge(req);
      },
    });
    stop.push(() => gateway.stop(true));
    const app = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const file = new URL(req.url).pathname.slice(1) || 'index.html';
        if (!files.has(file)) return new Response(null, { status: 404 });
        const data = Bun.file(dir + file);
        if (!file.endsWith('.js')) return new Response(data);
        return new Response(
          (await data.text())
            .replaceAll(':4303', ':' + gateway.port)
            .replaceAll(':4301', ':' + app.port),
          { headers: { 'Content-Type': 'application/javascript' } },
        );
      },
    });
    stop.push(() => app.stop(true));
    rustPointOrigins.push(app.url.origin);
    process.exitCode = await Bun.spawn(['node', 'tests/' + test, app.url.origin], {
      env: { ...process.env, POINT_BULK_LOCAL: app.url.origin },
      stdout: 'inherit',
      stderr: 'inherit',
    }).exited;
  } finally {
    for (const close of stop) close();
    api.kill();
    await api.exited;
    rmSync(base, { recursive: true, force: true });
  }
}
if (import.meta.main) await runRegisterUI('credit-web-ui.cjs');
