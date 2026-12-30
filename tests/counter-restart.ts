// A crash here stops only the loopback API child created by this test.
// Exercise real SQLite recovery without mutating an installed business.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const base = mkdtempSync(join(tmpdir(), 'cobrario-turno-'));
const db = join(base, 'caja.sqlite');
const service = randomBytes(32).toString('hex');
let child: ReturnType<typeof Bun.spawn> | undefined;
let session = '';
let url = '';

async function stop() {
  if (!child) return;
  if (child.exitCode === null) child.kill('SIGKILL');
  await child.exited;
  child = undefined;
}
async function boot() {
  await stop();
  const api = Bun.spawn([resolve(import.meta.dir, '../backend/target/debug/point-api')], {
    env: {
      POINT_API_DB: db,
      POINT_API_PORT: '0',
      POINT_PARENT_PIPE: '1',
      POINT_API_TOKEN: service,
      TZ: 'America/Mexico_City',
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  child = api;
  const first = await api.stdout.getReader().read();
  const port = Number(new TextDecoder().decode(first.value).match(/127\.0\.0\.1:(\d+)/)?.[1]);
  assert(port, 'La instancia aislada no pudo abrir el puerto local.');
  url = 'http://127.0.0.1:' + port + '/v1/pos/';
}
async function post(route: string, body: object, expected = 200, ignoreBody = false) {
  const res = await fetch(url + route, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + service,
      ...(session ? { 'X-Point-Session': session } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, expected, route + ' HTTP ' + res.status);
  if (ignoreBody) {
    await res.body?.cancel();
    return;
  }
  return res.json();
}
try {
  await boot();
  session = (
    await post('register', {
      tenant: 'pruebaturno',
      login: 'owner',
      name: 'Alicia',
      password: randomUUID(),
      branchName: 'Centro',
    })
  ).session;
  const till = { box: 'Principal', shiftId: randomUUID() };
  await post('tills', { ...till, action: 'open', amount: 10000, requestId: randomUUID() });
  const product = await post('products', {
    name: 'Pan',
    code: '001231',
    category: 'Abarrotes',
    stock: 10,
    price: 1500,
    requestId: randomUUID(),
  });
  const ticket = {
    ...till,
    requestId: randomUUID(),
    lines: [{ id: product.id, price: 1500, qty: 3 }],
    payments: { Efectivo: 4500 },
    received: 5000,
  };
  await post('sales', ticket, 200, true);
  await boot();
  const sale = await post('sales', ticket);
  assert.equal((await post('history', {})).sales.length, 1);
  assert.equal((await post('summary', {})).units, 7);
  const pulse = { ...till, ticket: sale.id };
  await post('drawer', pulse, 200, true);
  const expense = {
    ...till,
    action: 'expense',
    amount: 8000,
    category: 'Insumos',
    concept: 'Proveedor',
    requestId: randomUUID(),
  };
  await post('cash', expense, 200, true);
  await boot();
  await post('drawer', pulse, 409);
  const recovered = await post('cash-list', { attempt: expense.requestId });
  assert.equal(recovered.found, true);
  assert.deepEqual(recovered.result, await post('cash', expense));
  assert.equal((await post('registers', {})).boxes[0].cash, -3500);
  const first = { ...till, action: 'count', pieces: { 5000: 1 }, requestId: randomUUID() };
  await post('cash', first, 200, true);
  await boot();
  const pending = await post('cash-list', { box: till.box });
  assert(pending.firstId);
  const prior = (await post('cash-list', { attempt: first.requestId })).result;
  assert.deepEqual(prior, { id: pending.firstId, recount: true });
  const second = {
    ...till,
    action: 'count',
    pieces: { 5000: 1, 1000: 1, 500: 1 },
    firstId: pending.firstId,
    requestId: randomUUID(),
  };
  await post('cash', second, 200, true);
  await boot();
  const result = (await post('cash-list', { attempt: second.requestId })).result;
  assert.equal(result.count, 6500);
  assert.equal(result.difference, 0);
  assert.deepEqual(await post('cash', second), result);
  const report = await post('cash-list', {});
  assert.equal(report.cuts.length, 1);
  assert.equal(report.movements.length, 1);
  assert.equal(report.summary.sold, 4500);
  assert.equal(report.summary.collected, 4500);
  assert.equal(report.summary.expenses, 8000);
  console.log('OK · 4 reinicios abruptos, una venta, un pulso reservado, un gasto y un cierre de $65.');

  // Reopen the same box with a new shift. Replay old requests and interleave
  // simultaneous sales and withdrawals against two real openings.
  const desks = [
    { box: till.box, shiftId: randomUUID() },
    { box: 'Mostrador', shiftId: randomUUID() },
  ];
  const attempts = [];
  for (const [index, desk] of desks.entries()) {
    await post('tills', { ...desk, action: 'open', amount: 0, requestId: randomUUID() });
    const qty = index + 1;
    const payment = {
      ...desk,
      requestId: randomUUID(),
      lines: [{ id: product.id, price: 1500, qty }],
      payments: { Efectivo: 1500 * qty },
      received: 1500 * qty,
    };
    const withdrawal = {
      ...desk,
      requestId: randomUUID(),
      action: 'out',
      amount: 500 * qty,
      concept: 'Retiro del dueño',
    };
    await post('sales', payment, 200, true);
    await post('cash', withdrawal, 200, true);
    attempts.push({ payment, withdrawal });
  }
  await boot();
  const receipts = new Set();
  const withdrawals = new Set();
  for (let index = 0; index < 25; index++) {
    await Promise.all(
      attempts.flatMap(({ payment, withdrawal }) => [
        post('sales', payment).then((r) => receipts.add(r.id)),
        post('cash', withdrawal).then((r) => withdrawals.add(r.id)),
      ]),
    );
  }
  assert.equal(receipts.size, 2);
  assert.equal(withdrawals.size, 2);
  assert.deepEqual(await post('cash', second), result);
  await post('cash', { ...expense, requestId: randomUUID() }, 409);
  const registers = await post('registers', {});
  for (const [index, desk] of desks.entries()) {
    const active = registers.boxes.find((b: { name: string }) => b.name === desk.box);
    assert.equal(active.shiftId, desk.shiftId);
    assert.equal(active.cash, 1000 * (index + 1));
  }
  const finalReport = await post('cash-list', {});
  assert.equal(finalReport.cuts.length, 1);
  assert.equal(finalReport.movements.length, 3);
  assert.equal(finalReport.summary.expenses, 8000);
  assert.equal(finalReport.summary.outgoing, 1500);
  assert.equal(finalReport.summary.sold, 9000);
  assert.equal(finalReport.summary.collected, 9000);
  assert.equal((await post('history', {})).sales.length, 3);
  assert.equal((await post('summary', {})).units, 4);
  console.log(
    'OK · Un reinicio adicional y 100 reintentos en dos cajas sin duplicar ventas ni retiros.',
  );
  if (process.argv.includes('--retail')) {
    const { retailRestart } = await import('./retail-restart');
    await retailRestart(post, boot);
  }
} finally {
  await stop();
  rmSync(base, { recursive: true, force: true });
}
