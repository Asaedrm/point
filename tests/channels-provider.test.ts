import { test, expect } from 'bun:test';
import { mercadoRead } from '../scripts/mercado-libre';
const account = {
  tenant: 'uno',
  branch: 'norte',
  seller: '1234',
  mode: 'test',
  accessToken: 'example-only-not-a-token',
  readOnly: true,
} as const;
const input = {
  action: 'create',
  reference: '7777',
  item: 'MLM1000',
  sku: 'PAN-1',
  cost: 905,
  listing: 1,
  version: 1,
  requestId: 'demo-0001',
};
function fixture() {
  const records: Record<string, any> = {
    '/users/me': { id: 1234, site_id: 'MLM', tags: ['test_user'] },
    '/items/MLM1000': {
      id: 'MLM1000',
      seller_id: 1234,
      site_id: 'MLM',
      currency_id: 'MXN',
      status: 'active',
      variations: [],
      attributes: [{ id: 'SELLER_SKU', value_name: 'PAN-1' }],
      sold_quantity: 2,
      available_quantity: 3,
    },
    '/orders/7777': {
      id: 7777,
      status: 'paid',
      date_created: '2026-12-30T19:00:00-04:00',
      seller: { id: 1234 },
      buyer: { first_name: 'Privado' },
      shipping: { id: 8888 },
      currency_id: 'MXN',
      total_amount: 40.25,
      order_items: [
        { item: { id: 'MLM1000', seller_sku: 'PAN-1' }, unit_price: 40.25, quantity: 1, sale_fee: 5.55 },
      ],
    },
    '/shipments/8888/costs': { senders: [{ user_id: 1234, cost: 6.8 }], receiver: { cost: 30 } },
    '/shipments/8888': { id: 8888, status: 'delivered', receiver_address: { address_line: 'privado' } },
    '/post-purchase/v1/claims/9000': { id: 9000, resource: 'order', resource_id: '7777' },
    '/post-purchase/v2/claims/9000/returns': {
      claim_id: 9000,
      status: 'closed',
      status_money: 'refunded',
      orders: [{ order_id: 7777, item_id: 'MLM1000', return_quantity: 1 }],
    },
  };
  const calls: string[] = [];
  const get = async (url: string, init: RequestInit) => {
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    const u = new URL(url);
    expect(u.origin).toBe('https://api.mercadolibre.com');
    expect(init.body).toBeUndefined();
    calls.push(u.pathname);
    return Response.json(records[u.pathname]);
  };
  return { records, get, calls };
}
test('la lectura solo trae el SKU, el costo real para el vendedor y la orden validada', async () => {
  const { get } = fixture();
  const binding = await mercadoRead(account, { ...input, action: 'link', product: 3 }, get);
  expect(binding).toMatchObject({ product: 3, qty: 3, sold: 2 });
  const result = await mercadoRead(
    account,
    { ...input, price: 100, qty: 9, shipping: 0, seller: 'x', tenant: 'otro' },
    get,
  );
  expect(result).toMatchObject({
    tenant: 'uno',
    seller: '1234',
    mode: 'test',
    price: 4025,
    fee: 555,
    shipping: 680,
    qty: 1,
  });
  expect(JSON.stringify(result)).not.toContain('Privado');
  expect(JSON.stringify(result)).not.toContain(account.accessToken);
  const delivered = await mercadoRead(account, { ...input, action: 'deliver' }, get);
  expect(delivered).toMatchObject({ settled: true });
  expect(JSON.stringify(delivered)).not.toContain('privado');
});
test('el vendedor, el SKU, los cargos y la devolución deben corresponder a la misma cuenta', async () => {
  const { records, get, calls } = fixture();
  const back = { ...input, action: 'return', claim: '9000', received: true, settled: true, restock: 1 };
  expect(await mercadoRead(account, back, get)).toMatchObject({ claim: '9000', count: 1 });
  records['/post-purchase/v2/claims/9000/returns'].orders[0].order_id = 1;
  await expect(mercadoRead(account, back, get)).rejects.toThrow();
  records['/shipments/8888/costs'].senders[0].cost = undefined;
  await expect(mercadoRead(account, input, get)).rejects.toThrow();
  records['/shipments/8888/costs'].senders[0].cost = 1;
  records['/orders/7777'].order_items[0].quantity = 2;
  await expect(mercadoRead(account, input, get)).rejects.toThrow();
  records['/items/MLM1000'].attributes[0].value_name = 'Otro';
  await expect(mercadoRead(account, input, get)).rejects.toThrow();
  const before = calls.length;
  await expect(mercadoRead({ ...account, seller: '5555' }, input, get)).rejects.toThrow();
  await expect(mercadoRead({ ...account, mode: 'ml' }, input, get)).rejects.toThrow();
  await expect(mercadoRead(account, { ...input, item: '../orders/7777' }, get)).rejects.toThrow();
  expect(calls.length).toBe(before + 2);
});
