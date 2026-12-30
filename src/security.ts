import { Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

@Component({
  selector: 'point-security',
  imports: [FormsModule],
  template: `
    <h1>Verificación en dos pasos</h1>
    @if (codes().length) {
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
        <form (ngSubmit)="submit()" ngNativeValidate class="panel">
          <label
            >Contraseña actual<input
              required
              type="password"
              name="password"
              autocomplete="current-password"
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
                [(ngModel)]="otp"
            /></label>
            <p>Al confirmar se cerrarán las sesiones de tu cuenta en todos los dispositivos.</p>
          }
          <div class="row">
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
    form,
    label {
      display: grid;
      gap: 12px;
      min-width: 0;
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
  profile = signal<{ superAdmin?: boolean; twoFactor: boolean; twoFactorAvailable: boolean } | null>(
    null,
  );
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
    this.enrollment.set(null);
    this.password = this.otp = '';
    this.error.set('');
  }
  async submit() {
    if (this.busy()) return;
    const action = this.profile()?.twoFactor
      ? this.profile()?.superAdmin
        ? 'regenerate'
        : 'disable'
      : this.enrollment()
        ? 'enable'
        : 'begin';
    this.busy.set(true);
    this.error.set('');
    try {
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
      this.error.set(
        e === 429
          ? 'Espera un minuto antes de volver a intentar.'
          : 'No se pudo confirmar. Revisa tu contraseña y el código actual.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
