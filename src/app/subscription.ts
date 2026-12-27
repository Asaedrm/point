import { Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { money } from './model';
import { PushPreferences } from './push';
import { HttpFailure, type RegisterSync } from './pos-sync';

export type Membership = {
  plan: string;
  nextPlan?: string | null;
  until: number | null;
  sandbox: boolean;
  couponAdmin: boolean;
  plans: { name: string; price: number; days: number }[];
};
type Quote = {
  plan: string;
  due: number;
  months: number;
  code: string;
  price: number;
  starts: number;
  until: number;
};

@Component({
  selector: 'point-subscription',
  imports: [FormsModule, PushPreferences],
  templateUrl: './subscription.html',
  styleUrl: './subscription.css',
})
export class Subscription {
  pos = input.required<RegisterSync>();
  preferred = input('');
  changed = output<Membership>();
  state = signal<Membership | null>(null);
  busy = signal(false);
  error = signal('');
  preview = signal<Quote | null>(null);
  cancel = false;
  code = '';
  selected = 'Pro';
  money = money;
  date = (ms: number) => new Date(ms).toLocaleDateString('es-MX', { dateStyle: 'long' });
  private requestId = '';
  ngOnInit() {
    void this.run(async () => {
      const result: Membership = await this.pos().call('subscription');
      this.state.set(result);
      if (this.preferred() === 'Plus') this.selected = 'Plus';
      else if (result.plan !== 'Esencial') this.selected = result.plan;
    });
  }
  reset() {
    this.error.set('');
    this.cancel = false;
    this.preview.set(null);
  }
  async run(operation: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await operation();
    } catch (e) {
      if (e instanceof HttpFailure && e.status === 409) {
        this.preview.set(null);
        this.error.set('El cupón ya se usó, venció o no aplica al plan. Revisa el código y el importe.');
      } else if (e instanceof HttpFailure && [400, 422].includes(e.status)) {
        this.error.set('Usa entre 3 y 32 letras, números o guiones en el cupón.');
      } else if (e instanceof HttpFailure && e.status < 500) {
        this.error.set(e.message);
      } else {
        this.error.set('Sin respuesta del servidor. Revisa tu conexión y vuelve a intentarlo.');
      }
    } finally {
      this.busy.set(false);
    }
  }
  review() {
    void this.run(async () => {
      const data = await this.pos().call('subscription/quote', {
        plan: this.selected,
        code: this.code.trim(),
      });
      this.requestId = crypto.randomUUID();
      this.preview.set(data);
    });
  }
  confirm() {
    const q = this.preview();
    if (!this.cancel && !q) return;
    void this.run(async () => {
      const result: Membership = q
        ? await this.pos().call('subscription/activate', {
            plan: q.plan,
            code: q.code,
            months: q.months,
            due: q.due,
            requestId: this.requestId,
          })
        : await this.pos().call('subscription/cancel', {});
      this.changed.emit(result);
    });
  }
}
