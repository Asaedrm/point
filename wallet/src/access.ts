import { ChangeDetectorRef, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { phoneKey } from '../../src/app/model';
import { identity, passkeyLogin, socialStart, type AuthConfig } from '../../src/auth';
import { release } from '../../src/connection';
import { setPageTitle } from '../../src/build-profile';
import { WalletIcon } from './icon';
import type { WalletData } from './types';

export type AccessPage = 'login' | 'registro' | 'recuperar' | 'verificar';
type Stage = 'details' | 'legacyPin' | 'legacyName' | 'codes' | 'social' | 'done';
type LoginResponse = WalletData & { invalidPin?: boolean; reservedPin?: boolean; needsName?: boolean };
const digits = /^\d{6}$/;

@Component({
  selector: 'wallet-access',
  imports: [FormsModule, WalletIcon],
  templateUrl: './access.html',
  styleUrl: './access.css',
})
export class WalletAccess {
  @Input({ required: true }) page!: AccessPage;
  @Input({ required: true }) options!: AuthConfig;
  @Input({ required: true }) login!: (body: object) => Promise<LoginResponse>;
  @Input() accountPhone = '';
  @Input() hasPasskeySupport = false;
  @Input() pending = false;
  @Input() message = '';
  @Output() authenticated = new EventEmitter<WalletData>();
  @Output() linked = new EventEmitter<void>();
  @Output() create = new EventEmitter<void>();
  @Output() demo = new EventEmitter<void>();

  private readonly cd = inject(ChangeDetectorRef);
  private version = 0;
  private countdown = 0;
  private challenge = '';
  private request = '';
  readonly release = release;
  phone = '';
  name = '';
  email = '';
  pin = '';
  confirm = '';
  smsCode = '';
  emailCode = '';
  code = '';
  provider = '';
  socialUrl = '';
  stage: Stage = 'details';
  error = '';
  passkeyError = '';
  usingPasskey = false;
  busy = false;
  local = false;
  seconds = 0;

  get signup() {
    return this.page === 'registro';
  }
  get linking() {
    return this.page === 'verificar';
  }
  get legacy() {
    return !release && this.options.legacy && !this.options.verification;
  }
  get purpose() {
    return this.signup ? 'signup' : this.linking ? 'link' : 'reset';
  }
  get demoNumber() {
    return this.legacy && phoneKey(this.phone) === '525512345678';
  }
  get heading() {
    if (this.stage === 'done') return 'PIN actualizado';
    if (this.stage === 'social') return 'Confirma tu acceso';
    if (this.stage === 'codes') return 'Verifica tus datos';
    if (this.stage === 'legacyPin') return 'Tu PIN de Wallet';
    if (this.stage === 'legacyName') return '¿Cómo te llamas?';
    if (this.signup) return 'Crea tu Wallet';
    if (this.linking) return 'Verifica tu cuenta';
    if (this.page === 'recuperar') return 'Recupera tu PIN';
    return 'Inicia sesión';
  }
  get next() {
    if (this.stage === 'legacyName' || (this.stage === 'codes' && this.signup)) return 'Crear mi cuenta';
    if (this.stage === 'legacyPin' || this.stage === 'social') return 'Verificar';
    if (this.stage === 'codes') return this.linking ? 'Verificar mi cuenta' : 'Actualizar PIN';
    if (this.page === 'login') return 'Iniciar sesión';
    if (this.signup && this.legacy) return 'Continuar';
    return 'Enviar códigos';
  }
  ngOnChanges(changes: Record<string, unknown>) {
    if (!('page' in changes) && !('accountPhone' in changes)) return;
    this.reset();
    this.phone = this.linking ? this.accountPhone : '';
    this.email = this.name = '';
    setPageTitle(this.heading + ' · Cobrario Wallet');
  }
  ngOnDestroy() {
    this.reset();
    setPageTitle('Cobrario Wallet · Mis tickets');
  }
  reset() {
    this.version++;
    clearInterval(this.countdown);
    this.stage = 'details';
    this.busy = this.local = this.usingPasskey = false;
    this.passkeyError = '';
    this.pin = this.confirm = this.error = this.request = this.challenge = this.socialUrl = '';
    this.smsCode = this.emailCode = this.code = '';
  }
  private async run(operation: (version: number) => Promise<void>, method?: 'passkey') {
    if (this.busy || this.pending) return;
    this.error = this.passkeyError = '';
    this.usingPasskey = method === 'passkey';
    this.busy = true;
    const id = ++this.version;
    try {
      await operation(id);
    } catch (e) {
      if (id !== this.version) return;
      if (this.usingPasskey) {
        this.passkeyError =
          e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'El acceso se canceló. Inténtalo de nuevo o usa tu PIN de Wallet.'
            : 'No se pudo usar la llave. Inténtalo de nuevo o entra con tu PIN de Wallet.';
      } else {
        this.error =
          e instanceof Error && e.name === 'Error' && e.message.includes(' ')
            ? e.message
            : 'No pudimos completar la solicitud. Revisa tu conexión e inténtalo de nuevo.';
      }
    } finally {
      if (id === this.version) {
        this.busy = this.usingPasskey = false;
        this.cd.markForCheck();
      }
    }
  }
  private validatePhone() {
    this.phone = this.phone.trim();
    if (this.page !== 'login' && !this.legacy && !/^52\d{10}$/.test(phoneKey(this.phone)))
      throw Error('Escribe tu celular de México con 10 dígitos.');
    if (!phoneKey(this.phone))
      throw Error('Escribe tu celular de 10 dígitos o incluye el prefijo internacional.');
  }
  private validatePin() {
    if (!digits.test(this.pin)) throw Error('El PIN debe tener seis dígitos.');
    if (this.stage === 'codes' && !this.linking && this.pin === '123456')
      throw Error('Elige otro PIN que sea más difícil de adivinar.');
  }
  private async signIn(id: number, body: object) {
    const result = await this.login(body);
    if (id !== this.version) return;
    if (result.needsName && this.signup && this.legacy) {
      this.stage = 'legacyName';
      return;
    }
    if (!result.profile || !result.session || result.invalidPin || result.reservedPin) {
      this.pin = this.confirm = '';
      if (this.stage === 'legacyName') this.stage = 'legacyPin';
      throw Error(
        result.reservedPin
          ? 'Ese PIN está reservado para la demo. Elige otro.'
          : this.stage === 'codes'
            ? 'Revisa tus datos y los códigos de verificación.'
            : this.stage === 'social'
              ? 'No pudimos confirmar tu acceso. Revisa el código y la cuenta vinculada.'
              : 'No pudimos iniciar sesión. Revisa tu celular y tu PIN.',
      );
    }
    this.reset();
    this.authenticated.emit(result);
  }
  passkey() {
    return this.run(async (id) => {
      const { ticket } = await passkeyLogin();
      if (id === this.version) await this.signIn(id, { ticket });
    }, 'passkey');
  }
  social(provider: 'google' | 'apple') {
    return this.run(async (id) => {
      this.validatePhone();
      const { request, url } = await socialStart('wallet', provider, { phone: this.phone });
      if (id !== this.version) return;
      this.request = request;
      this.socialUrl = url;
      this.provider = provider === 'apple' ? 'Apple' : 'Google';
      this.stage = 'social';
      this.pin = '';
    });
  }
  private async sendCodes(id: number) {
    this.validatePhone();
    if (!this.options.verification) throw Error('La verificación no está disponible en este momento.');
    if (!this.email.trim()) throw Error('Escribe tu correo electrónico.');
    if (this.signup && !this.name.trim()) throw Error('Escribe tu nombre.');
    const res = await identity('wallet', {
      action: 'send',
      purpose: this.purpose,
      phone: this.phone,
      email: this.email.trim(),
    });
    if (id !== this.version) return;
    this.challenge = res.challenge;
    this.local = !!res.local && !release;
    this.stage = 'codes';
    this.smsCode = this.emailCode = '';
    clearInterval(this.countdown);
    const deadline = Date.now() + 60000;
    this.seconds = 60;
    this.countdown = window.setInterval(() => {
      this.seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (!this.seconds) clearInterval(this.countdown);
      this.cd.markForCheck();
    }, 1000);
  }
  resend() {
    if (this.stage === 'codes' && !this.seconds) void this.run((id) => this.sendCodes(id));
  }
  submit() {
    return this.run(async (id) => {
      if (this.stage === 'social') {
        if (!/^\d{8}$/.test(this.code)) throw Error('Escribe el código de ocho dígitos.');
        return this.signIn(id, { request: this.request, code: this.code });
      }
      this.validatePhone();
      if (this.stage === 'details' && this.page !== 'login') {
        if (this.signup && this.legacy) {
          this.stage = 'legacyPin';
          return;
        }
        return this.sendCodes(id);
      }
      this.validatePin();
      const credentials = { phone: this.phone, pin: this.pin };
      if (this.stage === 'codes') {
        if (!digits.test(this.smsCode) || !digits.test(this.emailCode))
          throw Error('Escribe los dos códigos de seis dígitos.');
        if (!this.linking && this.pin !== this.confirm) throw Error('Los PIN no coinciden.');
        const data = {
          ...credentials,
          challenge: this.challenge,
          email: this.email.trim(),
          emailCode: this.emailCode,
          smsCode: this.smsCode,
        };
        if (this.signup) return this.signIn(id, { ...data, name: this.name.trim() });
        const result = await identity('wallet', { ...data, action: this.purpose });
        if (id !== this.version) return;
        if (!result.ok) throw Error('No pudimos confirmar los datos. Revisa los códigos.');
        this.reset();
        if (this.linking) this.linked.emit();
        else {
          this.stage = 'done';
          this.cd.markForCheck();
        }
        return;
      }
      if (this.stage === 'legacyName' && !this.name.trim()) throw Error('Escribe tu nombre.');
      return this.signIn(id, {
        ...credentials,
        name: this.stage === 'legacyName' ? this.name.trim() : '',
      });
    });
  }
}
