import { expect, test } from 'bun:test';
import { initial } from '../src/app/model';
import { priced } from '../src/app/phase3';
import { PaymentDraft, isPendingTerminal, terminalReply } from '../src/app/payment-draft';
import {
  cartKey,
  checkpoint,
  saveScan,
  restoreCarts,
  type RegisterState,
} from '../src/app/register-recovery';

function memory() {
  const items = new Map<string, string>();
  return {
    setItem: (key: string, raw: string) => items.set(key, raw),
    getItem: (key: string) => items.get(key) ?? null,
  } as unknown as Storage;
}

test('Los respaldos de escaneo aíslan cuentas y siguen a la sucursal y caja, sin Wallet ni costos', () => {
  const state: RegisterState = initial();
  const store = memory();
  const [a, b] = state.branches;
  const first = { ...priced(a, a.products[0], 2), token: 'never-save' };
  const other = priced(b, b.products[1], 3);
  saveScan(store, 'uno', state, { '0-0': [first], '1-1': [other] });
  expect(store.getItem(cartKey('uno'))).not.toMatch(/never-save|cost|wallet/i);
  expect(restoreCarts(store, 'dos', state).carts).toEqual({});
  state.branches.reverse();
  b.boxes.reverse();
  a.products[0].price += 20;
  const restored = restoreCarts(store, 'uno', state);
  expect(restored.changed).toBeTrue();
  expect(restored.carts['1-0']).toEqual([priced(a, a.products[0], 2)]);
  expect(restored.carts['0-0']).toEqual([other]);
});

test('Un apagón entre guardar y limpiar nunca reabre una venta, y un guardado fallido conserva el carrito', () => {
  const state: RegisterState = initial();
  const store = memory();
  const [a] = state.branches;
  const lines = [priced(a, a.products[0], 2)];
  const carts = { '0-0': lines, '0-1': lines };
  saveScan(store, 'uno', state, carts);
  const next = checkpoint(state, carts, undefined, []);
  expect(restoreCarts(store, 'uno', state).carts).toEqual(carts);
  state.recovery = next;
  expect(restoreCarts(store, 'uno', state).carts).toEqual({ '0-1': lines });
  const swapped = [priced(a, a.products[1], 4)];
  state.recovery = checkpoint(state, carts, undefined, swapped);
  expect(restoreCarts(store, 'uno', state).carts['0-0']).toEqual(swapped);
  saveScan(store, 'uno', state, {});
  expect(restoreCarts(store, 'uno', state).carts).toEqual({});
});

test('La recuperación no inventa cantidades ni reemplaza una unidad o producto inválidos', () => {
  const state = initial();
  const store = memory();
  const [a] = state.branches;
  for (const change of [{ qty: 0 }, { id: -1 }, { qty: 1.5 }, { unit: 'kg' as const }]) {
    saveScan(store, 'uno', state, { '0-0': [{ ...priced(a, a.products[0]), ...change }] });
    expect(() => restoreCarts(store, 'uno', state)).toThrow();
  }
});

test('La terminal exige el mismo folio y una respuesta explícita, incluida la negativa', () => {
  const order = 'ORD1234567890X';
  for (const state of ['pending', 'approved', 'rejected']) {
    expect(terminalReply({ order, state }, order)).toEqual({ order, state });
    expect(() => terminalReply({ order, state }, order + 'A')).toThrow();
  }
  for (const value of [
    null,
    {},
    { order },
    { order, state: 'unknown' },
    { order: '', state: 'approved' },
  ])
    expect(() => terminalReply(value)).toThrow();
  const draft = new PaymentDraft(2000);
  draft.unavailable = true;
  expect(draft.ready).toBeFalse();
  draft.cashVerified = true;
  expect(draft.ready).toBeTrue();
  draft.method = 'Tarjeta';
  expect(draft.ready).toBeFalse();
  const pending = {
    attempt: draft.attempt,
    amount: 2000,
    state: 'pending' as const,
    created: Date.now(),
    lines: [{ id: 5, unit: 'kg' as const, qty: 500, price: 4000 }],
  };
  expect(isPendingTerminal(pending)).toBeTrue();
  expect(isPendingTerminal({ ...pending, amount: 2001 })).toBeFalse();
  expect(isPendingTerminal({ ...pending, state: 'approved' })).toBeFalse();
  expect(isPendingTerminal({ ...pending, state: 'approved', order })).toBeTrue();
  draft.pendingOrder(pending, pending.lines, []);
  draft.method = 'Efectivo';
  expect(draft.ready).toBeFalse();
});
