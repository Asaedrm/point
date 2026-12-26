import {
  Component,
  Input,
  Output,
  EventEmitter,
  ViewChild,
  ElementRef,
  inject,
  ChangeDetectorRef,
  OnChanges,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { isTauri } from '@tauri-apps/api/core';
import { initial, money, normalized, type Product } from './model';
import {
  byBarcode,
  setCount,
  forgetCount,
  discardCount,
  reviewCount,
  applyCount,
  canManageStock,
} from './stocktake-model';
import { validCode, labelPlan, labelsPdf, type LabelPlan } from './labels';
import { saveDocument } from './save-document';
import { Icon } from './icon';
import { PhoneReader, type ScanResult } from './phone-reader';

@Component({
  selector: 'point-stocktake',
  templateUrl: './stocktake.html',
  styleUrl: './stocktake.css',
  imports: [FormsModule, Icon, PhoneReader],
})
export class Stocktake implements OnChanges {
  @Input({ required: true }) state!: ReturnType<typeof initial>;
  @Input({ required: true }) page!: string;
  @Input({ required: true }) current!: (state: ReturnType<typeof initial>) => boolean;
  @Output() changed = new EventEmitter<string>();
  @Output() notify = new EventEmitter<string>();
  @ViewChild('confirm') dialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('entry') entry!: ElementRef<HTMLInputElement>;
  cd = inject(ChangeDetectorRef);
  desktop = isTauri();
  money = money;
  validCode = validCode;
  filter = 'Todos';
  query = '';
  error = '';
  feedback = '';
  copies = new Map<number, number>();
  preview?: LabelPlan;
  discarding = false;
  busy = false;
  sheet = 0;
  get b() {
    return this.state.branches[this.state.active];
  }
  get labels() {
    return this.page === 'etiquetas';
  }
  get counts() {
    return reviewCount(this.state);
  }
  get total() {
    return Array.from(this.copies.values()).reduce((a, b) => a + b, 0);
  }
  get rows() {
    const q = normalized(this.query);
    const counts = new Map(this.counts.rows.map((r) => [r.line.id, r]));
    return this.b.products
      .filter((p) => !p.archived || (counts.has(p.id) && !this.labels))
      .map((p) => ({
        p,
        r: this.labels ? undefined : counts.get(p.id),
        qty: this.labels ? this.copies.get(p.id) : counts.get(p.id)?.line.qty,
      }))
      .filter(
        ({ p, r, qty }) =>
          (this.filter === 'Todos' ||
            (this.filter === 'Diferencias' ? r && (r.difference || r.issue) : qty != null)) &&
          normalized(p.name + ' ' + p.code + ' ' + p.category).includes(q),
      );
  }
  ngAfterViewInit() {
    if (matchMedia('(pointer:fine)').matches) this.entry.nativeElement.focus({ preventScroll: true });
  }
  ngOnChanges() {
    this.copies.clear();
    this.query = this.error = this.feedback = '';
    this.filter = 'Todos';
  }
  check() {
    if (!this.current(this.state) || !canManageStock(this.state, this.page))
      throw Error('Cambió la caja. Actualiza la página antes de continuar.');
  }
  change(p: Product, n: number, recount = false) {
    this.error = this.feedback = '';
    try {
      this.check();
      if (this.labels) {
        if (
          !validCode(p.code) ||
          !Number.isSafeInteger(n) ||
          n < 0 ||
          n > 100 ||
          this.total - (this.copies.get(p.id) ?? 0) + n > 500
        )
          throw Error('Usa de 0 a 100 copias por producto y hasta 500 en total.');
        if (n) this.copies.set(p.id, n);
        else this.copies.delete(p.id);
      } else {
        setCount(this.state, p, n, recount);
        this.changed.emit('');
      }
      return true;
    } catch (e) {
      this.error = (e as Error).message;
      return false;
    }
  }
  edit(p: Product, field: HTMLInputElement, recount: boolean) {
    const previous = this.labels
      ? this.copies.get(p.id)
      : this.b.stocktake?.find((r) => r.id === p.id)?.qty;
    if (field.value === '' || !this.change(p, field.valueAsNumber, recount))
      field.value = String(previous ?? '');
  }
  forget(id: number) {
    try {
      this.check();
      forgetCount(this.state, id);
      this.error = this.feedback = '';
      this.changed.emit('');
    } catch (e) {
      this.error = (e as Error).message;
    }
  }
  scan = (code: string): ScanResult => {
    if (this.dialog.nativeElement.open || this.busy || document.querySelector('dialog[open]'))
      return { ok: false, message: 'Termina la revisión antes de escanear.' };
    const p = byBarcode(this.b.products, code);
    const n = p
      ? 1 +
        ((this.labels ? this.copies.get(p.id) : this.b.stocktake?.find((l) => l.id === p.id)?.qty) ?? 0)
      : 0;
    if (!p || !this.change(p, n)) {
      if (!p) this.error = 'Código no registrado en esta sucursal.';
      this.feedback = '';
      this.cd.markForCheck();
      return { ok: false, message: this.error };
    }
    this.filter = 'Todos';
    this.query = '';
    this.feedback = p.name + ' · ' + n + (this.labels ? ' copias' : ' uds. contadas');
    this.cd.markForCheck();
    return {
      ok: true,
      message: p.name,
      counted: true,
      quantity: n,
      total: this.counts.units + ' uds. en total',
    };
  };
  enter(input: HTMLInputElement) {
    const code = input.value;
    input.value = this.query = '';
    this.scan(code);
  }
  open(discard = false) {
    this.error = this.feedback = '';
    try {
      this.check();
      this.discarding = discard;
      this.sheet = 0;
      if (this.labels)
        this.preview = labelPlan(
          this.b.products
            .filter((p) => this.copies.has(p.id))
            .map((p) => ({ p, copies: this.copies.get(p.id)! })),
        );
      this.dialog.nativeElement.showModal();
    } catch (e) {
      this.error = (e as Error).message;
    }
  }
  finish() {
    try {
      this.check();
      if (this.discarding) discardCount(this.state);
      else applyCount(this.state);
      this.changed.emit(this.discarding ? 'Conteo descartado' : 'Conteo confirmado');
      this.filter = 'Todos';
      this.query = '';
    } catch (e) {
      this.error = (e as Error).message;
    }
    this.dialog.nativeElement.close();
  }
  async download() {
    if (this.busy || !this.preview) return;
    this.busy = true;
    try {
      this.check();
      const bytes = await labelsPdf(this.preview);
      const file = await saveDocument('etiquetas', Date.now(), bytes);
      this.notify.emit('PDF descargado · ' + file);
    } catch {
      this.error = 'No se pudo guardar el PDF. Revisa el catálogo y vuelve a intentar.';
    } finally {
      this.busy = false;
      this.dialog.nativeElement.close();
      this.cd.markForCheck();
    }
  }
}
