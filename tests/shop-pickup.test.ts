import { expect, test } from 'bun:test';
import { branch, checkout, line } from '../src/app/model';
import { available } from '../src/app/phase3';
import { createOrder, move, PickupCounter, publicCatalog } from '../src/app/growth-model';
import { storefrontLinks, storefrontSlug } from '../scripts/store-domain';

test('El subdominio solo acepta una etiqueta HTTPS de tienda y protege los orígenes de servicio', () => {
  const host = 'https://laveracruzana.cobrario.com';
  expect(storefrontSlug(host)).toBe('laveracruzana');
  for (const origin of [
    'http://laveracruzana.cobrario.com',
    host + '.invalido.com',
    host + ':8101',
    'https://app.cobrario.com',
    'https://caja.cobrario.com',
    'https://admin.cobrario.com',
    'https://wallet.cobrario.com',
    'https://tienda.sub.cobrario.com',
    'https://xn--admin.cobrario.com',
    null,
  ])
    expect(storefrontSlug(origin)).toBeUndefined();
  const code = 'a'.repeat(32);
  const base = 'https://wallet.cobrario.com/';
  expect(storefrontLinks(base, code, 'laveracruzana', false).url).toBe(base + '#tienda/' + code);
  expect(storefrontLinks(base, code, 'laveracruzana', true).url).toBe(host + '/');
  expect(() => storefrontLinks(base, code, 'admin', true)).toThrow();
});

test('El escáner exige todos los productos, rechaza excesos y no vende unidades reservadas', () => {
  const b = branch('Ejemplo', 1),
    till = b.boxes[0],
    [a, c, other] = b.products;
  a.stock = 2;
  a.code = '0123456789012';
  const order = createOrder(b, 'Tienda en línea', [line(a, 2), line(c)]);
  move(b, till, order, 'En preparación');
  expect(available(b, a)).toBe(0);
  expect(publicCatalog(b).products.some((p) => p.id === a.id)).toBe(false);
  expect(() => checkout(b, till, [line(a)], 'Efectivo', a.price)).toThrow();
  move(b, till, order, 'Listo');
  const counter = new PickupCounter(order);
  expect(() => move(b, till, order, 'Entregado')).toThrow();
  expect(() => counter.scan(b, other.code)).toThrow();
  counter.scan(b, '123456789012');
  expect(() => move(b, till, order, 'Entregado', counter)).toThrow();
  counter.scan(b, a.code);
  expect(() => counter.scan(b, a.code)).toThrow();
  counter.scan(b, c.code);
  expect(counter.complete).toBe(true);
  expect(() => move(b, b.boxes[1], order, 'Entregado', counter)).toThrow();
  expect(a.pickupHeld).toBe(2);
  const sale = move(b, till, order, 'Entregado', counter);
  expect(sale?.total).toBe(order.total);
  expect(a.stock).toBe(0);
  expect(a.pickupHeld).toBe(0);
  expect(order.pickupScans).toEqual([
    { code: a.code, qty: 2 },
    { code: c.code, qty: 1 },
  ]);
});

test('Cancelar un pedido aceptado libera existencias sin registrar una venta', () => {
  const b = branch('Ejemplo', 1),
    till = b.boxes[0],
    p = b.products[0];
  const order = createOrder(b, 'Tienda en línea', [line(p, 2)]);
  move(b, till, order, 'En preparación');
  expect(available(b, p)).toBe(p.stock - 2);
  move(b, till, order, 'Cancelado');
  expect(available(b, p)).toBe(p.stock);
  expect(b.sales).toHaveLength(0);
});

test('El surtido público conserva la selección al dar de alta otros productos', () => {
  const b = branch('Ejemplo', 1);
  const [a, c] = b.products;
  b.storefront = { hidden: [], visible: [a.id], open: true, pickup: 'Mostrador' };
  const online = () => publicCatalog(b).products.map((item) => item.id);
  expect(online()).toEqual([a.id]);
  a.stock = 0;
  expect(online()).toEqual([]);
  a.stock = 3;
  expect(online()).toEqual([a.id]);
  b.storefront.visible = [c.id];
  expect(online()).toEqual([c.id]);
});
