import { type Measured, displayQty, fromBase, toBase, unitField, subtotal } from './units';
import { creditAmount } from './credit-model';
import { money, type Product, type Till } from './model';

export type Supplier = { id: number; name: string; phone: string };
type Item = Measured & { id: number; name: string; qty: number; cost: number; price: number };
export type Order = {
  id: number;
  at: number;
  version: number;
  supplierId: number;
  supplier: string;
  status: 'Pendiente' | 'Recibido' | 'Cancelado';
  total: number;
  received: number;
  paid: number;
  balance: number;
  due: string | null;
  legacy: boolean;
  lines: (Item & {
    received: number;
    pending: number;
    cancelled: number;
    orderedCost: number;
    marginDown: boolean;
    belowMargin?: boolean;
  })[];
};
export type SupplyAction = Measured & {
  kind: 'cut' | 'pay' | 'expiry' | 'stock';
  id: number;
  name: string;
  amount: number;
  qty: number;
  date: string;
  code?: string;
  min?: number;
  pending?: number;
};
export type SupplyList = {
  today: string;
  suppliers: Supplier[];
  orders: Order[];
  payable: number;
  overdue: number;
  actions?: SupplyAction[];
  next?: { section: number; id: number };
};
export type Delivery = {
  id: number;
  at: number;
  actor: string;
  action: 'receive' | 'pay' | 'cancel';
  amount: number;
  paid: number;
  balance: number;
  due: string | null;
  invoice: string;
  method: string;
  box: string;
  note: string;
  lines: (Item & { oldCost: number; marginDown: boolean; minMargin?: number; belowMargin?: string[] })[];
};
export type Detail = {
  today: string;
  order: Order;
  events: Delivery[];
  next?: number;
  debts: { id: number; invoice: string; due: string; balance: number }[];
};
export type PlanItem = Item & {
  stock: number;
  min: number;
  sold: number;
  pending: number;
  demand: number;
  suggested: number;
  total: number;
  margin: number;
  coverage: number | null;
  daysOut: number;
  supplierId: number | null;
  supplier: string | null;
  needsCost: boolean;
};
export type Group = {
  supplierId: number | null;
  supplier: string | null;
  total: number;
  lines: PlanItem[];
};
export type Plan = {
  today: string;
  budget: number;
  days: number;
  spent: number;
  remaining: number;
  items: PlanItem[];
  groups: Group[];
  truncated: boolean;
};
export type Draft = Item & { previousCost: number; limit?: number };
export type Payment = { method?: 'Caja' | 'Externo'; box?: string; shiftId?: string };
export type Budget = { budget: number; days: number };
export type SupplyCommand = Payment & { plan?: Budget } & (
    | { action: 'create'; supplierId: number; lines: ReturnType<typeof delivery>['lines'] }
    | {
        action: 'receive';
        id: number;
        version: number;
        lines: ReturnType<typeof delivery>['lines'];
        invoice?: string;
        paid: number;
        due?: string;
      }
    | { action: 'pay'; id: number; version: number; amount: number }
    | { action: 'cancel'; id: number; version: number; note: string }
  );
export function draft(p: Item | Product, qty: number, limit?: number, previousCost = p.cost): Draft {
  return {
    id: p.id,
    name: p.name,
    price: p.price,
    ...unitField(p),
    qty: fromBase(p, qty),
    limit,
    cost: p.cost / 100,
    previousCost,
  };
}
export function delivery(rows: Draft[]) {
  let total = 0;
  const seen = new Set<number>();
  const lines = rows.flatMap((p) => {
    const qty = toBase(p, p.qty);
    if (qty === 0 && p.limit !== undefined) return [];
    if (!qty || qty > (p.limit ?? 999999)) throw Error('Revisa la cantidad de ' + p.name + '.');
    const cost = creditAmount(p.cost);
    const value = subtotal(p, qty, cost);
    if (cost < 1 || value < 1)
      throw Error('Revisa el costo de ' + p.name + '. El importe debe ser al menos un centavo.');
    if (seen.has(p.id)) throw Error('Producto repetido. Revisa la cantidad de ' + p.name + '.');
    seen.add(p.id);
    total += value;
    return [{ id: p.id, qty, cost, ...unitField(p) }];
  });
  if (!lines.length || lines.length > 500 || !Number.isSafeInteger(total) || total > 99_999_999_999)
    throw Error('Elige de 1 a 500 productos y revisa el importe.');
  return { lines, total };
}
export function paymentSource(method: string, amount: number, till: Till, tills: boolean): Payment {
  if (!amount) return {};
  if (method === 'Externo') return { method };
  if (method === 'Caja' && tills && till.open && till.shiftId)
    return { method, box: till.name, shiftId: till.shiftId };
  throw Error('Elige de dónde saldrá el pago.');
}
export function orderText(supplier: string, lines: Item[], total: number) {
  return [
    'Pedido · ' + supplier,
    ...lines.map(
      (p) =>
        displayQty(p, p.qty) +
        (p.unit ? '' : ' pzas') +
        ' de ' +
        p.name +
        ' · ' +
        money(subtotal(p, p.qty, p.cost)),
    ),
    'Total estimado ' + money(total) + ' MXN',
  ].join('\n');
}
export function margin(price: number, cost: number) {
  return price > 0 ? Math.round(((price - cost) * 100) / price) + ' %' : 'Sin precio';
}
