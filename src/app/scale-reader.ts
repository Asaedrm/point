import { Component, EventEmitter, Output, ChangeDetectorRef, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { scaleReading, netReading, readingExpiry, type Reading } from './retail-model';

// Web Serial is optional, including on WebViews. A keyboard wedge works without
// a permission request. Never enumerate devices, poll a port or send commands.
type ScalePort = EventTarget & {
  readable: ReadableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
};
type Serial = { requestPort(): Promise<ScalePort> };
@Component({
  selector: 'pt-scale-reader',
  imports: [FormsModule],
  styleUrl: './counter.css',
  template: ` <div class="record">
      <b>{{ status }}</b>
      @if (mode) {
        <button type="button" class="link" (click)="disconnect()">Desconectar</button>
      } @else {
        <button type="button" class="btn" (click)="keyboard(); frame.focus()">
          Conectar por teclado
        </button>
        @if (serial) {
          <button type="button" class="btn" (click)="connect()">Conectar por USB serie</button>
        }
      }
    </div>
    <label [hidden]="mode !== 'hid'"
      >Lectura de báscula
      <input
        #frame
        name="scaleFrame"
        autocomplete="off"
        spellcheck="false"
        inputmode="none"
        placeholder="ST,GS, 0.375kg"
        [disabled]="mode !== 'hid'"
        (input)="clear()"
        (keydown.enter)="
          $event.preventDefault(); $event.stopPropagation(); read(frame.value); frame.value = ''
        "
      />
    </label>
    @if (mode) {
      <label
        >Tara del recipiente (g)
        <input
          name="tare"
          type="number"
          inputmode="numeric"
          min="0"
          step="1"
          [(ngModel)]="tare"
          [disabled]="!!sample?.net"
          (ngModelChange)="update()"
      /></label>
      @if (sample; as r) {
        <small>{{
          r.net ? 'Peso neto. La báscula ya aplicó la tara.' : 'Peso bruto ' + r.grams + ' g'
        }}</small>
        @if (net > 0) {
          <b>Peso neto {{ net }} g</b>
        }
      }
    }
    @if (problem) {
      <p class="error" role="alert">{{ problem }}</p>
    }
    <small
      >Usa una báscula que envíe ST,GS para peso bruto o ST,NT para neto, en kg o g y termine con Intro.
      La lectura caduca en 10 segundos. Puerto serie a 9600 baudios.</small
    >`,
  styles:
    'label[hidden]{display:none}:host{padding:12px;background:var(--subtle);border-radius:10px}.record{border:none;padding:0}',
})
export class ScaleReader {
  @Output() weight = new EventEmitter<number | null>();
  readonly serial = (navigator as Navigator & { serial?: Serial }).serial;
  private cd = inject(ChangeDetectorRef);
  mode: '' | 'hid' | 'serial' | 'connecting' = '';
  sample?: Reading;
  net = 0;
  tare: number | null = 0;
  problem = '';
  private expiry = 0;
  private version = 0;
  private port?: ScalePort;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private alive = true;
  get status() {
    return this.mode === 'hid'
      ? 'Teclado listo'
      : this.mode === 'serial'
        ? 'Báscula conectada'
        : this.mode === 'connecting'
          ? 'Conectando…'
          : 'Sin conexión a báscula';
  }
  keyboard() {
    this.clear();
    this.problem = '';
    this.mode = 'hid';
  }
  clear() {
    clearTimeout(this.expiry);
    this.net = 0;
    this.sample = undefined;
    if (this.alive) this.weight.emit(null);
  }
  read(value: string) {
    this.clear();
    if (!this.alive || !['hid', 'serial'].includes(this.mode)) return;
    try {
      this.sample = scaleReading(value);
      if (this.sample.net) this.tare = 0;
      this.update();
      this.expiry = window.setTimeout(() => {
        this.clear();
        this.problem = 'Lectura vencida. Pesa el producto otra vez.';
        this.cd.markForCheck();
      }, readingExpiry);
    } catch (e) {
      this.problem = (e as Error).message;
    }
    this.cd.markForCheck();
  }
  update() {
    try {
      this.net = netReading(this.sample, this.tare);
      this.problem = '';
      this.weight.emit(this.net);
    } catch (e) {
      this.net = 0;
      this.problem = this.sample ? (e as Error).message : '';
      this.weight.emit(null);
    }
  }
  verify() {
    return netReading(this.sample, this.tare);
  }
  private lost = () => {
    this.problem = 'Se desconectó la báscula. Revisa el cable y vuelve a pesar.';
    void this.disconnect();
  };
  async connect() {
    if (!this.serial || this.mode) return;
    this.clear();
    this.problem = '';
    this.mode = 'connecting';
    const version = ++this.version;
    try {
      const port = await this.serial.requestPort();
      if (version !== this.version) return;
      await port.open({ baudRate: 9600 });
      if (version !== this.version) {
        await port.close();
        return;
      }
      this.port = port;
      port.addEventListener('disconnect', this.lost);
      if (!port.readable) throw Error();
      const reader = (this.reader = port.readable.getReader());
      this.mode = 'serial';
      this.cd.markForCheck();
      let buffer = '';
      const decode = new TextDecoder('utf-8', { fatal: true });
      while (version === this.version) {
        const { value, done } = await reader.read();
        if (version !== this.version) return;
        if (done) throw Error();
        buffer += decode.decode(value, { stream: true });
        const frames = buffer.split(/[\r\n]+/);
        buffer = frames.pop()!;
        for (const frame of frames) if (frame.trim()) this.read(frame);
        if (buffer.length > 64) throw Error();
      }
    } catch {
      if (version === this.version) this.lost();
    }
  }
  async disconnect() {
    this.version++;
    this.mode = '';
    this.clear();
    const reader = this.reader,
      port = this.port;
    this.port = this.reader = undefined;
    port?.removeEventListener('disconnect', this.lost);
    if (this.alive) this.cd.markForCheck();
    try {
      await reader?.cancel();
    } catch {}
    reader?.releaseLock();
    try {
      await port?.close();
    } catch {}
  }
  ngOnDestroy() {
    this.alive = false;
    void this.disconnect();
  }
}
