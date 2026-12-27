import { installationId } from './model';
import { methods, validPayments, type Payments } from './payments';

type PendingLine = { id: number; qty: number; price: number };
export type PendingTerminal = {
  amount: number;
  attempt: string;
  order?: string | null;
  created: number;
  state: 'pending' | 'approved';
  lines: PendingLine[];
};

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
  unavailable = false;
  pending?: {
    approved: boolean;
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
        (l, i) => l.id === cart[i].id && l.price === cart[i].price && l.qty === cart[i].qty,
      );
    const names = new Map(products.map((p) => [p.id, p.name]));
    this.pending = {
      approved: record.state === 'approved',
      matches,
      amount: record.amount,
      created: record.created,
      // The newest scan appears first in Caja. Show the original scanning order.
      lines: record.lines.map((l) => ({ ...l, name: names.get(l.id) ?? 'Producto #' + l.id })).reverse(),
    };
    if (matches) {
      this.method = 'Tarjeta';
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
      (this.method === 'Tarjeta' && this.unavailable) ||
      (this.pending && (!this.pending.matches || this.method !== 'Tarjeta'))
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
