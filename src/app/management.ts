import { displayQty, fromBase, scale, subtotal, toBase } from './units';
import { defaultPermissions, effectivePermissions, permissionKeys, permissionLabels, permits, type Permission } from './permissions';
import { CommonModule } from '@angular/common';
import { RegisterSync, type Staff, remoteId, roleNames } from './pos-sync';
import { isTauri, invoke } from '@tauri-apps/api/core';
import {
  Component,
  ElementRef,
  EventEmitter,
  Input,
  Output,
  ViewChild,
  ChangeDetectorRef,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from './icon';
import { BusinessOverview } from './business-overview';
import { Sale, credited, day, money, normalized, remaining, sampleSales } from './model';
import { localDate } from './operations-model';
import {
  type Employee,
  type Promotion,
  type Lot,
  type Invoice,
  type Approval,
  allowed,
  operator,
  resolveApproval,
  logEvent,
  savePromotion,
  addLot,
  writeOff,
  untracked,
} from './phase3';
import {
  type Register,
  roles,
  saveEmployee,
  expirationLimit,
  checkFiscal,
  fiscalExample,
  issueInvoice,
  ownerOverview,
} from './management-model';

type PageDialog =
  | 'Nuevo empleado'
  | 'Editar empleado'
  | 'Nueva promoción'
  | 'Editar promoción'
  | 'Registrar lote'
  | 'Registrar merma'
  | 'Generar factura demo'
  | 'Factura demo'
  | 'Revisar solicitud';

@Component({
  selector: 'point-management',
  templateUrl: './management.html',
  styleUrl: './management.css',
  imports: [CommonModule, FormsModule, Icon, BusinessOverview],
})
export class Management {
  @Input() pos?: RegisterSync;
  @Input({ required: true }) state!: Register;
  @Input({ required: true }) history!: Sale[];
  @Input({ required: true }) page!: string;
  @Input() current = () => true;
  @Input() invoiceTicket?: number;
  @Output() saved = new EventEmitter<string>();
  @Output() switchUser = new EventEmitter<number>();
  @Output() navigate = new EventEmitter<string>();
  @ViewChild('popup') popup?: ElementRef<HTMLDialogElement>;
  private cd = inject(ChangeDetectorRef);
  money = money;
  subtotal = subtotal;
  displayQty = displayQty;
  fromBase = fromBase;
  quantity(id: number, qty: number) {
    const p = this.product(id);
    return p?.unit ? displayQty(p, qty) : qty + ' uds.';
  }
  roles = roles;
  credited = credited;
  remaining = remaining;
  modal: PageDialog | '' = '';
  error = '';
  query = '';
  filter = '';
  date = '';
  limit = 40;
  private opened?: number;
  private active = -1;
  private view = '';
  private downloadRevision = 0;
  savedFile = '';
  busy = false;
  today = localDate();
  soon = expirationLimit();
  report!: ReturnType<typeof ownerOverview>;
  request!: Approval;
  requestedSale?: Sale;
  employee!: Staff;
  secret = '';
  remoteId = remoteId;
  promotion!: Promotion;
  productId = 0;
  lotId = 0;
  code = '';
  expiry = '';
  qty = 1;
  reasons = ['Caducidad', 'Daño', 'Pérdida', 'Otro'];
  reason = this.reasons[0];
  fiscal = fiscalExample();
  sale!: Sale;
  invoice?: Invoice;
  private invoices = new Map<number, Invoice>();

  get b() {
    return this.state.branches[this.state.active];
  }
  get me() {
    return operator(this.state);
  }
  get allowed() {
    return allowed(this.me.role, this.page, this.me.permissions);
  }
  get products() {
    return this.b.products.filter((p) => !p.archived);
  }
  product(id: number) {
    return this.b.products.find((p) => p.id === id);
  }
  @Input() priorityLot?:number;
  get lots() {
    return (this.b.lots ?? []).filter((l) => l.qty > 0).sort((a, b) => Number(b.id===this.priorityLot)-Number(a.id===this.priorityLot)||a.expiry.localeCompare(b.expiry));
  }

  ngOnChanges() {
    if (this.active !== this.state.active || this.view !== this.page) {
      this.dismiss();
      this.opened = undefined;
      this.view = this.page;
      this.active = this.state.active;
      this.query = this.filter = this.date = '';
      this.limit = 40;
    }
    this.today = localDate();
    this.soon = expirationLimit();
    if (!this.allowed) return;
    if (this.page === 'propietario') this.report = ownerOverview(this.state, this.history);
    if (this.page === 'facturas') this.invoices = new Map(this.b.invoices?.map((i) => [i.ticket, i]));
    if (this.page === 'facturas' && this.invoiceTicket && this.invoiceTicket !== this.opened) {
      const id = (this.opened = this.invoiceTicket);
      const s = this.history.find((s) => s.id === id);
      setTimeout(() => {
        if (this.opened !== id || !this.popup?.nativeElement.isConnected) return;
        if (s) this.bill(s);
        else this.error = 'El ticket no está en esta sucursal.';
        this.cd.markForCheck();
      });
    }
  }
  show(modal: PageDialog) {
    this.error = '';
    this.modal = modal;
    const popup = this.popup!.nativeElement;
    if (!popup.open) popup.showModal();
    setTimeout(() => popup.querySelector<HTMLElement>('[data-focus]')?.focus());
  }
  dismiss() {
    this.savedFile = '';
    this.popup?.nativeElement.close();
    this.error = this.modal = '';
    this.fiscal = fiscalExample();
    this.downloadRevision++;
    this.busy = false;
  }
  ngOnDestroy() {
    this.dismiss();
  }
  save(message: string, update: () => void) {
    try {
      if (!this.allowed) throw Error('La cuenta actual no tiene permiso.');
      if (!this.current())
        throw Error('Hay cambios en otra ventana. Actualiza la página antes de continuar.');
      update();
      this.dismiss();
      this.saved.emit(message);
      return true;
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'Revisa los datos.';
      return false;
    }
  }

  readonly labels = permissionLabels;
  readonly keys = permissionKeys;
  readonly permits = permits;
  get customAccess() {
    const role = this.employee.role;
    return effectivePermissions(this.employee).join() !== defaultPermissions(role).join();
  }
  resetAccess(role = this.employee.role) {
    this.employee.role = role;
    this.employee.permissions = defaultPermissions(role);
  }
  changePermission(key: Permission, checked: boolean) {
    const selected = new Set(this.employee.permissions);
    if (checked) selected.add(key);
    else selected.delete(key);
    this.employee.permissions = effectivePermissions({...this.employee, permissions: [...selected]});
  }
  editEmployee(e?: Employee) {
    this.secret = '';
    this.employee = e ? { ...e } : { id: 0, name: '', role: 'Cajero', active: true };
    if (this.pos) this.employee.branch ??= remoteId(this.b);
    this.employee.permissions = effectivePermissions(this.employee);
    this.show(e ? 'Editar empleado' : 'Nuevo empleado');
  }
  async updateEmployee() {
    if (this.pos) {
      if (this.busy) return;
      this.busy = true;
      try {
        const e = this.employee;
        await this.pos.call('staff', {
          id: e.remoteId,
          version: e.version,
          login: e.login,
          name: e.name,
          branch: e.branch,
          active: e.active,
          ...(e.role === 'Propietario' ? {} : {permissions: effectivePermissions(e)}),
          role: Object.keys(roleNames).find((key) => roleNames[key] === e.role),
          ...(this.secret ? { password: this.secret } : {}),
        });
        this.dismiss();
        await this.pos.sync(true);
      } catch (error) {
        this.error = (error as Error).message;
      } finally {
        this.secret = '';
        this.busy = false;
        this.cd.markForCheck();
      }
      return;
    }
    this.save('Equipo actualizado', () => saveEmployee(this.state, this.employee));
  }
  get actions() {
    return [...new Set(this.state.audit.map((e) => e.action))];
  }
  get events() {
    const q = normalized(this.query);
    return this.state.audit.filter(
      (e) =>
        (!this.filter || this.filter === e.action) &&
        (!this.date || localDate(new Date(e.at)) === this.date) &&
        (!q || normalized([e.actor, e.branch, e.box, e.detail, e.action].join(' ')).includes(q)),
    );
  }
  get requests() {
    return this.state.requests.filter((r) => r.status === 'Pendiente');
  }
  review(r: Approval) {
    this.request = r;
    const branch = this.state.branches.find((b) => b.name === r.branch);
    const history = !branch
      ? []
      : branch === this.b
        ? this.history
        : [...branch.sales, ...sampleSales(branch, this.state.anchor)];
    this.requestedSale = history.find((s) => s.id === r.ticket);
    this.show('Revisar solicitud');
  }
  resolve(approve: boolean) {
    this.save(approve ? 'Solicitud aprobada' : 'Solicitud rechazada', () =>
      resolveApproval(this.state, this.request, approve),
    );
  }
  get promotions() {
    const q = normalized(this.query);
    return (this.b.promotions ?? []).filter(
      (p) => !q || normalized(p.name + ' ' + this.product(p.productId)?.name).includes(q),
    );
  }
  promoState(p: Promotion) {
    return !p.active
      ? 'Pausada'
      : p.end < this.today
        ? 'Finalizada'
        : p.start > this.today
          ? 'Programada'
          : 'Activa';
  }
  editPromotion(p?: Promotion) {
    this.promotion = p
      ? { ...p, min: fromBase(this.product(p.productId) ?? {}, p.min) }
      : {
          id: 0,
          name: '',
          productId: this.products[0]?.id ?? 0,
          active: true,
          min: 1,
          percent: 10,
          start: localDate(),
          end: localDate(new Date(day(30))),
        };
    this.show(p ? 'Editar promoción' : 'Nueva promoción');
  }
  updatePromo(p: Promotion) {
    this.save('Promoción guardada', () => {
      savePromotion(this.b, {
        ...p,
        min: p === this.promotion ? toBase(this.product(p.productId) ?? {}, p.min) : p.min,
        name: p.name.trim(),
      });
      logEvent(
        this.state,
        p.active ? 'Promoción guardada' : 'Promoción pausada',
        p.name.trim() + ' · ' + p.percent + ' %',
      );
      this.query = '';
    });
  }
  togglePromo(p: Promotion) {
    this.updatePromo({ ...p, active: !p.active });
  }
  get preview() {
    return Math.max(
      1,
      Math.round(
        ((this.product(this.promotion.productId)?.price ?? 0) * (100 - this.promotion.percent)) / 100,
      ),
    );
  }
  get losses() {
    return (this.b.waste ?? []).reduce((a, w) => a + subtotal(w, w.qty, w.cost), 0);
  }
  get expiring() {
    return this.lots.filter((l) => l.expiry <= this.soon).length;
  }
  get batchOptions() {
    return this.lots.filter((l) => l.productId === this.productId);
  }
  available(id: number) {
    const item = this.product(id);
    return item ? untracked(this.b, item) : 0;
  }
  get capacity() {
    return this.lotId
      ? (this.batchOptions.find((l) => l.id === this.lotId)?.qty ?? 0)
      : this.available(this.productId);
  }
  get lossCost() {
    const batch = this.batchOptions.find((l) => l.id === this.lotId);
    const p = this.product(this.productId);
    return p ? subtotal(p, Math.round(this.qty * scale(p)), batch?.cost ?? p.cost) : 0;
  }
  pick(id: number) {
    this.productId = id;
    this.lotId =
      this.modal === 'Registrar merma' && !this.available(id) ? (this.batchOptions[0]?.id ?? 0) : 0;
    this.qty = 1;
  }
  editStock(waste: boolean, lot?: Lot) {
    this.code = '';
    this.expiry = localDate(new Date(day(30)));
    this.reason = this.reasons[0];
    this.show(waste ? 'Registrar merma' : 'Registrar lote');
    const p = this.products.find((p) => (waste ? p.stock > 0 : this.available(p.id) > 0));
    this.pick(lot?.productId ?? p?.id ?? this.products[0]?.id ?? 0);
    if (lot) this.lotId = lot.id;
  }
  updateStock() {
    const waste = this.modal === 'Registrar merma';
    const p = this.product(this.productId);
    this.save(waste ? 'Merma descontada del inventario' : 'Lote asignado al inventario', () => {
      if (!p) throw Error('Selecciona un producto.');
      const qty = toBase(p, this.qty);
      if (waste) writeOff(this.b, this.productId, this.lotId, qty, this.reason);
      else addLot(this.b, this.productId, this.code.trim(), this.expiry, qty);
      logEvent(
        this.state,
        waste ? 'Merma' : 'Lote asignado',
        p.name +
          ' · ' +
          this.quantity(this.productId, qty) +
          ' · ' +
          (waste ? this.reason : this.code.trim()),
      );
    });
  }
  invoiceFor(s: Sale) {
    return this.invoices.get(s.id);
  }
  get candidates() {
    const q = normalized(this.query);
    return this.history.filter((s) => {
      const i = this.invoiceFor(s);
      const eligible = s.total > credited(s);
      return (
        (i || eligible) &&
        (!this.filter || (this.filter === 'issued' ? i : !i)) &&
        (!q || normalized('#' + s.id + ' ' + s.box + ' ' + (i ? 'DEMO-' + i.id : '')).includes(q))
      );
    });
  }
  bill(s: Sale) {
    this.invoice = this.invoiceFor(s);
    if (!this.invoice && s.total <= credited(s)) {
      this.error = 'El ticket está devuelto.';
      return;
    }
    this.sale = s;
    this.fiscal = fiscalExample();
    this.show(this.invoice ? 'Factura demo' : 'Generar factura demo');
  }
  issue() {
    let record: Invoice | undefined;
    let source: ReturnType<typeof fiscalExample> | undefined;
    const ok = this.save('Factura de demostración generada', () => {
      source = checkFiscal(this.fiscal);
      record = issueInvoice(this.state, this.sale, this.history);
    });
    if (ok && record) {
      this.invoices.set(record.ticket, record);
      this.filter = '';
      this.query = '';
      this.invoice = record;
      this.show('Factura demo');
      void this.download(source);
    }
  }
  async download(fiscal?: ReturnType<typeof fiscalExample>) {
    if (this.busy || !this.invoice) return;
    this.savedFile = '';
    this.busy = true;
    this.error = '';
    const revision = ++this.downloadRevision;
    const branch = this.b.name,
      sale = this.sale,
      invoice = this.invoice;
    try {
      const { invoicePdf } = await import('./management-invoice');
      const bytes = await invoicePdf(branch, sale, invoice, fiscal);
      if (revision !== this.downloadRevision) return;
      if (isTauri()) {
        const name = await invoke<string>('save_invoice', {
          number: invoice.id,
          pdf: Array.from(bytes),
        });
        if (this.downloadRevision === revision) this.savedFile = name;
        return;
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
      link.download = 'factura-demo-' + invoice.id + '.pdf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (revision === this.downloadRevision)
        this.error = 'No se pudo preparar el PDF. Vuelve a intentarlo.';
    } finally {
      if (revision === this.downloadRevision) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }
}
