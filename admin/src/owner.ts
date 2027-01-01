import { Component, ChangeDetectorRef, HostListener, inject } from '@angular/core';
import { CatalogAdmin } from './catalog-admin';
import { Website } from './website';
import { Coupons } from './coupons';
import { Support } from './support';
import { ShopDirectory } from './shop-directory';
import { PlatformSummary } from './platform-summary';
import { Icon } from '../../src/app/icon';
import { Security } from '../../src/security';
import type { Membership } from '../../src/app/subscription';
import { FormsModule } from '@angular/forms';
import { ThemeButton } from '../../src/theme-button';
import { watchChanges } from '../../src/live';
import { posApi } from '../../src/connection';
const key = 'point.platform.binding';

@Component({
  selector: 'point-admin',
  imports: [CatalogAdmin, Website, ThemeButton, FormsModule, Coupons, Support, Security, ShopDirectory, PlatformSummary, Icon],
  templateUrl: './owner.html',
  styleUrl: './owner.css',
})
export class Owner {
  private cd = inject(ChangeDetectorRef);
  private binding = '';
  resuming = false;
  temporary = false;
  private stop?: () => void;
  private timer = 0;
  private otpTimer = 0;
  private again = false;
  tenant = '';
  login = '';
  password = '';
  otp = '';
  challenge = false;
  recovery = false;
  enrollment = false;
  showCodes = false;
  page: 'catalog' | 'website' | 'support' | 'coupons' | 'security' | 'shops' | 'summary' = 'summary';
  reveal = false;
  error = '';
  busy = false;
  membership?: Membership & { superAdmin: true };
  api = async (path: string, body?: object) => {
    const binding = this.binding;
    if (!binding) throw 401;
    try {
      return await this.request(path, body);
    } catch (e) {
      // TOTP also uses 401 for an incorrect password or verification code.
      if (e === 401 && path !== 'two-factor' && binding === this.binding)
        this.leave('La sesión venció. Vuelve a entrar.', 'revoked');
      throw e;
    }
  };
  ngOnInit() {
    try {
      sessionStorage.removeItem('point.owner.binding');
      this.binding = sessionStorage.getItem(key) ?? '';
      this.resuming = !!this.binding;
    } catch {
      this.temporary = true;
    }
    if (this.binding) void this.refresh();
    this.timer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) this.reconnect();
    }, 30000);
  }
  @HostListener('window:online')
  reconnect() {
    if (this.binding && (this.membership || this.resuming)) void this.refresh();
  }
  @HostListener('window:offline')
  disconnect() {
    if (this.membership) this.error = 'Sin conexión. Los datos pueden estar desactualizados.';
  }
  private saveBinding() {
    try {
      if (this.binding) sessionStorage.setItem(key, this.binding);
      else sessionStorage.removeItem(key);
      this.temporary = false;
    } catch {
      this.temporary = true;
    }
  }
  ngOnDestroy() {
    this.stop?.();
    clearInterval(this.timer);
    clearTimeout(this.otpTimer);
  }
  private async request(action: string, body?: object) {
    const binding = this.binding;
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
    const result = await res.json();
    if (binding !== this.binding) throw 401;
    if (action === 'two-factor' && result.recoveryCodes?.length) {
      // The server revoked all sessions. Keep the one-time codes on screen until acknowledged.
      this.stop?.();
      this.stop = undefined;
      this.binding = '';
      this.saveBinding();
      this.showCodes = true;
      this.cd.markForCheck();
    }
    return result;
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
          ...(this.challenge
            ? this.recovery
              ? { recoveryCode: this.otp.trim() }
              : { otp: this.otp }
            : {}),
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
        this.resuming = true;
      }
      // A password-only or recovery session may configure TOTP, never load a dashboard.
      const me = await this.request('me');
      if (this.binding !== current) return;
      if (!me.superAdmin) throw 403;
      this.enrollment = !!me.enrollmentRequired;
      if (this.enrollment) {
        this.resuming = false;
        this.membership = undefined;
        return;
      }
      if (!me.twoFactor) throw 403;
      const membership = await this.request('subscription');
      if (this.binding !== current) return;
      if (!membership.superAdmin) throw 403;
      if (!this.membership)
        this.page = location.hash.split('?')[0] === '#soporte' ? 'support'
          : location.hash.split('?')[0] === '#catalogo' ? 'catalog' : 'summary';
      this.membership = membership;
      this.resuming = false;
      this.saveBinding();
      this.stop ??= watchChanges(
        { kind: 'admin', binding: current },
        () => void this.refresh(),
        () => this.leave('La sesión venció. Vuelve a entrar.', 'revoked'),
      );
    } catch (e) {
      if (this.binding !== current) return;
      if (e === 401 || e === 403 || (signIn && !this.resuming))
        this.leave(
          e === 429
            ? 'Demasiados intentos. Espera un minuto antes de volver a intentar.'
            : e === 403
              ? 'Acceso exclusivo del titular de Cobrario.'
              : e === 401
                ? 'Revisa tu acceso o vuelve a ingresar.'
                : 'No se pudo conectar a Cobrario.',
          e === 401 ? 'revoked' : 'active',
        );
      else this.error = this.resuming
        ? 'No pudimos verificar tu sesión. Revisa tu conexión e intenta de nuevo.'
        : 'No se pudo actualizar. Se muestra la última lectura.';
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
    this.challenge = this.recovery = this.enrollment = this.showCodes = this.reveal = false;
    this.page = 'summary';
    this.stop?.();
    this.stop = undefined;
    if (this.binding && session === 'active') void this.request('logout', {}).catch(() => {});
    this.binding = '';
    this.saveBinding();
    this.resuming = false;
    this.membership = undefined;
    this.error = message;
    this.again = false;
    this.cd.markForCheck();
  }
}
