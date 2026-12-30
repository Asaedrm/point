import { type Measured, unitField, lineAmount, subtotal } from './units';
import type { Branch, Line, Product, initial } from './model';

import { canVisit, permits, type Permission } from './permissions';

export type Role = 'Propietario' | 'Encargado' | 'Cajero';
export type Employee = { id: number; name: string; role: Role; active: boolean; permissions?: Permission[] };
export type AuditEntry = {
  at: number;
  actor: string;
  branch: string;
  box: string;
  action: string;
  detail: string;
};
export type Approval = {
  id: number;
  branch: string;
  box: string;
  ticket: number;
  actor: string;
  actorId?: number;
  at: number;
  status: 'Pendiente' | 'Aprobada' | 'Rechazada' | 'Usada';
};
export type Invoice = { id: number; ticket: number; at: number; total: number };
export type Promotion = {
  id: number;
  name: string;
  productId: number;
  percent: number;
  min: number;
  start: string;
  end: string;
  active: boolean;
};
export type Lot = {
  id: number;
  productId: number;
  code: string;
  expiry: string;
  qty: number;
  cost?: number;
};
export type Waste = Measured & {
  at: number;
  productId: number;
  name: string;
  lot: string;
  qty: number;
  cost: number;
  reason: string;
};
export type StockFields = {
  lots?: Lot[];
  waste?: Waste[];
  promotions?: Promotion[];
  invoices?: Invoice[];
};
type State = ReturnType<typeof initial>;
export function teamDefaults() {
  const team: Employee[] = [
    { id: 1, name: 'Ana Martínez', role: 'Propietario', active: true },
    { id: 2, name: 'Omar Luna', role: 'Encargado', active: true },
    { id: 3, name: 'Sofía Cruz', role: 'Cajero', active: true },
  ];
  return { team, operator: 1, audit: [] as AuditEntry[], requests: [] as Approval[] };
}
export function operator(state: State): Employee {
  return (
    state.team.find((e) => e.active && e.id === state.operator) ??
    state.team.find((e) => e.active && e.role === 'Propietario')!
  );
}
export function allowed(role: Role, page: string, permissions?: Permission[]) {
  return canVisit({role, permissions}, page);
}
export function logEvent(state: State, action: string, detail: string) {
  const b = state.branches[state.active];
  state.audit.unshift({
    at: Date.now(),
    actor: operator(state).name,
    box: b.boxes[state.till].name,
    branch: b.name,
    action,
    detail,
  });
}
export function approvalFor(state: State, ticket: number) {
  const b = state.branches[state.active];
  return state.requests.find(
    (r) =>
      r.ticket === ticket &&
      r.branch === b.name &&
      r.actorId === state.operator &&
      r.box === b.boxes[state.till].name,
  );
}
export function requestApproval(state: State, ticket: number) {
  const b = state.branches[state.active];
  const existing = approvalFor(state, ticket);
  if (
    permits(operator(state), 'refunds') ||
    (existing && ['Pendiente', 'Aprobada'].includes(existing.status))
  )
    throw Error('Ya hay una solicitud activa.');
  const request: Approval = {
    id: state.requests.reduce((n, x) => Math.max(n, x.id), 0) + 1,
    at: Date.now(),
    branch: b.name,
    box: b.boxes[state.till].name,
    ticket,
    actor: operator(state).name,
    actorId: state.operator,
    status: 'Pendiente',
  };
  state.requests.unshift(request);
  logEvent(state, 'Solicitud de devolución', 'Ticket #' + ticket);
}
export function resolveApproval(state: State, request: Approval, approve: boolean) {
  if (
    operator(state).role !== 'Propietario' ||
    !state.requests.includes(request) ||
    request.status !== 'Pendiente'
  )
    throw Error('No puedes resolver esta solicitud.');
  request.status = approve ? 'Aprobada' : 'Rechazada';
  logEvent(
    state,
    'Solicitud ' + request.status.toLowerCase(),
    request.actor + ' · ' + request.branch + ' · ' + request.box + ' · #' + request.ticket,
  );
}
export function dateKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}
function validDate(value: string) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && dateKey(new Date(value + 'T12:00:00')) === value;
}
function product(b: Branch, id: number) {
  const p = b.products.find((p) => p.id === id && !p.archived);
  if (!p) throw Error('El producto no está disponible.');
  return p;
}
export function savePromotion(b: Branch, p: Promotion) {
  product(b, p.productId);
  if (
    !p.name.trim() ||
    !Number.isInteger(p.percent) ||
    p.percent < 1 ||
    p.percent > 99 ||
    !Number.isSafeInteger(p.min) ||
    p.min < 1 ||
    !validDate(p.start) ||
    !validDate(p.end) ||
    p.end < p.start
  )
    throw Error('Revisa el nombre, descuento, cantidad mínima y vigencia.');
  const list = (b.promotions ??= []);
  if (p.id === 0)
    list.unshift({ ...p, name: p.name.trim(), id: list.reduce((n, x) => Math.max(n, x.id), 0) + 1 });
  else {
    const current = list.find((v) => v.id === p.id);
    if (!current) throw Error('Promoción no encontrada.');
    Object.assign(current, p, { name: p.name.trim() });
  }
}
export function offer(b: Branch, p: Product, qty: number, today = dateKey()) {
  let best: Promotion | undefined;
  for (const promo of b.promotions ?? []) {
    if (
      promo.productId === p.id &&
      promo.active &&
      promo.start <= today &&
      promo.end >= today &&
      promo.min <= qty &&
      (!best || best.percent < promo.percent)
    )
      best = promo;
  }
  return best;
}
export function priced(b: Branch, p: Product, qty = 1, manualDiscount?: number): Line {
  if (manualDiscount !== undefined && (!Number.isInteger(manualDiscount) || manualDiscount < 1 || manualDiscount > 99))
    throw Error('Indica un descuento entero entre 1 y 99 %.');
  const promo = offer(b, p, qty);
  const price = promo ? Math.max(1, Math.round((p.price * (100 - promo.percent)) / 100)) : p.price;
  return {
    id: p.id,
    ...unitField(p),
    name: p.name,
    qty,
    price: manualDiscount ? Math.max(1, Math.round((price * (100 - manualDiscount)) / 100)) : price,
    cost: p.cost,
    ...(promo && price < p.price ? { regularPrice: p.price, promotion: promo.name } : {}),
    ...(manualDiscount ? {
      manualDiscount, regularPrice: p.price,
      promotion: [promo?.name, 'Descuento manual ' + manualDiscount + ' %'].filter(Boolean).join(' · '),
    } : {}),
  };
}
export const savings = (cart: Line[]) =>
  cart.reduce((v, l) => v + (subtotal(l, l.qty, l.regularPrice ?? l.price) - lineAmount(l)), 0);
export function available(b: Branch, p: Product, today = dateKey()) {
  return (
    p.stock -
    (p.pickupHeld ?? 0) -
    (b.lots ?? []).reduce((v, l) => v + (l.productId === p.id && l.expiry < today ? l.qty : 0), 0)
  );
}
export function untracked(b: Branch, p: Product) {
  return p.stock - (b.lots ?? []).reduce((v, l) => v + (l.productId === p.id ? l.qty : 0), 0);
}
export function addLot(b: Branch, productId: number, code: string, expiry: string, qty: number) {
  const p = product(b, productId);
  code = code.trim().toUpperCase();
  if (!code || !validDate(expiry) || !Number.isSafeInteger(qty) || qty < 1 || qty > untracked(b, p))
    throw Error('Revisa lote, fecha y unidades sin asignar.');
  const lots = (b.lots ??= []);
  if (lots.some((l) => l.productId === productId && l.code === code))
    throw Error('Ya existe este lote para el producto.');
  lots.unshift({
    id: lots.reduce((n, x) => Math.max(n, x.id), 0) + 1,
    productId,
    code,
    expiry,
    qty,
    cost: p.cost,
  });
}
export function writeOff(b: Branch, productId: number, lotId: number, qty: number, reason: string) {
  const p = product(b, productId);
  const lot = b.lots?.find((l) => l.id === lotId && l.productId === p.id);
  if (
    (lotId !== 0 && !lot) ||
    !reason.trim() ||
    !Number.isSafeInteger(qty) ||
    qty < 1 ||
    qty > p.stock - (p.pickupHeld ?? 0) ||
    qty > (lot?.qty ?? untracked(b, p))
  )
    throw Error('Revisa el motivo y la cantidad disponible.');
  if (lot) lot.qty -= qty;
  p.stock -= qty;
  const at = Date.now();
  (b.waste ??= []).unshift({
    at,
    productId,
    name: p.name,
    ...unitField(p),
    lot: lot?.code ?? 'Sin lote',
    qty,
    cost: lot?.cost ?? p.cost,
    reason: reason.trim(),
  });
  b.changes.unshift({
    at,
    name: p.name,
    ...unitField(p),
    qty: -qty,
    reason: 'Merma · ' + (lot?.code ?? 'Sin lote') + ' · ' + reason.trim(),
  });
}

// FEFO. Missing portions of this allocation represent unlabelled units.
export type Allocation = { id: number; qty: number };
export function pickLots(b: Branch, p: Product, n: number, date = dateKey()): Allocation[] {
  if (n > available(b, p, date)) throw Error('Unidades insuficientes sin caducar.');
  const parts: Allocation[] = [];
  const lots = (b.lots ?? [])
    .filter((l) => l.productId === p.id && l.qty && l.expiry >= date)
    .sort((x, y) => x.expiry.localeCompare(y.expiry));
  for (const l of lots) {
    if (!n) break;
    const qty = Math.min(l.qty, n);
    l.qty -= qty;
    n -= qty;
    parts.push({ id: l.id, qty });
  }
  return parts;
}
export function restoreLots(b: Branch, line: Line, skip: number, count: number) {
  for (const part of line.allocations ?? []) {
    const take = Math.min(Math.max(0, part.qty - skip), count);
    const lot = b.lots?.find((l) => l.id === part.id && l.productId === line.id);
    if (lot) lot.qty += take;
    count -= take;
    skip = Math.max(0, skip - part.qty);
    if (!count) break;
  }
}
