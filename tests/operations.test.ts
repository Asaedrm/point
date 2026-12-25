import { expect, test } from 'bun:test';
import { branch, checkout, day, exchange, line, refund, sampleSales } from '../src/app/model';
import {
  addSupplier,
  closeOrder,
  expense,
  financials,
  ledger,
  localDate,
  order,
  providerReport,
  reconcile,
  recordReview,
} from '../src/app/operations-model';

test('Un pedido actualiza todas sus líneas una vez y retiene el costo de las ventas anteriores', () => {
  const b = branch('Centro', 1),
    data = ledger(b, Date.now());
  addSupplier(data, 'Mi proveedor', '55 1234 5678');
  expect(() => addSupplier(data, ' MI    provéedor ', '')).toThrow();
  const [a, c] = b.products;
  const s = checkout(b, b.boxes[0], [line(a, 2)], 'Tarjeta', 4000);
  delete s.lines[0].cost; // Historical sale from a register without cost snapshots.
  const purchase = order(b, data, 'Mi proveedor', [
    { id: a.id, name: a.name, qty: 4, cost: 1425 },
    { id: c.id, name: c.name, qty: 10, cost: 2010 },
  ]);
  expect([a.stock, c.stock]).toEqual([60, 4]);
  expect(purchase.total).toBe(25800);
  c.archived = true;
  expect(() => closeOrder(b, data, purchase, true)).toThrow();
  expect([a.stock, c.stock, a.cost, c.cost]).toEqual([60, 4, 1400, 1995]);
  c.archived = false;
  closeOrder(b, data, purchase, true);
  expect(() => closeOrder(b, data, purchase, true)).toThrow();
  expect([a.stock, c.stock, a.cost, c.cost]).toEqual([64, 14, 1425, 2010]);
  expect(b.changes.slice(0, 2).map((e) => e.qty)).toEqual([10, 4]);
  expect(s.lines[0].cost).toBe(1400);
  expect(financials(b, b.sales, data, false).cost).toBe(2800);
  closeOrder(b, data, data.orders[1], false);
  expect(() => closeOrder(b, data, data.orders[1], true)).toThrow();
  expect(c.stock).toBe(14);
});

test('El estado de cuenta simulado resta un solo abono y respeta la confirmación por caja', () => {
  const b = branch('Centro', 1);
  const now = Date.now();
  const data = ledger(b, now);
  const history = sampleSales(b, now);
  const date = localDate();
  const statement = (box: string) => {
    const { expected } = reconcile(history, date, box);
    return { expected, ...providerReport(history, data, date, box, expected) };
  };
  const all = statement('');
  const { box, amount } = all.report.ticket!;
  expect(all.receipts).not.toHaveProperty('Efectivo');
  expect(all.receipts.Tarjeta).toBe(all.expected.Tarjeta - amount);
  expect(statement('Caja 01').receipts.Tarjeta + statement('Caja 02').receipts.Tarjeta).toBe(
    all.receipts.Tarjeta,
  );
  const till = statement(box);
  recordReview(data, date, box, till.expected, till.expected, { ...till.report, settled: true });
  expect(statement('').receipts.Tarjeta).toBe(all.expected.Tarjeta);
  expect(statement('').report.settled).toBe(true);
});

test('Los períodos netean devoluciones y descuentan gastos de la sucursal sin afectar la caja', () => {
  const b = branch('Norte', 1),
    data = ledger(b, day(-60));
  const sale = checkout(b, b.boxes[0], [line(b.products[0], 2)], 'Efectivo', 4000);
  refund(b, sale, b.boxes[0], new Map([[1, 1]]));
  expense(data, 'Servicios', 'Agua', 1200);
  expect(() => expense(data, 'Servicios', 'Agua', -100)).toThrow();
  expect(financials(b, b.sales, data, false)).toMatchObject({
    revenue: 2000,
    cost: 1400,
    spending: 1200,
    profit: -600,
    margin: -30,
  });
  expect(b.boxes[0].cash).toBe(2000);
  const now = new Date(2026, 8, 12);
  data.expenses[0].at = day(-1, now);
  expect(financials(b, [], data, false, now).spending).toBe(0);
  expect(financials(b, [], data, true, now).spending).toBe(1200);
  expect(ledger(branch('Nueva'), Date.now())).toEqual({
    orders: [],
    suppliers: [],
    reviews: [],
    expenses: [],
  });
});

test('Conciliación contabiliza métodos, caja y día del movimiento incluso con cambio y devolución', () => {
  const b = branch('Centro', 1),
    data = ledger(b, Date.now());
  const [a, c] = b.boxes;
  c.open = true;
  const sale = checkout(b, a, [line(b.products[0], 2)], 'Mixto', 5000, { Efectivo: 1000, NFC: 3000 });
  sale.at = day(-1);
  const today = localDate();
  refund(b, sale, c, new Map([[1, 1]]));
  expect(reconcile(b.sales, localDate(new Date(day(-1))), a.name).expected).toEqual({
    Efectivo: 1000,
    NFC: 3000,
    Tarjeta: 0,
    Transferencia: 0,
  });
  expect(reconcile(b.sales, today, c.name).expected).toMatchObject({ Efectivo: -1000, NFC: -1000 });
  expect(reconcile(b.sales, today, a.name).expected).toMatchObject({ Efectivo: 0, NFC: 0 });
  exchange(b, sale, c, new Map([[1, 1]]), [line(b.products[1])]);
  const { expected } = reconcile(b.sales, today, '');
  expect(expected).toMatchObject({ Efectivo: -150, NFC: -1000 });
  expect(() => recordReview(data, today, '', expected, {})).toThrow();
  recordReview(data, today, '', expected, { ...expected, Efectivo: -155 });
  expected.Efectivo = 0;
  expect(data.reviews[0].expected.Efectivo).toBe(-150);
  expect(data.reviews[0].actual.Efectivo).toBe(-155);
});
