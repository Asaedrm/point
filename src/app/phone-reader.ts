import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  inject,
  Input,
  ViewChild,
} from '@angular/core';
import { Channel, invoke } from '@tauri-apps/api/core';

import type { Line } from './model';
export type ScanResult = {
  ok: boolean;
  message: string;
  quantity?: number;
  total?: string;
  inventory?: boolean;
  counted?: boolean;
  version?: number;
  lines?: Line[];
};
export type TicketEdit =
  | { type: 'ticket'; seq: number }
  | { type: 'remove'; seq: number; version: number; items: [number, number][] };
type ReaderEvent =
  | { type: 'scan'; seq: number; code: string }
  | TicketEdit
  | { type: 'connected' | 'expired' | 'closed' };

@Component({
  selector: 'pt-phone-reader',
  template: ` <button type="button" class="btn" [class.online]="connected" (click)="open()">
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
      >
        <rect x="5" y="2" width="14" height="20" rx="3" />
        <path d="M11 18h2M9 7v5m3-5v5m3-5v5" />
      </svg>
      {{ connected ? 'Celular conectado' : edit ? 'Vincular celular' : 'Escanear con celular' }}
    </button>
    <dialog #pair aria-labelledby="pair-heading" (cancel)="dismiss()">
      <div class="row dialog-title">
        <h2 id="pair-heading">{{ connected ? 'Lector conectado' : 'Vincular celular' }}</h2>
        <button type="button" class="bare" aria-label="Cerrar" (click)="dismiss()">✕</button>
      </div>
      <b>{{ checkout }}</b>
      @if (connected) {
        <p>
          {{
            edit
              ? 'Los códigos que leas con el celular se agregarán al ticket de esta caja.'
              : checkout.startsWith('Pedido · ')
                ? 'Cada lectura verifica una unidad del pedido.'
                : checkout.startsWith('Inventario · Conteo · ')
                  ? 'Cada lectura suma una unidad al conteo de esta sucursal.'
                  : 'El lector rellenará el código del producto.'
          }}
        </p>
        <button type="button" class="btn danger" (click)="stop(); dismiss()">Desconectar celular</button>
      } @else {
        <ol>
          <li>Conecta el celular a la misma red que la caja.</li>
          <li>En el celular, abre Cobrario y toca <b>Vincular con PC</b>.</li>
          <li>Escanea este QR con la cámara de <b>Cobrario</b>.</li>
        </ol>
        @if (qr) {
          <img [src]="qr" alt="Código QR de vinculación de un solo uso" />
          <small>Válido durante 2 minutos. No compartas este código.</small>
        } @else if (error) {
          <p class="error" role="alert">{{ error }}</p>
          <button type="button" class="btn" (click)="open()">Reintentar</button>
        } @else {
          <p>Preparando la conexión…</p>
        }
        @if (addresses.length > 1) {
          <label
            >Red de la caja<select [value]="address" (change)="start($any($event.target).value)">
              @for (ip of addresses; track ip) {
                <option>{{ ip }}</option>
              }
            </select></label
          >
        }
      }
    </dialog>`,
  styles: [
    `
      .online {
        color: var(--green);
        border-color: #9edfc5;
        background: var(--success-bg);
      }
      dialog {
        font-size: 14px;
        line-height: 1.55;
        text-align: left;
      }
      img {
        width: min(264px, 100%);
        display: block;
        margin: 8px auto;
      }
      ol {
        padding-left: 20px;
        margin: 12px 0;
      }
      dialog > button,
      dialog > label,
      dialog > p {
        margin-top: 16px;
      }
      dialog > small {
        text-align: center;
      }
      dialog > button {
        width: 100%;
      }
    `,
  ],
})
export class PhoneReader {
  @Input({ required: true }) checkout = '';
  @Input({ required: true }) scan!: (code: string) => ScanResult | Promise<ScanResult>;
  @Input() edit?: (command: TicketEdit) => ScanResult;
  @ViewChild('pair') dialog!: ElementRef<HTMLDialogElement>;
  cd = inject(ChangeDetectorRef);
  connected = false;
  addresses: string[] = [];
  address = '';
  qr = '';
  error = '';
  private id = '';

  ngOnChanges() {
    this.stop();
  }
  ngOnDestroy() {
    this.stop();
  }
  @HostListener('window:pagehide') stop() {
    if (this.id) void invoke('stop_reader', { id: this.id }).catch(() => {});
    this.id = '';
    this.connected = false;
    this.qr = '';
    this.error = '';
  }
  dismiss() {
    if (!this.connected) this.stop();
    this.dialog.nativeElement.close();
  }
  async open() {
    this.dialog.nativeElement.showModal();
    if (this.connected) return;
    this.error = '';
    this.addresses = await invoke<string[]>('reader_addresses').catch(() => []);
    if (!this.dialog.nativeElement.open) return;
    if (!this.addresses.length) {
      this.error = 'No se encontró una red local. Conecta la caja al Wi-Fi o por cable.';
      this.cd.markForCheck();
      return;
    }
    await this.start(this.addresses[0]);
  }
  async start(address: string) {
    this.stop();
    this.address = address;
    const id = (this.id = crypto.getRandomValues(new Uint32Array(4)).join('-'));
    const events = new Channel<ReaderEvent>(async (event) => {
      if (this.id !== id) return;
      switch (event.type) {
        case 'connected':
          this.connected = true;
          this.qr = '';
          this.dismiss();
          break;
        case 'ticket':
        case 'remove':
        case 'scan': {
          if (!this.connected) return;
          const result =
            event.type === 'scan'
              ? await this.scan(event.code)
              : (this.edit?.(event) ?? { ok: false, message: 'El lector está en inventario.' });
          if (this.id !== id) return;
          void invoke('reply_reader', { id, seq: event.seq, result }).catch(() => this.stop());
          break;
        }
        default:
          this.stop();
          this.error =
            event.type === 'expired'
              ? 'El QR caducó. Genera otro para continuar.'
              : 'Se perdió la conexión con el celular.';
      }
      this.cd.markForCheck();
    });
    try {
      const payload = await invoke<string>('start_reader', {
        id,
        address,
        checkout: this.checkout,
        events,
      });
      const { default: QR } = await import('qrcode');
      const qr = await QR.toDataURL(payload, { width: 528, margin: 4, errorCorrectionLevel: 'M' });
      if (id === this.id && !this.connected) this.qr = qr;
    } catch {
      if (id === this.id) {
        this.stop();
        this.error = 'No se pudo crear el enlace. Revisa la conexión de la caja.';
      }
    }
    this.cd.markForCheck();
  }
}
