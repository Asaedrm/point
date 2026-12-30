import { reserve, settle } from '../src/app/layaways';
import { expect, test } from 'bun:test';
import {
  amount,
  checkout,
  exchange,
  hold,
  initial,
  inspectHold,
  refund,
  remaining,
  type Product,
} from '../src/app/model';
import { displayQty, fromBase, lineAmount, subtotal, toBase } from '../src/app/units';
import { addLot, priced, savePromotion, savings, writeOff } from '../src/app/phase3';
import { closeOrder, financials, ledger, order } from '../src/app/operations-model';
import { createQuote, review } from '../src/app/quotes-model';
import { catalog, createOrder, forecast, move, replenish } from '../src/app/growth-model';
import { preparePos } from '../src/app/pos-commands';
import { inventoryCatalog, inventoryReport, localInsights } from '../src/app/inventory-model';
import { makePdf, receipt, sum } from '../src/app/ticket-pdf';
import { decodeTicket, encodeTicket } from '../src/app/ticket-web';
import { gross, net } from '../wallet/src/types';
import { topicFor } from '../src/app/context-help';
import { guides } from '../admin/src/support-guides';

function setup() {
  const state = initial();
  state.branches.forEach((branch, i) =>
    Object.assign(branch, { demo: 0, remoteId: 'b' + i, products: [] }),
  );
  const [b] = state.branches;
  const box = b.boxes[0];
  box.shiftId = 'shift-caja-01';
  const before = structuredClone(state);
  const rice: Product = {
    id: 1,
    name: 'Arroz',
    code: '',
    category: 'Abarrotes',
    unit: 'kg',
    price: 7990,
    cost: 3025,
    stock: 1250,
    min: 1000,
    image: '',
  };
  const milk: Product = {
    ...rice,
    id: 2,
    name: 'Leche',
    unit: 'L',
    stock: 3000,
    price: 2599,
    cost: 1550,
  };
  const bread: Product = {
    ...rice,
    id: 3,
    name: 'Pan',
    unit: undefined,
    stock: 6,
    min: 2,
    price: 525,
    cost: 350,
    code: '00123',
  };
  b.products = [rice, milk, bread];
  return { state, b, box, before, rice, milk, bread };
}

test('La medida es exacta hasta una milésima y preserva el límite del servidor', () => {
  const { rice, milk, bread } = setup();
  expect(displayQty(rice, toBase(rice, 1.001))).toBe('1.001 kg');
  expect(displayQty(milk, toBase(milk, 0.375))).toBe('0.375 L');
  expect(fromBase(rice, 999999)).toBe(999.999);
  for (const v of [-1, 0.0001, 1000, NaN, Infinity]) expect(() => toBase(milk, v)).toThrow();
  expect(() => toBase(bread, 1.5)).toThrow();
  expect(subtotal(rice, 999999, 99999999999)).toBe(Number((999999n * 99999999999n + 500n) / 1000n));
  expect(subtotal(milk, 500, 2599)).toBe(1300);
});

test('Caja, QR, PDF, Wallet, instantánea de cotización y cola comparten unidad e importe', async () => {
  const { state, b, box, before, rice, milk, bread } = setup();
  const products = preparePos(before, state).filter((c) => c.path === 'products');
  expect(products.map((c) => c.body.code)).toEqual(['', '', bread.code]);
  expect(products[0].body.unit).toBe('kg');
  expect(products[2].body).not.toHaveProperty('unit');
  const rows = [priced(b, rice, 375), priced(b, milk, 500), priced(b, bread, 2)];
  expect(amount(rows)).toBe(5346);
  const q = createQuote(b, rows, 7);
  expect(q.lines[0].unit).toBe('kg');
  expect(review(b, q.lines).changed).toBe(false);
  const pause = hold(b, box, rows);
  expect(amount(inspectHold(b, pause).lines)).toBe(5346);
  const prior = structuredClone(state);
  const s = checkout(b, box, rows, 'Efectivo', 6000);
  expect(rice.stock).toBe(875);
  expect(milk.stock).toBe(2500);
  const [sale] = preparePos(prior, state);
  expect(sale.body.lines).toEqual([
    { id: 1, price: 7990, unit: 'kg', qty: 375 },
    { id: 2, price: 2599, unit: 'L', qty: 500 },
    { id: 3, price: 525, qty: 2 },
  ]);
  const r = decodeTicket(encodeTicket(receipt(s, b.name)));
  expect(sum(r)).toBe(s.total);
  expect(r.items[0]).toEqual(['Arroz', 375, 7990, 'kg']);
  expect((await makePdf(r)).length).toBeGreaterThan(500);
  const wallet = { ...s, ref: s.ref!, shop: b.name, returned: false, credited: 0 };
  expect(gross(wallet)).toBe(s.total);
  expect(net({ ...wallet, credited: 500 })).toBe(s.total - 500);
});

test('Dos devoluciones de medio litro devuelven el centavo impar solo una vez', () => {
  const { b, box, milk, state } = setup();
  const data = ledger(b, state.anchor);
  const cash = box.cash;
  addLot(b, milk.id, 'L1', '2099-01-01', 1000);
  const sale = checkout(b, box, [priced(b, milk, 1000)], 'Efectivo', 2600);
  const prior = structuredClone(state);
  const part = () => refund(b, sale, box, new Map([[milk.id, 500]]));
  expect(part().total).toBe(1299);
  expect(preparePos(prior, state)[0].body.lines[0]).toEqual({ id: 2, qty: 500, unit: 'L' });
  expect(remaining(sale, sale.lines[0])).toBe(500);
  expect(financials(b, b.sales, data, false)).toMatchObject({ revenue: 1300, cost: 775 });
  expect(part().total).toBe(1300);
  expect(milk.stock).toBe(3000);
  expect(b.lots?.[0].qty).toBe(1000);
  expect(box.cash).toBe(cash);
});

test('Rechaza una unidad falsificada, stock insuficiente e importes de cero sin cambios', () => {
  const { b, box, rice } = setup();
  const l = priced(b, rice, 100);
  expect(() => checkout(b, box, [{ ...l, unit: undefined }], 'Efectivo', 799000)).toThrow();
  expect(() => checkout(b, box, [priced(b, rice, 1251)], 'Efectivo', 20000)).toThrow();
  rice.price = 1;
  expect(() => checkout(b, box, [priced(b, rice, 1)], 'Efectivo', 1)).toThrow();
  expect(b.sales).toHaveLength(0);
  expect(rice.stock).toBe(1250);
  const s = checkout(b, box, [priced(b, rice, 1000)], 'Efectivo', 1);
  expect(() => refund(b, s, box, new Map([[rice.id, 500]]))).toThrow();
  expect(() => refund(b, s, box, new Map([[rice.id, 999]]))).toThrow();
  expect(rice.stock).toBe(250);
  expect(refund(b, s, box).total).toBe(1);
});

test('Promociones, cambios, mermas y compras mantienen sus precios por kilo', () => {
  const { b, box, rice, bread, state } = setup();
  const data = ledger(b, state.anchor);
  data.suppliers.push({ name: 'Mercado', phone: '' });
  savePromotion(b, {
    id: 0,
    name: 'Medio kilo',
    productId: rice.id,
    min: 500,
    start: '2020-01-01',
    end: '2099-12-31',
    percent: 10,
    active: true,
  });
  const item = priced(b, rice, 500);
  expect(lineAmount(item)).toBe(3596);
  expect(savings([item])).toBe(399);
  const s = checkout(b, box, [priced(b, bread)], 'Efectivo', 525);
  expect(exchange(b, s, box, new Map([[bread.id, 1]]), [item]).difference).toBe(3071);
  writeOff(b, rice.id, 0, 100, 'Daño');
  expect(financials(b, b.sales, data, false).waste).toBe(303);
  const buy = order(b, data, 'Mercado', [
    { id: rice.id, qty: 450, unit: 'kg', cost: 3000, name: 'Arroz' },
  ]);
  expect(buy.total).toBe(1350);
  closeOrder(b, data, buy, true);
  expect(rice.stock).toBe(1100);
  const row = forecast(b, b.sales, data, 7).find((r) => r.p === rice)!;
  expect(replenish(b, data, 'Mercado', [{ ...row, qty: 200 }]).total).toBe(600);
});

test('Tienda con escaneo solo publica piezas identificadas y los pedidos por mensaje aceptan granel', () => {
  const { b, box, rice, bread } = setup();
  rice.code = '12345';
  expect(catalog(b)).toEqual([bread]);
  expect(() => createOrder(b, 'Tienda en línea', [priced(b, rice, 250)])).toThrow();
  const o = createOrder(b, 'WhatsApp', [priced(b, rice, 250)]);
  move(b, box, o, 'En preparación');
  move(b, box, o, 'Listo');
  expect(move(b, box, o, 'Entregado')?.total).toBe(1998);
});

test('Los reportes mixtos distinguen productos de piezas, litros y kilos', () => {
  const { b, box, rice, bread } = setup();
  checkout(b, box, [priced(b, rice, 375), priced(b, bread)], 'Efectivo', 5000);
  const filters = { query: '', category: '', order: 'most', weekday: null, hour: null } as const;
  const report = (stock: string) =>
    inventoryReport(inventoryCatalog(b), localInsights(b.sales, 7, true), { ...filters, stock });
  expect(report('')).toMatchObject({ units: 2, mixed: true });
  expect(report('kg')).toMatchObject({ units: 0.375, mixed: false, unit: 'kg', maxHour: 0.375 });
  expect(report('uncoded').items.length).toBe(2);
  expect(report('piece').items.length).toBe(1);
  expect(guides[topicFor('etiquetas')].name).toContain('etiquetas');
  expect(topicFor('inventario')).toBe('stock');
});

test('Apartados y mermas respetan el stock reservado y los límites antes de registrar cambios', () => {
  const { b, box, rice, bread } = setup();
  const hold = reserve(b, box, [priced(b, rice, 240), priced(b, bread)], '2099-01-01', 100);
  expect(rice.stock).toBe(1010);
  bread.stock = 999999;
  const movements = b.changes.length;
  expect(() => settle(b, box, hold, 0, true)).toThrow();
  expect(rice.stock).toBe(1010);
  expect(b.changes).toHaveLength(movements);
  bread.stock = 5;
  settle(b, box, hold, 0, true);
  expect(rice.stock).toBe(1250);
  bread.pickupHeld = 5;
  expect(() => writeOff(b, bread.id, 0, 2, 'Rotura')).toThrow();
  expect(bread.stock).toBe(6);
});
