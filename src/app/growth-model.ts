import { fromBase, displayQty, lineAmount, unitField } from './units';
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
import { byBarcode } from './stocktake-model';
import { checkTicketLines } from './ticket-limits';

export type Channel = 'WhatsApp' | 'Tienda en línea';
export const states = ['Nuevo', 'En preparación', 'Listo', 'Entregado', 'Cancelado'] as const;
export type Stage = (typeof states)[number];
export type CustomerOrder = {
  window?: number;
  repeated?: boolean;
  pickup?: string;
  id: number;
  at: number;
  externalId?: string;
  channel: Channel;
  status: Stage;
  lines: Line[];
  total: number;
  ticket?: number;
  pickupScans?: PickupScan[];
};
export type PickupScan = { code: string; qty: number };
export class PickupCounter {
  private readonly counts = new Map<number, PickupScan>();
  constructor(readonly order: CustomerOrder) {}
  count(id: number) {
    return this.counts.get(id)?.qty ?? 0;
  }
  get complete() {
    return this.order.lines.every((l) => this.count(l.id) === l.qty);
  }
  scan(b: Branch, raw: string) {
    const p = byBarcode(b.products, raw);
    const line = p && this.order.lines.find((l) => l.id === p.id);
    if (!p || !line) throw Error('Este producto no pertenece al pedido.');
    if (this.count(p.id) >= line.qty)
      throw Error('Ya verificaste todas las unidades de ' + p.name + '.');
    const qty = this.count(p.id) + 1;
    this.counts.set(p.id, { code: raw.trim(), qty });
    return { name: p.name, qty };
  }
  finish(b: Branch, order: CustomerOrder) {
    if (order !== this.order || !this.complete) throw Error('Escanea todas las unidades del pedido.');
    for (const [id, { code }] of this.counts) {
      if (byBarcode(b.products, code)?.id !== id) throw Error('Cambió el código. Vuelve a verificar.');
    }
    return [...this.counts.values()];
  }
}
export type GrowthFields = {
  customerOrders?: CustomerOrder[];
  storefront?: {
    hidden: number[];
    visible?: number[];
    open: boolean;
    pickup: string;
    published?: boolean;
  };
};

export const finished = (o: CustomerOrder) => o.status === 'Entregado' || o.status === 'Cancelado';
export function settings(b: Branch): NonNullable<GrowthFields['storefront']> {
  return b.storefront ?? { hidden: [], open: true, pickup: 'Recoge en mostrador y paga en efectivo.' };
}
export function excludedProducts(b: Branch) {
  const { hidden, visible } = settings(b);
  const excluded = new Set(hidden);
  if (visible) {
    const selected = new Set(visible);
    for (const p of b.products) if (!selected.has(p.id)) excluded.add(p.id);
  }
  return excluded;
}
export function catalog(b: Branch) {
  const hidden = excludedProducts(b);
  return b.products.filter(
    (p) => !p.archived && !!p.code && !p.unit && !hidden.has(p.id) && available(b, p) > 0,
  );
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

function quote(b: Branch, lines: Line[], ownHold = false) {
  checkTicketLines(lines);
  if (!lines.length || new Set(lines.map((l) => l.id)).size !== lines.length)
    throw Error('Agrega al menos un producto y revisa las cantidades.');
  return lines.map((l) => {
    const p = b.products.find((p) => p.id === l.id && !p.archived);
    if (!p) throw Error(l.name + ' ya no está disponible.');
    const forPickup = Math.max(0, (p.pickupHeld ?? 0) - (p.terminalHeld ?? 0));
    const stock = available(b, p) + (ownHold ? Math.min(l.qty, forPickup) : 0);
    if (l.unit !== p.unit || !Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > stock)
      throw Error(
        p.name + ' · ' + displayQty(p, stock) + ' de ' + displayQty(p, l.qty) + ' disponibles.',
      );
    const valid = priced(b, p, l.qty);
    if (lineAmount(valid) < 1)
      throw Error('Aumenta la cantidad de ' + p.name + ' para cobrar al menos un centavo.');
    return valid;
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

// The register reserves units once staff accepts a request for preparation.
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
      ...(r.window ? {window:r.window, repeated:r.repeated, pickup:r.pickup} : {}),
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
function held(o: CustomerOrder) {
  return o.channel === 'Tienda en línea' && (o.status === 'En preparación' || o.status === 'Listo');
}
function adjustHeld(b: Branch, o: CustomerOrder, direction: number) {
  for (const l of o.lines) {
    const p = b.products.find((p) => p.id === l.id);
    if (p) p.pickupHeld = Math.max(p.terminalHeld ?? 0, (p.pickupHeld ?? 0) + direction * l.qty);
  }
}
export function reviewOrder(b: Branch, o: CustomerOrder) {
  try {
    const lines = quote(b, o.lines, held(o));
    return { lines, changed: lines.some((l, i) => l.price !== o.lines[i].price), error: '' };
  } catch (e) {
    return { lines: [], changed: false, error: (e as Error).message };
  }
}
export function reprice(b: Branch, o: CustomerOrder) {
  assertActive(b, o);
  o.lines = quote(b, o.lines, held(o));
  o.total = amount(o.lines);
}
export function move(
  b: Branch,
  till: Till,
  o: CustomerOrder,
  next: Stage,
  counter?: PickupCounter,
): Sale | undefined {
  assertActive(b, o);
  if (next === 'Cancelado') {
    if (held(o)) adjustHeld(b, o, -1);
    o.status = next;
    return;
  }
  if (states.indexOf(next) !== states.indexOf(o.status) + 1)
    throw Error('Revisa el estado actual del pedido.');
  const { lines, changed, error } = reviewOrder(b, o);
  if (error || changed || amount(lines) !== o.total)
    throw Error(error || 'Revisa el nuevo precio antes de continuar.');
  let sale: Sale | undefined;
  if (next === 'En preparación' && o.channel === 'Tienda en línea') adjustHeld(b, o, 1);
  if (next === 'Entregado') {
    if (held(o)) {
      if (!counter) throw Error('Verifica los productos antes de entregar.');
      const scans = counter.finish(b, o);
      adjustHeld(b, o, -1);
      try {
        sale = checkout(b, till, lines, 'Efectivo', o.total);
      } catch (error) {
        adjustHeld(b, o, 1);
        throw error;
      }
      o.pickupScans = scans;
    } else sale = checkout(b, till, lines, 'Efectivo', o.total);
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
    .sort(
      (a, b) =>
        fromBase(b.p, b.suggested) - fromBase(a.p, a.suggested) ||
        fromBase(b.p, b.sold) - fromBase(a.p, a.sold),
    );
}
// The API ranks at most 500 products. Never label a shortened, stale or
// internally inconsistent projection as complete.
export function confirmedForecast(b: Branch, days: number, raw: any): Recommendation[] {
  const products = new Map(b.products.filter((p) => !p.archived).map((p) => [p.id, p]));
  if (raw?.days !== days || !Array.isArray(raw.items) ||
      raw.items.length !== Math.min(500, products.size)) throw Error();
  return raw.items.map((row: any) => {
    const p = products.get(row?.id);
    if (!p || row.name !== p.name || row.cost !== p.cost || (row.unit ?? null) !== (p.unit ?? null))
      throw Error();
    products.delete(p.id);
    const { sold, pending, stock, demand, suggested } = row;
    if (![sold,pending,stock,demand,suggested].every(n => Number.isSafeInteger(n) && n >= 0) ||
        demand !== Math.ceil(sold * days / 14) || suggested !== Math.max(0, demand - stock - pending))
      throw Error();
    return { p, sold, stock, pending, demand, suggested, qty: suggested, cost: p.cost / 100 };
  });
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
        ...unitField(r.p),
        cost: Math.round(r.cost * 100),
      })),
  );
  b.operations = data;
  return created;
}
