// Run after cargo build --manifest-path backend/Cargo.toml --locked --release.
// Only disposable local databases are allowed. No test data is sent to staging.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { startApi } from '../scripts/point-api';
import { branch, installationId } from '../src/app/model';

const receipts = 5000;
const concurrency = 8;
const repetitions = 30;
const tenant = 'capacity-test';
const directory = mkdtempSync(join(tmpdir(), 'cobrario-capacity-'));
const catalog = branch('Centro', 1).products;

function timings(ms: number[]) {
  ms.sort((a, b) => a - b);
  const percentile = (p: number) => Number(ms[Math.ceil(p * ms.length) - 1].toFixed(3));
  return { p50ms: percentile(0.5), p95ms: percentile(0.95) };
}

function bytes(file: string, db: Database) {
  const checkpoint = db.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number };
  assert.equal(checkpoint.busy, 0);
  return statSync(file).size;
}

// Distribute the burst over 30 synthetic trading days after shutdown, so SQL
// is tested against many real product/time buckets, not one lucky hot slot.
// The UPDATE also exercises the trigger. Never serve this test file again.
function spreadAndCompare(file: string, branchId: string, baseline: number, products: number) {
  const db = new Database(file);
  try {
    const offset = -24; // 15-minute intervals for UTC-6
    const end = Math.floor(Date.now() / 86400000) * 96 - offset;
    const start = end - 30 * 96;
    const update = db.prepare(
      "UPDATE pos_sales SET at=?1, body=json_set(body,'$.at',?1) WHERE id=?2 RETURNING id",
    );
    db.transaction(() => {
      for (let id = 1; id <= receipts; id++) {
        const t = Math.floor(((id - 1) * 30 * 48) / receipts);
        const slot = start + Math.floor(t / 48) * 96 + 8 * 4 + (t % 48);
        assert.deepEqual(update.get(slot * 900000, id), { id });
      }
    })();
    const projectedSize = bytes(file, db);
    const basic = db.prepare(`SELECT l.value->>'id' AS product,
        sum((l.value->>'qty')-coalesce(l.value->>'refundedQty',0)) AS units,
        ((s.at/900000+?5)/96+3)%7 AS weekday, ((s.at/900000+?5)/4)%24 AS hour
        FROM pos_sales s, json_each(s.body,'$.lines') l
        WHERE s.tenant=?1 AND s.branch=?2 AND s.at>=?3*900000 AND s.at<?4*900000
        GROUP BY product,weekday,hour ORDER BY 1,3,4`);
    const aggregate = db.prepare(`SELECT product,sum(units) AS units,
        ((slot+?5)/96+3)%7 AS weekday, ((slot+?5)/4)%24 AS hour
        FROM inventory_slots WHERE tenant=?1 AND branch=?2 AND slot>=?3 AND slot<?4
        GROUP BY product,weekday,hour ORDER BY 1,3,4`);
    const query = (stmt: typeof basic) =>
      stmt.all(tenant, branchId, start, end, offset) as { units: number }[];
    const report = query(aggregate);
    assert.deepEqual(query(basic), report);
    assert.equal(
      report.reduce((sum, row) => sum + row.units, 0),
      products * receipts,
    );
    const raw: number[] = [],
      projected: number[] = [];
    const sample = (stmt: typeof basic, times: number[]) => {
      const before = performance.now();
      query(stmt);
      times.push(performance.now() - before);
    };
    for (let i = 0; i < repetitions; i++) {
      if (i % 2 === 0) sample(basic, raw);
      sample(aggregate, projected);
      if (i % 2) sample(basic, raw);
    }
    const jsonEach = timings(raw);
    const slots = timings(projected);
    return {
      synthetic30DaysBytesPerSale: Math.round((projectedSize - baseline) / receipts),
      groups: report.length,
      jsonEach,
      slots,
      speedupMedian: Number((jsonEach.p50ms / slots.p50ms).toFixed(2)),
    };
  } finally {
    db.close();
  }
}

async function benchmark(products: number) {
  const file = join(directory, 'load-' + products + '.sqlite');
  const service = await startApi({ database: file, demo: true });
  let session = '';
  const pos = async (action: string, body?: object) => {
    const response = await fetch(
      'http://127.0.0.1:' + service.env.POINT_API_PORT + '/v1/pos/' + action,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + service.env.POINT_API_TOKEN,
          ...(session ? { 'X-Point-Session': session } : {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.equal(response.status, 200, action + ' HTTP ' + response.status);
    return response.json();
  };
  let baseline = 0,
    branchId = '';
  try {
    const auth = await pos('register', {
      tenant,
      login: 'owner',
      password: installationId(),
      name: 'Ana',
      branchName: 'Centro',
    });
    session = auth.session;
    branchId = auth.scope.branch;
    const items: { id: number; price: number; qty: number }[] = [];
    for (const product of catalog) {
      const p = await pos('products', {
        ...product,
        id: undefined,
        stock: receipts,
        requestId: installationId(),
      });
      items.push({ id: p.id, price: p.price, qty: 1 });
    }
    const { shiftId } = await pos('tills', {
      requestId: installationId(),
      action: 'open',
      box: 'Caja',
      amount: 0,
    });
    const db = new Database(file);
    try {
      baseline = bytes(file, db);
      const sale = (n: number) => {
        const lines = Array.from({ length: products }, (_, i) => items[(n + i) % items.length]);
        const total = lines.reduce((t, line) => t + line.price, 0);
        return {
          requestId: installationId(),
          box: 'Caja',
          shiftId,
          lines,
          received: total,
          payments: { Efectivo: total },
        };
      };
      const first = sale(0);
      let result;
      const latencies: number[] = [];
      const begin = performance.now();
      await Promise.all(
        Array.from({ length: concurrency }, async (_, worker) => {
          for (let i = worker; i < receipts; i += concurrency) {
            const input = i === 0 ? first : sale(i);
            const start = performance.now();
            const ticket = await pos('sales', input);
            latencies.push(performance.now() - start);
            assert.equal(ticket.total, input.received);
            if (i === 0) result = ticket;
          }
        }),
      );
      const elapsed = (performance.now() - begin) / 1000;
      assert.deepEqual(await pos('sales', first), result);
      assert.equal((await pos('summary', {})).count, receipts);
      const measurements = db
        .query(
          `SELECT
        (SELECT count(*) FROM pos_requests WHERE action='/sales') AS replayRows,
        (SELECT sum(units) FROM inventory_slots) AS units,
        (SELECT count(*) FROM pos_sales) AS sales,
        sqlite_version() AS sqlite`,
        )
        .get() as { replayRows: number; units: number; sales: number; sqlite: string };
      assert.equal(measurements.replayRows, receipts);
      assert.equal(measurements.sales, receipts);
      assert.equal(measurements.units, receipts * products);
      const after = bytes(file, db);
      console.log({
        products,
        ...measurements,
        baseline,
        after,
        bytesPerSale: Math.round((after - baseline) / receipts),
        salesPerSecond: Math.round(receipts / elapsed),
        ...timings(latencies),
      });
    } finally {
      db.close();
    }
  } finally {
    service.api.kill();
    await service.api.exited;
  }
  console.log({ ...spreadAndCompare(file, branchId, baseline, products), products });
}

try {
  console.log({
    platform: process.platform,
    arch: process.arch,
    bun: Bun.version,
    catalog: catalog.length,
    receipts,
    concurrency,
    repetitions,
  });
  for (const products of [1, 5]) await benchmark(products);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
