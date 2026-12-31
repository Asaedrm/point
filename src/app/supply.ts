import {
  Component,
  Input,
  Output,
  EventEmitter,
  inject,
  ChangeDetectorRef,
  ElementRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { installationId, money, normalized, type Product, type Branch, type Till } from './model';
import { RegisterSync, remoteId } from './pos-sync';
import { creditAmount, creditDate } from './credit-model';
import { displayQty, fromBase, toBase, sameBarcode, scale, subtotal } from './units';
import { addSupplier } from './operations-model';
import {
  type Budget,
  type Draft,
  type Detail,
  type Plan,
  type Group,
  type SupplyList,
  type SupplyCommand,
  type SupplyAction,
  draft,
  delivery,
  paymentSource,
  margin,
  orderText,
} from './supply-model';

@Component({
  selector: 'pt-supply',
  imports: [FormsModule, DatePipe],
  templateUrl: './supply.html',
  styleUrls: ['./counter.css', './retail.css', './supply.css'],
})
export class SupplyPanel {
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) till!: Till;
  @Input({ required: true }) page!: string;
  @Input() selected?: number;
  @Input() remainingBudget?: Budget;
  @Output() continuePlan = new EventEmitter<void>();
  @Input() blocked = '';
  @Input() saving = false;
  @Input() configure = false;
  @Input() error = '';
  @Output() submitOrder = new EventEmitter<SupplyCommand>();
  @Output() follow = new EventEmitter<SupplyAction>();
  @Output() reviewPrice = new EventEmitter<number>();
  @Output() go = new EventEmitter<string>();
  private cd = inject(ChangeDetectorRef);
  private host = inject(ElementRef<HTMLElement>);
  private alive = true;
  money = money;
  fromBase = fromBase;
  qty = displayQty;
  cents = creditAmount;
  date = creditDate;
  margin = margin;
  list?: SupplyList;
  details?: Detail;
  plan?: Plan;
  busy = false;
  problem = '';
  status = '';
  more = false;
  view: 'main' | 'supplier' | 'create' | 'detail' | 'receive' | 'pay' | 'cancel' = 'main';
  query = '';
  supplierName = '';
  phone = '';
  supplierId = 0;
  budget: number | null = null;
  days = 7;
  planLimit?: number;
  rows: Draft[] = [];
  paid: number | null = 0;
  invoice = '';
  due = '';
  source = '';
  note = '';
  private supplierRequest?: { name: string; phone: string; requestId: string };
  pendingOrder = false;
  shareText = '';
  get inventory() {
    return this.pos.permits('inventory');
  }
  get mayPlan() {
    return this.pos.permits('branchSales') && this.pos.permits('finance');
  }
  get cash() {
    return this.pos.permits('tills') && this.till.open && !!this.till.shiftId;
  }
  get today() {
    return this.details?.today ?? this.list?.today ?? '';
  }
  get alerts() {
    return this.list?.actions?.slice(0, this.more ? undefined : 3) ?? [];
  }
  get products() {
    const code = this.query.trim();
    const key = normalized(code);
    const used = new Set(this.rows.map((p) => p.id));
    const matches: Product[] = [];
    for (const p of this.shop.products) {
      if (p.archived) continue;
      if (code && (sameBarcode(p.code, code) || this.pack(p))) return used.has(p.id) ? [] : [p];
      if (used.has(p.id) || matches.length === 15) continue;
      if (!key || p.retail?.plu === code || normalized(p.name + ' ' + p.code).includes(key))
        matches.push(p);
      if (!key && matches.length === 15) break;
    }
    return matches;
  }
  pack(p: Product) {
    return p.retail?.packs.find((a) => sameBarcode(a.code, this.query.trim()));
  }
  scan() {
    if (!this.query.trim()) return;
    const matches = this.products;
    if (matches.length === 1) this.add(matches[0]);
  }
  get orders() {
    const q = normalized(this.query);
    return (
      this.list?.orders.filter(
        (o) =>
          !q ||
          normalized(
            o.supplier + ' #' + o.id + ' ' + o.status + ' ' + o.lines.map((l) => l.name).join(' '),
          ).includes(q),
      ) ?? []
    );
  }
  async ngOnInit() {
    await this.load();
    if (
      this.alive &&
      this.remainingBudget &&
      this.list &&
      this.page === 'reabastecimiento' &&
      this.mayPlan
    ) {
      this.budget = this.remainingBudget.budget / 100;
      this.days = this.remainingBudget.days;
      this.calculate();
    }
  }
  ngOnDestroy() {
    this.alive = false;
  }
  private reset() {
    this.problem = this.status = this.shareText = '';
  }
  private top() {
    this.host.nativeElement.scrollIntoView({ block: 'start' });
  }
  private async run(work: () => Promise<void>) {
    if (this.busy || this.saving) return;
    this.reset();
    this.busy = true;
    try {
      await work();
    } catch (e) {
      this.problem =
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'Revisa la conexión. Vuelve a consultar antes de repetir.';
    } finally {
      this.busy = false;
      if (this.alive) this.cd.markForCheck();
    }
  }
  private read(input: object) {
    return this.pos.call('supply-list', input, remoteId(this.shop));
  }
  load(append = false) {
    return this.run(async () => {
      const data: SupplyList = await this.read(append ? { cursor: this.list?.next } : {});
      if (!Array.isArray(data.orders) || !Array.isArray(data.suppliers))
        throw Error('Vuelve a consultar las compras.');
      if (append && this.list)
        data.orders = [
          ...this.list.orders,
          ...data.orders.filter((o) => !this.list!.orders.some((x) => x.id === o.id)),
        ];
      this.list = data;
      if (this.selected && !append && this.page === 'compras') await this.open(this.selected);
    });
  }
  private async open(id: number, before?: number) {
    const d: Detail = await this.read({ id, ...(before ? { before } : {}) });
    if (d.order?.id !== id) throw Error('No encontramos el pedido.');
    if (before && this.details) d.events = [...this.details.events, ...d.events];
    this.details = d;
    this.view = 'detail';
    if (!before && this.alive) this.top();
  }
  detail(id: number, before?: number) {
    void this.run(() => this.open(id, before));
  }
  back() {
    this.reset();
    this.pendingOrder = false;
    if (['pay', 'cancel', 'receive'].includes(this.view)) this.view = 'detail';
    else {
      this.view = 'main';
      this.details = undefined;
      this.query = '';
    }
    this.top();
  }
  supplier() {
    void this.run(async () => {
      if (!this.list || this.blocked) return;
      const draft = { suppliers: [...this.list.suppliers], orders: [], expenses: [], reviews: [] };
      addSupplier(draft, this.supplierName, this.phone);
      const { name, phone } = draft.suppliers[0];
      if (
        !this.supplierRequest ||
        this.supplierRequest.name !== name ||
        this.supplierRequest.phone !== phone
      )
        this.supplierRequest = { name, phone, requestId: installationId() };
      const supplier = await this.pos.call('suppliers', this.supplierRequest, remoteId(this.shop));
      if (!this.alive) return;
      if (!supplier?.id || supplier.name !== name) throw Error('Actualiza antes de repetir el alta.');
      this.supplierRequest = undefined;
      this.list.suppliers.unshift(supplier);
      this.supplierId = supplier.id;
      this.supplierName = this.phone = '';
      this.view = this.pendingOrder ? 'create' : 'main';
      this.pendingOrder = false;
      this.status = 'Proveedor guardado.';
      this.top();
      void this.pos.sync(true);
    });
  }
  calculate() {
    void this.run(async () => {
      if (!this.mayPlan) return;
      this.plan = undefined;
      const budget = creditAmount(this.budget);
      if (budget < 1 || !Number.isInteger(this.days) || this.days < 1 || this.days > 90)
        throw Error('Indica un presupuesto en pesos y de 1 a 90 días.');
      this.plan = await this.read({ budget, days: this.days });
    });
  }
  forecast(items: { p: Product; suggested: number }[]) {
    if (!this.list || !this.inventory || !items.length) return;
    this.create();
    this.rows = items.map((item) => draft(item.p, item.suggested));
  }
  create(group?: Group) {
    if (!this.inventory) return;
    this.reset();
    this.query = '';
    this.rows = group?.lines.map((l) => draft(l, l.qty)) ?? [];
    this.planLimit = group ? group.total + (this.plan?.remaining ?? 0) : undefined;
    this.supplierId =
      group?.supplierId ?? (group ? 0 : this.supplierId || this.list?.suppliers[0]?.id || 0);
    this.pendingOrder = !this.list?.suppliers.length;
    this.view = this.pendingOrder ? 'supplier' : 'create';
    this.top();
  }
  add(p: Product) {
    if (this.rows.length >= 500 || this.rows.some((x) => x.id === p.id)) return;
    this.rows.push(draft(p, this.pack(p)?.size ?? scale(p)));
    this.query = '';
    this.problem = '';
  }
  get total() {
    try {
      return delivery(this.rows).total;
    } catch {
      return 0;
    }
  }
  subtotal(row: Draft) {
    try {
      return Math.max(0, subtotal(row, toBase(row, row.qty), creditAmount(row.cost)));
    } catch {
      return 0;
    }
  }
  receive() {
    if (!this.details || !this.inventory) return;
    this.reset();
    this.view = 'receive';
    this.invoice = this.source = '';
    this.paid = 0;
    this.due = creditDate(this.today, 7);
    this.rows = this.details.order.lines
      .filter((p) => p.pending > 0)
      .map((l) => {
        const current = this.shop.products.find((p) => p.id === l.id);
        return draft(
          { ...l, price: current?.price ?? l.price },
          l.pending,
          l.pending,
          current?.cost ?? l.cost,
        );
      });
    this.top();
  }
  reviewQuantity() {
    const host: HTMLElement = this.host.nativeElement;
    host.querySelector<HTMLInputElement>('.supply-qty')?.focus();
  }
  pay() {
    this.reset();
    this.view = 'pay';
    this.source = '';
    this.paid = (this.details?.order.balance ?? 0) / 100;
    this.top();
  }
  cancel() {
    this.reset();
    this.note = '';
    this.view = 'cancel';
    this.top();
  }
  async share(group?: Group) {
    const order = this.details?.order;
    if (!order && !group) return;
    const lines =
      group?.lines ?? order!.lines.filter((l) => l.pending).map((l) => ({ ...l, qty: l.pending }));
    const text = orderText(
      group?.supplier ?? order?.supplier ?? 'Por asignar',
      lines,
      lines.reduce((n, p) => n + subtotal(p, p.qty, p.cost), 0),
    );
    this.reset();
    try {
      if (navigator.share) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        this.status = 'Pedido copiado. Pégalo en el chat del proveedor.';
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') this.shareText = text;
    }
    if (this.alive) this.cd.markForCheck();
  }
  save() {
    if (this.saving || this.busy || this.blocked) return;
    this.reset();
    try {
      const d = this.details?.order;
      if (this.view === 'create' && this.inventory) {
        const { lines, total } = delivery(this.rows);
        if (!this.supplierId) throw Error('Selecciona un proveedor.');
        if (this.planLimit !== undefined && total > this.planLimit)
          throw Error('El pedido excede el presupuesto disponible para este proveedor.');
        this.submitOrder.emit({
          action: 'create',
          lines,
          supplierId: this.supplierId,
          ...(this.plan ? { plan: { budget: this.plan.budget, days: this.plan.days } } : {}),
        });
      } else if (d) {
        const key = { id: d.id, version: d.version },
          paid = creditAmount(this.paid);
        if (this.view === 'cancel') {
          const note = this.note.trim();
          if (!note || note.length > 200) throw Error('Indica por qué cancelas el faltante.');
          this.submitOrder.emit({ ...key, action: 'cancel', note });
        } else if (this.view === 'receive' && this.inventory) {
          const { lines, total } = delivery(this.rows);
          if (paid < 0 || paid > total) throw Error('El pago no puede superar lo recibido.');
          if (
            paid < total &&
            (!this.due || this.due < this.today || this.due > creditDate(this.today, 365))
          )
            throw Error('Indica un vencimiento entre hoy y un año.');
          const invoice = this.invoice.trim();
          this.submitOrder.emit({
            ...key,
            action: 'receive',
            lines,
            paid,
            ...(invoice ? { invoice } : {}),
            ...(paid < total ? { due: this.due } : {}),
            ...paymentSource(this.source, paid, this.till, this.cash),
          });
        } else if (this.view === 'pay') {
          if (paid < 1 || paid > d.balance)
            throw Error('Escribe un importe entre un centavo y el saldo pendiente.');
          this.submitOrder.emit({
            ...key,
            action: 'pay',
            amount: paid,
            ...paymentSource(this.source, paid, this.till, this.cash),
          });
        }
      }
    } catch (e) {
      this.problem = (e as Error).message;
    }
  }
}
