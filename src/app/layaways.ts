import { lineAmount } from './units';
import { amount, assignReference, change, type Branch, type Line, type Sale, type Till } from './model';
import { available, dateKey, pickLots, priced, restoreLots } from './phase3';
import type { WalletLink } from '../../wallet/src/types';
import { stamp } from './benefits-model';
import { checkTicketLines } from './ticket-limits';

type Payment = { at: number; box: string; amount: number };
export type Layaway = {
  id: number;
  at: number;
  due: string;
  lines: Line[];
  total: number;
  paid: number;
  payments: Payment[];
  status: 'Activo' | 'Liquidado' | 'Cancelado';
  ticket?: number;
  wallet?: WalletLink;
  walletLinked?: boolean;
};

function payment(till: Till, r: Layaway, value: number) {
  const at = Date.now();
  r.payments.push({ at, box: till.name, amount: value });
  r.paid += value;
  till.cash += value;
}

function checkTill(b: Branch, box: Till) {
  if (!b.boxes.includes(box) || !box.open) throw Error('Abre la caja para registrar efectivo.');
}

export function reserve(
  b: Branch,
  box: Till,
  cart: Line[],
  due: string,
  deposit: number,
  wallet?: WalletLink,
) {
  checkTicketLines(cart);
  checkTill(b, box);
  const total = amount(cart);
  if (
    !cart.length ||
    new Set(cart.map((l) => l.id)).size !== cart.length ||
    !Number.isSafeInteger(total) ||
    !Number.isSafeInteger(deposit) ||
    deposit < 1 ||
    deposit >= total
  )
    throw Error('El anticipo debe ser mayor que cero y menor que el total.');
  if (!due || due < dateKey() || dateKey(new Date(due + 'T12:00:00')) !== due)
    throw Error('Elige una fecha de entrega a partir de hoy.');
  const products = cart.map((l) => {
    const p = b.products.find((p) => p.id === l.id && !p.archived);
    if (
      !p ||
      p.unit !== l.unit ||
      lineAmount(l) < 1 ||
      l.price !== priced(b, p, l.qty).price ||
      !Number.isSafeInteger(l.qty) ||
      l.qty < 1 ||
      l.qty > available(b, p, due)
    )
      throw Error('Revisa los precios y las unidades que seguirán vigentes en la fecha de entrega.');
    return p;
  });
  const list = (b.layaways ??= []);
  const r: Layaway = {
    id: list.reduce((n, x) => Math.max(n, x.id), 0) + 1,
    at: Date.now(),
    due,
    lines: cart.map((l, i) => priced(b, products[i], l.qty)),
    total,
    paid: 0,
    status: 'Activo',
    payments: [],
  };
  if (wallet) r.wallet = { token: wallet.token };
  r.lines.forEach((l, i) => {
    l.allocations = pickLots(b, products[i], l.qty, due);
    change(b, products[i], -l.qty, 'Apartado A' + r.id, r.at);
  });
  payment(box, r, deposit);
  list.unshift(r);
  return r;
}

export function expiredReservation(b: Branch, r: Layaway) {
  const today = dateKey();
  return r.lines.some((l) =>
    l.allocations?.some((a) => b.lots?.some((lot) => lot.id === a.id && lot.expiry < today)),
  );
}

// The reservation already reduced stock. Only the last instalment enters this
// till on closing. Revenue belongs to the final ticket, receipts to each day.
export function settle(
  b: Branch,
  box: Till,
  r: Layaway,
  value: number,
  cancel = false,
): Sale | undefined {
  checkTill(b, box);
  if (!b.layaways?.includes(r) || r.status !== 'Activo') throw Error('Este apartado ya no está activo.');
  if (cancel) {
    const products = r.lines.map((l) => b.products.find((p) => p.id === l.id));
    if (products.some((p, i) => !p || p.unit !== r.lines[i].unit || p.stock + r.lines[i].qty > 999999))
      throw Error('Revisa los productos y el espacio disponible para reintegrar el apartado.');
    r.lines.forEach((l, i) => {
      const p = products[i]!;
      p.archived = false;
      restoreLots(b, l, 0, l.qty);
      change(b, p, l.qty, 'Cancelación A' + r.id);
    });
    payment(box, r, -r.paid);
    r.status = 'Cancelado';
    return;
  }
  if (expiredReservation(b, r))
    throw Error(
      'Hay un lote vencido. Cancela el apartado para reintegrar el stock antes de registrar la merma.',
    );
  const balance = r.total - r.paid;
  if (!Number.isSafeInteger(value) || value < 1 || value > balance)
    throw Error('El abono debe ser mayor que cero y no puede superar el saldo.');
  if (value < balance) {
    payment(box, r, value);
    return;
  }
  const s: Sale = {
    id: b.sales.reduce((n, s) => Math.max(n, s.id), 9000) + 1,
    at: Date.now(),
    box: box.name,
    lines: structuredClone(r.lines),
    total: r.total,
    received: r.total,
    method: 'Efectivo',
    payments: { Efectivo: r.total },
    layawayId: r.id,
    deposit: r.paid,
  };
  if (r.wallet) s.wallet = { token: r.wallet.token };
  if (r.walletLinked) s.walletLinked = true;
  stamp(b, s);
  assignReference(b, s);
  payment(box, r, value);
  r.ticket = s.id;
  r.status = 'Liquidado';
  b.sales.unshift(s);
  return s;
}
