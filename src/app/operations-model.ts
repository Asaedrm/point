import { type Measured, subtotal,remainingAmount } from './units';
import {
  type Branch,
  type Sale,
  change,
  day,
  methods,
  normalized,
  paymentsOf,
  remaining,
} from './model';

export type Supplier = { name: string; phone: string };
export type PurchaseLine = Measured & { id: number; name: string; qty: number; cost: number };
export type Purchase = {
  id: number;
  supplier: string;
  at: number;
  lines: PurchaseLine[];
  total: number;
  status: 'Pendiente' | 'Recibido' | 'Cancelado';
  closed?: number;
};
export const categories = ['Servicios', 'Transporte', 'Renta', 'Nómina', 'Insumos', 'Otros'];
type Expense = { category: string; concept: string; at: number; amount: number };
type Amounts = Record<string, number>;
export type Report = {
  ticket?: { id: number; box: string; amount: number };
  settled: boolean;
};
export type Review = {
  at: number;
  date: string;
  box: string;
  expected: Amounts;
  actual: Amounts;
  report?: Report;
};
export type Ledger = {
  suppliers: Supplier[];
  orders: Purchase[];
  expenses: Expense[];
  reviews: Review[];
};
export type OperationsData = { operations?: Ledger };

// Old registers and new, empty branches share the same storage format.
export function ledger(b: Branch, anchor: number): Ledger {
  const data: Ledger = b.operations ?? { suppliers: [], orders: [], expenses: [], reviews: [] };
  if (b.operations || !b.demo) return data;
  data.suppliers.push(
    { name: 'Distribuidora Centro', phone: '' },
    { name: 'Lácteos del Valle', phone: '' },
  );
  const milk = b.products.find((p) => p.id === 2 && !p.archived);
  if (milk) {
    order(
      b,
      data,
      data.suppliers[1].name,
      [{ id: milk.id, name: milk.name, qty: 24, cost: 1995 }],
      anchor,
    );
  }
  data.expenses.push(
    { category: 'Servicios', concept: 'Servicio de internet', at: anchor, amount: 45000 },
    { category: 'Transporte', concept: 'Flete de mercancía', at: anchor, amount: 18000 },
  );
  return data;
}

export function addSupplier(data: Ledger, name: string, phone: string) {
  name = name.trim().replace(/\s+/g, ' ');
  phone = phone.trim();
  if (!name || name.length > 80) throw Error('Escribe el nombre del proveedor.');
  if (data.suppliers.some((s) => normalized(s.name) === normalized(name)))
    throw Error('Ya tienes un proveedor con ese nombre.');
  if (phone && (!/^\+?[\d() .-]+$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g, ''))))
    throw Error('Revisa el teléfono del proveedor o deja el campo vacío.');
  data.suppliers.unshift({ name, phone });
}

function validateOrder(b: Branch, lines: PurchaseLine[]) {
  if (!lines.length || new Set(lines.map((l) => l.id)).size !== lines.length)
    throw Error('Agrega al menos un producto y revisa que no haya duplicados.');
  let total = 0;
  const products = lines.map((l) => {
    const p = b.products.find((p) => p.id === l.id && !p.archived);
    if (!p) throw Error(l.name + ' ya no está disponible. Revisa el inventario.');
    const value = subtotal(p, l.qty, l.cost);
    total += value;
    if (
      p.unit !== l.unit ||
      value < 1 ||
      p.stock + l.qty > 999999 ||
      !Number.isSafeInteger(l.qty) ||
      l.qty < 1 ||
      !Number.isSafeInteger(l.cost) ||
      l.cost < 1 ||
      !Number.isSafeInteger(p.stock + l.qty) ||
      !Number.isSafeInteger(total)
    )
      throw Error('Revisa la cantidad y el costo de ' + p.name + '.');
    return p;
  });
  return { total, products };
}

export function order(
  b: Branch,
  data: Ledger,
  supplier: string,
  lines: PurchaseLine[],
  at = Date.now(),
) {
  if (!data.suppliers.some((s) => s.name === supplier)) throw Error('Elige un proveedor.');
  const { total, products } = validateOrder(b, lines);
  const purchase: Purchase = {
    id: data.orders.reduce((n, x) => Math.max(n, x.id), 1000) + 1,
    at,
    supplier,
    total,
    status: 'Pendiente',
    lines: lines.map((l, i) => ({ ...l, name: products[i].name })),
  };
  data.orders.unshift(purchase);
  return purchase;
}

export function closeOrder(b: Branch, data: Ledger, purchase: Purchase, receive: boolean) {
  if (!data.orders.includes(purchase) || purchase.status !== 'Pendiente')
    throw Error('Este pedido ya se procesó o pertenece a otra sucursal.');
  const now = Date.now();
  if (receive) {
    // Validate all rows before changing the first stock balance.
    const { total, products } = validateOrder(b, purchase.lines);
    if (purchase.total !== total) throw Error('El total del pedido cambió.');
    const previous = new Map(products.map((p) => [p.id, p.cost]));
    for (const sale of b.sales) {
      for (const l of sale.lines) if (previous.has(l.id)) l.cost ??= previous.get(l.id);
    }
    purchase.lines.forEach((l, i) => {
      products[i].cost = l.cost;
      change(b, products[i], l.qty, 'Compra #' + purchase.id + ' · ' + purchase.supplier, now);
    });
  }
  purchase.status = receive ? 'Recibido' : 'Cancelado';
  purchase.closed = now;
}

export function expense(data: Ledger, category: string, concept: string, amount: number) {
  concept = concept.trim();
  if (!categories.includes(category) || !concept || concept.length > 100)
    throw Error('Revisa la categoría y el concepto del gasto.');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('Escribe un importe mayor a cero.');
  data.expenses.unshift({ at: Date.now(), category, concept, amount });
}

// Same attribution as the dashboard: returns reduce the original sale, including its cost.
export function financials(b: Branch, sales: Sale[], data: Ledger, month: boolean, now = new Date()) {
  const from = month ? day(1 - now.getDate(), now) : day(0, now);
  const end = day(1, now);
  const costs = new Map(b.products.map((p) => [p.id, p.cost]));
  let revenue = 0,
    cost = 0,
    count = 0;
  for (const sale of sales) {
    if (sale.at < from || sale.at >= end || sale.returned) continue;
    count++;
    for (const l of sale.lines) {
      const qty = remaining(sale, l);
      revenue += remainingAmount(l,qty);
      cost += subtotal(l, qty, l.cost ?? costs.get(l.id) ?? 0);
    }
  }
  const expenses = data.expenses.filter((e) => e.at >= from && e.at < end);
  const spending = expenses.reduce((a, e) => a + e.amount, 0);
  const waste = (b.waste ?? [])
    .filter((w) => w.at >= from && w.at < end)
    .reduce((v, w) => v + subtotal(w, w.qty, w.cost), 0);
  const rewards = (b.gifts ?? []).reduce((n, g) => n + (g.at >= from && g.at < end ? g.cost : 0), 0);
  const profit = revenue - cost - spending - waste - rewards;
  return {
    revenue,
    cost,
    expenses,
    spending,
    waste,
    rewards,
    profit,
    count,
    margin: revenue ? (100 * profit) / revenue : null,
  };
}

export function localDate(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

// Count both legs of exchanges. The refund belongs to the receiving till, even on a later day.
export function reconcile(
  sales: Sale[],
  date: string,
  box: string,
  reservations: Branch['layaways'] = [],
) {
  const start = new Date(date + 'T00:00:00'),
    end = day(1, start);
  const matches = (at: number, name: string) => (!box || box === name) && at >= +start && at < end;
  const expected: Amounts = Object.fromEntries(methods.map((m) => [m, 0]));
  let charges = 0,
    credits = 0;
  for (const sale of sales) {
    if (matches(sale.at, sale.box)) {
      // A credit ticket carries cumulative payments, but later instalments
      // belong to the till and day that received them, only known by the API.
      if (!sale.credit || sale.received) charges++;
      const payments = sale.credit ? { Efectivo: sale.received } : paymentsOf(sale);
      expected.Efectivo -= sale.deposit ?? 0;
      for (const method of methods) expected[method] += payments[method] ?? 0;
    }
    for (const event of sale.refunds ?? []) {
      if (!matches(event.at, event.box)) continue;
      if (!sale.credit || event.payments?.['Efectivo']) credits++;
      const payments = event.payments ? paymentsOf(event) : { [sale.method]: event.total };
      for (const method of methods) expected[method] -= payments[method] ?? 0;
    }
  }
  // Deposits and each instalment are counted on the till that collected them.
  // The final payment is included in its sale after subtracting prior deposits.
  for (const r of reservations) {
    for (const p of r.status === 'Liquidado' ? r.payments.slice(0, -1) : r.payments) {
      if (!matches(p.at, p.box)) continue;
      expected.Efectivo += p.amount;
      if (p.amount > 0) charges++;
      else credits++;
    }
  }
  return { expected, charges, credits };
}

// One missing bank deposit per demo day, chosen before filtering by till. This
// keeps the branch total equal to the sum of its individual till reports.
export function providerReport(
  sales: Sale[],
  data: Ledger,
  date: string,
  box: string,
  expected: Amounts,
) {
  const start = new Date(date + 'T00:00:00'),
    end = day(1, start);
  const candidate = sales.find(
    (s) =>
      s.id <= 9000 &&
      s.at >= +start &&
      s.at < end &&
      s.method === 'Tarjeta' &&
      !s.returned &&
      !s.refunds?.length,
  );
  const report: Report = { settled: true };
  const receipts = { ...expected };
  delete receipts.Efectivo;
  if (candidate && (!box || candidate.box === box)) {
    const { id, box: till, total } = candidate;
    report.ticket = { id, box: till, amount: total };
    report.settled = data.reviews.some((r) => r.report?.ticket?.id === id && r.report.settled);
    if (!report.settled) receipts.Tarjeta -= total;
  }
  return { receipts, report };
}

export function recordReview(
  data: Ledger,
  date: string,
  box: string,
  expected: Amounts,
  actual: Amounts,
  report?: Report,
  today = localDate(),
) {
  if (!date || date > today || localDate(new Date(date + 'T00:00:00')) !== date)
    throw Error('Selecciona una fecha válida hasta hoy.');
  if (methods.some((m) => !Number.isSafeInteger(actual[m])))
    throw Error('Completa los importes de todos los métodos.');
  data.reviews.unshift({
    at: Date.now(),
    date,
    box,
    expected: { ...expected },
    actual: { ...actual },
    report: report && { ...report },
  });
}
