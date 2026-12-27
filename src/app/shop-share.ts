import { Component, input, signal } from '@angular/core';
import { Icon } from './icon';

// Created only on the share view. Keep the URL and the downloadable image in sync.
@Component({
  selector: 'point-shop-share',
  imports: [Icon],
  template: `
    <div>
      <h2>Compartir tienda</h2>
      @if (reserved()) {
        <p>
          Tu dirección {{ reserved() }} está reservada. Hasta que esté activa, usa el enlace de Wallet y
          su QR.
        </p>
      } @else {
        <p>Comparte el enlace en redes o imprime el QR en bolsas, tarjetas y anuncios.</p>
      }
      <a class="address" [href]="url()" target="_blank" rel="noopener noreferrer"
        >{{ url() }} <pt-icon name="arrow-up-right"
      /></a>
      <div class="actions">
        @if (nativeShare) {
          <button class="primary" type="button" (click)="share()">Compartir enlace</button>
        }
        <button class="btn" type="button" (click)="copy()">Copiar enlace</button>
      </div>
      @if (message()) {
        <p role="status">{{ message() }}</p>
      }
    </div>
    <div class="poster">
      @if (qr()) {
        <img
          [src]="qr()"
          width="228"
          height="228"
          alt="Código QR para visitar la tienda de esta sucursal"
        />
        <a [href]="qr()" class="btn" [download]="filename"><pt-icon name="download" />Descargar QR</a>
      } @else if (failed()) {
        <p role="alert">No se pudo crear el QR.</p>
        <button type="button" class="btn" (click)="generate()">Reintentar</button>
      } @else {
        <p role="status">Preparando QR…</p>
      }
    </div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(190px, 32%);
      align-items: center;
      gap: 24px;
      padding: clamp(16px, 3vw, 32px);
    }
    div {
      min-width: 0;
    }
    p {
      margin-block: 10px;
    }
    a {
      color: var(--blue);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }
    .address {
      overflow-wrap: anywhere;
      max-width: 100%;
      font-size: 16px;
      font-weight: 600;
      margin: 8px 0 18px;
    }
    .address:hover {
      text-decoration: underline;
    }
    .poster {
      display: grid;
      justify-items: center;
      gap: 16px;
    }
    img {
      max-width: 100%;
      height: auto;
      border-radius: 10px;
      border: 1px solid var(--border);
    }
    .actions {
      flex-wrap: wrap;
    }
    button,
    .btn {
      min-height: 44px;
    }
    @media (max-width: 740px) {
      :host {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
})
export class ShopShare {
  url = input.required<string>();
  reserved = input('');
  message = signal('');
  qr = signal('');
  failed = signal(false);
  readonly nativeShare = typeof navigator.share === 'function';
  private generation = 0;
  get filename() {
    return 'QR-' + (this.reserved() || new URL(this.url()).hostname).split('.')[0] + '.png';
  }
  ngOnChanges() {
    void this.generate();
  }
  async generate() {
    const n = ++this.generation;
    this.qr.set('');
    this.message.set('');
    this.failed.set(false);
    try {
      const qr = (await import('qrcode')).default;
      const image = await qr.toDataURL(this.url(), {
        margin: 4,
        width: 1024,
        errorCorrectionLevel: 'M',
      });
      if (n === this.generation) this.qr.set(image);
    } catch {
      if (n === this.generation) this.failed.set(true);
    }
  }
  async copy() {
    try {
      await navigator.clipboard.writeText(this.url());
      this.message.set('Enlace copiado.');
    } catch {
      this.message.set('Mantén pulsado el enlace o haz clic derecho para copiarlo.');
    }
  }
  async share() {
    try {
      await navigator.share({ url: this.url() });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError'))
        this.message.set('Usa Copiar enlace para compartir tu tienda.');
    }
  }
}
