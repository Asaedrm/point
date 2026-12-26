import { installationId } from './model';
import { methods, validPayments, type Payments } from './payments';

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
  constructor(readonly total: number) {}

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
