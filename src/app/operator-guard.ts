import {
  Component,
  Input,
  Output,
  EventEmitter,
  ElementRef,
  ViewChild,
  ChangeDetectorRef,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpFailure, type RegisterSync } from './pos-sync';

export const idleDelay = 5 * 60 * 1000;
@Component({
  selector: 'pt-operator-guard',
  imports: [FormsModule],
  template: ` <dialog #prompt aria-labelledby="guard-title" (cancel)="$event.preventDefault(); cancel()">
    <form (ngSubmit)="verify()" autocomplete="off" ngNativeValidate>
      <h2 id="guard-title">{{ locked ? 'Caja bloqueada' : 'Confirma tu identidad' }}</h2>
      <p>{{ locked ? 'Para volver a la caja, confirma tu contraseña.' : message }}</p>
      <label
        >Contraseña de {{ operator
        }}<input
          #secret
          type="password"
          autocomplete="off"
          required
          maxlength="256"
          name="confirmPassword"
          [disabled]="busy"
      /></label>
      @if (error) {
        <p class="error" role="alert">{{ error }}</p>
      }
      <button class="primary" type="submit" [disabled]="busy">
        {{ busy ? 'Verificando…' : locked ? 'Desbloquear caja' : 'Autorizar una vez' }}
      </button>
      @if (locked) {
        <button
          class="link"
          type="button"
          [disabled]="busy || !allowSwitch"
          (click)="switchAccount.emit()"
        >
          Cambiar de operador
        </button>
        @if (!allowSwitch) {
          <small>Desbloquea para guardar tus cambios o terminar el turno local.</small>
        }
      } @else {
        <button class="link" type="button" (click)="cancel()" [disabled]="busy">Cancelar</button>
      }
    </form>
  </dialog>`,
  styles: `
    dialog::backdrop {
      background: var(--bg);
      opacity: 1;
    }
    dialog {
      max-width: min(420px, 94vw);
    }
    form {
      display: grid;
      gap: 16px;
    }
  `,
})
export class OperatorGuard {
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) branch!: string;
  @Input({ required: true }) operator!: string;
  @Input() shared = false;
  @Input() allowSwitch = true;
  @Output() switchAccount = new EventEmitter<void>();
  @ViewChild('prompt', { static: true }) prompt!: ElementRef<HTMLDialogElement>;
  @ViewChild('secret', { static: true }) secret!: ElementRef<HTMLInputElement>;
  private cd = inject(ChangeDetectorRef);
  private resolve?: (ok: boolean) => void;
  private interval = 0;
  private last = Date.now();
  private alive = true;
  private version = 0;
  busy = false;
  locked = false;
  message = '';
  error = '';
  get visible() {
    return this.locked || !!this.resolve;
  }
  private check = () => {
    if (this.shared && !this.locked && Date.now() - this.last >= idleDelay) this.lock();
  };
  private input = (e: Event) => {
    if (this.shared && !this.visible && Date.now() - this.last >= idleDelay) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.lock();
    }
    if (e.isTrusted) this.last = Date.now();
  };
  ngOnInit() {
    for (const type of ['pointerdown', 'keydown', 'wheel', 'input'])
      window.addEventListener(type, this.input, true);
    window.addEventListener('focus', this.check);
    document.addEventListener('visibilitychange', this.check);
    this.interval = window.setInterval(this.check, 1000);
    if (this.shared && this.pos.restored) this.lock();
    this.pos.restored = false;
  }
  ngOnDestroy() {
    this.alive = false;
    this.resolve?.(false);
    window.clearInterval(this.interval);
    for (const type of ['pointerdown', 'keydown', 'wheel', 'input'])
      window.removeEventListener(type, this.input, true);
    window.removeEventListener('focus', this.check);
    document.removeEventListener('visibilitychange', this.check);
    this.prompt.nativeElement.close();
  }
  private show() {
    this.version++;
    this.busy = false;
    this.error = '';
    this.secret.nativeElement.value = '';
    if (!this.prompt.nativeElement.open) this.prompt.nativeElement.showModal();
    this.cd.markForCheck();
    requestAnimationFrame(() => {
      if (this.alive && this.visible) this.secret.nativeElement.focus();
    });
  }
  lock() {
    this.resolve?.(false);
    this.resolve = undefined;
    this.locked = true;
    this.show();
  }
  authorize(message: string) {
    if (this.visible || !this.alive) return Promise.resolve(false);
    if (!this.shared) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      this.message = message;
      this.resolve = resolve;
      this.show();
    });
  }
  cancel() {
    if (!this.locked && !this.busy) this.finish(false);
  }
  private finish(ok: boolean) {
    this.secret.nativeElement.value = '';
    this.prompt.nativeElement.close();
    this.locked = false;
    this.busy = false;
    this.message = '';
    this.last = Date.now();
    this.resolve?.(ok);
    this.resolve = undefined;
    this.cd.markForCheck();
  }
  async verify() {
    if (this.busy || !this.visible) return;
    const password = this.secret.nativeElement.value;
    this.secret.nativeElement.value = '';
    const seq = this.version;
    this.busy = true;
    this.error = '';
    try {
      const result = await this.pos.call(
        'revalidate',
        { password, ...(this.locked ? { unlock: true } : {}) },
        this.branch,
      );
      if (!this.alive || seq !== this.version) return;
      if (result?.ok !== true) throw Error();
      this.finish(true);
    } catch (e) {
      if (!this.alive || seq !== this.version) return;
      this.error =
        e instanceof HttpFailure && e.status === 403
          ? 'Contraseña incorrecta. Intenta de nuevo.'
          : e instanceof HttpFailure
            ? e.message
            : 'Necesitas conexión para verificar tu identidad.';
      this.busy = false;
      this.cd.markForCheck();
      if (e instanceof HttpFailure && e.status === 401) void this.pos.logout('revoked');
      else
        requestAnimationFrame(() => {
          if (this.alive) this.secret.nativeElement.focus();
        });
    }
  }
}
