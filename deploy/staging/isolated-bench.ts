// Run only in a disposable copy of the staging API image, with --network none,
// no /data volume and the verified backup mounted read-only at /backup.sqlite.
// The candidate can be exercised without touching a single shared ticket.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(process.env.POINT_API_DB, '/data/point.sqlite');
assert.ok(statSync('/backup.sqlite').isFile());
const db = mkdtempSync('/tmp/cobrario-') + '/test.sqlite';
copyFileSync('/backup.sqlite', db);
const token = randomBytes(32).toString('hex');
const server = Bun.spawn(['/app/backend/target/release/point-api'], {
  env: { POINT_API_TOKEN: token, POINT_API_PORT: '4311', POINT_API_DB: db, POINT_TRIALS: '1' },
  stdout: 'pipe',
  stderr: 'inherit',
});
const auth: Record<string, string> = {
  Authorization: 'Bearer ' + token,
  'Content-Type': 'application/json',
};
const uid = () => crypto.randomUUID();
async function pos(path: string, body?: object) {
  const response = await fetch('http://127.0.0.1:4311/v1/pos/' + path, {
    method: body ? 'POST' : 'GET',
    headers: auth,
    redirect: 'error',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200, path + ' HTTP ' + response.status);
  return response.json();
}
try {
  const first = await server.stdout.getReader().read();
  assert.ok(!first.done, 'migration failed');
  const login = await pos('register', {
    tenant: 'bench-' + uid(),
    name: 'Test',
    login: 'bench',
    branchName: 'Tienda',
    password: uid(),
  });
  auth['X-Point-Session'] = login.session;
  const { shiftId } = await pos('tills', { requestId: uid(), box: 'Caja', action: 'open', amount: 0 });
  const lines = [];
  for (let i = 0; i < 5; i++) {
    const { id } = await pos('products', {
      requestId: uid(),
      name: 'Producto ' + i,
      category: 'Test',
      code: 'product-' + i,
      cost: 500,
      price: 1000,
      stock: 1000,
    });
    lines.push({ id, qty: 1, price: 1000 });
  }
  const times: number[] = [];
  const start = performance.now();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let i = 0; i < 125; i++) {
        const before = performance.now();
        const sale = await pos('sales', {
          requestId: uid(),
          box: 'Caja',
          shiftId,
          lines,
          payments: { Efectivo: 5000 },
          received: 5000,
        });
        assert.equal(sale.total, 5000);
        times.push(performance.now() - before);
      }
    }),
  );
  const elapsed = performance.now() - start;
  const summary = await pos('summary', {});
  assert.equal(summary.count, 1000);
  assert.equal(summary.total, 5000000);
  assert.equal(summary.units, 0);
  const insights = await pos('inventory-insights?days=30&offsetMinutes=-360');
  assert.equal(insights.rows.length, 5);
  for (const row of insights.rows) assert.equal(row.qty, 1000);
  times.sort((a, b) => a - b);
  console.log(
    'BENCH_OK',
    JSON.stringify({
      tickets: 1000,
      lines: 5,
      concurrency: 8,
      rps: Math.round(1000000 / elapsed),
      p50ms: times[499],
      p95ms: times[949],
      p99ms: times[989],
    }),
  );
} finally {
  server.kill();
  await server.exited;
}
