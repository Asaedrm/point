import { displayQty, perUnit, fromBase, lineAmount, scale, subtotal, toBase } from './units';
import { release } from '../connection';
import { CommonModule } from '@angular/common';
import { RegisterSync, remoteId } from './pos-sync';
import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  EventEmitter,
  Input,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { isTauri } from '@tauri-apps/api/core';
import { PhoneReader, type ScanResult } from './phone-reader';
import { Icon } from './icon';
import { ShopStudio } from './shop-studio';
import { type Product, type Sale, type Line, type initial, amount, money, normalized } from './model';
import { canVisit, permits, type Permission } from './permissions';
import { operator, logEvent, available, priced, savings, offer } from './phase3';
import { type Ledger, ledger } from './operations-model';
import { orderCode } from '../../wallet/src/market';
import { publishShop, fetchOrders, markOrder } from './storefront-bridge';
import {
  type Channel,
  type CustomerOrder,
  type Stage,
  type Recommendation,
  PickupCounter,
  catalog,
  createOrder,
  excludedProducts,
  finished,
  forecast,
  confirmedForecast,
  importOrders,
  move,
  publicCatalog,
  replenish,
  reprice,
  reviewOrder,
  settings,
  states,
} from './growth-model';
import { type Answer, ask, prompts } from './growth-assistant';

type Modal =
  | 'Mensaje de WhatsApp'
  | 'Pedido'
  | 'Cancelar pedido'
  | 'Revisar compra'
  | 'Pedido enviado'
  | 'Editar catálogo'
  | 'Compartir tienda'
  | 'Pedido a proveedor';

@Component({
  selector: 'point-growth',
  imports: [CommonModule, FormsModule, Icon, PhoneReader, ShopStudio],
  templateUrl: './growth.html',
  styleUrl: './growth.css',
})
export class Growth {
  readonly release = release;
  @Input() pos?: RegisterSync;
  @Input() ready = true;
  private forecastRequest = 0;
  forecastNotice = '';
  get canPropose() {
    return !this.pos || ((!this.b.retail || this.has('inventory')) && this.ready && !this.forecastNotice && !this.pos.pendingReview && this.current());
  }

  @Input() subscriptionRevision = 0;
  catalogRevision = 0;
  @Output() upgrade = new EventEmitter<void>();
  @Output() reviewOrder=new EventEmitter<Recommendation[]>();
  readonly remoteId = remoteId;
  @Input({ required: true }) state!: ReturnType<typeof initial>;
  @Input({ required: true }) history!: Sale[];
  @Input({ required: true }) page!: string;
  @Input() current: (state?: ReturnType<typeof initial>) => boolean = () => true;
  @Output() saved = new EventEmitter<string>();
  @Output() navigate = new EventEmitter<string>();
  @Output() paid = new EventEmitter<Sale>();
  @ViewChild('popup') popup?: ElementRef<HTMLDialogElement>;
  @ViewChild('thread') thread?: ElementRef<HTMLElement>;
  private cd = inject(ChangeDetectorRef);
  readonly money = money;
  displayQty = displayQty;
  perUnit = perUnit;
  fromBase = fromBase;
  lineAmount = lineAmount;
  get publishable() {
    return this.products.filter((p) => p.code && !p.unit);
  }
  invalidQuantities = new Set<number>();
  setMeasuredQty(l: Line, input: HTMLInputElement) {
    if (!input.value || !input.validity.valid) {
      this.invalidQuantities.add(l.id);
      return;
    }
    this.invalidQuantities.delete(l.id);
    this.adjust(l.id, toBase(l, input.valueAsNumber) - l.qty);
  }
  readonly amount = amount;
  readonly available = available;
  readonly priced = priced;
  readonly offer = offer;
  readonly savings = savings;
  readonly states = states;
  readonly finished = finished;
  readonly review = reviewOrder;
  readonly prompts = prompts;
  modal: Modal | '' = '';
  error = '';
  notice = '';
  query = '';
  status = '';
  channel = '';
  selected!: CustomerOrder;
  counter?: PickupCounter;
  readonly desktop = isTauri();
  scanFeedback = '';
  scanError = '';
  draft: Line[] = [];
  productId = 0;
  category = '';
  online: Product[] = [];
  categories: string[] = [];
  hidden = new Set<number>();
  open = true;
  pickup = '';
  configQuery = '';
  qr = '';
  url = '';
  reservedDomain = '';
  busy = false;
  private active = -1;
  private view = '';
  private version = 0;
  horizon = 7;
  data!: Ledger;
  supplier = '';
  rows: Recommendation[] = [];
  proposal: Recommendation[] = [];
  question = '';
  chat: { question: string; answer: Answer }[] = [];

  get b() {
    return this.state.branches[this.state.active];
  }
  get till() {
    return this.b.boxes[this.state.till];
  }
  has(permission: Permission) {
    return permits(operator(this.state), permission);
  }
  get authorized() {
    return canVisit(operator(this.state), this.page);
  }
  get lowCount() {
    return this.products.filter((p) => available(this.b, p) <= p.min).length;
  }
  get store() {
    return settings(this.b);
  }
  get orders() {
    const orders = this.b.customerOrders ?? [];
    if (this.has('branchSales')) return orders;
    const tickets = new Set(this.history.map((sale) => sale.id));
    return orders.filter((order) => !order.ticket || tickets.has(order.ticket));
  }
  get activeOrders() {
    return this.orders.filter((o) => !finished(o));
  }
  get products() {
    return this.b.products.filter((p) => !p.archived);
  }
  get options() {
    return this.products.filter((p) => available(this.b, p) > 0);
  }
  get total() {
    return amount(this.draft);
  }
  get units() {
    return this.draft.reduce((sum, l) => sum + l.qty, 0);
  }
  get filteredOrders() {
    const q = normalized(this.query);
    return this.orders.filter(
      (o) =>
        (!this.status || o.status === this.status) &&
        (!this.channel || this.channel === o.channel) &&
        (!q ||
          normalized(
            this.code(o) + ' ' + o.channel + ' ' + o.lines.map((l) => l.name).join(' '),
          ).includes(q)),
    );
  }
  get repeatedInView() {
    return this.filteredOrders.filter(o => o.repeated && o.status !== 'Cancelado').length;
  }
  filtered(products: Product[], query: string) {
    const q = normalized(query);
    return !q
      ? products
      : products.filter((p) => normalized(p.name + ' ' + p.code + ' ' + p.category).includes(q));
  }
  get listings() {
    return this.filtered(this.online, this.query).filter(
      (p) => !this.category || this.category === p.category,
    );
  }
  get suggestions() {
    return this.rows.filter((r) => r.suggested > 0);
  }
  get estimated() {
    return this.suggestions.reduce((v, r) => v + subtotal(r.p, r.suggested, r.p.cost), 0);
  }
  get purchaseTotal() {
    return this.proposal.reduce(
      (v, r) => v + subtotal(r.p, Math.round(r.qty * scale(r.p)), Math.round(r.cost * 100)),
      0,
    );
  }

  ngOnChanges() {
    if (this.view !== this.page || this.active !== this.state.active) {
      this.active = this.state.active;
      this.view = this.page;
      this.version++;
      this.busy = false;
      this.dismiss();
      this.draft = [];
      this.chat = [];
      this.horizon = 7;
      this.query = this.category = this.notice = this.channel = this.status = this.question = '';
      this.url = this.qr = '';
    }
    this.refresh();
  }
  ngOnDestroy() {
    this.forecastRequest++;
    this.version++;
    this.dismiss();
  }
  refresh() {
    this.forecastRequest++;
    if (!this.authorized) return;
    if (this.page === 'tienda') {
      this.online = catalog(this.b);
      this.categories = ['', ...new Set(this.online.map((p) => p.category))];
      if (!this.categories.includes(this.category)) this.category = '';
    }
    if (['reabastecimiento', 'asistente'].includes(this.page)) {
      this.data = ledger(this.b, this.history.find((s) => s.id === 9000)?.at ?? this.state.anchor);
      this.rows = forecast(this.b, this.history, this.data, this.horizon);
      if (this.page === 'reabastecimiento' && this.pos) void this.loadForecast(this.pos);

    }
  }
  private async loadForecast(pos: RegisterSync) {
    const request = this.forecastRequest, branch = this.b, horizon = this.horizon;
    if (!this.ready || pos.pendingReview) {
      this.forecastNotice = 'Pronóstico parcial. Sincroniza los movimientos antes de preparar la compra.';
      return;
    }
    this.forecastNotice = 'Pronóstico provisional. Consultando 14 días completos…';
    try {
      const report = await pos.call('forecast?days=' + horizon, undefined, remoteId(branch));
      if (request !== this.forecastRequest || branch !== this.b || pos !== this.pos) return;
      if (!this.current() || pos.pendingReview) throw Error();
      this.rows = confirmedForecast(branch, horizon, report);
      this.forecastNotice = '';
    } catch {
      if (request === this.forecastRequest)
        this.forecastNotice = 'Pronóstico parcial. Revisa la conexión y actualiza la sucursal antes de pedir.';
    } finally {
      if (request === this.forecastRequest) this.cd.markForCheck();
    }
  }
  show(modal: Modal) {
    this.modal = modal;
    this.error = '';
    if (this.notice === 'Copiado') this.notice = '';
    const node = this.popup!.nativeElement;
    if (!node.open) node.showModal();
    setTimeout(() => {
      node.scrollTop = 0;
      node.querySelector<HTMLElement>('[data-focus]')?.focus();
    });
  }
  dismiss() {
    this.counter = undefined;
    this.invalidQuantities.clear();
    this.popup?.nativeElement.close();
    if (this.notice === 'Copiado') this.notice = '';
    if (this.modal === 'Mensaje de WhatsApp') this.draft = [];
    this.modal = this.error = '';
  }
  private save(action: string, update: () => string) {
    try {
      if (!this.authorized || !this.current())
        throw Error('La sesión cambió. Actualiza la página antes de continuar.');
      const detail = update();
      logEvent(this.state, action, detail);
      this.error = this.notice = '';
      this.saved.emit(action);
      if (!this.current(this.state)) {
        this.dismiss();
        throw Error('No se pudo guardar el cambio. Revisa el almacenamiento antes de reintentar.');
      }
      this.refresh();
      return true;
    } catch (e) {
      this.error = (e as Error).message;
      return false;
    }
  }

  code(o: CustomerOrder) {
    return o.externalId ? orderCode(o.externalId) : 'P' + o.id;
  }
  response(o: CustomerOrder) {
    const text = {
      Nuevo: 'Recibimos tu pedido.',
      'En preparación': 'Estamos preparando tu pedido.',
      Listo: 'Tu pedido está listo para recoger.',
      Entregado: 'Gracias por tu compra.',
      Cancelado: 'Tu pedido se canceló.',
    }[o.status];
    return (
      this.b.name +
      ' · ' +
      this.code(o) +
      '\n' +
      text +
      '\n' +
      o.lines.map((l) => displayQty(l, l.qty) + ' × ' + l.name).join('\n') +
      '\nTotal ' +
      money(o.total) +
      (finished(o) ? '' : ' · Pago en efectivo al recoger.')
    );
  }
  async copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      this.notice = 'Copiado';
    } catch {
      this.error = 'No se pudo copiar. Selecciona el texto y cópialo manualmente.';
    }
    this.cd.markForCheck();
  }
  preview(o: CustomerOrder) {
    this.selected = o;
    this.counter =
      o.channel === 'Tienda en línea' && o.status === 'Listo' ? new PickupCounter(o) : undefined;
    this.scanFeedback = this.scanError = '';
    this.notice = '';
    this.show('Pedido');
  }
  scanPickup = (raw: string): ScanResult => {
    this.scanFeedback = this.scanError = '';
    try {
      if (
        this.modal !== 'Pedido' ||
        !this.counter ||
        !this.current() ||
        !this.orders.includes(this.selected)
      )
        throw Error('Vuelve a abrir el pedido para verificarlo.');
      const { name, qty } = this.counter.scan(this.b, raw);
      this.scanFeedback = this.counter.complete
        ? 'Pedido verificado. Ya puedes cobrar.'
        : name + ' · ' + qty + ' verificadas';
      return { ok: true, message: this.scanFeedback, counted: true, quantity: qty };
    } catch (e) {
      this.scanError = (e as Error).message;
      return { ok: false, message: this.scanError };
    } finally {
      this.cd.markForCheck();
    }
  };
  verifyField(input: HTMLInputElement) {
    const raw = input.value;
    input.value = '';
    this.scanPickup(raw);
    input.focus();
  }
  message() {
    this.draft = [];
    const [a, c] = this.options;
    if (a) this.adjust(a.id, Math.min(2 * scale(a), available(this.b, a)));
    if (c) this.adjust(c.id, Math.min(scale(c), available(this.b, c)));
    this.productId = a?.id ?? 0;
    this.show('Mensaje de WhatsApp');
  }
  addRequested(id: number) {
    const p = this.product(id);
    if (p) this.adjust(id, Math.min(scale(p), available(this.b, p)));
  }
  adjust(id: number, delta: number) {
    const p = this.product(id);
    if (!p) return;
    const index = this.draft.findIndex((l) => l.id === id);
    const qty = (this.draft[index]?.qty ?? 0) + delta;
    this.error = '';
    if (qty > available(this.b, p)) {
      this.error = 'Ya alcanzaste las unidades disponibles de ' + p.name + '.';
      return;
    }
    this.invalidQuantities.delete(id);
    if (qty <= 0) {
      if (index >= 0) this.draft.splice(index, 1);
      return;
    }
    const row = priced(this.b, p, qty);
    if (index < 0) this.draft.push(row);
    else this.draft[index] = row;
  }
  product(id: number) {
    return this.b.products.find((p) => p.id === id && !p.archived);
  }
  place(channel: Channel) {
    if (
      !this.save('Pedido registrado', () => {
        this.selected = createOrder(this.b, channel, this.draft);
        return channel + ' · ' + this.code(this.selected) + ' · ' + money(this.selected.total);
      })
    )
      return;
    this.query = this.status = this.channel = '';
    this.draft = [];
    this.show(channel === 'WhatsApp' ? 'Pedido' : 'Pedido enviado');
  }
  changePrice() {
    this.save('Precio actualizado', () => {
      reprice(this.b, this.selected);
      return this.code(this.selected) + ' · ' + money(this.selected.total);
    });
  }
  advance(stage: Stage) {
    if (stage === 'Entregado' && !this.has('sell')) return;
    let receipt: Sale | undefined;
    const o = this.selected;
    const ok = this.save('Pedido ' + stage.toLowerCase(), () => {
      receipt = move(this.b, this.till, o, stage, this.counter);
      if (receipt && !this.pos) receipt.sellerId = String(this.state.operator);
      return (
        this.code(o) +
        ' · ' +
        o.channel +
        (receipt ? ' · Ticket #' + receipt.id + ' · ' + money(o.total) : '')
      );
    });
    if (!ok) return;
    this.dismiss();
    if (!this.pos && o.externalId) void this.sendStatus(o);
    if (receipt) this.paid.emit(receipt);
  }
  private async sendStatus(o: CustomerOrder) {
    const v = this.version;
    this.busy = true;
    try {
      await markOrder(this.active, o.externalId!, o.status);
    } catch {
      if (v === this.version)
        this.notice =
          'Cambio guardado en esta caja. Pulsa Traer pedidos para volver a enviar el estado.';
    } finally {
      if (v === this.version) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }

  configure() {
    this.open = this.store.open;
    this.pickup = this.store.pickup;
    this.hidden = excludedProducts(this.b);
    this.configQuery = '';
    this.show('Editar catálogo');
  }
  toggle(id: number) {
    if (this.hidden.has(id)) this.hidden.delete(id);
    else this.hidden.add(id);
  }
  apply() {
    const ok = this.save('Catálogo actualizado', () => {
      const visible = this.publishable.filter((p) => !this.hidden.has(p.id)).map((p) => p.id);
      if (this.open && !visible.length) throw Error('Elige al menos un producto o pausa la tienda.');
      if (visible.length > 500) throw Error('Elige hasta 500 productos para la tienda.');
      this.b.storefront = {
        ...this.store,
        hidden: this.hidden.size <= 500 ? [...this.hidden] : [],
        visible,
        open: this.open,
        pickup: this.pickup.trim().slice(0, 200),
      };
      return this.open
        ? 'Tienda abierta · ' + catalog(this.b).length + ' disponibles'
        : 'Tienda pausada';
    });
    if (ok) {
      this.dismiss();
      this.draft = [];
      if (this.pos) this.catalogRevision++;
      else if (this.store.published) void this.publish(false);
    }
  }
  async publish(share = true) {
    if (this.pos || this.busy || !this.authorized || this.page !== 'tienda') return;
    const v = this.version;
    this.notice = this.error = '';
    this.busy = true;
    try {
      if (!this.current()) throw Error();
      const payload = publicCatalog(this.b);
      if (payload.products.length > 500) {
        this.error = 'La tienda admite hasta 500 productos publicados.';
        return;
      }
      const { url, domain } = await publishShop(this.active, payload);
      if (v !== this.version) return;
      if (
        !this.save('Tienda sincronizada', () => {
          this.b.storefront = { ...this.store, published: true };
          return this.store.open ? 'Catálogo publicado' : 'Tienda pausada';
        })
      )
        return;
      this.url = url;
      this.reservedDomain = domain && new URL(url).hostname !== domain ? domain : '';
      if (share) {
        const qr = await (await import('qrcode')).default.toDataURL(url, { width: 500, margin: 3 });
        if (v !== this.version || this.modal) return;
        this.qr = qr;
        this.show('Compartir tienda');
      }
    } catch {
      if (v === this.version)
        this.error =
          'No se actualizó el enlace. Revisa la conexión con Cobrario Wallet y vuelve a publicar. La vista local sigue disponible.';
    } finally {
      if (v === this.version) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }
  async receive() {
    if (this.busy) return;
    const v = this.version;
    this.notice = this.error = '';
    this.busy = true;
    try {
      if (this.pos) {
        const previous = this.pos.snapshotRevision;
        await this.pos.sync(true);
        if (v !== this.version) return;
        this.notice =
          !this.pos.online || this.pos.queue.length || this.pos.conflict || this.pos.issue
            ? 'No se pudieron actualizar los pedidos. Revisa la conexión y los cambios pendientes.'
            : this.pos.snapshotRevision !== previous
              ? 'Bandeja actualizada.'
              : 'Actualización pendiente. Termina o pausa el ticket y vuelve a actualizar la bandeja.';
        return;
      }
      const incoming = await fetchOrders(this.active);
      if (v !== this.version) return;
      if (!this.current()) throw Error();
      const known = new Map(this.orders.map((o) => [o.externalId, o]));
      const fresh = incoming.filter(
        (r) => !known.has(r.id) && r.status !== 'Cancelado' && r.status !== 'Entregado',
      );
      if (
        fresh.length &&
        !this.save('Pedidos recibidos', () => importOrders(this.b, fresh) + ' pedidos en línea')
      )
        return;
      if (fresh.length) this.status = this.channel = this.query = '';
      const changed = incoming.filter((r) => known.has(r.id) && r.status !== known.get(r.id)?.status);
      for (const r of changed) {
        if (v !== this.version) return;
        await markOrder(this.active, r.id, known.get(r.id)!.status);
      }
      if (v !== this.version) return;
      this.notice = fresh.length
        ? fresh.length === 1
          ? '1 pedido nuevo.'
          : fresh.length + ' pedidos nuevos.'
        : 'La bandeja está al día.';
    } catch {
      if (v === this.version)
        this.error =
          'No se completó la sincronización. Comprueba el enlace y la conexión con Cobrario Wallet.';
    } finally {
      if (v === this.version) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }

  private proposalSource?: Recommendation[];
  propose(single?: Recommendation) {
    if (!this.canPropose) return;
    if(this.pos&&this.b.retail){
      if(this.has('inventory'))this.reviewOrder.emit(single?[single]:this.suggestions);
      return;
    }
    this.proposalSource = this.rows;
    this.supplier = this.data.suppliers[0]?.name ?? '';
    this.proposal = (single ? [single] : this.suggestions).map((r) => ({
      ...r,
      qty: fromBase(r.p, r.qty),
    }));
    this.show('Pedido a proveedor');
  }
  purchase() {
    const ok = this.save('Pedido creado en Compras', () => {
      if (!this.canPropose || (this.pos && this.proposalSource !== this.rows))
        throw Error('Cambió el pronóstico. Cierra el pedido y vuelve a revisar las cantidades.');
      const record = replenish(
        this.b,
        this.data,
        this.supplier,
        this.proposal.map((r) => ({ ...r, qty: toBase(r.p, r.qty) })),
      );
      return '#' + record.id + ' · ' + record.supplier + ' · ' + money(record.total);
    });
    if (ok) {
      this.dismiss();
      this.navigate.emit('compras');
    }
  }
  send(input: string) {
    const question = input.trim();
    if (!question || !this.authorized) return;
    const answer = ask(this.state, this.history, question);
    const query = normalized(question);
    if (this.pos && this.has('credit') && !/apartad/.test(query) &&
        /fiad|deben|por cobrar|deuda|abono/.test(query)) {
      // A bounded ticket snapshot cannot stand in for the branch receivables.
      // Only the owner receives totals; never put account names in chat.
      answer.text = 'Consulta la libreta de fiado para ver los saldos actualizados.';
      answer.details = [];
      answer.link = 'fiado';
      answer.action = 'Ver fiado';
      if (this.pos.scope?.role === 'owner' && this.ready && navigator.onLine) {
        const version = this.version;
        void this.pos.call('credit-list', {}, remoteId(this.b)).then(book => {
          if (version !== this.version || !this.has('credit') ||
              !Number.isSafeInteger(book?.balance) || !Number.isSafeInteger(book?.overdue)) return;
          answer.text = 'Por cobrar en fiado · ' + money(book.balance);
          answer.details = ['Vencido · ' + money(book.overdue), 'Los apartados se consultan por separado.'];
          this.cd.markForCheck();
        }).catch(() => {});
      }
    }
    this.chat.push({ question, answer });
    this.question = '';
    setTimeout(() => {
      const node = this.thread?.nativeElement;
      if (node) node.scrollTop = node.scrollHeight;
    });
  }
}
