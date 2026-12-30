// Isolated POS, gateway, API and SQLite database. No remote environment or existing accounts.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';
import { liveBridge } from '../scripts/live';
import { rustPointOrigins } from '../src/wallet-origins';

const preview = process.env.POINT_PREVIEW;
const mobile = process.argv.includes('--mobile');
const dir = (process.env.POINT_BUILD || 'dist/point/browser') + '/';
for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const files = new Set(mobile ? [] : new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
if (!mobile && !files.has('index.html')) throw Error('Primero compila Caja.');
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
  if (mobile) {
    const bundled = resolve('.tools/flutter/bin/flutter');
    const child = Bun.spawn(
      [
        existsSync(bundled) ? bundled : 'flutter',
        'test',
        '--no-pub',
        '--reporter',
        'expanded',
        '--dart-define=POINT_POS_E2E=true',
        '--dart-define=POINT_POS_TEST_PORT=' + gateway.port,
        process.argv.includes('--retail')
          ? 'test/retail_live_test.dart'
          : process.argv.includes('--continuity')
            ? 'test/continuity_live_test.dart'
            : process.argv.includes('--counter')
              ? 'test/counter_live_test.dart'
              : process.argv.includes('--credit')
                ? 'test/credit_live_test.dart'
                : 'test/pos_live_test.dart',
      ],
      {
        cwd: 'mobile',
        env: { ...process.env, CI: 'true', FLUTTER_SUPPRESS_ANALYTICS: 'true' },
        stdout: 'inherit',
        stderr: 'inherit',
      },
    );
    process.exitCode = await child.exited;
  } else {
    process.exitCode = await runBrowser(gateway.port!);
  }
} finally {
  for (const done of teardown) done();
  if (backend) {
    backend.api.kill();
    await backend.api.exited;
  }
  rmSync(base, { recursive: true, force: true });
}

async function runBrowser(gatewayPort: number) {
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const file = new URL(req.url).pathname.slice(1) || 'index.html';
      if (!files.has(file)) return new Response(null, { status: 404 });
      const data = Bun.file(dir + file);
      if (file.endsWith('.js')) {
        const code = (await data.text())
          .replaceAll(':4303', ':' + gatewayPort)
          .replaceAll(':4301', ':' + app.port);
        return new Response(code, { headers: { 'Content-Type': 'application/javascript' } });
      }
      return new Response(data);
    },
  });
  teardown.push(() => app.stop(true));
  rustPointOrigins.push(app.url.origin);
  const script = process.argv.includes('--permissions')
    ? 'tests/permissions-connected.cjs'
    : 'tests/bulk-ui.cjs';
  const child = Bun.spawn(['node', script], {
    env: { ...process.env, POINT_BULK_LOCAL: app.url.origin, POINT_PREVIEW: preview },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return child.exited;
}
