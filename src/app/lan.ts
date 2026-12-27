import { ChangeDetectorRef, Component, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Channel, invoke } from '@tauri-apps/api/core';
import { money, installationId, type Line } from './model';
import { HttpFailure, type RegisterSync } from './pos-sync';

export type LanContext = {
  tenant: string;
  branch: string;
  user: string;
  branchName: string;
  box: string;
  open: boolean;
};
type Item = {
  id: number;
  stock: number;
  name: string;
  price: number;
  code: string;
  category: string;
  tiers: { min: number; price: number }[];
};
type Shift = {
  session: string;
  secret: string;
  box: string;
  phase: 'preparing' | 'active' | 'sealed';
  deadline: number;
  offset: number;
};
type Receipt = {
  requestId: string;
  ref: string;
  source: 'pc' | 'mobile';
  seq: number;
  at: number;
  lines: Line[];
  received: number;
  total: number;
};
type View = {
  shift: Shift;
  products?: Item[];
  version: number;
  pending: number;
  total: number;
  recent: Receipt[];
  sale?: Receipt;
};
type LinkEvent = { type: 'sale' | 'connected' | 'closed' | 'expired' };
export function lanPrice(p: Item, qty: number) {
  return p.tiers.reduce((price, t) => (t.min <= qty ? Math.min(price, t.price) : price), p.price);
}

@Component({
  selector: 'point-lan',
  imports: [FormsModule],
  templateUrl: './lan.html',
  styleUrl: './lan.css',
})
export class Lan {
  pos = input.required<RegisterSync>();
  context = input.required<LanContext>();
  back = output<void>();
  private cd = inject(ChangeDetectorRef);
  money = money;
  view?: View;
  plan = '';
  busy = false;
  syncing = false;
  checking = true;
  error = '';
  syncError = '';
  link = '';
  qr = '';
  connected = false;
  addresses: string[] = [];
  address = '';
  search = '';
  items: Item[] = [];
  cart = new Map<Item, number>();
  received = '';
  paid?: Receipt;
  selected?: Receipt;
  private id = '';
  private timer = 0;
  private ended = false;
  private flight?: Promise<void>;
  private attempt?: { requestId: string; received: number; lines: Line[] };
  get shift() {
    return this.view?.shift;
  }
  get active() {
    return this.shift?.phase === 'active';
  }
  get expired() {
    return this.active && Date.now() + this.shift!.offset >= this.shift!.deadline;
  }
  get matches() {
    const q = this.search.trim().toLocaleLowerCase();
    return this.items
      .filter((p) => !q || [p.name, p.category, p.code].some((v) => v.toLocaleLowerCase().includes(q)))
      .slice(0, 60);
  }
  get lines() {
    return Array.from(this.cart, ([item, qty]) => ({ item, qty, price: lanPrice(item, qty) }));
  }
  get total() {
    return this.lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  }
  get cash() {
    return /^\d+([.,]\d{1,2})?$/.test(this.received.trim())
      ? Math.round(Number(this.received.replace(',', '.')) * 100)
      : 0;
  }
  get payable() {
    return (
      this.active &&
      !this.busy &&
      !this.expired &&
      !!this.total &&
      this.cash >= this.total &&
      this.lines.every((l) => l.qty <= l.item.stock)
    );
  }
  time(at: number) {
    return new Date(at).toLocaleTimeString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }
  private native<T>(op: string, data: object = {}) {
    return invoke<T>('lan_command', {
      context: this.context(),
      op,
      data: { session: this.shift?.session, ...data },
    });
  }
  private api(path: string, body?: object) {
    return this.pos().call(path, body, this.context().branch);
  }
  private apply(v: View) {
    if (this.ended || !v || (this.view && v.version < this.view.version)) return;
    if (v.products) {
      const previous = new Map(this.items.map((p) => [p.id, p]));
      this.items = v.products.map((p) => Object.assign(previous.get(p.id) ?? {}, p));
    }
    this.view = v;
    this.cd.markForCheck();
  }
  async refresh() {
    const view = await this.native<View | null>('inspect', { version: this.view?.version ?? -1 });
    if (view) this.apply(view);
  }
  private async run(task: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      await task();
    } catch (e) {
      this.error =
        typeof e === 'string'
          ? e
          : e instanceof HttpFailure
            ? e.message
            : 'No se pudo conectar. Reintenta desde esta misma computadora.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  ngOnInit() {
    void this.run(async () => {
      await this.refresh();
      this.checking = false;
      if (!this.view) this.plan = (await this.api('subscription')).plan;
      this.timer = window.setInterval(() => {
        this.cd.markForCheck();
        if (this.active && navigator.onLine && this.view?.pending) void this.flush();
      }, 12000);
      if (this.active) void this.flush();
    });
  }
  ngOnDestroy() {
    this.ended = true;
    clearInterval(this.timer);
    this.disconnect();
  }
  open() {
    void this.run(async () => {
      const pos = this.pos();
      if (!pos.isCurrent || pos.pendingReview || pos.queue.length || pos.conflict)
        throw 'Primero sincroniza los pendientes de la caja.';
      let s = this.shift;
      if (!s) {
        if (!this.context().open) throw 'Abre esta caja antes de iniciar el turno.';
        s = await this.native<Shift>('prepare');
      }
      try {
        const offer = await this.api('lan/open', { session: s.session, secret: s.secret, box: s.box });
        await this.native('install', offer);
        this.view = undefined;
      } catch (e) {
        if (e instanceof HttpFailure && [400, 403, 409, 413, 429].includes(e.status)) {
          // A known rejection of a new request has no sale. Never drop an
          // ambiguous preparation on timeout or an interrupted installation.
          if (!this.view && e.status !== 429) await this.native('cancel', { session: s.session });
          if (e.status === 409)
            throw 'Revisa que la caja esté abierta y que otra computadora no haya reservado esta sucursal.';
          if (e.status === 403)
            throw 'Necesitas una suscripción Plus vigente y una cuenta de propietario.';
        }
        throw e;
      } finally {
        await this.refresh();
      }
      void pos.sync(true);
    });
  }
  change(p: Item, delta: number) {
    if (this.busy) return;
    const n = (this.cart.get(p) ?? 0) + delta;
    if (delta > 0 && n > p.stock) return;
    this.error = '';
    this.paid = undefined;
    this.attempt = undefined;
    if (n > 0) this.cart.set(p, n);
    else this.cart.delete(p);
    this.received = '';
  }
  scan() {
    const code = this.search.trim();
    if (!code) return;
    const p =
      this.items.find((p) => p.code === code) ??
      (this.matches.length === 1 ? this.matches[0] : undefined);
    if (!p || p.stock <= (this.cart.get(p) ?? 0)) {
      this.error = p ? 'No hay más unidades disponibles.' : 'Busca el producto o revisa el código.';
      return;
    }
    this.change(p, 1);
    this.search = '';
  }
  charge() {
    if (!this.payable) return;
    void this.run(async () => {
      const lines = this.lines.map(({ item, qty, price }) => ({
        id: item.id,
        name: item.name,
        qty,
        price,
      }));
      if (!this.attempt || this.attempt.received !== this.cash)
        this.attempt = { requestId: installationId(), received: this.cash, lines };
      try {
        const v = await this.native<View>('sale', { type: 'sale', ...this.attempt });
        this.apply(v);
        this.paid = v.sale;
        this.cart.clear();
        this.received = this.search = '';
        this.attempt = undefined;
        void this.flush();
      } catch (e) {
        await this.refresh();
        throw e;
      }
    });
  }
  disconnect() {
    const id = this.id;
    this.qr = this.id = this.link = '';
    this.connected = false;
    if (id) void invoke('stop_reader', { id }).catch(() => {});
  }
  pair() {
    void this.run(async () => {
      this.disconnect();
      const id = (this.id = installationId());
      this.addresses = await invoke<string[]>('reader_addresses');
      if (!this.addresses.length) throw 'Conecta ambos equipos a una red Wi-Fi privada.';
      if (!this.addresses.includes(this.address)) this.address = this.addresses[0];
      const events = new Channel<LinkEvent>((e) => {
        if (this.ended || id !== this.id) return;
        if (e.type === 'connected') {
          this.qr = '';
          this.connected = true;
        } else if (e.type === 'sale') {
          void this.refresh()
            .then(() => this.flush())
            .catch(() => {
              this.error = 'Revisa las ventas recientes antes de cobrar.';
              this.cd.markForCheck();
            });
        } else {
          this.disconnect();
          this.link =
            e.type === 'expired'
              ? 'El código venció. Genera uno nuevo.'
              : 'Celular desconectado. Para verificar un cobro, vincula el mismo turno.';
        }
        this.cd.markForCheck();
      });
      const payload = await invoke<string>('start_lan', {
        id,
        context: this.context(),
        address: this.address,
        events,
      });
      const QR = (await import('qrcode')).default;
      const qr = await QR.toDataURL(payload, { width: 480, margin: 4 });
      if (!this.ended && id === this.id && !this.connected) this.qr = qr;
      if (this.ended) void invoke('stop_reader', { id });
    });
  }
  flush() {
    if (!this.flight)
      this.flight = this.drain().finally(() => {
        this.flight = undefined;
        this.syncing = false;
        this.cd.markForCheck();
      });
    return this.flight;
  }
  private async drain() {
    const s = this.shift;
    if (!s || this.ended) return;
    this.syncing = true;
    this.syncError = '';
    try {
      while (!this.ended) {
        const next = await this.native<Receipt | null>('next');
        if (!next) break;
        const ack = await this.api('lan/sale', { ...next, session: s.session, secret: s.secret });
        await this.native('ack', ack);
      }
    } catch (e) {
      this.syncError =
        e instanceof HttpFailure && e.status === 409
          ? 'El servidor rechazó un ticket. Se conserva en esta computadora para revisión.'
          : 'Sin comunicación con el servidor. Las ventas siguen guardadas aquí.';
    } finally {
      if (!this.ended)
        await this.refresh().catch(() => {
          this.syncError = 'Revisa el almacenamiento local.';
        });
    }
  }
  finish() {
    void this.run(async () => {
      if (this.cart.size) throw 'Termina el ticket antes de cerrar.';
      if (this.active) {
        this.disconnect();
        await this.native('seal');
        await this.refresh();
      }
      await this.flush();
      await this.refresh();
      const s = this.shift!;
      if (this.view!.pending || this.syncError || s.phase !== 'sealed') return;
      const closed = await this.api('lan/close', {
        session: s.session,
        secret: s.secret,
        count: this.view!.version,
      });
      await this.native('finish', closed);
      this.view = undefined;
      this.items = [];
      await this.pos().sync(true);
      this.back.emit();
    });
  }
}
