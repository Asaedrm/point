import { Component, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { money } from './format';

type Coupon = {
  code: string;
  plan: string;
  kind: 'percent' | 'months' | 'amount';
  benefit: number;
  starts: number;
  ends: number;
  maxUses: number;
  active: boolean;
  version: number;
  used: number;
  total: number;
};

function local(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

@Component({
  selector: 'point-coupons',
  imports: [FormsModule],
  templateUrl: './coupons.html',
  styleUrl: './coupons.css',
})
export class Coupons {
  global = input(false);
  query = '';
  condition = '';
  offset = 0;
  history = signal<{
    code: string;
    more: boolean;
    rows: { tenant: string; plan: string; at: number; due: number; months: number; until: number }[];
  } | null>(null);
  request = input.required<(path: string, body?: object) => Promise<any>>();
  rows = signal<Coupon[]>([]);
  busy = signal(false);
  alert = signal('');
  message = signal('');
  money = money;
  when = (ms: number) =>
    new Date(ms).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
  draft?: Omit<Coupon, 'starts' | 'ends'> & { starts: string; ends: string };
  ngOnInit() {
    void this.load();
  }
  describe(c: Pick<Coupon, 'kind' | 'benefit'>) {
    if (c.kind === 'months') return c.benefit === 1 ? '1 mes gratis' : c.benefit + ' meses gratis';
    return (c.kind === 'percent' ? c.benefit + ' %' : money(c.benefit)) + ' de descuento';
  }
  status(c: Coupon) {
    if (!c.active) return 'En pausa';
    if (c.ends <= Date.now()) return 'Vencido';
    if (c.used >= c.maxUses) return 'Agotado';
    return c.starts > Date.now() ? 'Programado' : 'Disponible';
  }
  filtered() {
    return this.rows().filter(
      (c) =>
        c.code.includes(this.query.trim().toUpperCase()) &&
        (!this.condition || this.status(c) === this.condition),
    );
  }
  preview(price: number) {
    const d = this.draft;
    if (!d || d.kind === 'months') return money(0);
    const cents =
      d.kind === 'percent'
        ? Math.round((price * (100 - d.benefit)) / 100)
        : price - Math.round(d.benefit * 100);
    return money(Math.max(0, cents));
  }
  duplicate(row: Coupon) {
    this.edit({
      ...row,
      code: '',
      starts: Date.now(),
      ends: Date.now() + 30 * 86400000,
      version: 0,
      used: 0,
      total: 0,
      active: false,
    });
  }
  async show(code: string, offset = 0) {
    if (this.busy()) return;
    this.busy.set(true);
    this.alert.set('');
    this.message.set('');
    try {
      const data = await this.request()('coupons/history', { code, offset });
      this.history.set({ code, ...data });
      this.offset = offset;
    } catch {
      this.alert.set('No se pudo consultar el historial de canjes.');
    } finally {
      this.busy.set(false);
    }
  }
  edit(row?: Coupon) {
    this.history.set(null);
    const now = Date.now();
    this.message.set('');
    this.alert.set('');
    this.draft = row
      ? {
          ...row,
          starts: local(row.starts),
          ends: local(row.ends),
          benefit: row.kind === 'amount' ? row.benefit / 100 : row.benefit,
        }
      : {
          code: '',
          plan: '*',
          kind: 'months',
          benefit: 1,
          starts: local(now),
          ends: local(now + 30 * 86400000),
          maxUses: 25,
          active: true,
          version: 0,
          used: 0,
          total: 0,
        };
  }
  async load() {
    this.busy.set(true);
    this.alert.set('');
    try {
      const data = await this.request()('coupons');
      this.rows.set(data.coupons);
    } catch {
      this.alert.set('No se pudo actualizar la lista. Vuelve a intentarlo.');
    } finally {
      this.busy.set(false);
    }
  }
  async save() {
    if (this.busy() || !this.draft) return;
    const { code, kind, plan, benefit, active, version, maxUses, starts, ends } = this.draft;
    const start = Date.parse(starts),
      end = Date.parse(ends);
    if (!(end > start)) return this.alert.set('El fin debe ser posterior al inicio.');
    this.busy.set(true);
    this.alert.set('');
    try {
      await this.request()('coupons/save', {
        code,
        kind,
        plan,
        benefit: kind === 'amount' ? Math.round(benefit * 100) : benefit,
        active,
        version,
        maxUses,
        starts: start,
        ends: end,
      });
      this.draft = undefined;
      this.query = this.condition = '';
      this.message.set('Cupón ' + code.trim().toUpperCase() + ' guardado.');
      await this.load();
    } catch (e) {
      this.alert.set(
        e === 409
          ? 'El código ya existe, cambió en otra sesión o tiene más usos. Actualiza la lista.'
          : 'No se pudo guardar. Revisa los límites, el código y tu conexión.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
