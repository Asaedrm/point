import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  Input,
  TemplateRef,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Icon } from './icon';

type Progress = { downloaded: number; total: number | null; resumed?: boolean; retrying?: boolean };

// Keep the dialog above both login and the register. A session expiring during
// a download must not dismiss it or enable another sale before the restart.
@Component({
  selector: 'pt-desktop-update',
  imports: [Icon],
  template: `
    <ng-template #trigger>
      @if (version(); as next) {
        <button
          class="update"
          type="button"
          aria-haspopup="dialog"
          [attr.aria-label]="
            (paused() ? 'Reanudar la descarga de ' : 'Descargar ') +
            'Cobrario ' +
            next +
            ', instalar y reiniciar la aplicación'
          "
          (keydown.escape)="hideHint = true"
          (pointerenter)="hideHint = false"
          (focus)="hideHint = false"
          (click)="install()"
        >
          <pt-icon name="download" />
          @if (!hideHint) {
            <span aria-hidden="true">Instalar Cobrario {{ next }} y reiniciar</span>
          }
        </button>
      }
    </ng-template>
    <dialog
      #dialog
      aria-labelledby="update-title"
      aria-describedby="update-description"
      (cancel)="installing() ? $event.preventDefault() : undefined"
    >
      <div class="heading">
        <pt-icon name="download" />
        <h2 id="update-title">Cobrario {{ version() }}</h2>
      </div>
      @if (!message() || paused()) {
        <div class="status">
          <b role="status">{{ status() }}</b>
          @if (percent() !== null) {
            <b aria-hidden="true">{{ percent() }} %</b>
          }
        </div>
        <progress
          max="100"
          [attr.value]="percent()"
          aria-label="Descarga de la actualización"
        ></progress>
      }
      @if (message()) {
        <p id="update-description" role="alert">{{ message() }}</p>
        <div class="actions">
          <button class="btn" type="button" (click)="dialog.close()">Cerrar</button>
          @if (failed()) {
            <button class="primary" type="button" (click)="install()">
              {{ paused() ? 'Reanudar' : 'Reintentar' }}
            </button>
          }
        </div>
      } @else {
        <p id="update-description">
          {{
            retrying()
              ? 'Se interrumpió la conexión. Mantén Cobrario abierto.'
              : 'La aplicación se reiniciará al terminar la instalación.'
          }}
        </p>
      }
    </dialog>
  `,
  styles: `
    .update {
      position: relative;
      flex: none;
      width: 38px;
      height: 38px;
      border-radius: 50%;
      background: var(--pale);
      color: var(--blue);
    }
    .update:hover,
    .update:focus-visible {
      box-shadow: inset 0 0 0 1.5px currentColor;
    }
    .update span {
      display: none;
      position: absolute;
      pointer-events: none;
      z-index: 10;
      top: calc(100% + 6px);
      right: 0;
      width: max-content;
      max-width: min(260px, 65vw);
      overflow-wrap: anywhere;
      padding: 8px 12px;
      font-size: 13px;
      line-height: 1.4;
      letter-spacing: normal;
      border-radius: 8px;
      color: var(--surface);
      background: var(--ink);
    }
    .update:hover span,
    .update:focus-visible span {
      display: block;
    }
    .heading,
    .status,
    .actions {
      display: flex;
      gap: 12px;
      align-items: center;
    }
    .heading {
      margin-bottom: 18px;
      overflow-wrap: anywhere;
    }
    pt-icon {
      font-size: 20px;
    }
    .heading pt-icon {
      color: var(--blue);
    }
    .status {
      justify-content: space-between;
    }
    .actions {
      justify-content: flex-end;
      margin-top: 18px;
    }
    .actions .primary {
      width: auto;
    }
    progress {
      display: block;
      margin: 8px 0 14px;
      width: 100%;
      accent-color: var(--action);
    }
  `,
})
export class DesktopUpdate {
  @Input({ required: true }) blocked!: () => string;
  @ViewChild('trigger', { static: true }) trigger!: TemplateRef<unknown>;
  @ViewChild('dialog', { static: true }) dialog!: ElementRef<HTMLDialogElement>;
  readonly version = signal('');
  readonly installing = signal(false);
  readonly message = signal('');
  readonly failed = signal(false);
  readonly percent = signal<number | null>(null);
  readonly paused = signal(false);
  readonly retrying = signal(false);
  private readonly resumedFrom = signal<number | null | undefined>(undefined);
  readonly status = computed(() => {
    if (this.percent() === 100) return 'Verificando e instalando…';
    if (this.paused()) return 'Descarga en pausa';
    if (this.retrying()) return 'Reintentando automáticamente…';
    const start = this.resumedFrom();
    if (start === undefined) return 'Descargando…';
    return start === null ? 'Reanudando la descarga…' : 'Reanudando desde el ' + start + ' %…';
  });
  hideHint = false;
  private readonly cd = inject(ChangeDetectorRef);
  private checking?: Promise<void>;
  private lastCheck = 0;
  private timer?: number;

  ngOnInit() {
    this.check();
    this.timer = window.setInterval(() => this.refresh(), 15 * 60_000);
  }
  ngOnDestroy() {
    window.clearInterval(this.timer);
  }

  @HostListener('window:focus')
  @HostListener('document:visibilitychange')
  refresh() {
    if (Date.now() - this.lastCheck >= 5 * 60_000) this.check();
  }

  @HostListener('window:online')
  check() {
    if (this.checking || this.dialog.nativeElement.open || !navigator.onLine || document.hidden) return;
    this.lastCheck = Date.now();
    this.checking = this.lookup().finally(() => {
      this.checking = undefined;
    });
  }

  private async lookup() {
    try {
      const update = await invoke<{ version: string } | null>('check_desktop_update');
      if (update?.version !== this.version()) this.paused.set(false);
      this.version.set(update?.version ?? '');
    } catch {
      // An unavailable update service should never interrupt the register.
    }
  }

  private progress({ downloaded, total, resumed, retrying }: Progress) {
    // Downloaded is an absolute offset, including bytes retained by Rust.
    const percent = total && total > 0 ? Math.min(100, Math.floor((100 * downloaded) / total)) : null;
    if (percent !== null || !retrying) this.percent.set(percent);
    if (resumed) this.resumedFrom.set(percent);
    else if (this.retrying() || (percent ?? 0) < (this.resumedFrom() ?? 0))
      this.resumedFrom.set(undefined);
    this.retrying.set(!!retrying && percent !== 100);
  }

  async install() {
    if (!this.version() || this.installing()) return;
    const requested = this.version();
    const dialog = this.dialog.nativeElement;
    this.message.set(this.blocked());
    this.failed.set(this.paused() && !!this.message());
    if (!this.message()) {
      if (!this.paused()) this.percent.set(null);
      this.resumedFrom.set(this.paused() ? this.percent() : undefined);
      this.paused.set(false);
      this.retrying.set(false);
    }
    this.cd.detectChanges();
    if (!dialog.open) dialog.showModal();
    if (this.message()) return;
    this.installing.set(true);
    let unlisten;
    try {
      if (this.checking) await this.checking;
      if (requested !== this.version()) throw 'update_changed';
      unlisten = await listen<Progress>(
        'desktop-update-progress',
        ({ payload }) => this.progress(payload),
        { target: 'main' },
      );
      // Only Rust holds the pending update, the feed URL and its public key.
      await invoke('install_desktop_update');
    } catch (error) {
      if (error === 'update_changed') {
        this.version.set('');
        await this.lookup();
        this.message.set(
          this.version()
            ? 'La versión disponible cambió. Cierra este aviso y vuelve a pulsar el botón de descarga.'
            : 'Esta versión ya no está disponible. Puedes seguir usando Cobrario.',
        );
      } else if (error === 'download_interrupted') {
        this.paused.set(true);
        this.message.set('Se conservó el avance. Cuando recuperes la conexión, pulsa Reanudar.');
        this.failed.set(true);
      } else {
        const problem =
          error === 'verification_failed'
            ? 'No se pudo verificar la firma. Se descartó la descarga. Si ocurre de nuevo, contacta a soporte.'
            : error === 'download_storage'
              ? 'No se pudo guardar la descarga. Revisa el espacio libre y los permisos del equipo.'
              : error === 'install_failed'
                ? 'No se pudo instalar la actualización. Revisa el espacio libre y los permisos de la aplicación.'
                : 'No se pudo descargar la actualización. Revisa tu conexión y vuelve a intentarlo.';
        this.message.set(problem);
        this.failed.set(true);
      }
      this.installing.set(false);
    } finally {
      await unlisten?.();
    }
  }
}
