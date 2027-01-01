import { Component, signal } from '@angular/core';
import { release } from '../connection';
import { FormsModule } from '@angular/forms';
import { GlobalCatalog, productLabel, fold, type Suggestion } from './global-catalog';
import { sameBarcode } from './units';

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
      ![p.name, p.code, p.category].every((x) => typeof x === 'string' && x.length <= 100) ||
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
          l.name.length > 100 ||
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

@Component({
  selector: 'point-app',
  imports: [FormsModule, GlobalCatalog],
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
    this.view = 'item';
    this.notice.set('');
    this.error.set('');
  }
  suggest(p: Suggestion) {
    Object.assign(this.draft, { name: productLabel(p), code: p.code, category: p.category });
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
    const p = {
      ...this.draft,
      code: this.draft.code.trim(),
      name: this.draft.name.trim(),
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
  backup() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.data)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'cobrario-esencial-' + Date.now() + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  async restore(file?: File) {
    if (!file || this.data.items.length || file.size > 10_000_000) return;
    try {
      const data = readEssential(await file.text());
      if (
        !this.data.items.length &&
        confirm(
          '¿Restaurar ' +
            data.items.length +
            ' productos y ' +
            data.sales.length +
            ' ventas en este navegador?',
        )
      )
        await this.write(data, 'Copia restaurada.');
    } catch {
      this.error.set('La copia no es válida.');
    }
  }
}
