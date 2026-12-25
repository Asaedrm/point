import { expect, test } from 'bun:test';
import {
  readRegister,
  phoneKey,
  exchange,
  remaining,
  branch,
  checkout,
  refund,
  overview,
  sampleSales,
  change,
  line,
  initial,
  day,
} from '../src/app/model';
test('El ticket modifica efectivo, stock, historial y resumen una sola vez', () => {
  const shop = branch('Prueba', 1),
    p = shop.products[0],
    box = shop.boxes[0],
    original = p.stock;
  const cart = [line(p, 2)];
  const sale = checkout(shop, box, cart, 'Efectivo', 5000);
  cart.length = 0;
  expect(sale.total).toBe(4000);
  expect(p.stock).toBe(original - 2);
  expect(box.cash).toBe(4000);
  const view = () => overview(shop.sales, shop.products, 7);
  expect(view().stats.map((s) => s.value)).toEqual([4000, 4000, 4000, 4000]);
  expect(view().leaders[0].qty).toBe(2);
  refund(shop, sale, box);
  expect(p.stock).toBe(original);
  expect(box.cash).toBe(0);
  expect(view().count).toBe(0);
  expect(() => refund(shop, sale, box)).toThrow();
  expect(shop.changes.length).toBe(2);
});
test('Un cobro rechazado no deja cambios parciales', () => {
  const b = branch('Prueba', 1),
    [p, q] = b.products,
    [box, closed] = b.boxes,
    stock = p.stock;
  expect(() => checkout(b, box, [line(p), line(q, q.stock + 1)], 'Tarjeta', 999999)).toThrow();
  expect(() => checkout(b, closed, [line(p)], 'Efectivo', 2000)).toThrow();
  expect(() => checkout(b, box, [line(p)], 'Efectivo', 1999)).toThrow();
  expect(() => change(b, p, -1000, 'Salida')).toThrow();
  expect(p.stock).toBe(stock);
  expect(b.sales.length).toBe(0);
  expect(b.changes.length).toBe(0);
});
test('Productos por sucursal independientes y devoluciones de la demo persistentes', () => {
  const {
    branches: [a, b],
    anchor,
  } = initial();
  const s = sampleSales(a, anchor)[0],
    stock = b.products[0].stock;
  refund(a, s, a.boxes[0]);
  expect(sampleSales(a, anchor)[0].returned).toBeTruthy();
  expect(b.products[0].stock).toBe(stock);
  expect(new Set(a.products.map((p) => p.code)).size).toBe(a.products.length);
});
test('Semana desde el lunes y corte de mes independientes del día', () => {
  const date = new Date(2026, 8, 1, 12),
    b = branch('Test', 1);
  const sales = [0, -1, -2].map((i) => ({
    ...checkout(b, b.boxes[0], [line(b.products[0])], 'Tarjeta', 2000),
    at: day(i, date),
  }));
  expect(overview(sales, b.products, 7, date).stats.map((s) => s.value)).toEqual([
    2000, 4000, 2000, 2000,
  ]);
  expect(b.boxes[0].cash).toBe(0);
});

test('La devolución parcial conserva el precio vendido y aplica solo el remanente', () => {
  const b = branch('Centro', 1),
    [cola, leche] = b.products,
    box = b.boxes[0];
  const sale = checkout(b, box, [line(cola, 2), line(leche)], 'Efectivo', 7000);
  expect(sale.ref).toMatch(/^PT1[A-F0-9]{32}$/);
  const request = (pairs: [number, number][]) => refund(b, sale, box, new Map(pairs));
  cola.price = 3900;
  expect(() =>
    request([
      [1, 1],
      [2, 2],
    ]),
  ).toThrow();
  expect(() => request([[1, -1]])).toThrow();
  expect(() => request([[1, 0.5]])).toThrow();
  expect(() => request([[4, 1]])).toThrow();
  expect(cola.stock).toBe(60);
  expect(request([[1, 1]]).total).toBe(2000);
  expect(box.cash).toBe(4850);
  expect(overview(b.sales, b.products, 7).total).toBe(4850);
  expect(overview(b.sales, b.products, 7).leaders.find((l) => l.p.id === 1)?.qty).toBe(1);
  expect(() => request([[1, 2]])).toThrow();
  const copy = JSON.parse(JSON.stringify(b));
  expect(refund(copy, copy.sales[0], copy.boxes[0]).total).toBe(4850);
  expect(copy.products[0].stock).toBe(62);
  expect(copy.boxes[0].cash).toBe(0);
  expect(() => refund(copy, copy.sales[0], copy.boxes[0])).toThrow();
});

test('Las devoluciones de tarjeta no afectan el efectivo y se rechazan en otra sucursal', () => {
  const b = branch('Centro', 1),
    other = branch('Norte', 2);
  const sale = checkout(b, b.boxes[0], [line(b.products[0], 2)], 'Tarjeta', 4000);
  expect(() => refund(other, sale, other.boxes[0])).toThrow();
  expect(() => refund(b, sale, b.boxes[1])).toThrow();
  refund(b, sale, b.boxes[0], new Map([[1, 1]]));
  expect(b.boxes[0].cash).toBe(0);
  expect(sale.refunds?.[0].total).toBe(2000);
});

test('Cambios completos y parciales liquidan solo la diferencia y conservan el QR', () => {
  for (const [index, delta] of [
    [1, 850],
    [2, -200],
    [0, 0],
  ]) {
    const b = branch('Centro', 1),
      box = b.boxes[0],
      first = b.products[0],
      next = b.products[index];
    const s = checkout(b, box, [line(first, 2)], 'Efectivo', 4000);
    const ref = s.ref;
    const cash = box.cash,
      prior = next.stock;
    const picked = new Map([[first.id, 1]]);
    const e = exchange(b, s, box, picked, [line(next)]);
    expect(e.difference).toBe(delta);
    expect(box.cash).toBe(cash + delta);
    expect(remaining(s, s.lines[0])).toBe(1);
    expect(next.stock).toBe(prior - 1 + (index === 0 ? 1 : 0));
    expect(s.ref).toBe(ref);
    expect(b.sales[0].ref).not.toBe(ref);
    expect(b.sales[0].exchangeOf).toBe(s.id);
    expect(overview(b.sales, b.products, 7).total).toBe(cash + delta);
    refund(b, s, box);
    expect(() => exchange(b, s, box, picked, [line(next)])).toThrow();
    expect(box.cash).toBe(next.price);
  }
});
test('Un reemplazo agotado, repetido o con precio desactualizado no toca el inventario', () => {
  const b = branch('Centro', 1),
    box = b.boxes[0],
    p = b.products[1],
    s = checkout(b, box, [line(b.products[0])], 'Tarjeta', 2000);
  const before = JSON.stringify(b);
  const picked = new Map([[1, 1]]);
  for (const lines of [[], [line(p, 5)], [line(p), line(p)], [{ ...line(p), price: 1 }], [line(p, 0)]]) {
    expect(() => exchange(b, s, box, picked, lines)).toThrow();
    expect(JSON.stringify(b)).toBe(before);
  }
  expect(exchange(b, s, box, picked, [line(p)]).difference).toBe(850);
  expect(box.cash).toBe(0);
});
test('La actualización retira perfiles de todas las tiendas y conserva cobros y devoluciones', () => {
  const state = initial();
  expect(state).not.toHaveProperty('clients');
  for (const b of state.branches) {
    const sale = checkout(b, b.boxes[0], [line(b.products[0], 2)], 'Tarjeta', 4000);
    refund(b, sale, b.boxes[0], new Map([[1, 1]]));
    Object.assign(sale, {
      customerId: 'legacy-id',
      client: 'Ana Privada',
      printedName: 'Ana Privada',
      wallet: { token: 'delivery', label: 'Wallet · ABCD' },
    });
  }
  const upgraded = readRegister(
    JSON.stringify({ ...state, clients: [{ phone: '525599990000', name: 'Ana Privada' }] }),
  );
  expect(JSON.stringify(upgraded)).not.toMatch(/Ana Privada|525599990000|legacy-id|ABCD|clients/);
  for (const b of upgraded.branches) {
    expect(b.sales[0].wallet).toEqual({ token: 'delivery' });
    expect(b.sales[0].refunds?.[0].total).toBe(2000);
    expect(b.sales[0].ref).toBe(
      state.branches[0].name === b.name
        ? state.branches[0].sales[0].ref
        : state.branches[1].sales[0].ref,
    );
  }
  expect(phoneKey('+52 55 1234-5678')).toBe(phoneKey('5512345678'));
});
