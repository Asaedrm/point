import {
  type Measured,
  unitField,
  lineAmount,
  displayQty,
  refundValue,
  remainingAmount,
  subtotal,
  fromBase,
} from './units';
import type { StocktakeFields } from './stocktake-model';
import { checkTicketLines } from './ticket-limits';
import type { Layaway } from './layaways';
import type { SalesTools } from './quotes-model';
import type { GrowthFields } from './growth-model';
import { stamp, type BenefitsFields } from './benefits-model';
import {
  teamDefaults,
  priced,
  available,
  pickLots,
  restoreLots,
  type Allocation,
  type StockFields,
} from './phase3';
import type { WalletLink, Warranty } from '../../wallet/src/types';
import catalog from '../../mobile/assets/catalog.json';

import type { OperationsData } from './operations-model';
import {
  methods,
  allocate,
  exchangePayments,
  netPayments,
  paymentLabel,
  validPayments,
  type Payments,
} from './payments';
export { methods, paymentsOf, netPayments } from './payments';
export type Product = (typeof catalog)[number] & Measured & {
  retail?: import('./retail-model').Retail;
  version?: number;
  archived?: boolean;
  pickupHeld?: number; // Total reserved, including terminalHeld.
  terminalHeld?: number;
  ownTerminalHeld?: number;
};
export type Line = Pick<Product, 'id' | 'price' | 'name' | 'unit'> & Warranty & {
  pack?:import('./units').PackLine;
  retail?:boolean;
  total?: number; // Exact credit for a partially returned measured line.
  qty: number;
  cost?: number;
  manualDiscount?: number;
  regularPrice?: number;
  promotion?: string;
  allocations?: Allocation[];
};
export const installationId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
export function phoneKey(raw: string) {
  if (!/^\+?[\d() .-]+$/.test(raw.trim())) return '';
  const digits = raw.replace(/\D/g, '');
  return /^\d{10}$/.test(digits) && !raw.trim().startsWith('+')
    ? '52' + digits
    : /^52\d{10}$/.test(digits) ||
        (raw.trim().startsWith('+') && /^[1-9]\d{7,14}$/.test(digits) && !digits.startsWith('52'))
      ? digits
      : '';
}
export const settlement = (difference: number) =>
  difference > 0 ? 'A cobrar' : difference < 0 ? 'A devolver' : 'Sin diferencia';
export type Refund = {
  creditReduction?: number;
  waivedReduction?: number;
  payments?: Payments;
  replacement?: number;
  difference?: number;
  at: number;
  box: string;
  lines: Line[];
  total: number;
};
export const isReceiptCode = (code: string) => /^PT1[A-F0-9]{32}$/i.test(code.trim());
export function assignReference(b: Branch, s: Sale) {
  const refs = (b.references ??= {});
  return (s.ref = refs[s.id] ??=
    'PT1' +
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase());
}
export type Sale = {
  containers?:import('./retail-model').ContainerSale[];
  depositTotal?:number;
  external?: import('./external-model').ExternalDraft;
  credit?: { id: number; due: string; original: number; outstanding: number; waived?: number; provisional?:string };
  // Local timestamp on the ledger, e.g. 2026-12-30T23:30:00.
  localAt?: string;
  sellerId?: string;
  walletLinked?: boolean;
  rewardStep?: number;
  layawayId?: number;
  deposit?: number;
  payments?: Payments;
  paymentRef?: string;
  id: number;
  at: number;
  lines: Line[];
  method: string;
  total: number;
  received: number;
  box: string;

  wallet?: WalletLink;

  exchangeOf?: number;
  allowance?: number;
  returned?: number;
  ref?: string;
  refunds?: Refund[];
};
export type Change = Measured & { at: number; name: string; qty: number; reason: string };
export type Till = { name: string; open: boolean; float: number; cash: number; shiftId?: string };
export type Paused = {
  sellerId?: string;
  walletLinked?: boolean;
  id: number;
  box: string;
  at: number;
  lines: Line[];
  wallet?: WalletLink;
};
export type Branch = OperationsData &
  SalesTools &
  StocktakeFields &
  GrowthFields &
  BenefitsFields &
  StockFields & {
    providers?: boolean;
    retail?:boolean;
    continuity?: boolean;
    shared?: boolean;
    localMovements?: import('./counter-model').CashMove[];
    localBatches?: (import('./counter-catalog').CatalogBatch & {products:Product[]})[];
    localRequests?: import('./counter-catalog').CatalogRequest[];
    lanActive?: boolean;
    layaways?: Layaway[];
    paused?: Paused[];
    lastPause?: number;
    name: string;
    products: Product[];
    boxes: Till[];
    sales: Sale[];
    changes: Change[];
    returns: Record<number, number>;
    references?: Record<number, string>;
    refunds?: Record<number, Refund[]>;
    demo: number;
    cuts: { at: number; name: string; expected: number; count: number }[];
  };
export function branch(name: string, demo = 0): Branch {
  return {
    name,
    demo,
    products: demo
      ? catalog.map((p) => ({ ...p, stock: demo === 2 ? Math.floor(p.stock * 0.65) : p.stock }))
      : [],
    boxes: [
      { name: 'Caja 01', open: !!demo, float: demo ? 100000 : 0, cash: 0 },
      ...(demo ? [{ name: 'Caja 02', open: false, float: 0, cash: 0 }] : []),
    ],
    sales: [],
    changes: [],
    cuts: [],
    returns: {},
  };
}
export function initial() {
  return {
    ...teamDefaults(),
    anchor: Date.now(),
    branches: [branch('Sucursal Centro', 1), branch('Sucursal Norte', 2)],
    active: 0,
    till: 0,
  };
}
// Older demo versions embedded contact details in the register and receipt copies.
// Only keep the delivery token needed to synchronize an exchange or refund.
export function readRegister(raw: string | null): ReturnType<typeof initial> {
  if (!raw) return initial();
  const state = { ...teamDefaults(), ...JSON.parse(raw) };
  delete state.clients;
  for (const branch of state.branches) {
    const costs = new Map(branch.products.map((p: Product) => [p.id, p.cost]));
    for (const ticket of branch.paused ?? []) {
      if (ticket.wallet) ticket.wallet = { token: ticket.wallet.token };
    }
    for (const sale of branch.sales) {
      for (const item of sale.lines) item.cost ??= costs.get(item.id);
      for (const key of ['client', 'customerId', 'customer', 'printedName', 'phone']) delete sale[key];
      if (sale.wallet) sale.wallet = { token: sale.wallet.token };
    }
  }
  return state;
}
export const cents = (v: number) => Math.round(v * 100);
export const amount = (lines: Line[]) => lines.reduce((v, l) => v + lineAmount(l), 0);
export const sum = (sales: Sale[]) => sales.reduce((v, s) => v + s.total, 0);
export const day = (offset = 0, base = new Date()) =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset).getTime();
const formatter = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
export const money = (n: number) => formatter.format(n / 100);
export const normalized = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
export const line = (p: Product, qty = 1): Line => ({
  id: p.id,
  ...unitField(p),
  name: p.name,
  price: p.price,
  cost: p.cost,
  qty,
});

// The fixture is regenerated from its original timestamp, so local storage only holds user actions.
export function sampleSales(b: Branch, anchor: number): Sale[] {
  if (!b.demo) return [];
  const history: Sale[] = [];
  let seed = 43 + b.demo;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const date = new Date(anchor);
  const counts = [94, 75, 63, 90, 52, 61, 34, 67, 49, 35, 59, 31, 42, 22];
  for (let ago = 0; ago < 63; ago++) {
    const start = day(-ago, date);
    const count = Math.round((counts[ago] ?? 35 + random() * 40) * (b.demo === 1 ? 1 : 0.62));
    for (let i = 0; i < count; i++) {
      const id = 9000 - ago * 120 - i;
      const lines = [
        line(catalog[Math.floor(random() ** 1.95 * catalog.length)], 1 + Math.floor(random() * 4)),
      ];
      const other = catalog[Math.floor(random() * catalog.length)];
      if (other.id !== lines[0].id && random() < 0.7)
        lines.push(line(other, 1 + Math.floor(random() * 3)));
      const m = random(),
        total = amount(lines);
      const end = ago ? start + 21 * 3600000 : anchor;
      const at = Math.round(end - ((end - start) * 0.62 * (i + 1)) / count);
      history.push({
        id,
        sellerId: String(3 - (id % 3)),
        at,
        lines,
        total,
        received: total,
        method: methods[m < 0.54 ? 0 : m < 0.84 ? 1 : 2],

        box: i % 3 ? 'Caja 01' : 'Caja 02',
        returned: b.returns[id],
        ref: b.references?.[id],
        refunds: b.refunds?.[id],
      });
    }
  }
  return history;
}
export function change(b: Branch, p: Product, qty: number, reason: string, at = Date.now()) {
  if (!Number.isSafeInteger(qty) || p.stock + qty < 0 || p.stock + qty > 999999)
    throw Error('Cantidad no válida para las existencias actuales');
  p.stock += qty;
  b.changes.unshift({ at, name: p.name, qty, reason, ...unitField(p) });
}
export function hold(b: Branch, box: Till, cart: Line[], wallet?: WalletLink) {
  checkTicketLines(cart);
  if (!cart.length) throw Error('Agrega productos antes de pausar.');
  const id = (b.lastPause = (b.lastPause ?? 0) + 1);
  const ticket: Paused = { id, at: Date.now(), box: box.name, lines: structuredClone(cart) };
  if (wallet) ticket.wallet = { token: wallet.token };
  (b.paused ??= []).unshift(ticket);
  return ticket;
}

export function inspectHold(b: Branch, paused: Paused, discounts = true) {
  const lines: Line[] = [];
  const problems: string[] = [];
  let updated = false;
  for (const l of paused.lines) {
    const product = b.products.find((p) => p.id === l.id && !p.archived);
    const stock = product ? available(b, product) : 0;
    if (stock < l.qty)
      problems.push(
        l.name + ' · ' + displayQty(l, stock) + ' de ' + displayQty(l, l.qty) + ' disponibles',
      );
    if (product && stock > 0) {
      const current = priced(b, product, Math.min(l.qty, stock), discounts ? l.manualDiscount : undefined);
      if (current.price !== l.price) updated = true;
      lines.push(current);
    }
  }
  return { lines, problems, updated };
}

export function checkout(
  b: Branch,
  box: Till,
  cart: Line[],
  method: string,
  received: number,
  parts?: Payments,
  approvedTerminal = false,
) {
  checkTicketLines(cart);
  const total = amount(cart);
  if (!box.open || !b.boxes.includes(box)) throw Error('Abre la caja antes de cobrar');
  if (!cart.length || !Number.isSafeInteger(received) || received < total)
    throw Error('El importe recibido es insuficiente');
  const payments = parts ?? { [method]: total };
  if (
    !validPayments(payments, total) ||
    paymentLabel(payments) !== method ||
    (received > total && !payments['Efectivo'])
  )
    throw Error('Revisa los importes por método de pago.');
  const products = cart.map((l) => b.products.find((p) => !p.archived && p.id === l.id));
  if (
    new Set(products).size !== cart.length ||
    cart.some(
      (l, i) =>
        !products[i] ||
        l.unit !== products[i]!.unit ||
        lineAmount(l) < 1 ||
        l.price !== priced(b, products[i]!, l.qty, l.manualDiscount).price ||
        l.qty > available(b, products[i]!) + (approvedTerminal ? products[i]!.ownTerminalHeld ?? 0 : 0) ||
        !Number.isInteger(l.qty) ||
        l.qty <= 0,
    )
  )
    throw Error('Revisa las cantidades y el stock del ticket');
  const sale: Sale = {
    id: b.sales.reduce((n, s) => Math.max(n, s.id), 9000) + 1,
    at: Date.now(),
    box: box.name,

    lines: cart.map((l, i) => priced(b, products[i]!, l.qty, l.manualDiscount)),
    payments: { ...payments },
    method,
    total,
    received,
  };
  stamp(b, sale);
  assignReference(b, sale);
  sale.lines.forEach((l, i) => {
    const product = products[i]!;
    if (approvedTerminal && product.ownTerminalHeld) {
      // The provider confirmed this exact basket. Consume its reservation
      // without freeing any other cashier's or pickup order's units.
      const used = Math.min(l.qty, product.ownTerminalHeld);
      product.pickupHeld = Math.max(0, (product.pickupHeld ?? 0) - used);
      product.terminalHeld = Math.max(0, (product.terminalHeld ?? 0) - used);
      product.ownTerminalHeld -= used;
    }
    const lots = pickLots(b, product, l.qty);
    if (lots.length) l.allocations = lots;
    change(b, products[i]!, -l.qty, 'Venta #' + sale.id, sale.at);
  });
  box.cash += payments['Efectivo'] ?? 0;
  b.sales.unshift(sale);
  return sale;
}
export const credited = (s: Sale) =>
  s.returned ? s.total : (s.refunds ?? []).reduce((v, r) => v + r.total, 0);
export const rewardPoints = (s: Sale) =>
  !s.credit && (s.wallet || s.walletLinked) && s.rewardStep
    ? Math.max(0, Math.floor((s.total - credited(s)) / s.rewardStep))
    : 0;
export const creditShare = (sale: Sale) =>
  sale.credit ? sale.credit.outstanding + (sale.credit.waived ?? 0) : 0;
export const creditBand = {method: 'Fiado', color: '#9b52bd', value: 0, pct: 0, offset: 0};
export const saleStatus = (s: Sale) =>
  s.credit && !s.returned
    ? s.credit.outstanding ? 'Por cobrar' : s.credit.waived ? 'Con ajuste' : 'Liquidado'
    : s.refunds?.some((r) => r.replacement)
    ? s.returned
      ? 'Con cambio'
      : 'Cambio parcial'
    : s.returned
      ? 'Devuelto'
      : credited(s)
        ? 'Devolución parcial'
        : s.exchangeOf
          ? 'Cambio #' + s.exchangeOf
          : 'Pagado';
export function remaining(s: Sale, l: Line) {
  return s.returned
    ? 0
    : l.qty - (s.refunds ?? []).reduce((v, r) => v + (r.lines.find((x) => x.id === l.id)?.qty ?? 0), 0);
}
export function refund(b: Branch, s: Sale, box: Till, requested?: Map<number, number>) {
  if (s.credit) throw Error('Para devolver una venta fiada necesitas conexión.');
  if (s.returned || b.returns[s.id]) throw Error('El ticket ya fue devuelto');
  if (!box.open || !b.boxes.includes(box)) throw Error('Abre la caja para devolver productos.');
  if (s.ref && b.references?.[s.id] !== s.ref) throw Error('Este ticket pertenece a otra sucursal.');
  if ((b.refunds?.[s.id]?.length ?? 0) !== (s.refunds?.length ?? 0))
    throw Error('El ticket cambió. Vuelve a escanearlo.');
  const lines: Line[] = [];
  let complete = true;
  for (const l of s.lines) {
    const left = remaining(s, l);
    const qty = requested ? (requested.has(l.id) ? requested.get(l.id)! : 0) : left;
    if (qty !== left) complete = false;
    if (qty === 0 && !requested?.has(l.id)) continue;
    const p = b.products.find((p) => p.id === l.id);
    if (
      !Number.isSafeInteger(qty) ||
      qty < 1 ||
      qty > left ||
      !p ||
      !Number.isSafeInteger(p.stock + qty) ||
      p.stock + qty > 999999
    )
      throw Error('Revisa los productos y las unidades disponibles para devolver.');
    const credit = refundValue(l, left, qty);
    if (credit <= 0 || (left > qty && remainingAmount(l,left-qty) === 0))
      throw Error('El importe es menor a un centavo. Cambia la cantidad o devuelve toda la línea.');
    lines.push({ ...l, qty, ...(l.unit || l.pack ? { total: credit } : {}) });
  }
  if (!lines.length || (requested && lines.length !== requested.size))
    throw Error('Elige productos de este ticket.');
  const total = lines.reduce((sum, l) => sum + (l.total ?? lineAmount(l)), 0);
  const event: Refund = {
    at: Date.now(),
    box: box.name,
    lines,
    total,
    payments: allocate(netPayments(s), total),
  };
  for (const l of lines) {
    const p = b.products.find((p) => p.id === l.id)!;
    p.archived = false;
    const original = s.lines.find((o) => o.id === l.id)!;
    restoreLots(b, original, original.qty - remaining(s, original), l.qty);
    change(b, p, l.qty, 'Devolución #' + s.id + ' · ' + box.name, event.at);
  }
  box.cash -= event.payments!['Efectivo'] ?? 0;
  s.refunds = [...(s.refunds ?? []), event];
  (b.refunds ??= {})[s.id] = s.refunds;
  if (complete) s.returned = b.returns[s.id] = event.at;
  for (const c of b.claims ?? []) {
    if (
      c.ticket === s.id &&
      c.status === 'En revisión' &&
      !s.lines.some((l) => l.id === c.productId && remaining(s, l))
    ) {
      c.status = 'Producto devuelto';
      c.closed = event.at;
    }
  }
  return event;
}
// Validate the entire replacement before returning any units. The two movements
// are persisted together and leave the live POS cart untouched.
export function exchange(b: Branch, s: Sale, box: Till, picked: Map<number, number>, next: Line[]) {
  checkTicketLines(next);
  const lines = next.map((l) => {
    const p = b.products.find((p) => !p.archived && p.id === l.id);
    if (
      !p ||
      p.unit !== l.unit ||
      lineAmount(l) < 1 ||
      priced(b, p, l.qty).price !== l.price ||
      !Number.isSafeInteger(l.qty) ||
      l.qty < 1 ||
      l.qty > available(b, p)
    )
      throw Error('Revisa precios y existencias de los productos nuevos.');
    return priced(b, p, l.qty);
  });
  if (
    !lines.length ||
    new Set(lines.map((l) => l.id)).size !== lines.length ||
    !Number.isSafeInteger(amount(lines))
  )
    throw Error('Agrega un producto nuevo válido.');
  const event = refund(b, s, box, picked);
  const replacement = exchangePayments(event.payments!, amount(lines) - event.total, s.method);
  const ticket = checkout(b, box, lines, paymentLabel(replacement), amount(lines), replacement);

  if (s.wallet) ticket.wallet = s.wallet;
  if (s.walletLinked) ticket.walletLinked = true;

  ticket.exchangeOf = s.id;
  ticket.allowance = event.total;
  event.replacement = ticket.id;
  event.difference = ticket.total - event.total;
  return event;
}
export function overview(history: Sale[], products: Product[], days: number, today = new Date()) {
  const sales = history
    .filter((s) => !s.returned)
    .map((s) =>
      s.refunds?.length
        ? {
            ...s,
            payments: netPayments(s),
            total: s.total - credited(s),
            lines: s.lines.map((l) => ({ ...l, qty: remaining(s, l) })),
          }
        : s,
    );
  const start = day(0, today);
  const range = (from: number, to = Infinity) => sales.filter((s) => s.at >= from && s.at < to);
  const current = range(start),
    yesterday = range(day(-1, today), start);
  const weekday = (today.getDay() + 6) % 7;
  const week = day(-weekday, today),
    month = day(1 - today.getDate(), today);
  const before = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const average = (list: Sale[]) => (list.length ? Math.round(sum(list) / list.length) : 0);
  function stat(label: string, value: number, prior: number, vs: string) {
    return { label, value, vs, pct: prior ? Math.round((value / prior - 1) * 1000) / 10 : null };
  }
  const stats = [
    stat('Ventas de hoy', sum(current), sum(yesterday), 'vs. ayer'),
    stat(
      'Esta semana',
      sum(range(week)),
      sum(range(day(-weekday - 7, today), day(-6, today))),
      'vs. sem. anterior',
    ),
    stat(
      'Este mes',
      sum(range(month)),
      sum(range(+before, Math.min(month, day(today.getDate(), before)))),
      'vs. mes anterior',
    ),
    stat('Ticket promedio', average(current), average(yesterday), 'vs. ayer'),
  ];
  const points = Array.from({ length: days }, (_, i) => {
    const offset = 1 - days + i;
    const value = (d: number) => sum(range(day(d, today), day(d + 1, today)));
    return { at: day(offset, today), now: value(offset), previous: value(offset - days) };
  });
  const total = sum(current);
  let offset = 0;
  const payments = methods.map((method, i) => {
    const value = current.reduce(
      (v, s) => v + (s.payments?.[method] ?? (s.method === method ? s.total : 0)),
      0,
    );
    const pct = total ? (value / total) * 100 : 0;
    const entry = { method, value, pct, offset, color: ['#3564f5', '#20b8a3', '#ffb553', '#53647c'][i] };
    offset += pct;
    return entry;
  });
  const deferred = current.reduce((sum, sale) => sum + creditShare(sale), 0);
  if (deferred) payments.push({...creditBand, value: deferred, pct: total ? 100 * deferred / total : 0, offset});
  const recent = range(points[0].at);
  const leaders = products
    .map((p) => {
      let qty = 0,
        value = 0;
      for (const s of recent)
        for (const l of s.lines)
          if (l.id === p.id) {
            qty += l.qty;
            value += lineAmount(l);
          }
      return { p, qty, value };
    })
    .filter((r) => r.qty)
    .sort((a, b) => fromBase(b.p, b.qty) - fromBase(a.p, a.qty));
  return {
    stats,
    points,
    ...salesChart(points),
    payments,
    count: current.length,
    leaders,
    total,
  };
}

export function salesChart(points: { now: number; previous: number }[]) {
  const days = points.length;
  const maximum = Math.max(100, ...points.flatMap((p) => [p.now, p.previous]));
  const scale = 10 ** Math.floor(Math.log10(maximum / 4));
  const top = Math.ceil(maximum / 4 / scale) * scale * 4;
  function curve(field: 'now' | 'previous') {
    const dx = 600 / (days - 1);
    const heights = points.map((p) => 196 * (1 - p[field] / top));
    const slopes = heights.map((h, i) => {
      const a = h - heights[i - 1],
        b = heights[i + 1] - h;
      if (i === 0) return b;
      if (i === days - 1) return a;
      return a * b > 0 ? (2 * a * b) / (a + b) : 0;
    });
    return points
      .map((p, i) => {
        const next = heights[i],
          x = i * dx;
        const part = !i
          ? 'M0 ' + next
          : 'C' +
            (x - (2 * dx) / 3) +
            ' ' +
            (heights[i - 1] + slopes[i - 1] / 3) +
            ' ' +
            (x - dx / 3) +
            ' ' +
            (next - slopes[i] / 3) +
            ' ' +
            x +
            ' ' +
            next;

        return part;
      })
      .join(' ');
  }
  return { top, current: curve('now'), previous: curve('previous') };
}
