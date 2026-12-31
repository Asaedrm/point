import { Component, ChangeDetectorRef, HostListener, Input, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { money } from '../../src/app/model';
import { displayQty } from '../../src/app/units';
import { offerPrice, orderCode, orderTotal, type Listing, type RemoteOrder } from './market';
import { type WalletTicket, net } from './types';

type Row = { id: number; name: string; qty: number; price: number; unit?: 'kg' | 'L' };
type Pick = { source: number; id: number; price: number; qty: number; approved: boolean };
type Choice = { old: Row; selected: number; qty: number; approved: boolean };
type Basket = {
  key: string;
  shop: string;
  items: Row[];
  pickup: string;
  products: Listing[];
  windows: number[];
  expires: number;
  mine: boolean;
  shared: boolean;
};
type Entry = {
  key: string;
  shop: string;
  status?: string;
  id?: string;
  total: number;
  window?: number;
  shared: boolean;
  repeated: boolean;
};
type Received = {
  key: string;
  shop: string;
  order: RemoteOrder & { pickup: string; window: number; repeated: boolean };
};

@Component({
  selector: 'wallet-reorder',
  imports: [FormsModule],
  templateUrl: './reorder.html',
  styleUrl: './loyalty.css',
})
export class WalletReorder {
  @Input({ required: true }) request!: (data: object) => Promise<any>;
  @Input({ required: true }) tickets: WalletTicket[] = [];
  @Input() start?: string;
  money = money;
  net = net;
  orderCode = orderCode;
  orderTotal = orderTotal;
  displayQty = displayQty;
  private cd = inject(ChangeDetectorRef);
  private generation = 0;
  entries: Entry[] = [];
  basket?: Basket;
  received?: Received;
  pending?: string;
  choices: Choice[] = [];
  slots = 0;
  priceConsent = false;
  sharing = false;
  link = '';
  loading = false;
  loaded = false;
  error = '';
  message = '';
  limit = 8;
  when = (at: number) =>
    new Date(at).toLocaleString('es-MX', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  window = (at: number) =>
    this.when(at) +
    ' – ' +
    new Date(at + 1800000).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
  get candidates() {
    return this.tickets.filter((t) => !t.sample && !t.returned);
  }
  ngOnChanges(changes: Record<string, unknown>) {
    if (changes['start'] || changes['request']) this.initial();
  }
  initial() {
    this.clear();
    if (this.start?.startsWith('PT1')) void this.repeat(this.start);
    else if (this.start) void this.open(this.start);
    else void this.list();
  }
  @HostListener('window:pagehide') clear() {
    ++this.generation;
    this.loading = this.loaded = this.priceConsent = this.sharing = false;
    this.basket = this.received = this.pending = undefined;
    this.choices = [];
    this.entries = [];
    this.slots = 0;
    this.error = this.message = this.link = '';
  }
  @HostListener('window:pageshow', ['$event']) restore(e: PageTransitionEvent) {
    if (e.persisted) this.initial();
  }
  ngOnDestroy() {
    this.clear();
  }
  private async run(task: (v: number) => Promise<void>) {
    if (this.loading) return;
    this.error = this.message = '';
    this.loading = true;
    const v = ++this.generation;
    try {
      await task(v);
    } catch (s) {
      if (v !== this.generation || s === 401) return;
      this.error =
        s === 404
          ? 'Este carrito venció, ya se usó o la tienda aún no acepta pedidos.'
          : s === 409
            ? 'Cambió el precio, el horario o la disponibilidad. Actualiza el carrito y revisa los cambios.'
            : s === 429
              ? 'La tienda tiene muchos pedidos en este momento. Intenta más tarde.'
              : this.pending
                ? 'Estamos comprobando si se recibió tu pedido. Revisa el mismo folio antes de volver a enviar.'
                : 'No pudimos consultar la tienda. Vuelve a intentar con internet.';
    } finally {
      if (v === this.generation) {
        this.loading = false;
        this.cd.markForCheck();
      }
    }
  }
  list() {
    this.clear();
    return this.run(async (v) => {
      const r = await this.request({ action: 'orders' });
      if (v !== this.generation) return;
      this.entries = r.entries;
      this.loaded = true;
    });
  }
  private read(value: Basket | Received) {
    // Sharing rewrites the source items, even when the key stays the same.
    const refresh =
      'items' in value && this.basket?.key === value.key && this.basket.shared === value.shared;
    const draft = refresh ? this.choices : [];
    const slot = refresh ? this.slots : 0;
    this.basket = this.received = this.pending = undefined;
    this.choices = [];
    this.slots = 0;
    this.priceConsent = this.sharing = false;
    this.link = '';
    if ('order' in value) {
      this.received = value;
    } else {
      this.basket = value;
      if (value.windows.includes(slot)) this.slots = slot;
      this.choices = value.items.map((old) => {
        const previous = draft.find((c) => c.old.id === old.id);
        const id = previous && previous.selected !== -1 ? previous.selected : old.unit ? -1 : old.id;
        const selected = id === 0 || value.products.some((p) => p.id === id && p.stock > 0) ? id : -1;
        return { old, selected, qty: previous ? previous.qty : old.unit ? 1 : old.qty, approved: false };
      });
    }
    window.scrollTo(0, 0);
  }
  repeat(ticket?: string, previous?: string) {
    return this.run(async (v) => {
      const r = await this.request({ action: 'repeat', ticket, previous });
      if (v === this.generation) this.read(r);
    });
  }
  open(key: string) {
    return this.run(async (v) => {
      const r = await this.request({ action: 'review', key });
      if (v === this.generation) this.read(r);
    });
  }
  product(c: Choice) {
    return this.basket?.products.find((p) => p.id === c.selected);
  }
  price(c: Choice) {
    const p = this.product(c);
    return p ? offerPrice(p, c.qty) : 0;
  }
  change(c: Choice) {
    c.approved = false;
    this.priceConsent = this.sharing = false;
  }
  step(c: Choice, delta: number, stock: number) {
    c.qty = Math.min(stock, Math.max(1, Math.trunc(c.qty || 0) + delta));
    this.change(c);
  }
  changed(c: Choice) {
    return !!c.old.unit || c.selected !== c.old.id || c.qty !== c.old.qty;
  }
  get lines(): Pick[] {
    return this.choices.map((c) => ({
      source: c.old.id,
      id: c.selected || c.old.id,
      qty: c.selected ? c.qty : 0,
      price: this.price(c),
      approved: c.approved,
    }));
  }
  get total() {
    return orderTotal(this.lines);
  }
  duplicate(c: Choice) {
    return c.selected > 0 && this.choices.some((other) => other !== c && other.selected === c.selected);
  }
  validQty(c: Choice) {
    return Number.isInteger(c.qty) && c.qty > 0 && c.qty <= (this.product(c)?.stock ?? 0);
  }
  get validItems() {
    return (
      this.choices.every((c) => c.selected === 0 || (this.validQty(c) && !this.duplicate(c))) &&
      Number.isSafeInteger(this.total) &&
      this.total > 0
    );
  }
  get ready() {
    return this.validItems && this.choices.every((c) => !this.changed(c) || c.approved);
  }
  share() {
    const b = this.basket;
    if (!b || !this.ready || this.pending) return;
    return this.run(async (v) => {
      const r = await this.request({ action: 'share', key: b.key, lines: this.lines });
      const fresh = await this.request({ action: 'review', key: r.key });
      if (v !== this.generation) return;
      this.read(fresh);
      if (this.basket) this.shareLink(r.key);
    });
  }
  shareLink(key: string) {
    this.link = location.origin + '/#carrito-' + key;
  }
  async send(native: boolean) {
    try {
      if (native && navigator.share)
        await navigator.share({ title: 'Carrito de Cobrario', url: this.link });
      else {
        await navigator.clipboard.writeText(this.link);
        this.message = 'Enlace copiado.';
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') this.message = 'Selecciona el enlace para copiarlo.';
    }
    this.cd.markForCheck();
  }
  readonly native = typeof navigator.share === 'function';
  submit() {
    const b = this.basket;
    if (!b || !this.ready || !this.priceConsent || !this.slots || this.pending) return;
    return this.run(async (v) => {
      this.pending = b.key;
      const body = {
        action: 'checkout',
        key: b.key,
        lines: this.lines,
        window: this.slots,
        pickup: b.pickup,
      };
      try {
        const r = await this.request(body);
        if (v === this.generation) this.read(r);
      } catch (s) {
        if (v !== this.generation) return;
        if ([400, 403, 404, 409, 429].includes(Number(s))) {
          this.pending = undefined;
          this.priceConsent = false;
          throw s;
        }
        const r = await this.request({ action: 'review', key: b.key });
        if (v === this.generation) {
          this.read(r);
          if (!this.received)
            this.message = 'Aún no se registró el pedido. Puedes repetir el envío desde este carrito.';
        }
      }
    });
  }
}
