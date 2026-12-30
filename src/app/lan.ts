import { ChangeDetectorRef, Component, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Channel, invoke } from '@tauri-apps/api/core';
import { money, installationId, isReceiptCode, type Line } from './model';
import { HttpFailure, type RegisterSync } from './pos-sync';

export type LanContext = {
  tenant: string;
  branch: string;
  user: string;
  branchName: string;
  box: string;
  shiftId?: string;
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
  shiftId?: string;
  phase: 'preparing' | 'active' | 'sealed';
  opened: number;
  deadline: number;
  offset: number;
};
type Basket = { lines: Pick<Line, 'id' | 'qty' | 'price'>[] };
type Attempt = Basket & { requestId: string; received: number };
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
  private attempt?: Attempt;
  private saved: string | null = null;
  ticketIssue = '';
  recovered = false;
  get uncertain() {
    return !!this.attempt;
  }
  get locked() {
    return this.busy || this.uncertain || !!this.ticketIssue;
  }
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
      !this.locked &&
      !this.expired &&
      !!this.total &&
      Number.isSafeInteger(this.cash) &&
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
    const request = invoke<T>('lan_command', {
      context: this.context(),
      op,
      data: { session: this.shift?.session, ...data },
    });
    if (op !== 'sale' && op !== 'inspect') return request;
    // A timed-out IPC call can still commit. The same requestId must survive it.
    let timeout: number;
    const deadline = new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => reject('Caja local no respondió. Revisa el turno.'), 12000);
    });
    return Promise.race([request, deadline]).finally(() => clearTimeout(timeout));
  }
  private api(path: string, body?: object) {
    return this.pos().call(path, body, this.context().branch);
  }
  private apply(v: View) {
    if (this.ended) return;
    if (!v?.shift || !Array.isArray(v.recent) || !Number.isSafeInteger(v.version))
      throw 'La computadora no pudo confirmar los datos del turno.';
    if (this.shift && v.shift.session !== this.shift.session)
      throw 'El turno cambió en otra ventana. Vuelve a abrir Caja local.';
    if (this.view && v.version < this.view.version) return;
    if (v.products) {
      const previous = new Map(this.items.map((p) => [p.id, p]));
      this.items = v.products.map((p) => Object.assign(previous.get(p.id) ?? {}, p));
    }
    this.view = v;
    this.cd.markForCheck();
  }
  async refresh() {
    const view = await this.native<View | null>('inspect', { version: this.view?.version ?? -1 });
    if (!view || this.ended) return;
    const entering = !this.active && view.shift.phase === 'active';
    this.apply(view);
    if (entering) this.restoreTicket();
  }
  private get ticketKey() {
    const { tenant, branch, user } = this.context();
    const { box, opened } = this.shift!;
    return 'point.lan.ticket.v1/' + JSON.stringify([tenant, branch, user, box, opened]);
  }
  private saveTicket(ticket?: Basket | Attempt) {
    const key = this.ticketKey;
    try {
      if (this.ended || localStorage.getItem(key) !== this.saved) {
        this.ticketIssue = 'El ticket cambió en otra ventana. Vuelve a comprobarlo.';
        return false;
      }
      const value = ticket ? JSON.stringify(ticket) : null;
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      this.saved = value;
      return true;
    } catch {
      this.ticketIssue = 'No se pudo actualizar el respaldo del ticket. Revisa el espacio disponible.';
      return false;
    }
  }
  private restoreTicket() {
    try {
      const raw = localStorage.getItem(this.ticketKey);
      const ticket: Basket | Attempt = raw === null ? { lines: [] } : JSON.parse(raw);
      if (
        !Array.isArray(ticket.lines) ||
        (raw !== null && !ticket.lines.length) ||
        ticket.lines.length > 200
      )
        throw Error();
      const cart = new Map<Item, number>();
      let total = 0;
      for (const { id, qty, price } of ticket.lines) {
        const item = this.items.find((p) => p.id === id);
        if (
          !item ||
          cart.has(item) ||
          !Number.isSafeInteger(qty) ||
          qty < 1 ||
          qty > 999999 ||
          price !== lanPrice(item, qty)
        )
          throw Error();
        cart.set(item, qty);
        total += price * qty;
      }
      let attempt: Attempt | undefined;
      if ('requestId' in ticket) {
        const { requestId, received } = ticket;
        if (
          typeof requestId !== 'string' ||
          !/^[a-f0-9]{32}$/.test(requestId) ||
          !Number.isSafeInteger(received) ||
          received < total
        )
          throw Error();
        const lines = ticket.lines.map(({ id, qty, price }) => ({ id, qty, price }));
        attempt = { requestId, received, lines };
      } else if ('received' in ticket) throw Error();
      this.saved = raw;
      this.ticketIssue = '';
      this.cart = cart;
      this.recovered = !!cart.size;
      this.attempt = attempt;
      this.received = attempt ? (attempt.received / 100).toFixed(2) : '';
      this.acceptReceipt();
    } catch {
      this.ticketIssue =
        'No se pudo leer el respaldo. Conserva los datos y revisa las ventas con soporte antes de cobrar.';
    }
  }
  checkTicket() {
    void this.run(async () => {
      await this.refresh();
      if (!this.ended) this.restoreTicket();
    });
  }
  private acceptReceipt(receipt?: Receipt) {
    const attempt = this.attempt;
    if (!attempt || this.ended) return false;
    const sale = receipt ?? this.view?.recent.find((r) => r.requestId === attempt.requestId);
    if (
      !sale ||
      sale.source !== 'pc' ||
      !isReceiptCode(sale.ref) ||
      !Number.isSafeInteger(sale.seq) ||
      sale.seq < 1 ||
      sale.requestId !== attempt.requestId ||
      sale.received !== attempt.received ||
      sale.total !== this.total ||
      sale.lines?.length !== attempt.lines.length ||
      !attempt.lines.every(
        ({ id, price, qty }, i) =>
          sale.lines[i]?.id === id && sale.lines[i].price === price && sale.lines[i].qty === qty,
      )
    )
      return false;
    this.paid = sale;
    this.recovered = false;
    this.cart.clear();
    this.received = this.search = '';
    this.attempt = undefined;
    this.saveTicket();
    return true;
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
    this.inspectShift();
  }
  inspectShift() {
    void this.run(async () => {
      this.checking = true;
      await this.refresh();
      if (this.ended) return;
      if (!this.view) this.plan = (await this.api('subscription')).plan;
      if (this.ended) return;
      this.checking = false;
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
        if (!this.context().shiftId) throw 'Sincroniza la apertura de caja antes de iniciar el turno.';
        s = await this.native<Shift>('prepare');
      }
      try {
        // Keep the original opening across restarts. The register with the
        // same name in the current context may belong to a later shift.
        const offer = await this.api('lan/open', {
          session: s.session,
          secret: s.secret,
          box: s.box,
          shiftId: s.shiftId,
        });
        await this.native('install', offer);
        this.view = undefined;
      } catch (e) {
        if (e instanceof HttpFailure && [400, 403, 409, 413, 429].includes(e.status)) {
          // A known rejection of a new request has no sale. Never drop an
          // ambiguous preparation on timeout or an interrupted installation.
          if (!this.view && e.status !== 429) await this.native('cancel', { session: s.session });
          else if (this.shift?.phase === 'preparing' && e.status === 409) {
            // A recovered preparation can predate the current shift. Only
            // discard it after a fresh read rules out an active reservation.
            const current = (await this.api('snapshot'))?.branch;
            if (current?.remoteId === this.context().branch && !current.lanActive) {
              await this.native('cancel', { session: s.session });
              this.view = undefined;
              throw 'Cambió la apertura de caja. Vuelve a la caja y sincroniza el turno.';
            }
          }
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
    if (this.locked || !this.active || (delta > 0 && this.expired)) return;
    const n = (this.cart.get(p) ?? 0) + delta;
    if (delta > 0 && n > p.stock) return;
    if (!this.cart.has(p) && this.cart.size >= 200) {
      this.error = 'El ticket admite hasta 200 productos distintos.';
      return;
    }
    const next = new Map(this.cart);
    if (n > 0) next.set(p, n);
    else next.delete(p);
    const lines = Array.from(next, ([item, qty]) => ({ id: item.id, qty, price: lanPrice(item, qty) }));
    if (!this.saveTicket(lines.length ? { lines } : undefined)) return;
    this.cart = next;
    this.error = '';
    this.paid = undefined;
    this.recovered = false;
    this.received = '';
  }
  scan() {
    if (this.locked) return;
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
    if (!this.active || this.busy || this.ticketIssue || (!this.uncertain && !this.payable)) return;
    void this.run(async () => {
      if (this.attempt) {
        await this.refresh();
        if (this.ended || this.acceptReceipt()) return;
      }
      const attempt = this.attempt ?? {
        requestId: installationId(),
        received: this.cash,
        lines: this.lines.map(({ item, qty, price }) => ({ id: item.id, qty, price })),
      };
      if (!this.saveTicket(attempt)) return;
      this.attempt = attempt;
      try {
        const v = await this.native<View>('sale', { type: 'sale', ...attempt });
        this.apply(v);
        if (!this.acceptReceipt(v.sale)) throw Error();
      } catch (e) {
        await this.refresh();
        if (this.ended || this.acceptReceipt()) return;
        // Only explicit pre-commit rejections from Tauri allow editing again.
        // A transport or disk error can never unlock a second requestId.
        if (
          typeof e === 'string' &&
          (e.startsWith('Existencias insuficientes de ') ||
            e === 'Revisa el precio y el importe.' ||
            e === 'Terminó el día o el periodo Plus. Sincroniza y cierra el turno.')
        ) {
          if (this.saveTicket({ lines: attempt.lines })) {
            this.attempt = undefined;
            this.received = '';
          }
          throw e;
        }
        if (typeof e === 'string') throw e;
      } finally {
        if (!this.ended && this.paid) void this.flush();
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
      if (this.cart.size || this.uncertain || this.ticketIssue)
        throw 'Termina el ticket antes de cerrar.';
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
