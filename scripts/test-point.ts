// Explicit integration test. Never run this against a real seller or a live terminal.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { startApi } from './point-api';
import { rustBridge } from './rust-bridge';

const id = () => crypto.randomUUID().replaceAll('-', '');
const tenant = 'sandbox-' + id();
process.env.POINT_MP_TENANT = tenant;
const dir = mkdtempSync(join(tmpdir(), 'point-mp-'));
const start = () => startApi({ database: join(dir, 'test.sqlite'), demo: true });
let { api, env } = await start();
try {
  let bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
  let session = '';
  async function call(path: string, body?: object, expected = 200) {
    const response = await bridge(
      new Request('http://localhost:4303/api/pos/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Point-Client': 'flutter',
          'X-Point-Session': session,
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    assert.equal(response.status, expected, path + ' devolvió ' + response.status);
    return response.ok ? response.json() : null;
  }
  session = (
    await call('register', {
      tenant,
      login: 'test',
      password: id(),
      name: 'Point',
      branchName: 'Centro',
    })
  ).session;
  assert.equal((await call('me')).card, 'sandbox');
  const product = await call('products', {
    requestId: id(),
    name: 'Producto',
    price: 2400,
    cost: 1000,
    category: 'Prueba',
    stock: 3,
    code: '10000',
  });
  const { shiftId } = await call('tills', {
    requestId: id(),
    action: 'open',
    amount: 0,
    box: 'Caja 01',
  });
  const lines = [{ id: product.id, qty: 1, price: 2400 }];
  const draft = { amount: 2400, attempt: id(), lines };
  await call('internal-approval', draft, 404);
  await call('terminal', { ...draft, amount: 2401 }, 409);
  let result = await call('terminal', draft);
  const previous = result.order;
  assert.equal((await call('terminal/pending')).order, previous);
  await call(
    'terminal',
    { ...draft, lines: [{ ...lines[0], qty: 2 }], amount: 4800, attempt: id() },
    409,
  );
  api.kill();
  await api.exited;
  ({ api, env } = await start());
  bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
  const pending = await call('terminal/pending');
  assert.equal(pending.order, previous);
  assert.equal(pending.attempt, draft.attempt);
  draft.attempt = id();
  result = await call('terminal', draft);
  assert.equal(result.order, previous);
  for (let i = 0; i < 42 && result.state === 'pending'; i++) {
    await Bun.sleep(1600);
    result = await call('terminal', { ...draft, order: result.order });
  }
  assert.equal(result.state, 'approved');
  const sale = {
    requestId: id(),
    lines,
    box: 'Caja 01',
    shiftId,
    payments: { Tarjeta: 2400 },
    received: 2400,
    paymentRef: 'MP-' + result.order,
  };
  const receipt = await call('sales', sale);
  assert.equal(receipt.total, 2400);
  assert.equal(receipt.paymentRef, sale.paymentRef);
  assert.equal((await call('sales', sale)).id, receipt.id);
  await call('sales', { ...sale, requestId: id() }, 409);
  assert.equal((await call('summary', {})).count, 1);
  assert.equal(await call('terminal/pending'), null);
  await call('terminal', { ...draft, attempt: pending.attempt }, 409);
  console.log(
    'OK · Terminal virtual Mercado Pago → Rust · $24.00 MXN de prueba · una venta y reintento sin duplicar.',
  );
} finally {
  api.kill();
  await api.exited;
  rmSync(dir, { recursive: true, force: true });
}
