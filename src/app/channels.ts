import { Component, Input, ChangeDetectorRef, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { type Branch, installationId, money, normalized } from './model';
import { RegisterSync, remoteId, HttpFailure } from './pos-sync';
import { creditAmount } from './credit-model';

type Mode = 'local' | 'demo' | 'test' | 'ml';
type Mapping = {
  id: number;
  version: number;
  mode: Mode;
  item: string;
  sku: string;
  product: number;
  name: string;
  price: number;
  cost: number;
  qty: number;
  observed: number;
  at: number;
};
type Order = Mapping & {
  reference: string;
  state: string;
  fee: number;
  shipping: number;
  returned: number;
  restocked: number;
  created: number;
  gross: number;
  net: number;
  margin: number;
  extra: number;
  recoveredFee: number;
  day?: string;
  destination?: string;
  window?: string;
};
type Summary = { mode: Mode; open: number; revenue: number; margin: number; total: number };
type Report = {
  today: string;
  simulation: boolean;
  orders: Order[];
  stock: Mapping[];
  more: boolean;
  summary: Summary[];
};
type Event = {
  version: number;
  at: number;
  action: string;
  state: string;
  count?: number;
  amount?: number;
  delta: number;
};
type Page = 'orders' | 'stock' | 'new' | 'link' | 'update' | 'detail' | 'return';

@Component({
  selector: 'pt-channels',
  imports: [FormsModule, DatePipe],
  templateUrl: './channels.html',
  styleUrls: ['./counter.css', './channels.css'],
})
export class ChannelsPanel {
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) pos!: RegisterSync;
  @Input() blocked = '';
  private cd = inject(ChangeDetectorRef);
  private active = true;
  money = money;
  mode: Mode = 'local';
  connected?: Mode;
  data?: Report;
  view: Page = 'orders';
  selected?: Order;
  events: Event[] = [];
  map?: Mapping;
  busy = false;
  error = '';
  message = '';
  query = '';
  product = 0;
  item = '';
  sku = '';
  reference = '';
  claim = '';
  window = '';
  destination = '';
  day = '';
  qty = 1;
  price = 0;
  shipping = 0;
  fee = 0;
  restock = 0;
  confirmed = false;
  release = false;
  pending?: { text: string; body: Record<string, unknown> };
  get remote() {
    return this.mode === 'ml' || this.mode === 'test';
  }
  get ready() {
    return !this.busy && !this.blocked;
  }
  get products() {
    return this.shop.products.filter((p) => !p.archived && !p.unit && !p.retail?.deposit && p.cost > 0);
  }
  get choice() {
    return this.products.find((p) => p.id === this.product);
  }
  get listings() {
    return this.data?.stock.filter((p) => p.mode === this.mode) ?? [];
  }
  get orders() {
    const q = normalized(this.query);
    return (
      this.data?.orders.filter(
        (o) =>
          o.mode === this.mode &&
          normalized([o.reference, o.name, o.state, o.sku].join(' ')).includes(q),
      ) ?? []
    );
  }
  get summary() {
    return this.data?.summary.find((a) => a.mode === this.mode);
  }
  get amount() {
    const price = this.mode === 'local' ? (this.choice?.price ?? 0) : creditAmount(this.price);
    const cost = this.map?.cost ?? this.choice?.cost ?? 0;
    return (price - cost) * this.qty - creditAmount(this.shipping) - creditAmount(this.fee);
  }
  title(mode: Mode) {
    return {
      local: 'Entrega local',
      demo: 'Simulador de Mercado Libre',
      test: 'Mercado Libre de prueba',
      ml: 'Mercado Libre',
    }[mode];
  }
  async ngOnInit() {
    await this.load();
    try {
      const result = await this.call('channels-ml', { action: 'status' });
      if (['test', 'ml'].includes(result.mode)) this.connected = result.mode;
    } catch {
      /* Local deliveries do not depend on marketplace credentials. */
    }
    if (this.active) this.cd.markForCheck();
  }
  ngOnDestroy() {
    this.active = false;
  }
  private call(path: string, body: object) {
    return this.pos.call(path, body, remoteId(this.shop));
  }
  private async run(task: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = this.message = '';
    try {
      await task();
    } catch (e) {
      this.error =
        e instanceof HttpFailure && e.status === 409
          ? 'Revisa la referencia, el SKU, la etapa y el inventario. Actualiza los datos antes de volver a intentar.'
          : e instanceof HttpFailure && e.status === 403
            ? 'La cuenta no está autorizada para esta sucursal.'
            : e instanceof HttpFailure && e.status === 400
              ? 'Revisa cantidades, importes y fecha.'
              : 'No se pudo comprobar el resultado. Actualiza los pedidos antes de repetir.';
    } finally {
      this.busy = false;
      if (this.active) this.cd.markForCheck();
    }
  }
  private async read(append = false) {
    const data: Report = await this.call(
      'channels-list',
      append ? { before: this.data?.orders.at(-1)?.id } : {},
    );
    if (!Array.isArray(data?.orders) || !Array.isArray(data?.stock)) throw Error();
    if (append && this.data) data.orders = [...this.data.orders, ...data.orders];
    this.data = data;
  }
  load(append = false) {
    return this.run(() => this.read(append));
  }
  show(view: Page, mode = this.mode) {
    this.mode = mode;
    this.view = view;
    this.query = this.message = this.error = '';
    this.pending = undefined;
    this.confirmed = this.release = false;
  }
  openStock(stock?: Mapping, sale = false) {
    this.show(stock ? (sale ? 'new' : 'update') : this.mode === 'local' ? 'new' : 'link');
    this.map = stock;
    this.product = 0;
    this.qty = this.remote && !sale ? 0 : stock && !sale ? stock.qty : 1;
    this.price = (stock?.price ?? 0) / 100;
    this.fee = this.shipping = 0;
    this.item = stock?.item ?? '';
    this.sku = stock?.sku ?? '';
    this.reference = this.destination = this.window = '';
    this.day = this.data?.today ?? '';
  }
  private async detail(id: number) {
    const { order, events } = await this.call('channels-list', { id });
    if (order?.id !== id || order.mode !== this.mode || !Array.isArray(events)) throw Error();
    this.selected = order;
    this.events = events;
    this.show('detail');
  }
  inspect(id: number) {
    return this.run(() => this.detail(id));
  }
  back() {
    this.show(
      this.view === 'return'
        ? 'detail'
        : this.view === 'link' ||
            this.view === 'update' ||
            (this.mode !== 'local' && this.view === 'new')
          ? 'stock'
          : 'orders',
    );
  }
  startReturn(o: Order) {
    this.show('return');
    this.qty = o.qty - o.returned;
    this.restock = 0;
    this.shipping = this.fee = 0;
    this.claim = '';
  }
  private ask(text: string, body: Record<string, unknown>) {
    if (this.ready)
      this.pending = { text, body: { ...body, mode: this.mode, requestId: installationId() } };
  }
  prepare() {
    this.error = '';
    const local = this.mode === 'local';
    const p = this.choice;
    const qty = this.qty,
      fee = creditAmount(this.fee),
      shipping = creditAmount(this.shipping);
    const mapped = this.map;
    if (this.view === 'link' || this.view === 'update') {
      if (
        (!p && !mapped) ||
        !/^MLM\d{4,21}$/.test(this.item.trim()) ||
        !this.sku.trim() ||
        !Number.isInteger(qty) ||
        qty < 0 ||
        qty > 999999
      ) {
        this.error = 'Elige el producto, su publicación MLM, el SKU y una cantidad válida.';
        return;
      }
      this.ask(
        this.remote
          ? 'Consultar la publicación y apartar el inventario conciliado en esta sucursal.'
          : 'Dejar ' + qty + ' piezas reservadas para la simulación.',
        {
          action: mapped ? 'sync' : 'link',
          item: this.item.trim(),
          sku: this.sku.trim(),
          product: mapped?.product ?? this.pos.productId(this.shop, p!.id),
          id: mapped?.id,
          version: mapped?.version,
          qty,
          release: this.release,
        },
      );
      return;
    }
    if (
      !/^[a-zA-Z0-9_.-]{1,64}$/.test(this.reference.trim()) ||
      (this.remote && !/^[1-9]\d{0,18}$/.test(this.reference.trim()))
    ) {
      this.error = 'Usa una referencia única sin espacios o el número de orden de Mercado Libre.';
      return;
    }
    if (
      (!p && !mapped) ||
      (!this.remote &&
        (!Number.isInteger(qty) ||
          qty < 1 ||
          qty > 999999 ||
          fee < 0 ||
          shipping < 0 ||
          (!local && creditAmount(this.price) < 1))) ||
      (local && (!this.day || !this.window.trim() || !this.destination.trim()))
    ) {
      this.error = 'Completa los datos de la entrega. Revisa piezas e importes.';
      return;
    }
    this.ask(
      this.remote
        ? 'Consultar la orden pagada y descontarla de la reserva de la publicación.'
        : 'Reservar ' +
            qty +
            ' piezas de ' +
            (mapped?.name ?? p?.name) +
            '. Margen estimado de ' +
            money(this.amount) +
            '.',
      {
        action: 'create',
        product: mapped?.product ?? this.pos.productId(this.shop, p!.id),
        reference: this.reference.trim(),
        qty,
        price: local ? p!.price : creditAmount(this.price),
        cost: mapped?.cost ?? p!.cost,
        shipping,
        fee,
        listing: mapped?.id,
        version: mapped?.version,
        item: mapped?.item,
        sku: mapped?.sku,
        ...(local
          ? { day: this.day, window: this.window.trim(), destination: this.destination.trim() }
          : {}),
      },
    );
  }
  transition(o: Order, action: 'dispatch' | 'deliver' | 'cancel' | 'return') {
    const payload = {
      id: o.id,
      action,
      version: o.version,
      reference: o.reference,
      sku: o.sku,
      item: o.item,
    };
    if (action === 'return') {
      const feeRefund = creditAmount(this.fee),
        extra = creditAmount(this.shipping);
      if (
        !this.confirmed ||
        !Number.isInteger(this.qty) ||
        !Number.isInteger(this.restock) ||
        this.qty < 1 ||
        this.qty > o.qty - o.returned ||
        (o.state === 'En ruta' && this.qty !== o.qty) ||
        this.restock < 0 ||
        this.restock > this.qty ||
        feeRefund < 0 ||
        feeRefund > o.fee - o.recoveredFee ||
        extra < 0 ||
        (this.remote && !/^[1-9]\d{0,18}$/.test(this.claim.trim()))
      ) {
        this.error = 'Revisa piezas, recuperación de comisión y confirmación de devolución.';
        return;
      }
      this.ask(
        'Registrar ' +
          money(this.qty * o.price) +
          ' devueltos y reponer ' +
          this.restock +
          ' piezas. No se envía dinero.',
        {
          ...payload,
          count: this.qty,
          restock: this.restock,
          feeRefund,
          extra,
          claim: this.claim.trim(),
          received: true,
          settled: true,
        },
      );
      return;
    }
    const text = {
      dispatch: 'Confirmar la salida de ' + o.qty + ' piezas del inventario.',
      deliver:
        'Confirmar la entrega y el pago externo de ' +
        money(o.gross) +
        '. No se registrará efectivo en el cajón.',
      cancel:
        this.mode === 'local'
          ? 'Cancelar el pedido y liberar sus piezas.'
          : 'Cancelar el pedido y mantener las piezas asignadas a la publicación.',
    };
    this.ask(text[action], { ...payload, settled: action === 'deliver' });
  }
  save() {
    const pending = this.pending;
    if (!pending || !this.ready) return;
    return this.run(async () => {
      let result;
      try {
        result = await this.call(this.remote ? 'channels-ml' : 'channels', pending.body);
      } catch (e) {
        if (e instanceof HttpFailure && [400, 401, 403, 404, 409, 422].includes(e.status)) {
          this.pending = undefined;
          throw e;
        }
        const status = await this.call('channels-list', { attempt: pending.body['requestId'] });
        if (!status.found) throw e;
        result = status.result;
      }
      if (!result?.id) throw Error();
      this.pending = undefined;
      if (!this.active) return;
      this.show(result.order ? 'orders' : 'stock');
      await this.read();
      if (result.order) await this.detail(result.id);
      this.message = result.order
        ? 'Pedido actualizado.'
        : 'Inventario conciliado. Se reservaron ' + result.reserved + ' piezas.';
      void this.pos.sync(true);
    });
  }
}
