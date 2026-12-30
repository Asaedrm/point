import { displayQty, perUnit, scale, subtotal, toBase, unitField } from './units';
import { release } from '../connection';
import { CommonModule } from '@angular/common';
import {
  Component,
  ElementRef,
  EventEmitter,
  Input,
  HostListener,
  Output,
  SimpleChanges,
  signal,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RegisterSync, remoteId } from './pos-sync';
import { LedgerDay, serverBalance, serverFinance } from './period-reports';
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
  @Input() pos?: RegisterSync;
  @Input() ready = true;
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

  readonly status = signal('');
  private request = 0;
  private useToday = true;
  private draftAmounts?: {
    date: string;
    box: string;
    expected: Record<string, number>;
    copied: Set<string>;
  };
  get canReview() {
    return (
      !this.pos ||
      (this.ready && !this.status() && this.pos.isCurrent && !this.pos.pendingReview && this.pos.online)
    );
  }
  private readonly ledgerDay = new LedgerDay(() => this.refresh());
  @HostListener('window:focus')
  checkDay() {
    this.ledgerDay.resume();
  }
  ngOnDestroy() {
    this.ledgerDay.clear();
    this.request++;
  }
  ngOnChanges(changes: SimpleChanges) {
    this.request++;
    this.status.set('');
    if (changes['branch'] || changes['page']) {
      this.dismiss();
      this.filter = '';
      if (
        changes['page'] ||
        !changes['branch']?.previousValue ||
        remoteId(changes['branch'].previousValue) !== remoteId(this.branch)
      ) {
        this.useToday = true;
        this.draftAmounts = undefined;
        this.box = '';
        this.date = this.today = localDate();
      }
      this.data = ledger(this.branch, this.history.find((s) => s.id === 9000)?.at ?? Date.now());
    }
    this.refresh();
  }
  refresh() {
    this.ledgerDay.clear();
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
    void this.readTotals('insights?kind=finance&period=' + (month ? 'month' : 'today'), (raw) => {
      this.report = serverFinance(this.data, raw);
    });
  }
  private async readTotals(path: string, consume: (raw: any) => void) {
    const id = ++this.request;
    if (!this.pos) return;
    if (!this.ready || this.pos.pendingReview) {
      this.status.set('Totales locales parciales. Sincroniza la caja para verificar el periodo.');
      return;
    }
    this.status.set('Totales provisionales. Consultando el periodo completo…');
    try {
      const raw = await this.pos.call(path, undefined, remoteId(this.branch));
      if (id !== this.request) return;
      consume(raw);
      this.ledgerDay.watch(raw.todayEnd ?? raw.end);
      this.status.set('');
    } catch {
      if (id === this.request)
        this.status.set('Totales locales parciales. No se pudo verificar el periodo completo.');
    }
  }
  saveExpense() {
    this.save('Gasto registrado', () => {
      const value = cents(this.amount ?? 0);
      expense(this.data, this.category, this.concept, value);
      return this.category + ' · ' + money(value) + ' · ' + this.concept.trim();
    });
  }

  selectDate(date: string) {
    this.date = date;
    this.useToday = false;
    this.loadReview();
  }
  loadReview() {
    this.error = '';
    this.balance = reconcile(this.history, this.date, this.box, this.branch.layaways);
    this.loadActual();
    const day = this.useToday ? '' : this.date;
    if (!this.useToday && !day) {
      this.request++;
      this.status.set('Selecciona un día para consultar los importes.');
      return;
    }
    const filter = new URLSearchParams({ box: this.box });
    if (day) filter.set('date', day);
    void this.readTotals('reconcile?' + filter, (raw) => {
      this.balance = serverBalance(raw, day, this.box);
      this.today = raw.today;
      this.date = raw.date;
      this.loadActual(true);
    });
  }
  private loadActual(confirmed = false) {
    this.latest = this.data.reviews.find((r) => r.box === this.box && r.date === this.date);
    const draft = this.draftAmounts;
    if (draft && draft.date === this.date && draft.box === this.box) {
      // Keep cash counts typed by the operator through a live snapshot, but
      // never carry copied amounts over to an updated ledger.
      if (confirmed) {
        for (const method of methods) {
          if (draft.expected[method] === this.balance.expected[method]) continue;
          if (draft.copied.has(method)) this.actual[method] = null;
          this.error =
            'Hubo movimientos durante el conteo. Revisa los importes y completa los campos pendientes.';
        }
        draft.expected = this.balance.expected;
      }
      return;
    }
    this.draftAmounts = undefined;
    this.statement = this.latest?.report && { ...this.latest.report };
    this.actual = Object.fromEntries(
      this.methods.map((m) => [
        m,
        this.latest && !(this.pos && this.changed) ? this.latest.actual[m] / 100 : null,
      ]),
    );
  }
  importReport() {
    if (!this.canReview) return;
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
  private startCount(copied: boolean) {
    if (!this.pos) return;
    this.draftAmounts = {
      date: this.date,
      box: this.box,
      expected: this.balance.expected,
      copied: new Set(copied ? methods : []),
    };
  }
  updateAmount(method: string, amount: number | null) {
    if (!this.draftAmounts) this.startCount(false);
    this.draftAmounts?.copied.delete(method);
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
    if (!this.canReview) return;
    this.statement = undefined;
    this.startCount(true);
    this.error = '';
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
    if (!this.canReview) return;
    this.save(this.pos ? 'Conciliación pendiente de confirmación' : 'Conciliación guardada', () => {
      const actual: Record<string, number> = {};
      for (const m of methods) {
        const n = this.actual[m];
        if (n != null) actual[m] = cents(n);
      }
      recordReview(
        this.data,
        this.date,
        this.box,
        this.balance.expected,
        actual,
        this.statement,
        this.today,
      );
      this.draftAmounts = undefined;
      const difference = methods.reduce((sum, m) => sum + actual[m] - this.balance.expected[m], 0);
      return this.date + ' · ' + (this.box || 'Todas las cajas') + ' · Diferencia ' + money(difference);
    });
  }
}
