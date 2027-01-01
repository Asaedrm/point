import { Component, ElementRef, signal, viewChild } from '@angular/core';
import { release } from '../connection';
import { FormsModule } from '@angular/forms';
import { encryptedBackup, maxBackup, openBackup, sealBackup, validPassword } from './essential-backup';
import { sameBarcode } from './units';
import { ProductEntry } from './product-entry';
import { productNameLimit } from './product-label';

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const storageSlot = 'cobrario.essential.1';
const blank = () => ({ name: '', category: '', code: '', price: 0, cost: 0, stock: 0 });
type Item = ReturnType<typeof blank>;
type Sale = {
  at: number;
  lines: { index: number; name: string; price: number; qty: number }[];
  total: number;
  returned: boolean;
};
type Data = { items: Item[]; sales: Sale[] };
const empty = (): Data => ({ items: [], sales: [] });
const peso = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const integer = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= 999999999;

export function readEssential(raw: string): Data {
  const data = JSON.parse(raw) as Data;
  if (!Array.isArray(data.items) || !Array.isArray(data.sales)) throw Error();
  const codes = new Set<string>();
  for (const p of data.items) {
    if (
      ![p.code, p.category].every((x) => typeof x === 'string' && x.length <= 100) ||
      typeof p.name !== 'string' ||
      p.name.length > productNameLimit ||
      !p.name.trim() ||
      !integer(p.price) ||
      !p.price ||
      !integer(p.cost) ||
      !integer(p.stock)
    )
      throw Error();
    if (p.code) {
      const code = p.code.replace(/^0(?=\d{12}$)/, '');
      if (codes.has(code)) throw Error();
      codes.add(code);
    }
  }
  for (const s of data.sales) {
    if (
      !Number.isSafeInteger(s.at) ||
      s.at < 0 ||
      typeof s.returned !== 'boolean' ||
      !Number.isSafeInteger(s.total) ||
      !Array.isArray(s.lines) ||
      !s.lines.length ||
      s.lines.some(
        (l) =>
          typeof l.name !== 'string' ||
          l.name.length > productNameLimit ||
          !integer(l.index) ||
          !data.items[l.index] ||
          !integer(l.qty) ||
          !l.qty ||
          !integer(l.price) ||
          !l.price,
      ) ||
      s.total !== s.lines.reduce((sum, l) => sum + l.price * l.qty, 0)
    )
      throw Error();
  }
  return data;
}

// Match EssentialRegister.decode on mobile, including equivalent GTIN widths.
// Older browser data can still be opened locally even when it needs correction.
function portable(raw: string) {
  const data = readEssential(raw);
  const fields = (record: object, allowed: string[]) => {
    if (Object.keys(record).length !== allowed.length || !allowed.every((k) => Object.hasOwn(record, k)))
      throw Error();
  };
  const valid = (value: string) => !/[\x00-\x1f\x7f]/.test(value);
  fields(data, ['items', 'sales']);
  const codes = new Set<string>();
  for (const p of data.items) {
    fields(p, ['name', 'code', 'category', 'stock', 'cost', 'price']);
    if (![p.name, p.category, p.code].every(valid) || p.code.trim() !== p.code) throw Error();
    if (p.code) {
      const key = /^(?:\d{8}|\d{12,14})$/.test(p.code) ? p.code.padStart(14, '0') : p.code;
      if (codes.has(key)) throw Error();
      codes.add(key);
    }
  }
  for (const sale of data.sales) {
    fields(sale, ['at', 'lines', 'returned', 'total']);
    if (sale.at >= 4102444800000 || sale.lines.length > 500) throw Error();
    const seen = new Set<number>();
    for (const line of sale.lines) {
      fields(line, ['name', 'index', 'price', 'qty']);
      if (!line.name.trim() || !valid(line.name) || seen.has(line.index)) throw Error();
      seen.add(line.index);
    }
  }
  return data;
}

@Component({
  selector: 'point-app',
  imports: [FormsModule],
  templateUrl: './essential.html',
  styleUrl: './essential.css',
})
export class Essential {
  data = empty();
  private snapshot: string | null = null;
  error = signal('');
  notice = signal('');
  busy = signal(false);
  disabled = false;
  draft = blank();
  readonly productEntry = new ProductEntry();
  editing = -1;
  query = '';
  cart = new Map<number, number>();
  ad = true;
  view: 'sale' | 'item' | 'history' = 'sale';
  money = (c: number) => peso.format(c / 100);
  date = (ms: number) => new Date(ms).toLocaleString('es-MX');
  ngOnInit() {
    if (release && 'serviceWorker' in navigator && window.isSecureContext)
      void navigator.serviceWorker.register('/sw.js').catch(() => {});
    try {
      this.snapshot = localStorage.getItem(storageSlot);
      if (this.snapshot !== null) this.data = readEssential(this.snapshot);
      this.ad = sessionStorage.getItem(storageSlot + '.ad') !== 'closed';
    } catch {
      this.disabled = true;
      this.error.set('Revisa el almacenamiento del navegador. No se modificaron los datos existentes.');
    }
  }
  dismiss() {
    this.ad = false;
    try {
      sessionStorage.setItem(storageSlot + '.ad', 'closed');
    } catch {}
  }
  get results() {
    const q = fold(this.query);
    return this.data.items
      .map((p, index) => ({ p, index }))
      .filter(
        ({ p }) =>
          !q || fold(p.name + ' ' + p.code + ' ' + p.category).includes(q) || sameBarcode(q, p.code),
      )
      .slice(0, 60);
  }
  get lines() {
    return [...this.cart].map(([index, qty]) => ({
      index,
      qty,
      name: this.data.items[index].name,
      price: this.data.items[index].price,
    }));
  }
  get total() {
    return this.lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  }
  change(i: number, delta: number) {
    const qty = (this.cart.get(i) ?? 0) + delta;
    if (qty > this.data.items[i].stock) return;
    if (qty > 0) this.cart.set(i, qty);
    else this.cart.delete(i);
    this.notice.set('');
  }
  edit(i = -1) {
    this.editing = i;
    const p = this.data.items[i] || blank();
    this.draft = { ...p, price: p.price / 100, cost: p.cost / 100 };
    this.productEntry.begin(this.draft, i >= 0);
    this.view = 'item';
    this.notice.set('');
    this.error.set('');
  }
  async write(next: Data, message: string) {
    if (this.busy() || this.disabled) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const value = JSON.stringify(next);
      readEssential(value);
      const save = () => {
        if (localStorage.getItem(storageSlot) !== this.snapshot) throw Error();
        localStorage.setItem(storageSlot, value);
        this.snapshot = value;
      };
      if (navigator.locks) await navigator.locks.request(storageSlot, save);
      else save();
      this.data = next;
      this.view = 'sale';
      this.query = '';
      this.cart.clear();
      this.notice.set(message);
    } catch {
      this.error.set(
        'No se guardó. Revisa los datos, el espacio y las otras pestañas. Recarga antes de volver a cobrar.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  save() {
    let name: string;
    try {
      if (this.editing >= 0) this.productEntry.assertCurrent(this.data.items[this.editing]);
      name = this.productEntry.save(this.draft);
    } catch (e) {
      return this.error.set((e as Error).message);
    }
    const p = {
      ...this.draft,
      code: this.draft.code.trim(),
      name,
      price: Math.round(this.draft.price * 100),
      cost: Math.round(this.draft.cost * 100),
    };
    if (!p.name || !p.price || ![p.price, p.cost, p.stock].every(integer))
      return this.error.set('Revisa el nombre, los importes y las existencias.');
    if (this.data.items.some((x, i) => i !== this.editing && sameBarcode(x.code, p.code)))
      return this.error.set('Este código ya existe en tu inventario.');
    const items = [...this.data.items];
    items[this.editing < 0 ? items.length : this.editing] = p;
    void this.write({ ...this.data, items }, 'Producto guardado.');
  }
  charge() {
    const sale = { at: Date.now(), lines: this.lines, total: this.total, returned: false };
    if (!sale.total || !Number.isSafeInteger(sale.total)) return;
    const next = structuredClone(this.data);
    for (const l of sale.lines) next.items[l.index].stock -= l.qty;
    next.sales.unshift(sale);
    void this.write(next, 'Venta en efectivo guardada · ' + this.money(sale.total));
  }
  refund(index: number) {
    const next = structuredClone(this.data);
    const sale = next.sales[index];
    if (
      sale.returned ||
      !confirm(
        '¿Registrar la devolución completa de ' + this.money(sale.total) + ' y reponer las piezas?',
      )
    )
      return;
    sale.returned = true;
    for (const l of sale.lines) next.items[l.index].stock += l.qty;
    void this.write(next, 'Devolución registrada.');
  }
  readonly copyDialog = viewChild.required<ElementRef<HTMLDialogElement>>('copyDialog');
  readonly saving = signal(false);
  readonly working = signal(false);
  readonly copyError = signal('');
  private pending?: Uint8Array<ArrayBuffer>;

  showCopy(bytes?: Uint8Array<ArrayBuffer>) {
    if (this.busy() || this.disabled || this.working()) return;
    this.notice.set('');
    this.error.set('');
    this.copyError.set('');
    this.pending = bytes;
    this.saving.set(!bytes);
    this.copyDialog().nativeElement.showModal();
  }

  clearCopy() {
    this.pending = undefined;
    this.copyDialog().nativeElement.querySelector('form')?.reset();
    this.copyError.set('');
  }

  async protect(password: string, repeat: string) {
    if (this.working() || this.busy() || this.disabled) return;
    if (!validPassword(password)) return this.copyError.set('Usa al menos 12 caracteres.');
    if (this.saving() && password !== repeat) return this.copyError.set('Las contraseñas no coinciden.');
    this.working.set(true);
    this.copyError.set('');
    const dialog = this.copyDialog().nativeElement;
    try {
      if (this.saving()) {
        const raw = JSON.stringify(this.data);
        portable(raw);
        const bytes = await sealBackup(raw, password);
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = 'cobrario-esencial-' + Date.now() + '.cobrario';
          link.click();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
        this.notice.set('Se inició la descarga de la copia cifrada.');
      } else {
        if (!this.pending) throw Error();
        const data = portable(await openBackup(this.pending, password));
        await this.confirmRestore(data, false);
      }
      dialog.close();
    } catch {
      this.copyError.set(
        this.saving()
          ? 'No se pudo cifrar. Revisa los datos, el límite de 8 MiB y el acceso por HTTPS.'
          : 'Contraseña incorrecta o copia no válida. No se cambiaron los datos.',
      );
    } finally {
      this.working.set(false);
    }
  }

  private async confirmRestore(data: Data, legacy: boolean) {
    if (this.data.items.length || this.data.sales.length || this.busy() || this.view !== 'sale') return;
    const warning = legacy
      ? 'Esta copia antigua no está cifrada. Úsala solo si conoces su origen y crea una copia cifrada después. '
      : '';
    if (
      confirm(
        warning +
          '¿Restaurar ' +
          data.items.length +
          ' productos y ' +
          data.sales.length +
          ' ventas en este navegador?',
      )
    )
      await this.write(data, 'Copia restaurada.');
  }

  async restore(file?: File) {
    if (!file || this.data.items.length || this.busy() || this.working()) return;
    this.notice.set('');
    this.error.set('');
    if (file.size > maxBackup) return this.error.set('La copia supera el límite de 8 MiB.');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (this.data.items.length || this.view !== 'sale' || this.copyDialog().nativeElement.open) return;
      if (encryptedBackup(bytes)) {
        this.showCopy(bytes);
        return;
      }
      if (
        !file.name.toLowerCase().endsWith('.json') ||
        bytes[0] !== 123 ||
        bytes.length > maxBackup - 52
      )
        throw Error();
      await this.confirmRestore(portable(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), true);
    } catch {
      this.error.set('La copia no es válida.');
    }
  }
}
