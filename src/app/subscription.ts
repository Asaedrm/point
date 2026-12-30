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
type Trial = Pick<Quote, 'plan' | 'months' | 'due'> & {
  requestId: string;
  couponHash: string;
};
function readTrial(key: string) {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const trial: Trial = JSON.parse(raw);
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(trial.requestId) ||
    !['Pro', 'Plus'].includes(trial.plan) ||
    !Number.isSafeInteger(trial.months) ||
    trial.months < 1 ||
    trial.months > 12 ||
    !Number.isSafeInteger(trial.due) ||
    trial.due < 0 ||
    !/^(?:[a-f0-9]{64})?$/.test(trial.couponHash)
  )
    throw Error('trial');
  return trial;
}

async function couponHash(requestId: string, code: string) {
  if (!code) return '';
  const bytes = new TextEncoder().encode(requestId + '/' + code);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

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
  pending = signal<Trial | null>(null);
  private key = '';
  private currentKey() {
    return 'point.trial.v1/' + this.pos().registerKey;
  }
  ngOnInit() {
    this.key = this.currentKey();
    this.refresh();
  }
  refresh() {
    void this.run(async () => {
      const result: Membership = await this.pos().call('subscription');
      try {
        this.pending.set(readTrial(this.key));
      } catch {
        this.state.set(null);
        this.error.set('No pudimos revisar las activaciones pendientes. Comprueba el almacenamiento.');
        return;
      }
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
    if (this.pending()) return;
    void this.run(async () => {
      const data = await this.pos().call('subscription/quote', {
        plan: this.selected,
        code: this.code.trim(),
      });
      this.preview.set(data);
    });
  }
  // Keep the original id and terms until an authoritative response arrives.
  // Checking the current plan alone cannot distinguish two extensions.
  private async prepare(quote: Quote | null) {
    const pending = this.pending();
    const code = (quote?.code ?? this.code).trim().toUpperCase();
    const requestId = pending?.requestId ?? crypto.randomUUID();
    const hash = await couponHash(requestId, code);
    if (pending && hash !== pending.couponHash) {
      this.error.set('Escribe el mismo cupón que usaste al iniciar la activación.');
      return;
    }
    const { plan, due, months } = pending ?? quote!;
    const attempt = { requestId, plan, due, months, couponHash: hash };
    try {
      if (
        this.currentKey() !== this.key ||
        JSON.stringify(readTrial(this.key)) !== JSON.stringify(pending)
      ) {
        this.error.set('La activación cambió. Cierra y vuelve a abrir los planes para comprobarla.');
        return;
      }
      if (!pending) localStorage.setItem(this.key, JSON.stringify(attempt));
    } catch {
      this.error.set('No se envió la activación. Comprueba el almacenamiento del navegador.');
      return;
    }
    this.code = code;
    this.pending.set(attempt);
    this.preview.set(null);
    return { requestId, plan, due, months, code };
  }
  private clearTrial(requestId: string) {
    if (readTrial(this.key)?.requestId === requestId) localStorage.removeItem(this.key);
    this.pending.set(null);
  }
  confirm() {
    const q = this.preview();
    if (!this.state()?.sandbox || (!this.cancel && !q && !this.pending())) return;
    void this.run(async () => {
      if (this.cancel && !this.pending()) {
        this.changed.emit(await this.pos().call('subscription/cancel', {}));
        return;
      }
      const body = await this.prepare(q);
      if (!body) return;
      try {
        const result: Membership = await this.pos().call('subscription/activate', body);
        if (!result?.plan || !Array.isArray(result.plans)) throw Error('subscription');
        this.clearTrial(body.requestId);
        this.changed.emit(result);
      } catch (e) {
        if (e instanceof HttpFailure && [400, 409, 422].includes(e.status))
          this.clearTrial(body.requestId);
        throw e;
      }
    });
  }
}
