import { Component, ChangeDetectorRef, inject } from '@angular/core';
import { Coupons } from './coupons';
import { Support } from './support';
import { ShopDirectory } from './shop-directory';
import { Security } from '../../src/security';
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
  imports: [ThemeButton, FormsModule, Coupons, Support, Security, ShopDirectory],
  templateUrl: './owner.html',
  styleUrl: './owner.css',
})
export class Owner {
  private cd = inject(ChangeDetectorRef);
  private binding = sessionStorage.getItem(key) ?? '';
  private stop?: () => void;
  private timer = 0;
  private otpTimer = 0;
  private again = false;
  tenant = '';
  login = '';
  password = '';
  otp = '';
  challenge = false;
  page: 'stores' | 'support' | 'coupons' | 'security' | 'shops' = 'stores';
  reveal = false;
  error = '';
  busy = false;
  updated = '';
  data?: Overview;
  membership?: Membership & { superAdmin?: boolean };
  period = 30;
  comparison: { id: string; name: string; total: number; previous: number; tickets: number }[] = [];
  api = (path: string, body?: object) => this.request(path, body);
  money = money;
  number = number;

  ngOnInit() {
    if (this.binding) void this.refresh();
    this.timer = window.setInterval(() => {
      if (this.binding && this.data && !document.hidden) void this.refresh();
    }, 30000);
  }
  ngOnDestroy() {
    this.stop?.();
    clearInterval(this.timer);
    clearTimeout(this.otpTimer);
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
        const payload = {
          tenant: this.tenant,
          login: this.login,
          password: this.password,
          ...(this.challenge ? { otp: this.otp } : {}),
        };
        this.reveal = false;
        const { scope, twoFactorRequired } = await this.request('login', payload);
        if (this.binding !== current) return;
        if (twoFactorRequired) {
          this.challenge = true;
          this.otp = '';
          this.binding = '';
          clearTimeout(this.otpTimer);
          this.otpTimer = window.setTimeout(() => this.leave('Vuelve a iniciar sesión.'), 120000);
          return;
        }
        this.password = '';
        this.otp = '';
        this.challenge = false;
        clearTimeout(this.otpTimer);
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
      if (!this.data && (membership?.superAdmin || location.hash === '#soporte')) this.page = 'support';
      this.membership = membership ?? this.membership;
      this.comparison = comparison?.branches ?? [];
      if (!membership || (membership.plan === 'Plus' && !comparison))
        this.error = 'No se pudo actualizar la información del plan. Vuelve a intentarlo.';
      this.data = result;
      this.updated = time(Date.now());
      sessionStorage.setItem(key, current);
      this.stop ??= watchChanges(
        { kind: 'admin', binding: current },
        () => void this.refresh(),
        () => this.leave('La sesión venció. Vuelve a entrar.', 'revoked'),
      );
    } catch (e) {
      if (this.binding !== current) return;
      if (e === 401 || e === 403 || signIn)
        this.leave(
          e === 429
            ? 'Demasiados intentos. Espera un minuto antes de volver a intentar.'
            : e === 403
              ? 'Se requiere una cuenta de propietario.'
              : e === 401
                ? 'Revisa tu acceso o vuelve a ingresar.'
                : 'No se pudo conectar a Cobrario.',
          e === 401 ? 'revoked' : 'active',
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
  leave(message = '', session: 'active' | 'revoked' = 'active') {
    clearTimeout(this.otpTimer);
    this.password = this.otp = '';
    this.challenge = this.reveal = false;
    this.page = 'stores';
    this.stop?.();
    this.stop = undefined;
    if (this.binding && session === 'active') void this.request('logout', {}).catch(() => {});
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
