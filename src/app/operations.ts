import { displayQty, perUnit, scale, subtotal, toBase, unitField } from './units';
import { release } from '../connection';
import { CommonModule } from '@angular/common';
import {
  Component,
  ElementRef,
  EventEmitter,
  Input,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from './icon';
import { Branch, Product, Sale, cents, methods, money, normalized } from './model';
import {
  Ledger,
  Purchase,
  Report,
  Review,
  addSupplier,
  categories,
  closeOrder,
  expense,
  financials,
  ledger,
  localDate,
  order,
  providerReport,
  reconcile,
  recordReview,
} from './operations-model';

export type { OperationsData } from './operations-model';

type Modal =
  | 'Nuevo proveedor'
  | 'Nuevo pedido'
  | 'Registrar gasto'
  | 'Detalle del pedido'
  | 'Cancelar pedido'
  | 'Detalle de conciliación';
type Draft = { product: Product; qty: number; cost: number };

@Component({
  selector: 'point-operations',
  templateUrl: './operations.html',
  styleUrl: './operations.css',
  imports: [CommonModule, FormsModule, Icon],
})
export class Operations {
  readonly release = release;
  showInventory() {
    location.hash = 'inventario';
  }
  @Input({ required: true }) branch!: Branch;
  @Input({ required: true }) history!: Sale[];
  @Input({ required: true }) page!: 'Compras' | 'Finanzas' | 'Conciliación';
  @Input() current = () => true;
  @Output() saved = new EventEmitter<{ message: string; detail: string }>();
  @ViewChild('popup') popup?: ElementRef<HTMLDialogElement>;

  readonly methods = methods;
  readonly money = money;
  displayQty = displayQty;
  perUnit = perUnit;
  subtotal = subtotal;
  readonly categories = categories;
  readonly methodIcons = ['banknote', 'credit-card', 'landmark', 'contactless'];
  data!: Ledger;
  modal: Modal | '' = '';
  error = '';

  supplierName = '';
  phone = '';
  supplier = '';
  filter = '';
  draft: Draft[] = [];
  selected!: Purchase;
  products: Product[] = [];
  query = '';

  month = false;
  category = categories[0];
  concept = '';
  amount: number | null = null;
  report!: ReturnType<typeof financials>;

  today = localDate();
  date = this.today;
  box = '';
  balance!: ReturnType<typeof reconcile>;
  actual: Record<string, number | null> = {};
  latest?: Review;
  focused!: Review;
  statement?: Report;

  ngOnChanges(changes: SimpleChanges) {
    if (changes['branch'] || changes['page']) {
      this.dismiss();
      this.filter = this.box = '';
      this.date = this.today = localDate();
      this.data = ledger(this.branch, this.history.find((s) => s.id === 9000)?.at ?? Date.now());
    }
    this.refresh();
  }
  private refresh() {
    if (this.page === 'Finanzas') this.period(this.month);
    if (this.page === 'Conciliación') this.loadReview();
    if (this.page === 'Compras') {
      this.products = this.branch.products
        .filter((p) => !p.archived)
        .sort((a, b) => a.stock - a.min - (b.stock - b.min));
    }
  }
  show(modal: Modal) {
    this.modal = modal;
    this.error = '';
    if (modal === 'Nuevo proveedor') this.supplierName = this.phone = '';
    if (modal === 'Nuevo pedido') {
      this.supplier = this.data.suppliers[0]?.name ?? '';
      this.draft = [];
      this.query = '';
    }
    if (modal === 'Registrar gasto') {
      this.concept = '';
      this.amount = null;
      this.category = categories[0];
    }
    const dialog = this.popup!.nativeElement;
    if (!dialog.open) dialog.showModal();
    setTimeout(() => {
      if (dialog.open) {
        dialog.querySelector<HTMLElement>('[data-focus]')?.focus({ preventScroll: true });
        dialog.scrollTop = 0;
      }
    });
  }
  dismiss() {
    this.popup?.nativeElement.close();
    this.modal = '';
    this.error = '';
  }
  private save(message: string, update: () => string) {
    try {
      if (!this.current())
        throw Error('Hay cambios en otra ventana. Actualiza la página antes de continuar.');
      const detail = update();
      this.branch.operations = this.data;
      this.dismiss();
      this.refresh();
      this.saved.emit({ message, detail });
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'No se pudo guardar el cambio.';
    }
  }

  get orders() {
    return this.filter ? this.data.orders.filter((o) => o.status === this.filter) : this.data.orders;
  }
  get pending() {
    return this.data.orders.filter((o) => o.status === 'Pendiente');
  }
  get due() {
    return this.pending.reduce((a, o) => a + o.total, 0);
  }
  saveSupplier() {
    this.save('Proveedor registrado', () => {
      addSupplier(this.data, this.supplierName, this.phone);
      return this.supplierName.trim();
    });
  }
  get matches() {
    const q = normalized(this.query);
    return this.products.filter((p) => !q || normalized(p.name + ' ' + p.code).includes(q));
  }
  scan() {
    if (!this.query.trim()) return;
    const matches = this.matches;
    const p =
      matches.find((p) => p.code === this.query.trim()) ??
      (matches.length === 1 ? matches[0] : undefined);
    if (p) this.add(p);
    else this.error = matches.length ? 'Elige un producto de la lista.' : 'No encontramos ese código.';
  }
  add(product: Product) {
    const row = this.draft.find((l) => l.product.id === product.id);
    if (row) row.qty++;
    else this.draft.unshift({ product, qty: 1, cost: product.cost / 100 });
    this.error = this.query = '';
    const popup = this.popup!.nativeElement;
    popup.querySelector('.results')?.scrollTo(0, 0);
    popup.querySelector<HTMLInputElement>('[type=search]')?.focus({ preventScroll: true });
  }
  get total() {
    return this.draft.reduce(
      (a, l) => a + subtotal(l.product, Math.round(l.qty * scale(l.product)), cents(l.cost)),
      0,
    );
  }
  saveOrder() {
    this.save('Pedido pendiente de recepción', () => {
      const purchase = order(
        this.branch,
        this.data,
        this.supplier,
        this.draft.map((l) => ({
          id: l.product.id,
          name: l.product.name,
          qty: toBase(l.product, l.qty),
          ...unitField(l.product),
          cost: cents(l.cost),
        })),
      );
      this.filter = '';
      return '#' + purchase.id + ' · ' + purchase.supplier + ' · ' + money(purchase.total);
    });
  }
  finish(receive: boolean) {
    this.save(receive ? 'Mercancía recibida e inventario actualizado' : 'Pedido cancelado', () => {
      closeOrder(this.branch, this.data, this.selected, receive);
      return (
        '#' + this.selected.id + ' · ' + this.selected.supplier + ' · ' + money(this.selected.total)
      );
    });
  }
  product(id: number) {
    return this.branch.products.find((p) => p.id === id);
  }
  period(month: boolean) {
    this.month = month;
    this.report = financials(this.branch, this.history, this.data, month);
  }
  saveExpense() {
    this.save('Gasto registrado', () => {
      const value = cents(this.amount ?? 0);
      expense(this.data, this.category, this.concept, value);
      return this.category + ' · ' + money(value) + ' · ' + this.concept.trim();
    });
  }

  loadReview() {
    this.error = '';
    this.balance = reconcile(this.history, this.date, this.box, this.branch.layaways);
    this.latest = this.data.reviews.find((r) => r.box === this.box && r.date === this.date);
    this.statement = this.latest?.report && { ...this.latest.report };
    this.actual = Object.fromEntries(
      this.methods.map((m) => [m, this.latest ? this.latest.actual[m] / 100 : null]),
    );
  }
  importReport() {
    const { receipts, report } = providerReport(
      this.history,
      this.data,
      this.date,
      this.box,
      this.balance.expected,
    );
    this.statement = report;
    for (const [method, value] of Object.entries(receipts)) this.actual[method] = value / 100;
  }
  settle() {
    if (!this.statement?.ticket || this.statement.settled) return;
    const expected = this.balance.expected.Tarjeta;
    const applied =
      this.actual.Tarjeta == null ? expected - this.statement.ticket.amount : cents(this.actual.Tarjeta);
    this.actual.Tarjeta = (applied + this.statement.ticket.amount) / 100;
    this.statement.settled = true;
  }
  updateAmount(method: string, amount: number | null) {
    this.actual[method] = amount;
    if (
      method === 'Tarjeta' &&
      this.statement?.ticket &&
      amount !== null &&
      cents(amount) === this.balance.expected.Tarjeta
    )
      this.statement.settled = true;
  }
  copyExpected() {
    this.statement = undefined;
    for (const method of methods) this.actual[method] = this.balance.expected[method] / 100;
  }
  get changed() {
    const saved = this.latest;
    return !!saved && methods.some((m) => saved.expected[m] !== this.balance.expected[m]);
  }
  get difference() {
    return methods.map((m) => {
      const amount = this.actual[m];
      return amount == null ? null : cents(amount) - this.balance.expected[m];
    });
  }
  countDiff(r: Review) {
    return methods.filter((m) => r.expected[m] !== r.actual[m]).length;
  }
  totalOf(values: Record<string, number>) {
    return Object.values(values).reduce((a, n) => a + n, 0);
  }
  saveReview() {
    this.save('Conciliación guardada', () => {
      const actual: Record<string, number> = {};
      for (const m of methods) {
        const n = this.actual[m];
        if (n != null) actual[m] = cents(n);
      }
      recordReview(this.data, this.date, this.box, this.balance.expected, actual, this.statement);
      const difference = methods.reduce((sum, m) => sum + actual[m] - this.balance.expected[m], 0);
      return this.date + ' · ' + (this.box || 'Todas las cajas') + ' · Diferencia ' + money(difference);
    });
  }
}
