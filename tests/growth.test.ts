import { expect, test } from 'bun:test';
import { amount, branch, checkout, day, initial, line, money, refund } from '../src/app/model';
import { addLot, priced, savePromotion } from '../src/app/phase3';
import { ledger, order } from '../src/app/operations-model';
import {
  catalog,
  createOrder,
  forecast,
  importOrders,
  move,
  publicCatalog,
  replenish,
  reprice,
  reviewOrder,
} from '../src/app/growth-model';
import { ask } from '../src/app/growth-assistant';
import { makeOrder, sanitizeStore } from '../wallet/src/market';

test('El catálogo publica solo productos vigentes, respeta descuentos y excluye datos internos', () => {
  const b = branch('Tienda', 1);
  const [p, q, r] = b.products;
  b.storefront = { hidden: [q.id], open: true, pickup: 'En el mostrador' };
  addLot(b, r.id, 'Caducado', '2001-01-01', r.stock);
  savePromotion(b, {
    id: 0,
    productId: p.id,
    min: 2,
    percent: 15,
    start: '2020-01-01',
    end: '2099-12-31',
    name: 'Doble',
    active: true,
  });
  const published = sanitizeStore(publicCatalog(b));
  expect(published.products.some((item) => [q.id, r.id].includes(item.id))).toBe(false);
  expect(published.products[0]).not.toHaveProperty('cost');
  expect(published.products[0]).not.toHaveProperty('code');
  expect(published.products[0].offers).toEqual([{ min: 2, percent: 15 }]);
  expect(() => createOrder(b, 'Tienda en línea', [line(q)])).toThrow();
  expect(() => createOrder(b, 'Tienda en línea', [line(p, 2)])).toThrow();
  expect(createOrder(b, 'Tienda en línea', [priced(b, p, 2)]).total).toBe(3400);
  expect(catalog(b)).toContain(p);
  b.storefront.open = false;
  expect(publicCatalog(b).products).toHaveLength(0);
  expect(() => createOrder(b, 'Tienda en línea', [line(p)])).toThrow();
});

test('Pedidos no reservan existencias y exigen confirmar precios y disponibilidad al cobrar una vez', () => {
  const b = branch('Centro', 1),
    t = b.boxes[0],
    p = b.products[0];
  const original = p.stock;
  const o = createOrder(b, 'WhatsApp', [line(p, 3)]);
  expect(() => move(b, t, o, 'Entregado')).toThrow();
  move(b, t, o, 'En preparación');
  move(b, t, o, 'Listo');
  expect(b.sales).toHaveLength(0);
  expect(p.stock).toBe(original);
  p.price = 2200;
  expect(reviewOrder(b, o).changed).toBe(true);
  expect(() => move(b, t, o, 'Entregado')).toThrow();
  reprice(b, o);
  expect(o.total).toBe(6600);
  p.stock = 2;
  expect(() => move(b, t, o, 'Entregado')).toThrow();
  expect(o.status).toBe('Listo');
  p.stock = 3;
  expect(() => move(b, b.boxes[1], o, 'Entregado')).toThrow();
  const ticket = move(b, t, o, 'Entregado')!;
  expect(o.ticket).toBe(ticket.id);
  expect(t.cash).toBe(6600);
  expect(p.stock).toBe(0);
  expect(() => move(b, t, o, 'Entregado')).toThrow();
  expect(() => move(b, t, o, 'Cancelado')).toThrow();
  expect(b.sales).toHaveLength(1);
});

test('Importación idempotente por folio remoto, con existencias cambiantes y cancelación sin cargo', () => {
  const b = branch('Norte', 1),
    p = b.products[0];
  const remote = makeOrder(publicCatalog(b), {
    id: 'b'.repeat(32),
    channel: 'Tienda en línea',
    lines: [line(p)],
  });
  Object.assign(remote, { buyer: 'No guardar' });
  p.stock = 0;
  expect(importOrders(b, [remote, remote])).toBe(1);
  const o = b.customerOrders![0];
  expect(JSON.stringify(o)).not.toContain('No guardar');
  expect(reviewOrder(b, o).error).toContain('disponibles');
  move(b, b.boxes[0], o, 'Cancelado');
  expect(importOrders(b, [remote])).toBe(0);
  expect(o.status).toBe('Cancelado');
  expect(b.sales).toHaveLength(0);
  expect(() => importOrders(b, [{ ...remote, id: 'a'.repeat(32), lines: [line(p, 0)] }])).toThrow();
});

test('Proyección a 14 días usa unidades netas, lotes vigentes y pedidos pendientes sin duplicar compras', () => {
  const b = branch('Centro', 1),
    t = b.boxes[0],
    p = b.products[0],
    data = ledger(b, Date.now());
  const sale = checkout(b, t, [line(p, 28)], 'Efectivo', 28 * p.price);
  refund(b, sale, t, new Map([[p.id, 2]]));
  const past = checkout(b, t, [line(p, 2)], 'Efectivo', 2 * p.price);
  past.at = day(-14);
  p.stock = 11;
  addLot(b, p.id, 'Viejo', '2001-01-01', 1);
  order(b, data, data.suppliers[0].name, [{ id: p.id, name: p.name, qty: 2, cost: p.cost }]);
  const suggestion = (n: number) => forecast(b, b.sales, data, n).find((r) => r.p.id === p.id)!;
  expect(suggestion(7)).toMatchObject({ sold: 26, demand: 13, stock: 10, pending: 2, suggested: 1 });
  expect(suggestion(14).suggested).toBe(14);
  expect(suggestion(30).suggested).toBe(44);
  const o = replenish(b, data, data.suppliers[0].name, [suggestion(14)]);
  expect(o.lines[0].qty).toBe(14);
  expect(b.operations?.orders[0].status).toBe('Pendiente');
  expect(suggestion(14).suggested).toBe(0);
  expect(p.stock).toBe(11);
});

test('Asistente responde con ventas locales netas y no inventa resultados fuera de su alcance', () => {
  const state = initial(),
    b = state.branches[0],
    p = b.products[0];
  const sale = checkout(b, b.boxes[0], [line(p, 4)], 'Efectivo', 4 * p.price);
  refund(b, sale, b.boxes[0], new Map([[p.id, 1]]));
  const snapshot = JSON.stringify(state);
  const question = (q: string) => ask(state, b.sales, q);
  const answer = question('¿Qué vendí hoy?');
  expect(answer.text).toContain(money(amount([line(p, 3)])));
  expect(answer.details).toContain(p.name + ' · 3 uds.');
  expect(question('¿Cuánto gané hoy?').text).toContain(money(3 * (p.price - p.cost) - 63000));
  expect(question('¿Qué productos reponer?').link).toBe('reabastecimiento');
  expect(question('¿Qué productos no se venden desde hace 30 días?').link).toBe('inventario');
  expect(question('¿Qué hay para cenar?').link).toBeUndefined();
  expect(JSON.stringify(state)).toBe(snapshot);
});
