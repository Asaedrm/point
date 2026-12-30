import {
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

type KeyAction = 'generate' | 'revoke';
type Profile = {
  superAdmin?: boolean;
  twoFactor: boolean;
  twoFactorAvailable: boolean;
  recoveryKey?: boolean;
};

@Component({
  selector: 'point-security',
  imports: [FormsModule],
  template: `
    @if (codes().length) {
      <h1>Verificación en dos pasos</h1>
      <h2>Guarda tus códigos de recuperación</h2>
      <p>
        Solo se muestran una vez. Conserva una copia privada fuera de este dispositivo. Si pierdes el
        autenticador, usa un código junto con tu contraseña para configurar otro.
      </p>
      <ol>
        @for (code of codes(); track code) {
          <li>
            <code>{{ code }}</code>
          </li>
        }
      </ol>
      <button class="btn primary" type="button" (click)="finish()">Ya guardé mis códigos</button>
    } @else if (profile(); as me) {
      @if (!me.superAdmin && typeof me.recoveryKey === 'boolean' && !enrollment()) {
        <section aria-label="Clave de recuperación">
          <h2 #keyHeading tabindex="-1">Clave de recuperación</h2>
          @if (generatedKey(); as key) {
            <p role="status">
              Guarda esta clave fuera de este dispositivo. Solo se muestra ahora y se ocultará en tres
              minutos. No la compartas ni con soporte.
            </p>
            <code class="key">{{ key }}</code>
            <button type="button" class="btn primary" (click)="hideKey()">Ya guardé mi clave</button>
          } @else if (keyAction()) {
            <p>
              @if (keyAction() === 'revoke') {
                Si revocas tu clave, perderás la opción de recuperar tu contraseña sin correo hasta que
                generes otra.
              } @else {
                @if (me.recoveryKey) {
                  La clave anterior dejará de funcionar.
                }
                Guarda la nueva clave en un lugar privado. Solo la verás una vez.
              }
              @if (me.twoFactor) {
                Usa un código nuevo de tu autenticador.
              }
            </p>
          } @else {
            @if (notice()) {
              <p role="status">{{ notice() }}</p>
            }
            <p>
              @if (me.recoveryKey) {
                Tienes una clave activa. Puedes usarla una vez para recuperar tu contraseña sin correo.
                Dejará de funcionar si cambias la contraseña.
              } @else {
                Genera una clave de un solo uso para recuperar tu contraseña si no puedes recibir el
                correo.
              }
            </p>
            <div class="row">
              <button class="btn" type="button" [disabled]="busy()" (click)="manageKey('generate')">
                {{ me.recoveryKey ? 'Renovar clave' : 'Generar clave de recuperación' }}
              </button>
              @if (me.recoveryKey) {
                <button
                  class="link danger"
                  type="button"
                  [disabled]="busy()"
                  (click)="manageKey('revoke')"
                >
                  Revocar clave
                </button>
              }
            </div>
          }
        </section>
      }
      @if (!keyAction() && !generatedKey()) {
        @if (me.superAdmin) {
          <h1>Verificación en dos pasos</h1>
        } @else {
          <h2>Verificación en dos pasos</h2>
        }
        @if (!me.twoFactorAvailable) {
          <p>La verificación en dos pasos aún no está configurada en el servidor.</p>
        } @else {
          <p>
            {{
              me.twoFactor
                ? 'Activa. Al iniciar sesión se te pedirá un código de tu autenticador.'
                : 'Agrega un código temporal de tu aplicación de autenticación al inicio de sesión.'
            }}
          </p>
          @if (me.superAdmin && me.twoFactor) {
            <p>
              La cuenta de plataforma requiere verificación en dos pasos. Guarda tus códigos de
              recuperación en un lugar seguro.
            </p>
            <p>
              Al generar códigos nuevos, los anteriores dejarán de funcionar. Usa un código de
              autenticación distinto del que utilizaste para entrar.
            </p>
          }
        }
      }
      @if (!generatedKey() && (keyAction() || me.twoFactorAvailable)) {
        <form (ngSubmit)="submit()" ngNativeValidate class="panel">
          <label
            >Contraseña actual<input
              required
              type="password"
              name="password"
              autocomplete="current-password"
              [disabled]="busy()"
              [(ngModel)]="password"
          /></label>
          @if (enrollment(); as pair) {
            <p>Escanea este QR en tu autenticador. Mantén en privado la clave y el código.</p>
            <img [src]="pair.qr" alt="QR para configurar tu autenticador" width="210" height="210" />
            <details>
              <summary>Usar clave manual</summary>
              <code>{{ pair.secret }}</code>
            </details>
          }
          @if (me.twoFactor || enrollment()) {
            <label
              >Código de 6 dígitos<input
                required
                pattern="[0-9]{6}"
                inputmode="numeric"
                maxlength="6"
                name="otp"
                autocomplete="one-time-code"
                [disabled]="busy()"
                [(ngModel)]="otp"
            /></label>
            @if (!keyAction()) {
              <p>Al confirmar se cerrarán las sesiones de tu cuenta en todos los dispositivos.</p>
            }
          }
          <div class="row">
            @if (keyAction(); as action) {
              <button class="btn primary" [class.destructive]="action === 'revoke'" [disabled]="busy()">
                {{ action === 'revoke' ? 'Confirmar revocación' : 'Generar nueva clave' }}
              </button>
              <button type="button" class="btn" (click)="manageKey(null)" [disabled]="busy()">
                Cancelar
              </button>
            } @else {
              <button class="btn primary" [disabled]="busy()">
                {{
                  me.twoFactor
                    ? me.superAdmin
                      ? 'Renovar códigos de recuperación'
                      : 'Desactivar verificación'
                    : enrollment()
                      ? 'Activar verificación'
                      : 'Configurar autenticador'
                }}
              </button>
              @if (enrollment()) {
                <button class="btn" type="button" (click)="clear()" [disabled]="busy()">Cancelar</button>
              }
            }
          </div>
        </form>
      }
    }
    @if (error()) {
      <p role="alert">{{ error() }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 16px;
      max-width: 570px;
    }
    section,
    form,
    label {
      display: grid;
      gap: 12px;
      min-width: 0;
    }
    section:has(+ h2) {
      border-bottom: 1px solid var(--border);
      padding-bottom: 16px;
    }
    .key {
      background: var(--pale);
      color: var(--ink);
      font-size: 16px;
      border-radius: 8px;
      padding: 12px;
      user-select: all;
    }
    label {
      font-weight: 600;
      gap: 6px;
    }
    form {
      padding: clamp(16px, 4vw, 28px);
    }
    input {
      padding: 10px 12px;
      font-size: 16px;
      border: 1px solid var(--border);
      border-radius: 8px;
      width: 100%;
    }
    img {
      max-width: 100%;
      height: auto;
    }
    p {
      color: var(--secondary);
    }
    [role='alert'] {
      color: var(--red);
    }
    .row {
      flex-wrap: wrap;
    }
    button {
      min-height: 44px;
      height: auto;
      white-space: normal;
    }
    ol {
      margin: 0;
      padding-left: 1.8em;
      line-height: 2;
      font-variant-numeric: tabular-nums;
    }
    code {
      overflow-wrap: anywhere;
    }
  `,
})
export class Security {
  request = input.required<(path: string, body?: object) => Promise<any>>();
  changed = output<void>();
  codes = signal<string[]>([]);
  finish() {
    this.codes.set([]);
    this.changed.emit();
  }
  profile = signal<Profile | null>(null);
  keyAction = signal<KeyAction | null>(null);
  generatedKey = signal('');
  notice = signal('');
  private readonly keyHeading = viewChild<ElementRef>('keyHeading');
  private readonly destroyRef = inject(DestroyRef);
  enrollment = signal<{ secret: string; qr: string } | null>(null);
  busy = signal(false);
  error = signal('');
  password = '';
  otp = '';
  private timeout = 0;
  async ngOnInit() {
    try {
      this.profile.set(await this.request()('me'));
    } catch {
      this.error.set('No se pudo consultar la seguridad de tu cuenta. Vuelve a entrar al panel.');
    }
  }
  ngOnDestroy() {
    this.clear();
  }
  clear() {
    clearTimeout(this.timeout);
    this.generatedKey.set('');
    this.keyAction.set(null);
    this.notice.set('');
    this.enrollment.set(null);
    this.password = this.otp = '';
    this.error.set('');
  }
  manageKey(action: KeyAction | null) {
    this.clear();
    this.keyAction.set(action);
    this.keyHeading()?.nativeElement.focus();
  }
  hideKey() {
    this.manageKey(null);
    this.notice.set('Clave oculta. Si no guardaste una copia, renueva tu clave.');
  }
  private async updateKey(action: KeyAction, me: Profile) {
    const result = await this.request()('recovery-key', {
      action,
      password: this.password,
      ...(me.twoFactor ? { otp: this.otp } : {}),
    });
    if (this.destroyRef.destroyed) return;
    if (!result.ok || (action === 'generate' && !result.recoveryKey)) throw Error();
    this.manageKey(null);
    this.profile.set({ ...me, recoveryKey: action === 'generate' });
    if (action === 'generate') {
      this.generatedKey.set(result.recoveryKey);
      this.timeout = window.setTimeout(() => this.hideKey(), 180000);
    } else {
      this.notice.set('Clave revocada.');
    }
  }
  async submit() {
    const me = this.profile();
    if (!me || this.busy() || this.generatedKey()) return;
    const keyAction = this.keyAction();
    const action = me.twoFactor
      ? me.superAdmin
        ? 'regenerate'
        : 'disable'
      : this.enrollment()
        ? 'enable'
        : 'begin';
    this.busy.set(true);
    this.error.set('');
    try {
      if (keyAction) {
        await this.updateKey(keyAction, me);
        return;
      }
      const result = await this.request()('two-factor', {
        action,
        password: this.password,
        ...(action === 'begin' ? {} : { otp: this.otp }),
      });
      if (action === 'begin') {
        const qr = (await import('qrcode')).default;
        const url = await qr.toDataURL(result.uri, { width: 420, margin: 4 });
        this.enrollment.set({ secret: result.secret, qr: url });
        this.timeout = window.setTimeout(() => this.clear(), 180000);
      } else if (result.ok) {
        this.clear();
        if (result.recoveryCodes?.length) this.codes.set(result.recoveryCodes);
        else this.changed.emit();
      }
    } catch (e) {
      this.otp = '';
      if (keyAction) this.password = '';
      this.error.set(
        e === 429
          ? 'Espera un minuto antes de volver a intentar.'
          : keyAction && e !== 400 && e !== 401
            ? 'No pudimos confirmar el cambio. Vuelve a abrir Seguridad para revisar el estado de la clave.'
            : keyAction && !me.twoFactor
              ? 'No se pudo confirmar. Revisa tu contraseña actual.'
              : 'No se pudo confirmar. Revisa tu contraseña y el código actual.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
