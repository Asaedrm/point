import { lineAmount } from './units';
import { checkTicketLines } from './ticket-limits';
import { amount, day, inspectHold, remaining, type Branch, type Line, type Sale } from './model';

export type Quote = {
  id: number;
  shop: string;
  at: number;
  until: number;
  lines: Line[];
  total: number;
  loaded?: number;
};
export type SalesTools = { favorites?: number[]; quotes?: Quote[] };

export function toggleFavorite(b: Branch, id: number) {
  if (!b.products.some((p) => !p.archived && p.id === id)) throw Error('Producto no disponible.');
  const ids = new Set(b.favorites);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  b.favorites = [...ids];
}

export function statusOf(q: Quote, now = Date.now()) {
  return q.until < day(0, new Date(now))
    ? 'Vencida'
    : q.loaded !== undefined
      ? 'Enviada al carrito'
      : 'Vigente';
}

// Customer-facing documents never inherit the till, customer, costs or lot allocations.
function snapshot({ id, qty, price, name, promotion, regularPrice, unit }: Line): Line {
  return {
    id,
    qty,
    price,
    name,
    ...(unit ? { unit } : {}),
    ...(promotion ? { promotion, regularPrice } : {}),
  };
}
export function saleItems(s: Sale) {
  return s.lines.map((l) => snapshot({ ...l, qty: remaining(s, l) })).filter((l) => l.qty > 0);
}
export function review(b: Branch, source: Line[]) {
  const original = source.map(snapshot);
  const { lines, problems } = inspectHold(b, { lines: original, at: 0, box: '', id: 0 });
  const current = lines.map(snapshot);
  const changes = original.map((old) => ({ old, now: current.find((l) => l.id === old.id) }));
  const changed = JSON.stringify(original) !== JSON.stringify(current);
  return {
    lines,
    changes,
    problems,
    changed,
    signature: JSON.stringify(current),
    total: amount(current),
  };
}
export function createQuote(b: Branch, cart: Line[], days: number, at = Date.now()): Quote {
  checkTicketLines(cart);
  if (!Number.isInteger(days) || days < 1 || days > 30)
    throw Error('Elige una vigencia de 1 a 30 días.');
  if (
    !cart.length ||
    cart.some((l) => !Number.isSafeInteger(l.qty) || l.qty < 1 || lineAmount(l) < 1) ||
    new Set(cart.map((l) => l.id)).size !== cart.length ||
    review(b, cart).changed
  )
    throw Error('Revisa los precios y las existencias antes de cotizar.');
  const list = (b.quotes ??= []);
  const q: Quote = {
    id: (list[0]?.id ?? 0) + 1,
    shop: b.name,
    at,
    until: day(days, new Date(at)),
    lines: cart.map(snapshot),
    total: amount(cart),
  };
  list.unshift(q);
  return q;
}
export function sameBasket(cart: Line[], lines: Line[]) {
  return (
    cart.length === lines.length &&
    cart.every((item) => lines.some((l) => l.id === item.id && l.qty === item.qty))
  );
}
