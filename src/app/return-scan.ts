import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  inject,
  Output,
  Input,
  ViewChild,
} from '@angular/core';
import { isReceiptCode, phoneKey } from './model';
import { isWalletCode } from '../../wallet/src/types';

@Component({
  selector: 'pt-return-scan',
  template: `
    @if (wallet) {
      <p>Escanea el QR personal con el lector de caja o busca el celular del cliente.</p>
    } @else {
      <p>
        Busca el QR de cambios y devoluciones al pie del PDF del cliente. Usa el lector de la caja o la
        cámara de este equipo.
      </p>
    }
    <input
      #entry
      [type]="wallet ? 'password' : 'text'"
      [attr.inputmode]="wallet ? 'tel' : 'text'"
      data-focus
      autocomplete="off"
      [placeholder]="wallet ? 'Celular o QR personal' : 'Escanea el QR del ticket'"
      [attr.aria-label]="wallet ? 'Celular o QR personal' : 'Código del ticket'"
      (keydown.enter)="$event.preventDefault(); read(entry.value); entry.value = ''"
    />
    @if (wallet) {
      <button type="button" class="primary" (click)="read(entry.value); entry.value = ''">
        Buscar Wallet
      </button>
    }
    <video #video [hidden]="!stream" playsinline muted></video>
    <button type="button" class="btn" (click)="toggle()">
      {{ stream ? 'Apagar cámara' : 'Usar cámara' }}
    </button>
    <button type="button" class="link" (click)="file.click()">Leer QR de una imagen</button>
    <input
      #file
      type="file"
      hidden
      accept="image/png,image/jpeg,image/webp"
      (change)="load(file.files?.[0]); file.value = ''"
    />
    @if (error) {
      <div class="error" role="alert">{{ error }}</div>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 14px;
      }
      video {
        width: 100%;
        max-height: 42vh;
        background: #182137;
        border-radius: 14px;
      }
      input[hidden] {
        display: none;
      }
    `,
  ],
})
export class ReturnScan {
  @Input() wallet = false;
  @Output() scanned = new EventEmitter<string>();
  @ViewChild('video') video!: ElementRef<HTMLVideoElement>;
  @ViewChild('entry') entry!: ElementRef<HTMLInputElement>;
  cd = inject(ChangeDetectorRef);
  stream?: MediaStream;
  error = '';
  private disposed = false;
  private timer = 0;
  private canvas = document.createElement('canvas');
  ngOnDestroy() {
    this.disposed = true;
    this.stop();
  }
  stop() {
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
  }
  read(code: string) {
    if (this.wallet && !isWalletCode(code) && !phoneKey(code))
      this.error = 'Revisa el celular o usa el QR personal de Point Wallet.';
    else if (!this.wallet && !isReceiptCode(code))
      this.error = 'Usa el QR de devoluciones que está dentro del PDF.';
    else {
      this.error = '';
      if (this.wallet) this.stop();
      this.scanned.emit(code.trim().toUpperCase());
    }
    this.cd.markForCheck();
  }
  async decode(source: CanvasImageSource, w: number, h: number, limit: number) {
    const jsQR = (await import('jsqr')).default;
    const scale = Math.min(1, limit / Math.max(w, h));
    const canvas = this.canvas;
    canvas.width = Math.floor(w * scale);
    canvas.height = Math.floor(h * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(data.data, data.width, data.height, { inversionAttempts: 'dontInvert' })?.data;
  }
  async load(file?: File) {
    if (!file) return;
    this.stop();
    try {
      const image = await createImageBitmap(file);
      try {
        const code = await this.decode(image, image.width, image.height, 2200);
        if (!code) throw Error();
        if (!this.disposed) this.read(code);
      } finally {
        image.close();
      }
    } catch {
      this.error = 'No se distingue el QR. Prueba con una captura más cercana.';
    }
    this.cd.markForCheck();
  }
  async toggle() {
    if (this.stream) {
      this.stop();
      return;
    }
    this.error = '';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (this.disposed || this.stream) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const video = this.video.nativeElement;
      video.srcObject = stream;
      this.cd.markForCheck();
      await video.play();
      const detect = async () => {
        if (this.stream !== stream) return;
        try {
          if (video.readyState >= 2) {
            const code = await this.decode(video, video.videoWidth, video.videoHeight, 900);
            if (code && this.stream === stream) this.read(code);
          }
        } catch {
          this.stop();
          this.error = 'No se pudo leer la cámara. Usa el lector o una captura del QR.';
          this.cd.markForCheck();
        }
        if (this.stream === stream) this.timer = window.setTimeout(detect, 250);
      };
      void detect();
    } catch {
      this.stop();
      this.error = 'No se pudo abrir la cámara. Revisa el permiso o usa una captura del QR.';
      this.cd.markForCheck();
    }
  }
}
