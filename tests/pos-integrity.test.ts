import { expect, test } from 'bun:test';
import { checkout, exchange, hold, initial, line, refund, rewardPoints } from '../src/app/model';
import {
  preparePos,
  canReconcileLargeSale,
  canReviewOpening,
  otherOpening,
} from '../src/app/pos-commands';
import { createQuote, review } from '../src/app/quotes-model';
import { prepareGift, giftRequest, giftReceipt, finishGift } from '../src/app/benefits-model';
import { receipt } from '../src/app/ticket-pdf';
import { available, dateKey } from '../src/app/phase3';
import { inventoryCatalog } from '../src/app/inventory-model';
import { financials, ledger } from '../src/app/operations-model';
import { reserve } from '../src/app/layaways';
import { exceedsPosBytes, maxPosBytes } from '../src/app/ticket-limits';

function register() {
  const state = initial();
  const [branch] = state.branches;
  Object.assign(branch, { remoteId: 'centro', demo: 0 });
  const [box] = branch.boxes;
  box.shiftId = 'turno-001';
  const [product] = branch.products;
  product.price = 100;
  return { state, branch, box, product };
}

test('Una venta y un cierre sin red conservan la apertura original tras reabrir la misma caja', () => {
  const { state, branch, box, product } = register();
  box.open = false;
  delete box.shiftId;
  let previous = structuredClone(state);
  const commit = () => {
    const commands = preparePos(previous, state);
    previous = structuredClone(state);
    return commands[0].body;
  };
  box.open = true;
  const first = commit();
  expect(box.shiftId).toBe(first.shiftId);
  checkout(branch, box, [line(product)], 'Efectivo', 100);
  const sale = commit();
  box.open = false;
  branch.cuts.unshift({ at: Date.now(), name: box.name, expected: 100, count: 100 });
  const close = commit();
  box.open = true;
  const second = commit();
  expect(second.shiftId).not.toBe(first.shiftId);
  expect(close.shiftId).toBe(first.shiftId);
  expect(sale.shiftId).toBe(first.shiftId);
  delete previous.branches[0].boxes[0].shiftId;
  checkout(branch, box, [line(product)], 'Efectivo', 100);
  expect(commit).toThrow(/turno/);
});

test('500 líneas se admiten y 501 se rechazan antes de modificar efectivo, el ticket o inventario', () => {
  const { state, branch, box, product } = register();
  branch.products = Array.from({ length: 501 }, (_, i) => ({ ...product, id: i + 1, stock: 2 }));
  const cart = branch.products.map((p) => line(p));
  const before = structuredClone(state);
  expect(() => checkout(branch, box, cart, 'Efectivo', 50100)).toThrow(/500/);
  expect(() => createQuote(branch, cart, 1)).toThrow(/500/);
  expect(() => hold(branch, box, cart)).toThrow(/500/);
  expect(() => reserve(branch, box, cart, dateKey(), 1)).toThrow(/500/);
  expect(state).toEqual(before);
  const sale = checkout(branch, box, cart.slice(0, 500), 'Efectivo', 50000);
  const [op] = preparePos(before, state);
  expect(op.body.lines).toHaveLength(500);
  expect(exceedsPosBytes(op.body)).toBe(false);
  expect(() => exchange(branch, sale, box, new Map([[1, 1]]), cart)).toThrow(/500/);
  expect(sale.refunds).toBeUndefined();
  expect(box.cash).toBe(50000);
});

test('Límite UTF-8 y conciliación individual del ticket antiguo sin tocar cobros ni cierres vinculados', () => {
  const text = 'á'.repeat((maxPosBytes - 8) / 2);
  expect(exceedsPosBytes({ a: text })).toBe(false);
  expect(exceedsPosBytes({ a: text + 'ñ' })).toBe(true);
  const cash = {
    branch: 'centro',
    path: 'sales',
    body: { ref: 'original', lines: Array(501).fill({ id: 1 }), payments: { Efectivo: 100 } },
  };
  const second = { ...cash, body: { ...cash.body, ref: 'otro', lines: [{ id: 2 }] } };
  expect(canReconcileLargeSale([cash, second])).toBe(true);
  expect(canReconcileLargeSale([second])).toBe(false);
  expect(canReconcileLargeSale([cash, { ...second, path: 'tills' }])).toBe(false);
  expect(canReconcileLargeSale([cash, { ...cash, path: 'refunds' }])).toBe(false);
  expect(canReconcileLargeSale([{ ...cash, body: { ...cash.body, paymentRef: 'MP-ORD1' } }])).toBe(
    false,
  );
  expect(canReconcileLargeSale([{ ...cash, body: { ...cash.body, orderId: 'pedido' } }])).toBe(false);
});

test('El canje exige el recibo de la misma regla, producto y puntos tras un reinicio', () => {
  const { branch, product } = register();
  const stock = product.stock;
  branch.rewardRule = { active: true, step: 10, gift: product.id, threshold: 2, version: 'regla-a' };
  prepareGift(branch, 'intento-a', 'wallet', 10, 21);
  const first = giftRequest(branch.pendingGift!);
  expect(first).toEqual({
    requestId: 'intento-a',
    token: 'wallet',
    productId: 21,
    points: 2,
    ruleVersion: 'regla-a',
  });
  branch.rewardRule = { ...branch.rewardRule, threshold: 4, version: 'regla-b' };
  const saved = JSON.parse(JSON.stringify(branch.pendingGift));
  expect(giftRequest(saved)).toEqual(first);
  const response = {
    productId: 21,
    points: 2,
    ruleVersion: 'regla-a',
    product: 'Nombre confirmado',
    redemption: 'folio-1',
    balance: 8,
  };
  for (const wrong of [{ productId: 2 }, { points: 4 }, { ruleVersion: 'regla-b' }, { balance: null }])
    expect(() => giftReceipt(saved, { ...response, ...wrong })).toThrow(/recibo/);
  expect(branch.gifts).toBeUndefined();
  const result = giftReceipt(saved, response);
  expect(result.points).toBe(8);
  const gift = finishGift(branch, saved.id, true, result.confirmed);
  expect(gift.product).toBe('Nombre confirmado');
  expect(gift.redemption).toBe('folio-1');
  expect(gift).not.toHaveProperty('token');
  expect(() => finishGift(branch, saved.id, true)).toThrow();
  expect(product.stock).toBe(stock - 1);
  prepareGift(branch, 'intento-b', 'wallet', 8);
  finishGift(branch, 'intento-b', false);
  expect(product.stock).toBe(stock - 1);
});

test('Reintentar un canje tras renovar permisos conserva el folio y su coste una sola vez', () => {
  const { branch, product } = register();
  const stock = product.stock;
  product.cost = 70;
  branch.rewardRule = { active: true, step: 10, gift: product.id, threshold: 2, version: 'regla-a' };
  prepareGift(branch, 'intento-perdido', 'wallet', 10);
  const attempt = branch.pendingGift!;
  // The snapshot already contains the committed gift under its public redemption ID.
  const stored = {
    id: 'folio-servidor',
    at: attempt.at,
    product: product.name,
    productId: product.id,
    points: 2,
    cost: product.cost,
  };
  branch.gifts = [stored];
  branch.pendingGift = { ...attempt, reloaded: true };
  finishGift(branch, attempt.id, true, { product: product.name, redemption: stored.id });
  const data = ledger(branch, stored.at);
  expect(financials(branch, [], data, false, new Date(stored.at)).rewards).toBe(stored.cost);
  expect(branch.gifts).toEqual([stored]);
  expect(branch.pendingGift).toBeUndefined();
  expect(product.stock).toBe(stock - 1);
});

test('El recibo de Wallet conserva puntos después de sincronizar y descuenta las devoluciones', () => {
  const { branch, box, product } = register();
  branch.rewardRule = { active: true, step: 10, gift: product.id, threshold: 2 };
  const s = checkout(branch, box, [line(product, 2)], 'Efectivo', 200);
  s.wallet = { token: 'privado' };
  const local = receipt(s, branch.name);
  delete s.wallet;
  s.walletLinked = true;
  expect(receipt(s, branch.name)).toEqual(local);
  expect(local.points).toBe(20);
  expect(JSON.stringify(local)).not.toContain('privado');
  refund(branch, s, box, new Map([[product.id, 1]]));
  expect(rewardPoints(s)).toBe(10);
  expect(receipt(s, branch.name).points).toBe(10);
  refund(branch, s, box);
  expect(receipt(s, branch.name).points).toBeUndefined();
});

test('Las reservas de terminal bloquean ventas y cotizaciones sin descontar dos veces el stock', () => {
  const { branch, box, product } = register();
  Object.assign(product, { stock: 3, pickupHeld: 3, terminalHeld: 2, ownTerminalHeld: 1 });
  const cart = [line(product)];
  expect(available(branch, product)).toBe(0);
  expect(inventoryCatalog(branch)[0].available).toBe(0);
  expect(review(branch, cart).lines).toHaveLength(0);
  expect(() => createQuote(branch, cart, 1)).toThrow();
  expect(() => checkout(branch, box, cart, 'Efectivo', 100)).toThrow();
  expect(() => checkout(branch, box, [line(product, 2)], 'Tarjeta', 200, undefined, true)).toThrow();
  checkout(branch, box, cart, 'Tarjeta', 100, undefined, true);
  expect(product.stock).toBe(2);
  expect(product.pickupHeld).toBe(2);
  expect(product.terminalHeld).toBe(1);
  expect(available(branch, product)).toBe(0);
});

test('Revisar por turno protege el efectivo de la nueva apertura y las operaciones vinculadas', () => {
  const body = {
    box: '01',
    shiftId: 'turno-antiguo',
    ref: 'PT1' + '1'.repeat(32),
    payments: { Efectivo: 100 },
  };
  const sale = { branch: 'centro', path: 'sales', body };
  const close = {
    branch: 'centro',
    path: 'tills',
    body: { box: '01', shiftId: body.shiftId, action: 'close' },
  };
  expect(canReviewOpening([sale, close])).toBe(true);
  expect(canReviewOpening([close, sale])).toBe(false);
  expect(canReviewOpening([sale, sale])).toBe(false);
  for (const key of ['walletToken', 'paymentRef', 'orderId']) {
    expect(canReviewOpening([{ ...sale, body: { ...body, [key]: 'otra-operacion' } }])).toBe(false);
  }
  expect(canReviewOpening([sale, { ...sale, path: 'refunds' }])).toBe(false);
  const trial = (shiftId?: string, name = '01') =>
    otherOpening(sale, { boxes: [{ name, open: true, shiftId }] });
  expect(trial(body.shiftId)).toBe(false);
  expect(trial()).toBe(false);
  expect(trial('turno-actual', '02')).toBe(false);
  expect(trial('turno-actual')).toBe(true);
  expect(otherOpening(sale, { boxes: [{ name: '01', open: false }] })).toBe(true);
});
