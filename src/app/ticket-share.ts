import { Component, Input, ChangeDetectorRef, inject, HostListener } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Sale, money } from './model';

@Component({
  selector: 'pt-ticket-share',
  template: `
    <b>{{ branch }} · {{ money(sale.total) }}</b>
    @if (qr) {
      <img [src]="qr" alt="QR para descargar el ticket PDF" />
      <h3>Escanea para descargar el PDF</h3>
      <p>Usa la cámara de tu teléfono. No necesitas instalar Cobrario.</p>
      @if (local) {
        <small>Conéctate al mismo Wi-Fi que la caja.</small>
      }
      @if (desktop) {
        <small>Válido durante 3 minutos o hasta cerrar este QR.</small>
      }
    } @else if (error) {
      <p role="alert">{{ error }}</p>
      <button class="btn" type="button" (click)="start()">Generar otro QR</button>
    } @else {
      <p>Preparando ticket…</p>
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
    @if (download && !desktop) {
      <a [href]="download" [download]="'ticket-' + sale.id + '.pdf'">Descargar PDF aquí</a>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        justify-items: center;
        text-align: center;
        gap: 8px;
      }
      img {
        width: min(100%, 288px);
        display: block;
        image-rendering: pixelated;
      }
      h3,
      p {
        margin: 0;
      }
      small {
        font-size: 13px;
      }
      a {
        font-weight: 600;
        color: var(--blue);
        padding: 8px;
      }
    `,
  ],
})
export class TicketShare {
  @Input({ required: true }) sale!: Sale;
  @Input({ required: true }) branch = '';
  readonly desktop = isTauri();
  local = this.desktop || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  money = money;
  qr = '';
  error = '';
  download = '';
  addresses: string[] = [];
  address = '';
  cd = inject(ChangeDetectorRef);
  private id = '';
  private timer = 0;
  ngOnInit() {
    void this.start();
  }
  ngOnDestroy() {
    this.stop();
  }
  @HostListener('window:pagehide') stop() {
    if (this.id && this.desktop) void invoke('hide_ticket', { id: this.id }).catch(() => {});
    this.id = '';
    clearTimeout(this.timer);
    if (this.download) URL.revokeObjectURL(this.download);
    this.download = this.qr = this.error = '';
  }
  async start(ip?: string) {
    this.stop();
    const id = (this.id = crypto.getRandomValues(new Uint32Array(4)).join('-'));
    try {
      const { receipt, makePdf, pdfUrl } = await import('./ticket-pdf');
      const r = receipt(this.sale, this.branch);
      const pdf = await makePdf(r);
      if (id !== this.id) return;
      let url: string;
      if (this.desktop) {
        this.addresses = await invoke<string[]>('reader_addresses');
        if (id !== this.id) return;
        this.address = ip ?? this.addresses[0];
        if (!this.address) throw Error();
        url = await invoke<string>('show_ticket', {
          id,
          address: this.address,
          number: r.number,
          pdf: Array.from(pdf),
        });
        if (id !== this.id) return;
        this.timer = window.setTimeout(() => {
          this.stop();
          this.error = 'El QR venció. Puedes generar uno nuevo.';
          this.cd.markForCheck();
        }, 180000);
      } else {
        this.download = pdfUrl(pdf);
        const { encodeTicket } = await import('./ticket-web');
        const base = this.local
          ? await fetch('http://127.0.0.1:4202/', { signal: AbortSignal.timeout(3000) }).then((res) =>
              res.text(),
            )
          : location.origin + location.pathname;
        if (
          this.local &&
          !/^http:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)[\d.]+:\d+\/$/.test(base)
        )
          throw Error();
        url = base + encodeTicket(r);
      }
      const { default: QR } = await import('qrcode');
      const qr = await QR.toDataURL(url, { width: 864, margin: 4, errorCorrectionLevel: 'M' });
      if (id === this.id) this.qr = qr;
    } catch (e) {
      if (id === this.id) {
        this.error =
          e instanceof Error && e.message.startsWith('Este ticket')
            ? e.message
            : 'No se pudo generar el QR. Revisa la conexión a la red local.';
      }
    }
    this.cd.markForCheck();
  }
}
