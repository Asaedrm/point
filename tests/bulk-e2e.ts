// Isolated POS, gateway, API and SQLite database. No remote environment or existing accounts.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';
import { liveBridge } from '../scripts/live';
import { rustPointOrigins } from '../src/wallet-origins';

const dir = (process.env.POINT_BUILD || 'dist/point/browser') + '/';
for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
if (!files.has('index.html')) throw Error('Primero compila Caja.');
const base = mkdtempSync(join(tmpdir(), 'cobrario-granel-'));
const teardown: (() => void)[] = [];
let backend: Awaited<ReturnType<typeof startApi>> | undefined;
try {
  backend = await startApi({ database: join(base, 'bulk.sqlite'), demo: true });
  const { env } = backend;
  const live = liveBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
  const bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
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
    async fetch(req) {
      const file = new URL(req.url).pathname.slice(1) || 'index.html';
      if (!files.has(file)) return new Response(null, { status: 404 });
      const data = Bun.file(dir + file);
      if (file.endsWith('.js')) {
        const code = (await data.text())
          .replaceAll(':4303', ':' + gateway.port)
          .replaceAll(':4301', ':' + app.port);
        return new Response(code, { headers: { 'Content-Type': 'application/javascript' } });
      }
      return new Response(data);
    },
  });
  teardown.push(() => app.stop(true));
  rustPointOrigins.push(app.url.origin);
  const child = Bun.spawn(['node', 'tests/bulk-ui.cjs'], {
    env: { ...process.env, POINT_BULK_LOCAL: app.url.origin },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await child.exited;
} finally {
  for (const done of teardown) done();
  if (backend) {
    backend.api.kill();
    await backend.api.exited;
  }
  rmSync(base, { recursive: true, force: true });
}
