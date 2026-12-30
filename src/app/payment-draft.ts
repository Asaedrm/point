import { installationId } from './model';
import { methods, validPayments, type Payments } from './payments';
import { lineAmount } from './units';

type PendingLine = {
  retail?: boolean;
  pack?: import('./units').PackLine;
  manualDiscount?: number;
  unit?: 'kg' | 'L';
  id: number;
  qty: number;
  price: number;
};
export type PendingTerminal = {
  card?: number;
  box?: string;
  shiftId?: string;
  amount: number;
  attempt: string;
  order?: string | null;
  created: number;
  state: 'pending' | 'approved';
  lines: PendingLine[];
};

const validOrder = (value: unknown): value is string =>
  typeof value === 'string' && /^ORD[A-Z0-9]{10,48}$/.test(value);

export function isPendingTerminal(value: unknown): value is PendingTerminal {
  const v = value as PendingTerminal | null;
  return (
    !!v &&
    typeof v.attempt === 'string' &&
    /^[a-f0-9]{32}$/.test(v.attempt) &&
    Number.isSafeInteger(v.created) &&
    v.created > 0 &&
    (v.state === 'pending' || v.state === 'approved') &&
    (v.order == null ? v.state === 'pending' : validOrder(v.order)) &&
    Number.isSafeInteger(v.amount) &&
    v.amount > 0 &&
    (v.card === undefined ||
      (Number.isSafeInteger(v.card) &&
        v.card > 0 &&
        v.card <= v.amount &&
        typeof v.box === 'string' &&
        !!v.box &&
        typeof v.shiftId === 'string' &&
        !!v.shiftId)) &&
    Array.isArray(v.lines) &&
    v.lines.length > 0 &&
    v.lines.every(
      (l) =>
        l &&
        [l.id, l.qty, l.price].every((n) => Number.isSafeInteger(n) && n > 0) &&
        (l.manualDiscount === undefined ||
          (Number.isInteger(l.manualDiscount) && l.manualDiscount > 0 && l.manualDiscount <= 99)) &&
        (l.unit === undefined || l.unit === 'kg' || l.unit === 'L'),
    ) &&
    new Set(v.lines.map((l) => l.id)).size === v.lines.length &&
    v.lines.reduce((sum, l) => sum + lineAmount(l), 0) === v.amount
  );
}

// Only an explicit rejection of the same order releases the payment method.
export function terminalReply(value: unknown, expected?: string) {
  const v = value as { order?: unknown; state?: unknown } | null;
  if (
    !validOrder(v?.order) ||
    (expected && v.order !== expected) ||
    (v.state !== 'pending' && v.state !== 'approved' && v.state !== 'rejected')
  )
    throw Error('Respuesta de terminal sin confirmar.');
  return { order: v.order, state: v.state } as const;
}

export class PaymentDraft {
  method = 'Efectivo';
  order?: string;
  attempt = installationId();
  tender: number | null = null;
  parts: Record<string, number | null> = {};
  reference =
    'DEMO-' + crypto.getRandomValues(new Uint32Array(1))[0].toString().padStart(10, '0').slice(-7);
  stage: 'edit' | 'waiting' | 'rejected' = 'edit';
  index = 0;
  checkingTerminal = false;
  checkedTerminal = false;
  noOpenOrder = false;
  unavailable = false;
  cashVerified = false;
  blocked = '';
  pending?: {
    approved: boolean;
    card?: number;
    matches: boolean;
    amount: number;
    created: number;
    lines: (PendingLine & { name: string })[];
  };
  constructor(readonly total: number) {}

  pendingOrder(record: PendingTerminal, cart: PendingLine[], products: { id: number; name: string }[]) {
    const matches =
      record.amount === this.total &&
      record.lines.length === cart.length &&
      record.lines.every(
        (l, i) =>
          l.id === cart[i].id &&
          l.unit === cart[i].unit &&
          l.price === cart[i].price &&
          l.manualDiscount === cart[i].manualDiscount &&
          l.qty === cart[i].qty,
      );
    const names = new Map(products.map((p) => [p.id, p.name]));
    this.pending = {
      approved: record.state === 'approved',
      matches,
      amount: record.amount,
      card: record.card,
      created: record.created,
      // The newest scan appears first in Caja. Show the original scanning order.
      lines: record.lines.map((l) => ({ ...l, name: names.get(l.id) ?? 'Producto #' + l.id })).reverse(),
    };
    if (matches) {
      const card = record.card ?? record.amount;
      this.method = card === record.amount ? 'Tarjeta' : 'Mixto';
      if (this.mixed) this.parts = { Efectivo: (record.amount - card) / 100, Tarjeta: card / 100 };
      this.order = record.order ?? undefined;
      this.attempt = record.attempt;
    }
  }

  get mixed() {
    return this.method === 'Mixto';
  }

  get amounts(): Payments {
    if (!this.mixed)
      return {
        [this.method]:
          this.method === 'Efectivo' && this.tender != null ? Math.round(this.tender * 100) : this.total,
      };
    const p: Payments = {};
    for (const m of methods) if (this.parts[m]) p[m] = Math.round(this.parts[m]! * 100);
    return p;
  }
  get received() {
    return Object.values(this.amounts).reduce((a, b) => a + b, 0);
  }
  get delta() {
    return this.received - this.total;
  }
  get applied() {
    const p = this.amounts;
    if (this.delta > 0 && p['Efectivo']) p['Efectivo'] -= this.delta;
    return p;
  }
  get ready() {
    if (
      this.checkingTerminal ||
      this.blocked ||
      (this.unavailable && (this.method !== 'Efectivo' || !this.cashVerified)) ||
      (this.pending &&
        (!this.pending.matches ||
          this.applied['Tarjeta'] !== (this.pending.card ?? this.total) ||
          this.channels.length !== 1))
    )
      return false;
    return (
      validPayments(this.applied, this.total) && (!this.mixed || Object.keys(this.applied).length >= 2)
    );
  }
  get channels() {
    return methods.filter((m) => m !== 'Efectivo' && this.applied[m]);
  }
  get current() {
    return this.channels[this.index];
  }
  fillRemainder(m: string) {
    this.parts[m] = ((this.amounts[m] ?? 0) - this.delta) / 100;
  }
}
