import { Component, ChangeDetectorRef, inject } from '@angular/core';
import { Coupons } from './coupons';
import type { Membership } from '../../src/app/subscription';
import { FormsModule } from '@angular/forms';
import { ThemeButton } from '../../src/theme-button';
import { watchChanges } from '../../src/live';
import { posApi } from '../../src/connection';
import { money, number, time } from './format';

type Totals = { total: number; week: number; month: number; count: number; open: number };
type Overview = Totals & {
  branches: (Totals & {
    id: string;
    name: string;
    expired: number;
    expiring: number;
    pending: number;
    due: number;
    low: number;
  })[];
};
const key = 'point.owner.binding';

@Component({
  selector: 'point-admin',
  imports: [ThemeButton, FormsModule, Coupons],
  templateUrl: './owner.html',
  styleUrl: './owner.css',
})
export class Owner {
  private cd = inject(ChangeDetectorRef);
  private binding = sessionStorage.getItem(key) ?? '';
  private stop?: () => void;
  private timer = 0;
  private again = false;
  tenant = '';
  login = '';
  password = '';
  reveal = false;
  error = '';
  busy = false;
  updated = '';
  data?: Overview;
  membership?: Membership;
  period = 30;
  comparison: { id: string; name: string; total: number; previous: number; tickets: number }[] = [];
  api = (path: string, body?: object) => this.request(path, body);
  money = money;
  number = number;

  ngOnInit() {
    if (this.binding) void this.refresh();
    this.timer = window.setInterval(() => {
      if (this.binding && !document.hidden) void this.refresh();
    }, 30000);
  }
  ngOnDestroy() {
    this.stop?.();
    clearInterval(this.timer);
  }
  private async request(action: string, body?: object) {
    const res = await fetch(posApi + action, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Point-Binding': this.binding },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw res.status;
    return await res.json();
  }
  async refresh(signIn = false) {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    this.error = '';
    if (signIn) this.binding = crypto.randomUUID().replaceAll('-', '');
    const current = this.binding;
    try {
      if (signIn) {
        const payload = { tenant: this.tenant, login: this.login, password: this.password };
        this.password = '';
        this.reveal = false;
        const { scope } = await this.request('login', payload);
        if (scope.role !== 'owner') throw 403;
      }
      const [result, membership] = await Promise.all([
        this.request('overview'),
        this.request('subscription').catch(() => undefined),
      ]);
      if (this.binding !== current) return;
      const comparison =
        membership?.plan === 'Plus'
          ? await this.request(
              'branch-comparison?days=' +
                this.period +
                '&offsetMinutes=' +
                -new Date().getTimezoneOffset(),
            ).catch(() => null)
          : null;
      if (this.binding !== current) return;
      this.membership = membership;
      this.comparison = comparison?.branches ?? [];
      if (!membership || (membership.plan === 'Plus' && !comparison))
        this.error = 'No se pudo actualizar la información del plan. Vuelve a intentarlo.';
      this.data = result;
      this.updated = time(Date.now());
      sessionStorage.setItem(key, current);
      this.stop ??= watchChanges(
        { kind: 'admin', binding: current },
        () => void this.refresh(),
        () => this.leave('La sesión venció. Vuelve a entrar.'),
      );
    } catch (e) {
      if (this.binding !== current) return;
      if (e === 401 || e === 403 || signIn)
        this.leave(
          e === 403
            ? 'Se requiere una cuenta de propietario.'
            : e === 401
              ? 'Revisa tu acceso o vuelve a ingresar.'
              : 'No se pudo conectar a Cobrario.',
        );
      else this.error = 'No se pudo actualizar. Se muestra la última lectura.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
      if (this.again && this.binding) {
        this.again = false;
        void this.refresh();
      }
    }
  }
  leave(message = '') {
    this.stop?.();
    this.stop = undefined;
    if (this.binding) void this.request('logout', {}).catch(() => {});
    sessionStorage.removeItem(key);
    this.binding = '';
    this.data = undefined;
    this.membership = undefined;
    this.comparison = [];
    this.error = message;
    this.again = false;
    this.cd.markForCheck();
  }
}
