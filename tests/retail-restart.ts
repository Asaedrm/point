// Reuse the isolated loopback cashier and interrupt only its temporary server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
type Post = (route: string, body: object, status?: number, ignore?: boolean) => Promise<any>;

export async function retailRestart(post: Post, boot: () => Promise<void>) {
  const till = { box: 'Envases', shiftId: randomUUID() };
  const command = (route: string, fields: object) => post(route, { ...fields, requestId: randomUUID() });
  const cash = async () =>
    (await post('registers', {})).boxes.find((row: { name: string }) => row.name === till.box).cash;
  const before = (await post('cash-list', {})).summary;
  await command('tills', { ...till, action: 'open', amount: 5000 });
  const product = await command('products', {
    name: 'Refresco',
    code: 'REF-01',
    price: 1200,
    cost: 600,
    stock: 24,
    min: 24,
    category: 'Bebidas',
  });
  const { id, version } = product;
  const pack = { name: 'Seis', code: 'REF-06', size: 6, price: 5900 };
  await command('retail', {
    action: 'configure',
    id,
    version,
    retail: { packs: [pack], minMargin: 20, deposit: 200 },
  });
  const sale = {
    ...till,
    lines: [{ id, qty: 8, price: 1200, retail: true, pack: { ...pack, count: 1 } }],
    containers: [{ id, deposit: 200, paid: 2, returned: 5 }],
    payments: { Efectivo: 8300 },
    received: 8300,
    requestId: randomUUID(),
  };
  const stock = async () => (await post('catalog', { id })).products[0].stock;
  await post('sales', sale, 200, true);
  await boot();
  const sent = (await post('retail-list', { attempt: sale.requestId })).result;
  assert.deepEqual(await post('sales', sale), sent);
  assert.equal(await stock(), 16);
  assert.equal(sent.depositTotal, 400);
  assert.equal(await cash(), 8700);
  const supplier = await command('suppliers', { name: 'Distribuidor de bebidas', phone: '5512345678' });
  const order = await command('supply', {
    action: 'create',
    supplierId: supplier.id,
    lines: [{ id, qty: 10, cost: 600 }],
  });
  const today = (await post('supply-list', {})).today;
  const receive = {
    ...till,
    id: order.id,
    version: 1,
    requestId: randomUUID(),
    action: 'receive',
    invoice: 'REF-F001',
    lines: [{ id, qty: 8, cost: 650 }],
    method: 'Caja',
    paid: 2000,
    due: today,
  };
  await post('supply', receive, 200, true);
  await boot();
  const incoming = (await post('supply-list', { attempt: receive.requestId })).result;
  assert.deepEqual(await post('supply', receive), incoming);
  assert.equal(incoming.order.lines[0].pending, 2);
  assert.equal(incoming.order.balance, 3200);
  assert.equal(await stock(), 24);
  assert.equal(await cash(), 6700);
  const returns = {
    ...till,
    requestId: randomUUID(),
    ref: sent.ref,
    id,
    action: 'return',
    version: 1,
    paid: 2,
    pending: 1,
  };
  const pay = {
    ...till,
    requestId: randomUUID(),
    action: 'pay',
    id: order.id,
    version: 2,
    amount: 3200,
    method: 'Caja',
  };
  await post('retail', returns, 200, true);
  await post('supply', pay, 200, true);
  await boot();
  for (const [route, request] of [
    ['retail', returns],
    ['supply', pay],
  ] as const) {
    const restored = (await post(route + '-list', { attempt: request.requestId })).result;
    assert.deepEqual(await post(route, request), restored);
    await post(route, { ...request, requestId: randomUUID() }, 409);
  }
  assert.equal((await post('supply-list', { id: order.id })).order.balance, 0);
  assert.equal((await post('retail-list', { ref: sent.ref })).liability, 0);
  assert.equal(await cash(), 3100);
  const now = (await post('cash-list', {})).summary;
  assert.equal(now.sold - before.sold, 8300);
  assert.equal(now.incoming - before.incoming, 400);
  assert.equal(now.outgoing - before.outgoing, 5600);
  assert.equal(now.expenses, before.expenses);
  assert.equal(now.charged, before.charged);
  assert.equal(await stock(), 24);
  console.log(
    'OK · Tres reinicios y respuestas perdidas. 24 piezas, $83 de venta, $52 al proveedor, $0 en depósitos y dos piezas por recibir.',
  );
}
