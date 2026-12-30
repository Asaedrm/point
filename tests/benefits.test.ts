import { expect, setSystemTime, test } from 'bun:test';
import { checkout, initial, line, refund, day, readRegister, exchange } from '../src/app/model';
import {
  savePolicy,
  coverage,
  addClaim,
  closeClaim,
  reasons,
  prepareGift,
  finishGift,
  saveRule,
  rule,
} from '../src/app/benefits-model';
import { allowed, addLot, dateKey } from '../src/app/phase3';
import { receipt } from '../src/app/ticket-pdf';
import { decodeTicket, encodeTicket } from '../src/app/ticket-web';
import { financials, ledger } from '../src/app/operations-model';
import { balances, earned, expires, type WalletTicket } from '../wallet/src/types';
import { sanitizeStore, makeOrder, orderTotal } from '../wallet/src/market';
import { publicCatalog } from '../src/app/growth-model';

test('El ticket conserva las condiciones originales y solo protege las unidades no devueltas', () => {
  const b = initial().branches[0],
    [p, q] = b.products,
    box = b.boxes[0];
  const policy = { productId: p.id, days: 30, terms: 'Garantía original' };
  savePolicy(b, policy);
  const sale = checkout(b, box, [line(p, 3), line(q, 1)], 'Efectivo', 10000);
  sale.wallet = { token: 'private' };
  savePolicy(b, { ...policy, days: 15, terms: 'Nuevas condiciones' });
  expect(coverage(sale)[0].end).toBe(expires(sale.at, 30));
  const claim = addClaim(b, sale, p.id, reasons[0]);
  expect(() => addClaim(b, sale, p.id, reasons[0])).toThrow();
  refund(b, sale, box, new Map([[p.id, 1]]));
  const print = decodeTicket(encodeTicket(receipt(sale, b.name)));
  expect(print.points).toBe(6);
  expect(print.warranties?.[0].terms).toBe('Garantía original');
  expect(print.warranties?.[0].qty).toBe(2);
  expect(JSON.stringify(print)).not.toContain('private');
  exchange(b, sale, box, new Map([[p.id, 2]]), [line(p, 1)]);
  expect(claim.status).toBe('Producto devuelto');
  expect(() => closeClaim(b, claim, true)).toThrow();
  expect(coverage(sale)[0].qty).toBe(0);
  expect(receipt(sale, b.name).warranties).toBeUndefined();
  expect(coverage(b.sales[0])[0].line.warrantyDays).toBe(15);
  expect(coverage({ ...b.sales[0], at: day(-16) })[0].status).toBe('Vencida');
});
test('Se respeta el último milisegundo de garantía y la fecha del negocio en otra zona horaria', () => {
  const original = process.env.TZ;
  const branch = initial().branches[0];
  const sale = checkout(branch, branch.boxes[0], [line(branch.products[0])], 'Efectivo', 10000);
  // Sunday in UTC, Saturday evening for the store in Mexico City.
  sale.at = Date.parse('2027-01-03T01:00:00Z');
  const until = Date.parse('2027-01-04T05:59:59.999Z');
  const item = sale.lines[0];
  Object.assign(item, {
    warrantyDays: 1,
    warrantyTerms: 'Fallo de fabricación',
    warrantyUntil: until,
    warrantyDate: '2027-01-03',
  });
  try {
    process.env.TZ = 'UTC';
    setSystemTime(until);
    expect(coverage(sale)[0].status).toBe('Vigente');
    expect(new Date(coverage(sale)[0].calendar).getDate()).toBe(3);
    const copy = decodeTicket(encodeTicket(receipt(sale, branch.name)));
    expect(copy.warranties?.[0].date).toBe('2027-01-03');
    expect(copy.warranties?.[0].until).toBe(until);
    setSystemTime(until + 1);
    expect(coverage(sale)[0].status).toBe('Vencida');
    expect(() => addClaim(branch, sale, item.id, reasons[0])).toThrow();
    delete item.warrantyDate;
    delete item.warrantyUntil;
    expect(coverage(sale)[0].end).toBe(expires(sale.at, 1));
  } finally {
    setSystemTime();
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});
test('Una reserva de canje es recuperable, devuelve el lote al fallar y solo descuenta una unidad al confirmar', () => {
  const state = initial(),
    b = state.branches[0],
    p = b.products[0];
  const before = financials(b, [], ledger(b, day()), false);
  addLot(b, p.id, 'AA', dateKey(), 2);
  expect(() => prepareGift(b, 'a', 'token', 9)).toThrow();
  prepareGift(b, 'a', 'token', 10);
  expect(p.stock).toBe(61);
  expect(b.lots![0].qty).toBe(1);
  expect(() => saveRule(b, { ...rule(b), active: false })).toThrow();
  finishGift(b, 'a', false);
  expect(p.stock).toBe(62);
  expect(b.lots![0].qty).toBe(2);
  prepareGift(b, 'b', 'token', 11);
  const after = readRegister(JSON.stringify(state)).branches[0];
  finishGift(after, 'b', true);
  expect(() => finishGift(after, 'b', true)).toThrow();
  expect(after.products[0].stock).toBe(61);
  expect(after.gifts).toHaveLength(1);
  expect(JSON.stringify(after.gifts)).not.toContain('token');
  const result = financials(after, [], ledger(after, day()), false);
  expect(result.rewards).toBe(p.cost);
  expect(result.profit).toBe(before.profit - p.cost);
  expect(allowed('Cajero', 'recompensas')).toBe(true);
  expect(allowed('Cajero', 'reabastecimiento')).toBe(false);
  expect(allowed('Cajero', 'asistente')).toBe(false);
});
test('Los puntos se recalculan al reembolsar y los saldos de dos tiendas homónimas permanecen separados', () => {
  const t: WalletTicket = {
    id: 3,
    ref: 'example',
    shop: 'Centro',
    box: 'Caja',
    group: 'a',
    at: 1,
    method: 'Efectivo',
    rewardStep: 1000,
    credited: 0,
    returned: false,
    lines: [{ name: 'A', qty: 4, price: 2850 }],
  };
  expect(earned(t)).toBe(11);
  const map = balances(
    [
      { ...t, credited: 2850 },
      { ...t, group: 'b' },
    ],
    [{ group: 'a', points: 5, shop: 'Centro', product: 'B', id: 'r1', at: 2 }],
  );
  expect(map.get('a')?.points).toBe(3);
  expect(map.get('b')?.points).toBe(11);
  expect(earned({ ...t, returned: true })).toBe(0);
});
test('La publicación excluye datos privados y la solicitud respeta ofertas, precio y existencias', () => {
  const b = initial().branches[0];
  const store = sanitizeStore(publicCatalog(b));
  expect(JSON.stringify(store)).not.toMatch(/wallet|employee|cost|barcode|7501000000012/);
  const p = store.products[0];
  p.offers = [{ min: 2, percent: 25 }];
  const draft = {
    id: '1'.repeat(32),
    channel: 'WhatsApp' as const,
    lines: [{ id: p.id, qty: 2, name: 'Sobrescrito', price: 1500 }],
  };
  const accepted = makeOrder(store, draft);
  expect(accepted.lines[0].name).toBe(p.name);
  expect(orderTotal(accepted.lines)).toBe(3000);
  expect(() => makeOrder({ ...store, open: false }, draft)).toThrow();
  p.stock = 1;
  expect(() => makeOrder(store, draft)).toThrow();
  p.stock = 10;
  p.price = 3000;
  expect(() => makeOrder(store, draft)).toThrow();
});
