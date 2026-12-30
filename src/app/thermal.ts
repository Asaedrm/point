import { ChangeDetectorRef, Component, ElementRef, Input, ViewChild, inject } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Icon } from './icon';
import type { Sale } from './model';
import {
  type Printer,
  type Width,
  cashSale,
  printerAddress,
  printerKey,
  printerSettings,
  ThermalAttempt,
  ticketLines,
} from './thermal-ticket';

// Isolate a text projection for the system dialog. Printing an entire POS
// window could otherwise include inventory, customer or staff information.
async function systemPrint(lines: string[], width: Width) {
  if (document.querySelector('#thermal-paper')) throw Error();
  const paper = document.createElement('pre');
  paper.id = 'thermal-paper';
  paper.textContent = lines.join('\n');
  const style = document.createElement('style');
  style.textContent = `
    #thermal-paper { display: none; }
    @media print {
      @page { margin: 0; }
      html, body { background: white !important; overflow: visible !important; margin:0 !important; }
      body > :not(#thermal-paper), dialog, dialog::backdrop { display:none !important; }
      #thermal-paper { display:block!important; width:${width}mm; padding:3mm; margin:0;
        color:black; white-space:pre; font: ${width === 58 ? '7.4' : '7'}pt/1.4 "Courier New", monospace; }
    }`;
  document.head.append(style);
  document.body.append(paper);
  const cleanup = () => {
    paper.remove();
    style.remove();
    window.removeEventListener('afterprint', cleanup);
    clearTimeout(timer);
  };
  const timer = setTimeout(cleanup, 120000);
  window.addEventListener('afterprint', cleanup);
  try {
    if (isTauri() && navigator.userAgent.includes('Macintosh')) await invoke('print_poster');
    else window.print();
  } catch (e) {
    cleanup();
    throw e;
  }
}

@Component({
  selector: 'pt-thermal',
  imports: [Icon],
  templateUrl: './thermal.html',
  styleUrl: './thermal.css',
})
export class Thermal {
  @Input({ required: true }) scope = '';
  @Input({ required: true }) branch = '';
  @Input() store = '';
  @Input() sale?: Sale;
  @Input() fresh = false;
  @Input() reserveDrawer?: (sale: Sale) => Promise<boolean>;
  @Input() title = '';
  @Input() lines?: readonly string[];
  @ViewChild('sheet') private sheet?: ElementRef<HTMLDialogElement>;
  readonly desktop = isTauri();
  private cd = inject(ChangeDetectorRef);
  private attempt = new ThermalAttempt();
  private document = '';
  settings: Printer = printerSettings(null);
  sending = false;
  message = '';
  error = '';
  preview: string[] = [];
  get setup() {
    return !this.sale && !this.lines && !this.title;
  }
  get copy() {
    return !!this.sale && (!this.fresh || this.attempt.used);
  }
  get valid() {
    return printerAddress(this.settings.address);
  }
  get direct() {
    return this.desktop && this.valid;
  }
  get pulse() {
    return (
      this.direct && this.settings.drawer && !this.copy && !!this.reserveDrawer && cashSale(this.sale)
    );
  }
  get label() {
    return this.setup ? 'Impresora térmica' : this.copy ? 'Reimprimir ticket' : 'Imprimir ticket';
  }

  ngOnChanges() {
    const doc = JSON.stringify([this.scope, this.sale?.ref ?? this.sale?.id, this.sale?.at, this.title]);
    if (doc === this.document) return;
    this.document = doc;
    this.sheet?.nativeElement.close();
    this.attempt = new ThermalAttempt();
    this.preview = [];
    this.settings = printerSettings(null);
    this.error = this.message = '';
    this.sending = false;
  }
  ngOnDestroy() {
    this.document = '';
    this.sheet?.nativeElement.close();
  }
  open() {
    try {
      this.settings = printerSettings(localStorage.getItem(printerKey(this.scope)));
    } catch {
      this.settings = printerSettings(null);
    }
    this.update(this.settings.width);
    this.sheet?.nativeElement.showModal();
  }
  update(width: Width) {
    this.settings.width = width;
    this.message = this.error = '';
    this.preview = ticketLines(
      {
        store: this.store,
        branch: this.branch,
        title: this.title,
        sale: this.sale,
        lines: this.lines,
        copy: this.copy,
      },
      width,
    );
  }
  address(value: string) {
    this.settings.address = value.trim();
    this.settings.drawer = false;
    this.message = this.error = '';
  }
  save() {
    this.message = this.error = '';
    if (!this.scope || (this.settings.address && !this.valid)) {
      this.error = 'Escribe una IPv4 privada o deja el campo vacío para imprimir con el sistema.';
      return;
    }
    try {
      localStorage.setItem(printerKey(this.scope), JSON.stringify(this.settings));
      this.message = 'Preferencias guardadas en este equipo para ' + this.branch + '.';
    } catch {
      this.error = 'No se pudo guardar la configuración en este equipo.';
    }
  }

  async print(direct: boolean) {
    if (this.sending || !this.scope || (direct && !this.direct)) return;
    const doc = this.document;
    const { width, address } = this.settings;
    const lines = this.preview;
    const ask = direct && this.pulse;
    if (direct && lines.length > 2000) {
      this.error =
        'El comprobante es demasiado largo para el envío directo. Usa la impresión del sistema.';
      return;
    }
    this.sending = true;
    this.message = this.error = '';
    let pulse = false;
    try {
      await this.attempt.run(async (first) => {
        if (!direct) {
          await systemPrint(lines, width);
          return;
        }
        if (first && ask && this.sale && this.reserveDrawer) {
          try {
            pulse = (await this.reserveDrawer(this.sale)) === true;
          } catch {
            pulse = false;
          }
        }
        if (doc !== this.document || !this.sheet?.nativeElement.open) return;
        await invoke('thermal_print', { address, width, lines, pulse });
      });
      if (doc !== this.document) return;
      this.message = direct
        ? (pulse
            ? 'Ticket y pulso de cajón enviados.'
            : ask
              ? 'Ticket enviado. No se autorizó el cajón.'
              : 'Envío realizado sin abrir el cajón.') + ' Verifica el papel.'
        : 'Impresión del sistema sin pulso de cajón.';
    } catch {
      if (doc !== this.document) return;
      this.error = direct
        ? 'No se confirmó el envío. Revisa la impresora, la IP y el papel.' +
          (ask ? ' Comprueba el cajón, no se repetirá el pulso.' : '')
        : 'No se pudo abrir el diálogo de impresión.';
    } finally {
      if (doc === this.document) {
        this.sending = false;
        if (this.sale)
          this.preview = ticketLines(
            { store: this.store, branch: this.branch, sale: this.sale, copy: true },
            width,
          );
        this.cd.markForCheck();
      }
    }
  }
}
