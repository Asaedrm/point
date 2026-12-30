import { test, expect } from 'bun:test';
import { initial, type Product, type Sale } from '../src/app/model';
import { lineAmount, refundValue } from '../src/app/units';
import {
  amountLine,
  checkLabel,
  checkRetail,
  containerTotal,
  emptyRetail,
  labelFor,
  marginError,
  netReading,
  retailPrice,
  scaleReading,
} from '../src/app/retail-model';
import { delivery, draft, paymentSource } from '../src/app/supply-model';
import { receipt, sum, makePdf } from '../src/app/ticket-pdf';
import { encodeTicket, decodeTicket } from '../src/app/ticket-web';
import { ticketLines } from '../src/app/thermal-ticket';
import { basket } from '../src/app/register-recovery';
import { matchesCounter } from '../src/app/counter-model';

function setup() {
  const shop = initial().branches[0];
  shop.lots = [];
  shop.promotions = [];
  const pack = { name: 'Caja', size: 6, price: 5000, code: 'PAQ' };
  const bottle: Product = {
    ...shop.products[0],
    name: 'Agua',
    price: 1000,
    cost: 300,
    code: 'AGUA',
    stock: 24,
    unit: undefined,
    retail: {
      ...emptyRetail(),
      packs: [pack],
      minMargin: 10,
      wholesalePrice: 900,
      wholesaleQty: 8,
      deposit: 200,
    },
  };
  const cheese: Product = {
    ...bottle,
    id: 777,
    code: 'QUESO',
    name: 'Queso',
    stock: 10000,
    unit: 'kg',
    price: 8000,
    cost: 2200,
    retail: { ...emptyRetail(), plu: '00042' },
  };
  shop.products = [bottle, cheese];
  return { shop, bottle, cheese, pack };
}
test('Un paquete de seis y dos sueltas comparten inventario y aplican el mayoreo a las sueltas', () => {
  const { shop, bottle, pack } = setup();
  const line = retailPrice(shop, bottle, 8, { ...pack, count: 1 });
  expect(line.price).toBe(900);
  expect(lineAmount(line)).toBe(6800);
  expect(refundValue(line, 8, 1)).toBe(900);
  expect(refundValue(line, 7, 2)).toBe(1733);
  expect(
    Array.from({ length: 8 }, (_, i) => refundValue(line, i + 1, 1)).reduce((a, b) => a + b, 0),
  ).toBe(6800);
  expect(basket([line])[0].pack).toEqual({ code: 'PAQ', count: 1, size: 6, price: 5000 });
  expect(() => retailPrice(shop, bottle, 8, line.pack, 20)).toThrow();
  expect(() => retailPrice(shop, bottle, 5, line.pack)).toThrow();
  expect(() =>
    checkRetail(shop, bottle, { ...bottle.retail!, packs: [{ ...pack, code: 'QUESO' }] }),
  ).toThrow();
  expect(() =>
    checkRetail(shop, bottle, { ...bottle.retail!, packs: [{ ...pack, price: 1200 }] }),
  ).toThrow();
  expect(marginError({ ...bottle, cost: 790 }, line)).toContain('margen');
});
test('El importe, el peso y la tara respetan un gramo, la señal estable y la vigencia', () => {
  const { shop, cheese } = setup();
  const weighted = labelFor(shop.products, '2000042001254')!;
  expect(checkLabel(shop, cheese, weighted.value, weighted.amount).qty).toBe(125);
  const cost = labelFor(shop.products, '2100042019997')!;
  expect(cost.amount).toBe(true);
  expect(() => checkLabel(shop, cheese, cost.value, cost.amount)).toThrow();
  expect(() => labelFor(shop.products, '2000042001255')).toThrow();
  expect(labelFor(shop.products, '2010042001254')).toBeUndefined();
  expect(amountLine(shop, cheese, 2000).qty).toBe(250);
  expect(lineAmount(amountLine(shop, cheese, 1999))).toBe(2000);
  for (const input of ['ST,GS, +0.375kg', 'ST,GS, 0,375kg', 'ST,GS,375g']) {
    const r = scaleReading(input, 100);
    expect(netReading(r, 125, 1000)).toBe(250);
    expect(() => netReading(r, 0, 10100)).toThrow();
    expect(() => netReading(r, 375, 100)).toThrow();
  }
  expect(() => netReading(scaleReading('ST,NT, 1kg'), 2)).toThrow();
  for (const f of ['US,NT,0.2kg', 'OL,GS,1kg', 'ST,GS,-1g', 'ST,GS,2lb', 'ST,GS,0.0005kg', 'ST,GS,0g'])
    expect(() => scaleReading(f)).toThrow();
});
test('La hoja de prueba para báscula distingue el importe impreso del importe solicitado', () => {
  const { shop, cheese } = setup();
  cheese.price = 15990;
  for (const code of ['2000042001254', '2100042019997']) {
    const { p, value, amount } = labelFor(shop.products, code)!;
    const line = checkLabel(shop, p, value, amount);
    expect(line.qty).toBe(125);
    expect(lineAmount(line)).toBe(1999);
  }
  const printed = labelFor(shop.products, '2100042020009')!;
  expect(() => checkLabel(shop, printed.p, printed.value, printed.amount)).toThrow();
  expect(lineAmount(amountLine(shop, cheese, 2000))).toBe(1999);
  const grams = netReading(scaleReading('ST,GS,0.375kg'), 25);
  expect(lineAmount(checkLabel(shop, cheese, grams, false))).toBe(5597);
});
test('El ticket PDF y QR separa depósitos del precio y preserva el total de los paquetes', async () => {
  const { shop, bottle, pack } = setup();
  const line = retailPrice(shop, bottle, 8, { ...pack, count: 1 });
  const containers = [
    { id: bottle.id, name: bottle.name, qty: 8, returned: 3, paid: 2, pending: 3, deposit: 200 },
  ];
  const sale: Sale = {
    id: 1,
    at: Date.now(),
    box: 'Caja',
    total: 6800,
    received: 9600,
    lines: [line],
    method: 'Efectivo',
    containers,
    depositTotal: containerTotal(containers),
  };
  const copy = decodeTicket(encodeTicket(receipt(sale, 'Sucursal')));
  expect(sum(copy)).toBe(6800);
  for (const width of [58, 80] as const) {
    const printed = ticketLines({ sale, branch: 'Sucursal' }, width).join('\n');
    expect(printed).toMatch(/TOTAL MXN +\$72.00/);
    expect(printed).toMatch(/Recibido +\$100.00/);
    expect(printed).toMatch(/Cambio +\$28.00/);
  }
  expect(copy.bottles).toEqual({ paid: 2, pending: 3, deposit: 400 });
  expect((await makePdf(copy)).length).toBeGreaterThan(1000);
  expect(() =>
    decodeTicket(encodeTicket({ ...copy, packs: [{ index: 0, size: 6, count: 2, price: 5000 }] })),
  ).toThrow();
  const body = { ...sale, requestId: 'ejemplo', ref: 'pt', payments: { Efectivo: sale.total } };
  const attempt = { path: 'sales' as const, branch: 'centro', body };
  expect(matchesCounter(attempt, body)).toBe(true);
  expect(matchesCounter(attempt, { ...body, depositTotal: 0 })).toBe(false);
});
test('Recepción parcial con pago de caja exige turno y permiso. Cero recibido no entra a inventario', () => {
  const { shop, bottle, cheese } = setup();
  const rows = [draft(bottle, 8, 10), draft(cheese, 0, 3000)];
  expect(delivery(rows)).toEqual({ total: 2400, lines: [{ id: bottle.id, qty: 8, cost: 300 }] });
  rows[1].qty = 0.25;
  expect(delivery(rows).total).toBe(2950);
  rows[0].qty = 11;
  expect(() => delivery(rows)).toThrow();
  const till = { ...shop.boxes[0], open: true, shiftId: 'A' };
  expect(paymentSource('Caja', 1, till, true)).toEqual({ method: 'Caja', box: till.name, shiftId: 'A' });
  expect(() => paymentSource('Caja', 1, till, false)).toThrow();
  expect(() => paymentSource('Caja', 1, { ...till, open: false }, true)).toThrow();
  expect(paymentSource('Caja', 0, till, false)).toEqual({});
});
