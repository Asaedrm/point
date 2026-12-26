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
const { api, env } = await startApi({ database: join(dir, 'test.sqlite'), demo: true });
try {
  const bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN);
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
  await call('tills', { requestId: id(), action: 'open', amount: 0, box: 'Caja 01' });
  const lines = [{ id: product.id, qty: 1, price: 2400 }];
  const draft = { amount: 2400, attempt: id(), lines };
  await call('internal-approval', draft, 404);
  await call('terminal', { ...draft, amount: 2401 }, 409);
  let result = await call('terminal', draft);
  for (let i = 0; i < 20 && result.state === 'pending'; i++) {
    await Bun.sleep(1100);
    result = await call('terminal', { ...draft, order: result.order });
  }
  assert.equal(result.state, 'approved');
  const sale = {
    requestId: id(),
    lines,
    box: 'Caja 01',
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
  console.log(
    'OK · Terminal virtual Mercado Pago → Rust · $24.00 MXN de prueba · una venta y reintento sin duplicar.',
  );
} finally {
  api.kill();
  await api.exited;
  rmSync(dir, { recursive: true, force: true });
}
