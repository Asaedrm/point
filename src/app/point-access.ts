import { ChangeDetectorRef, Component, HostListener, Input, inject } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { FormsModule } from '@angular/forms';
import { authConfig, identity, socialStart } from '../auth';
import { release } from '../connection';
import { setPageTitle } from '../build-profile';
import { ThemeButton } from '../theme-button';
import { Icon } from './icon';
import { phoneKey } from './model';
import type { RegisterSync } from './pos-sync';

const titles = {
  login: 'Entrar a mi negocio',
  registro: 'Crear un negocio',
  recuperar: 'Recuperar contraseña',
  vincular: 'Verificar mis datos',
};
type Page = keyof typeof titles;
type Provider = 'google' | 'apple';
const validKey = /^[A-Za-z0-9@._-]{3,64}$/;
const validCode = /^\d{6}$/;

@Component({
  selector: 'point-access',
  imports: [FormsModule, ThemeButton, Icon],
  templateUrl: './point-access.html',
  styleUrl: './point-access.css',
})
export class PointAccess {
  @Input({ required: true }) pos!: RegisterSync;
  private cd = inject(ChangeDetectorRef);
  private epoch = 0;
  private resendTimer?: number;
  canResend = false;

  readonly release = release;
  readonly desktop = isTauri();
  readonly providers = ['google', 'apple'] as const;
  readonly providerName = { google: 'Google', apple: 'Apple' };
  config?: Awaited<ReturnType<typeof authConfig>>;
  configuring = false;
  page: Page = 'login';
  stage = 0;
  tenant = '';
  businessName = '';
  address = '';
  otp = '';
  twoFactor = false;
  branchName = '';
  login = '';
  owner = '';
  email = '';
  phone = '';
  password = '';
  confirmPassword = '';
  showPassword = false;
  challenge = '';
  local = false;
  emailCode = '';
  smsCode = '';
  recoveryKey = '';
  private preferKey = false;
  social?: { provider: Provider; request: string; url: string };
  socialCode = '';
  pending = false;
  error = '';
  notice = '';

  static isAccessPage(hash: string) {
    return hash.startsWith('#') && Object.hasOwn(titles, hash.slice(1));
  }
  get busy() {
    return this.pending || this.pos.busy;
  }
  get legacy() {
    return !release && this.config?.legacy && !this.config.verification;
  }
  get usingKey() {
    return (
      this.page === 'recuperar' &&
      this.config?.recoveryKey &&
      (this.preferKey || !this.config.verification)
    );
  }
  get supported() {
    return (
      this.page === 'login' ||
      this.config?.verification ||
      this.usingKey ||
      (this.page === 'registro' && this.legacy)
    );
  }
  get heading() {
    if (this.social) return 'Acceso con ' + this.providerName[this.social.provider];
    if (this.challenge) return this.page === 'recuperar' ? 'Nueva contraseña' : 'Confirma tus datos';
    if (this.page === 'registro' && this.stage === 1) return 'Tu cuenta de propietario';
    return titles[this.page];
  }
  get button() {
    if (this.busy) return 'Procesando…';
    if (this.social) return 'Validar acceso';
    if (this.page === 'login') return 'Iniciar sesión';
    if (this.page === 'registro') {
      if (this.legacy || this.challenge) return 'Crear y entrar';
      if (this.stage === 0) return 'Continuar';
    }
    if (!this.challenge && !this.usingKey)
      return this.config?.emailOnly ? 'Enviar código' : 'Enviar códigos';
    return this.page === 'recuperar' ? 'Guardar contraseña' : 'Verificar mis datos';
  }
  get account() {
    return { tenant: this.tenant.trim(), login: this.login.trim() };
  }

  ngOnInit() {
    if (!location.hash) history.replaceState(null, '', '#login');
    this.readPage();
    void this.configure();
  }
  ngOnDestroy() {
    this.epoch++;
    this.clearSecrets();
  }
  async configure() {
    if (this.configuring) return;
    if (this.usingKey) this.previous();
    this.configuring = true;
    try {
      this.config = await authConfig('pos');
    } catch {
      // A failed config request must never reopen local registration in a release.
      this.config = undefined;
    } finally {
      this.configuring = false;
      this.cd.markForCheck();
    }
  }

  @HostListener('window:hashchange')
  readPage() {
    const next = PointAccess.isAccessPage(location.hash) ? (location.hash.slice(1) as Page) : 'login';
    if (next !== this.page) this.switchTo(next);
    setPageTitle(titles[this.page] + ' · Cobrario');
  }
  navigate(next: Page, replace = false) {
    if (replace) history.replaceState(null, '', '#' + next);
    else history.pushState(null, '', '#' + next);
    this.switchTo(next);
  }
  private switchTo(next: Page) {
    this.epoch++;
    this.pending = false;
    this.error = this.notice = this.pos.loginError = '';
    this.clearSecrets();
    this.businessName = this.address = this.branchName = this.owner = this.email = this.phone = '';
    if (this.page === 'registro' || next === 'registro') this.tenant = this.login = '';
    this.page = next;
    this.stage = 0;
    setPageTitle(titles[next] + ' · Cobrario');
    this.focusHeading();
  }
  private focusHeading() {
    requestAnimationFrame(() => document.querySelector<HTMLElement>('point-access h1')?.focus());
  }
  private clearSecrets() {
    clearTimeout(this.resendTimer);
    this.preferKey = false;
    this.recoveryKey = '';
    this.confirmPassword = '';
    this.twoFactor = false;
    this.otp = '';
    this.canResend = false;
    this.social = undefined;
    this.showPassword = this.local = false;
    this.password = this.challenge = this.socialCode = this.emailCode = this.smsCode = '';
  }
  previous() {
    if (this.busy) return;
    this.clearSecrets();
    this.error = this.pos.loginError = '';
    this.stage = Math.max(this.stage - 1, 0);
    this.focusHeading();
  }
  switchRecovery() {
    if (this.busy) return;
    const preferKey = !this.usingKey;
    this.previous();
    this.preferKey = preferKey;
  }

  private validAccount() {
    const { tenant, login } = this.account;
    if (!validKey.test(tenant) || !validKey.test(login)) {
      this.error =
        'Revisa el negocio y el usuario. Usa de 3 a 64 letras sin acentos, números o los signos @ . - _';
      return false;
    }
    return true;
  }

  private async run(work: (current: () => boolean) => Promise<void>) {
    if (this.busy) return;
    const epoch = this.epoch;
    const current = () => this.epoch === epoch;
    this.error = this.notice = this.pos.loginError = '';
    this.pending = true;
    try {
      await work(current);
    } catch (error) {
      if (current())
        this.error = error instanceof Error ? error.message : 'No se pudo completar la operación.';
    } finally {
      if (current()) {
        this.pending = false;
        this.cd.markForCheck();
      }
    }
  }
  async startProvider(provider: Provider) {
    if (this.page !== 'login' || !this.config?.[provider]) return;
    await this.run(async (current) => {
      if (!this.validAccount()) return;
      this.clearSecrets();
      const { request, url } = await socialStart('pos', provider, this.account);
      if (!current()) return;
      this.social = { provider, request, url };
      this.focusHeading();
    });
  }

  get contact() {
    return {
      ...this.account,
      email: this.email.trim(),
      phone: this.config?.emailOnly ? undefined : '+' + phoneKey(this.phone),
    };
  }
  async sendCodes() {
    if (!this.config?.verification || this.page === 'login' || (this.challenge && !this.canResend))
      return;
    await this.run(async (current) => {
      if (!this.validAccount()) return;
      const contact = this.contact;
      if (!this.config?.emailOnly && !/^\+52\d{10}$/.test(contact.phone ?? '')) {
        this.error = 'Escribe un número de celular de México de 10 dígitos.';
        return;
      }
      if (this.page === 'registro' && !this.owner.trim()) {
        this.error = 'Escribe el nombre del propietario.';
        return;
      }
      const purpose = this.page === 'registro' ? 'signup' : this.page === 'recuperar' ? 'reset' : 'link';
      const sent = await identity('pos', { action: 'send', purpose, ...contact });
      if (!current()) return;
      if (!sent.challenge) throw Error('No pudimos enviar los códigos. Vuelve a intentarlo.');
      this.clearSecrets();
      this.challenge = sent.challenge;
      this.resendTimer = window.setTimeout(() => {
        this.canResend = true;
        this.cd.markForCheck();
      }, 60_000);
      this.local = !release && sent.local === true;
      this.stage = this.page === 'registro' ? 2 : 1;
      this.focusHeading();
    });
  }

  async submit() {
    if (this.busy || !this.supported) return;
    this.error = this.notice = this.pos.loginError = '';
    const register = this.page === 'registro';
    if (register && this.stage === 0) {
      if (
        !validKey.test(this.account.tenant) ||
        !this.branchName.trim() ||
        (this.config?.emailOnly && (!this.businessName.trim() || !this.address.trim()))
      ) {
        this.error = 'Revisa el identificador del negocio y el nombre de la sucursal.';
        return;
      }
      if (this.legacy && !this.owner.trim()) {
        this.error = 'Escribe el nombre del propietario.';
        return;
      }
      if (!this.legacy) {
        this.stage = 1;
        this.focusHeading();
        return;
      }
    }
    if (!this.validAccount()) return;
    if (this.social) {
      if (!/^\d{8}$/.test(this.socialCode)) {
        this.error = 'El código de acceso debe tener 8 dígitos.';
        return;
      }
      const { request } = this.social;
      const code = this.socialCode;
      this.socialCode = '';
      await this.pos.login({ request, code }, false);
      return;
    }
    if (this.usingKey) {
      if (!/^[a-f\d]{8}(?:-?[a-f\d]{8}){3}$/i.test(this.recoveryKey.trim())) {
        this.error = 'Escribe los 32 caracteres de tu clave de recuperación, con o sin guiones.';
        return;
      }
    } else if (this.page !== 'login' && !this.legacy && !this.challenge) return this.sendCodes();
    if (
      this.challenge &&
      (!validCode.test(this.emailCode) || (!this.config?.emailOnly && !validCode.test(this.smsCode)))
    ) {
      this.error = this.config?.emailOnly
        ? 'Escribe el código del correo.'
        : 'Escribe los dos códigos de 6 dígitos.';
      return;
    }
    if (
      Array.from(this.password.trim()).length < 15 ||
      new TextEncoder().encode(this.password).length > 256
    ) {
      this.error = 'Usa al menos 15 caracteres y un máximo de 256 bytes.';
      return;
    }
    if (this.page === 'recuperar' && this.confirmPassword !== this.password) {
      this.error = 'Las contraseñas no coinciden. Revisa ambas antes de guardar.';
      document.querySelector<HTMLInputElement>('point-access [name=confirmPassword]')?.focus();
      return;
    }
    const password = this.password;
    this.password = this.confirmPassword = '';
    this.showPassword = false;
    if (this.page === 'login') {
      const result = await this.pos.login(
        { ...this.account, password, ...(this.twoFactor ? { otp: this.otp } : {}) },
        false,
      );
      this.otp = '';
      if (result === 'otp') {
        this.password = password;
        this.twoFactor = true;
        this.cd.markForCheck();
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>('point-access [name=otp]')?.focus(),
        );
      }
      return;
    }

    const proof = this.usingKey
      ? { ...this.account, recoveryKey: this.recoveryKey.trim(), password }
      : {
          ...this.contact,
          password,
          challenge: this.challenge,
          emailCode: this.emailCode,
          smsCode: this.config?.emailOnly ? undefined : this.smsCode,
        };
    if (register) {
      const owner = {
        ...(this.config?.emailOnly
          ? { business: { businessName: this.businessName.trim(), address: this.address.trim() } }
          : {}),
        name: this.owner.trim(),
        branchName: this.branchName.trim(),
      };
      const credentials = this.legacy ? { ...this.account, password } : proof;
      return this.pos.login({ ...credentials, ...owner }, true);
    }
    this.recoveryKey = '';
    const action = this.usingKey ? 'reset-key' : this.page === 'recuperar' ? 'reset' : 'link';
    await this.run(async (current) => {
      const result = await identity('pos', { action, ...proof });
      if (!current()) return;
      if (!result.ok) throw Error('No se pudieron comprobar los datos. Revísalos e inténtalo de nuevo.');
      this.navigate('login', true);
      this.notice =
        action !== 'link'
          ? this.config?.recoveryKey
            ? 'Contraseña actualizada. Inicia sesión y genera otra clave de recuperación en Seguridad.'
            : 'Contraseña actualizada. Inicia sesión con tu nueva contraseña.'
          : this.config?.emailOnly
            ? 'Correo verificado. Ya puedes iniciar sesión.'
            : 'Correo y celular verificados. Ya puedes iniciar sesión.';
      this.cd.markForCheck();
    });
  }
}
