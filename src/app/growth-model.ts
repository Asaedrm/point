import {
  type Branch,
  type Product,
  type Sale,
  type Line,
  type Till,
  amount,
  checkout,
  day,
  remaining,
} from './model';
import { available, priced, dateKey } from './phase3';
import { type Ledger, order } from './operations-model';
import type { Storefront, RemoteOrder } from '../../wallet/src/market';

export type Channel = 'WhatsApp' | 'Tienda en línea';
export const states = ['Nuevo', 'En preparación', 'Listo', 'Entregado', 'Cancelado'] as const;
export type Stage = (typeof states)[number];
export type CustomerOrder = {
  id: number;
  at: number;
  externalId?: string;
  channel: Channel;
  status: Stage;
  lines: Line[];
  total: number;
  ticket?: number;
};
export type GrowthFields = {
  customerOrders?: CustomerOrder[];
  storefront?: { hidden: number[]; open: boolean; pickup: string; published?: boolean };
};

export const finished = (o: CustomerOrder) => o.status === 'Entregado' || o.status === 'Cancelado';
export function settings(b: Branch): NonNullable<GrowthFields['storefront']> {
  return b.storefront ?? { hidden: [], open: true, pickup: 'Recoge en mostrador y paga en efectivo.' };
}
export function catalog(b: Branch) {
  const hidden = new Set(settings(b).hidden);
  return b.products.filter((p) => !p.archived && !hidden.has(p.id) && available(b, p) > 0);
}

// Share only what the buyer needs. Keep costs, lots and ticket data in the register.
export function publicCatalog(b: Branch): Storefront {
  const { open, pickup } = settings(b);
  const today = dateKey();
  return {
    name: b.name,
    open,
    pickup,
    products: open
      ? catalog(b).map((p) => ({
          id: p.id,
          name: p.name,
          price: p.price,
          stock: available(b, p),
          category: p.category,
          image: /^([1-9]|1[0-9]|20)\.png$/.test(p.image) ? p.image : undefined,
          offers: (b.promotions ?? [])
            .filter((o) => o.productId === p.id && o.active && o.start <= today && o.end >= today)
            .map(({ min, percent }) => ({ min, percent })),
        }))
      : [],
  };
}

function quote(b: Branch, lines: Line[]) {
  if (!lines.length || new Set(lines.map((l) => l.id)).size !== lines.length)
    throw Error('Agrega al menos un producto y revisa las cantidades.');
  return lines.map((l) => {
    const p = b.products.find((p) => p.id === l.id && !p.archived);
    if (!p) throw Error(l.name + ' ya no está disponible.');
    const stock = available(b, p);
    if (!Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > stock)
      throw Error(p.name + ' · ' + stock + ' de ' + l.qty + ' unidades disponibles.');
    return priced(b, p, l.qty);
  });
}
export function createOrder(b: Branch, channel: Channel, lines: Line[]) {
  if (channel === 'Tienda en línea') {
    const online = new Set(catalog(b).map((p) => p.id));
    if (!settings(b).open || lines.some((l) => !online.has(l.id)))
      throw Error('La tienda o el producto ya no están disponibles.');
  }
  const rows = quote(b, lines);
  if (rows.some((l, i) => l.price !== lines[i].price))
    throw Error('Los precios cambiaron. Vuelve a revisar el pedido.');
  const list = (b.customerOrders ??= []);
  const record: CustomerOrder = {
    id: list.reduce((n, x) => Math.max(n, x.id), 0) + 1,
    channel,
    lines: rows,
    total: amount(rows),
    status: 'Nuevo',
    at: Date.now(),
  };
  list.unshift(record);
  return record;
}

// Incoming orders are requests, not stock reservations. Preserve the original
// quoted prices, even if the merchant changed the catalog in the meantime.
export function importOrders(b: Branch, remote: RemoteOrder[]) {
  const list = b.customerOrders ?? [];
  const ids = new Set(list.map((o) => o.externalId));
  const incoming: CustomerOrder[] = [];
  for (const r of remote) {
    if (
      !r ||
      typeof r.id !== 'string' ||
      !/^[a-f0-9]{32}$/.test(r.id) ||
      !Number.isSafeInteger(r.at) ||
      !['WhatsApp', 'Tienda en línea'].includes(r.channel) ||
      !Array.isArray(r.lines) ||
      !r.lines.length ||
      r.lines.some(
        (l) =>
          !l ||
          !Number.isSafeInteger(l.id) ||
          typeof l.name !== 'string' ||
          !Number.isSafeInteger(l.qty) ||
          l.qty <= 0 ||
          !Number.isSafeInteger(l.price) ||
          l.price <= 0,
      ) ||
      new Set(r.lines.map((l) => l.id)).size !== r.lines.length ||
      !Number.isSafeInteger(amount(r.lines))
    )
      throw Error('Hay un pedido incompleto. Vuelve a sincronizar.');
    if (ids.has(r.id) || r.status === 'Entregado' || r.status === 'Cancelado') continue;
    ids.add(r.id);
    incoming.push({
      id: list.reduce((n, x) => Math.max(n, x.id), 0) + incoming.length + 1,
      externalId: r.id,
      channel: r.channel,
      at: r.at,
      status: r.status === 'En preparación' || r.status === 'Listo' ? r.status : 'Nuevo',
      lines: r.lines.map(({ id, name, price, qty }) => ({ id, name, price, qty })),
      total: amount(r.lines),
    });
  }
  if (incoming.length) b.customerOrders = [...incoming, ...list].sort((a, b) => b.at - a.at);
  return incoming.length;
}
function assertActive(b: Branch, o: CustomerOrder) {
  if (!b.customerOrders?.includes(o) || finished(o) || o.ticket)
    throw Error('El pedido ya se cerró o pertenece a otra sucursal.');
}
export function reviewOrder(b: Branch, o: CustomerOrder) {
  try {
    const lines = quote(b, o.lines);
    return { lines, changed: lines.some((l, i) => l.price !== o.lines[i].price), error: '' };
  } catch (e) {
    return { lines: [], changed: false, error: (e as Error).message };
  }
}
export function reprice(b: Branch, o: CustomerOrder) {
  assertActive(b, o);
  o.lines = quote(b, o.lines);
  o.total = amount(o.lines);
}
export function move(b: Branch, till: Till, o: CustomerOrder, next: Stage): Sale | undefined {
  assertActive(b, o);
  if (next === 'Cancelado') {
    o.status = next;
    return;
  }
  if (states.indexOf(next) !== states.indexOf(o.status) + 1)
    throw Error('Revisa el estado actual del pedido.');
  const { lines, changed, error } = reviewOrder(b, o);
  if (error || changed || amount(lines) !== o.total)
    throw Error(error || 'Revisa el nuevo precio antes de continuar.');
  let sale: Sale | undefined;
  if (next === 'Entregado') {
    sale = checkout(b, till, lines, 'Efectivo', o.total);
    o.ticket = sale.id;
  }
  o.status = next;
  return sale;
}

export type Recommendation = {
  p: Product;
  sold: number;
  stock: number;
  pending: number;
  demand: number;
  suggested: number;
  qty: number;
  cost: number;
};
export function forecast(
  b: Branch,
  history: Sale[],
  data: Ledger,
  horizon: number,
  today = new Date(),
): Recommendation[] {
  const start = day(-13, today),
    end = day(1, today);
  const sales = new Map<number, number>(),
    orders = new Map<number, number>();
  for (const s of history) {
    if (s.returned || s.at < start || s.at >= end) continue;
    for (const l of s.lines) sales.set(l.id, (sales.get(l.id) ?? 0) + remaining(s, l));
  }
  for (const o of data.orders)
    if (o.status === 'Pendiente')
      for (const l of o.lines) orders.set(l.id, (orders.get(l.id) ?? 0) + l.qty);
  return b.products
    .filter((p) => !p.archived)
    .map((p) => {
      const sold = sales.get(p.id) ?? 0,
        pending = orders.get(p.id) ?? 0;
      const demand = Math.ceil((sold * horizon) / 14),
        stock = available(b, p, dateKey(today));
      const suggested = Math.max(0, demand - stock - pending);
      return { p, sold, stock, pending, demand, suggested, qty: suggested, cost: p.cost / 100 };
    })
    .sort((a, b) => b.suggested - a.suggested || b.sold - a.sold);
}
export function replenish(b: Branch, data: Ledger, supplier: string, rows: Recommendation[]) {
  if (rows.some((r) => !Number.isSafeInteger(r.qty) || r.qty < 0))
    throw Error('Usa cantidades enteras. Deja en cero para omitir.');
  const created = order(
    b,
    data,
    supplier,
    rows
      .filter((r) => r.qty > 0)
      .map((r) => ({
        id: r.p.id,
        name: r.p.name,
        qty: r.qty,
        cost: Math.round(r.cost * 100),
      })),
  );
  b.operations = data;
  return created;
}
