// bun --no-env-file tests/map-consent.ts [dist/point/browser]
// Exercise the connected Caja build with a disposable business and local API.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveBridge } from '../scripts/live';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';
import { rustPointOrigins } from '../src/wallet-origins';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const dir = Bun.argv[2] ?? 'dist/point/browser';
const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
if (!files.has('index.html')) throw Error('Primero compila Caja.');
const notice = { url: 'https://example.invalid/aviso-v1', controller: 'Comercio de prueba, Calle 1' };
process.env.POINT_MAP_PRIVACY_URL = notice.url;
process.env.POINT_MAP_CONTROLLER = notice.controller;
const base = mkdtempSync(join(tmpdir(), 'cobrario-mapa-'));
const teardown: (() => void)[] = [];
let backend: Awaited<ReturnType<typeof startApi>> | undefined;
try {
  backend = await startApi({ database: join(base, 'map.sqlite'), demo: true });
  const { POINT_API_PORT: port, POINT_API_TOKEN: token } = backend.env;
  const live = liveBridge(Number(port), token);
  const bridge = rustBridge(Number(port), token);
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    websocket: live.websocket,
    fetch(req, server) {
      return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, server) : bridge(req);
    },
  });
  teardown.push(() => gateway.stop(true));
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, server) {
      const file = new URL(req.url).pathname.slice(1) || 'index.html';
      if (!files.has(file)) return new Response(null, { status: 404 });
      const bytes = Bun.file(join(dir, file));
      if (!file.endsWith('.js')) return new Response(bytes);
      const code = (await bytes.text())
        .replaceAll(':4303', ':' + gateway.port)
        .replaceAll(':4301', ':' + server.port);
      return new Response(code, { headers: { 'Content-Type': 'application/javascript' } });
    },
  });
  teardown.push(() => app.stop(true));
  rustPointOrigins.push(app.url.origin);
  const child = Bun.spawn(['node', 'tests/map-consent-ui.cjs'], {
    stdin: new Blob([JSON.stringify({ origin: app.url.origin, api: gateway.url.origin, notice })]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await child.exited;
} finally {
  for (const stop of teardown) stop();
  if (backend) {
    backend.api.kill();
    await backend.api.exited;
  }
  rmSync(base, { recursive: true, force: true });
}
