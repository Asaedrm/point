import { watchChanges } from '../../src/live';
import { storefrontSlug } from '../../scripts/store-domain';
import { buyerApi, connectedWallet, release } from '../../src/connection';
import { setPageTitle } from '../../src/build-profile';
import { walletOrigin } from '../../src/wallet-origins';
import { ThemeButton } from '../../src/theme-button';
import { Component, inject, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { WalletIcon } from './icon';
import {
  type Storefront,
  type RemoteOrder,
  type Listing,
  publicStore,
  brandText,
  offerPrice,
  orderTotal,
  orderCode,
  stages,
} from './market';
import { money, normalized, installationId } from '../../src/app/model';

@Component({
  selector: 'point-wallet',
  templateUrl: './storefront.html',
  styleUrl: './storefront.css',
  imports: [ThemeButton, FormsModule, WalletIcon],
  host: {
    '[style.--brand]': 'store?.profile?.color',
    '[style.--on-brand]': 'brandText(store?.profile?.color)',
  },
})
export class StorefrontPage {
  readonly release = release;
  readonly brandText = brandText;
  readonly home = release ? walletOrigin + '/' : '/';
  @ViewChild('basket') basket!: ElementRef<HTMLDialogElement>;
  @ViewChild('detail') detail!: ElementRef<HTMLDialogElement>;
  selected?: Listing;
  readonly slug = storefrontSlug(location.origin);
  code = this.slug ? '' : location.hash.slice('#tienda/'.length);
  get key() {
    return 'point.order.' + this.code;
  }
  store?: Storefront;
  channel: RemoteOrder['channel'] = 'Tienda en línea';
  ticket?: RemoteOrder;
  previous: string | null = null;
  recent: string[] = [];
  private historyLoaded = false;
  private readonly counted = new Set<number>();
  private redirect = false;
  private readOrders() {
    if (this.historyLoaded) return;
    this.historyLoaded = true;
    try {
      const last = localStorage.getItem(this.key);
      const recent = (localStorage.getItem(this.key + '.recent') ?? '').split(',');
      this.recent = [...new Set([last ?? '', ...recent])]
        .filter((id) => /^[a-f0-9]{32}$/.test(id))
        .slice(0, 10);
      this.previous = this.recent[0] ?? null;
    } catch {
      /* Storage is optional. */
    }
  }
  async showOrder(id: string) {
    if (this.busy || !this.recent.includes(id)) return;
    this.previous = id;
    this.ticket = undefined;
    this.subscribe();
    await this.track();
  }
  private record(productId = 0) {
    if (!connectedWallet || !this.store?.open || this.counted.has(productId)) return;
    this.counted.add(productId);
    // A failed metric must never block checkout or trigger a retry storm.
    void this.api('store-event', productId ? { productId } : {}).catch(() => {});
  }
  viewProduct(item: Listing) {
    if (!this.store?.open || this.changed) return;
    this.selected = item;
    this.detail.nativeElement.showModal();
    this.record(item.id);
  }
  private pause(data?: Storefront) {
    this.changed = this.selected = undefined;
    this.filtered = undefined;
    this.store = data;
    this.qty = {};
    this.query = this.category = '';
    this.detail?.nativeElement.close();
    this.basket?.nativeElement.close();
    setPageTitle('Tienda · Cobrario');
  }
  requestId = installationId();
  qty: Record<number, number> = {};
  error = '';
  query = '';
  category = '';
  limit = 32;
  changed?: Storefront;
  busy = false;
  money = money;
  orderCode = orderCode;
  price = offerPrice;
  orderTotal = orderTotal;
  cd = inject(ChangeDetectorRef);
  stages = stages.slice(0, 4);
  interval = 0;
  private filtered?: { store?: Storefront; query: string; category: string; rows: Listing[] };
  get items() {
    const cache = this.filtered;
    if (
      cache &&
      cache.store === this.store &&
      cache.query === this.query &&
      cache.category === this.category
    )
      return cache.rows;
    const q = normalized(this.query);
    const rows =
      this.store?.products.filter(
        (p) =>
          (!this.category || p.category === this.category) &&
          normalized(p.name + ' ' + p.category).includes(q),
      ) ?? [];
    this.filtered = { store: this.store, query: this.query, category: this.category, rows };
    return rows;
  }
  get categories() {
    return [...new Set(this.store?.products.map((p) => p.category))];
  }
  get lines() {
    return (this.store?.products ?? [])
      .filter((p) => this.qty[p.id] > 0)
      .map((p) => ({
        id: p.id,
        qty: this.qty[p.id],
        price: offerPrice(p, this.qty[p.id]),
        name: p.name,
      }));
  }
  get count() {
    return this.lines.reduce((n, l) => n + l.qty, 0);
  }
  get total() {
    return orderTotal(this.lines);
  }
  get saved() {
    return (this.store?.products ?? []).reduce(
      (n, p) => n + (p.price - offerPrice(p, this.qty[p.id] ?? 0)) * (this.qty[p.id] ?? 0),
      0,
    );
  }
  get message() {
    return (
      'Hola, quiero recoger este pedido en ' +
      this.store?.name +
      '.\n' +
      this.lines.map((l) => l.qty + ' × ' + l.name).join('\n') +
      '\nTotal estimado ' +
      money(this.total) +
      '.'
    );
  }
  promo(p: Listing) {
    return p.offers?.filter((o) => o.min <= p.stock).sort((a, b) => b.percent - a.percent)[0];
  }
  adjust(p: Listing, delta: number) {
    if (this.busy || this.changed || !this.store?.open) return;
    this.qty[p.id] = Math.max(0, Math.min(p.stock, (this.qty[p.id] ?? 0) + delta));
    this.requestId = installationId();
    if (!this.count) this.basket.nativeElement.close();
  }
  acceptChanges() {
    if (!this.changed) return;
    const updated: Record<number, number> = {};
    for (const p of this.changed.products) {
      if (this.qty[p.id]) updated[p.id] = Math.min(this.qty[p.id], p.stock);
    }
    this.store = this.changed;
    this.qty = updated;
    this.changed = undefined;
    this.requestId = installationId();
    this.category = this.query = '';
    this.basket.nativeElement.close();
    this.error = 'Actualizamos las cantidades y precios. Revisa tu pedido antes de enviarlo.';
  }
  async api(path: string, body: object = {}) {
    const response = await fetch(buyerApi + path, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, code: this.code }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  private async fetchStore() {
    const cached = this.changed ?? this.store;
    const version = cached?.open && cached.profile ? cached.profileVersion : undefined;
    const data: Storefront | null = await this.api('store', { profileVersion: version });
    if (!data) return undefined;
    if (
      data.status === 'active' &&
      data.open &&
      !data.profile &&
      version !== undefined &&
      data.profileVersion === version
    ) {
      data.profile = cached?.profile;
      return data;
    }
    return publicStore(data);
  }
  private stop?: () => void;
  private deferred = 0;
  private subscribe() {
    this.stop?.();
    if (!connectedWallet) return;
    this.stop = watchChanges(
      { kind: 'store', code: this.code, id: this.previous ?? undefined },
      () => this.updateStore(),
      () => void this.load(),
    );
  }
  private updateStore() {
    clearTimeout(this.deferred);
    if (this.busy) {
      this.deferred = window.setTimeout(() => this.updateStore(), 2500);
      return;
    }
    void this.load(!!this.ticket);
  }
  ngOnInit() {
    void this.load(true);
    this.interval = window.setInterval(
      () => {
        if (connectedWallet && !document.hidden) {
          void this.load(!!this.ticket);
          return;
        }
        if (!document.hidden && this.ticket && !['Entregado', 'Cancelado'].includes(this.ticket.status))
          void this.track(true);
      },
      connectedWallet ? 30000 : 8000,
    );
  }
  ngOnDestroy() {
    clearInterval(this.interval);
    clearTimeout(this.deferred);
    this.stop?.();
  }
  async load(restore = false) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      if (this.slug && !this.code) {
        const result = await this.api('store-domain');
        this.code = result?.code ?? '';
        this.redirect = result?.redirect === true;
      }
      if (!/^[a-f0-9]{32}$/.test(this.code)) {
        this.error = 'No encontramos esta tienda. Solicita un enlace actualizado.';
        return;
      }
      this.readOrders();
      if (this.redirect && !this.previous) {
        location.replace(walletOrigin + '/#tienda/' + this.code);
        return;
      }
      if (!this.stop) this.subscribe();
      // The order token stays on its original origin. Tracking is available
      // even when the catalogue no longer exists or the shop was suspended.
      if (restore && this.previous) {
        const order = await this.api('track', { id: this.previous }).catch(() => undefined);
        if (order) this.ticket = order;
        else this.error = 'No pudimos actualizar el estado. Conserva tu folio y reintenta.';
      }
      const data = await this.fetchStore();
      if (!data) {
        this.pause();
        this.error = 'No encontramos esta tienda. Solicita un enlace actualizado.';
        return;
      }
      if (!data.open) {
        this.pause(data);
        if (this.slug && data.status === 'expired' && !this.previous)
          location.replace(walletOrigin + '/#tienda/' + this.code);
        return;
      }
      const latest = new Map<number, Listing>(data.products.map((p: Listing) => [p.id, p]));
      if (this.selected) {
        this.selected = latest.get(this.selected.id);
        if (!this.selected) this.detail.nativeElement.close();
      }
      if (
        this.lines.some((line) => {
          const product = latest.get(line.id);
          return !product || product.stock < line.qty || offerPrice(product, line.qty) !== line.price;
        })
      ) {
        this.changed = data;
        this.detail.nativeElement.close();
        return;
      }
      this.changed = undefined;
      this.store = data;
      setPageTitle(data.name + ' · Cobrario');
      if (!this.ticket) this.record();
    } catch {
      this.error = 'Sin conexión. Comprueba tu conexión y vuelve a intentarlo.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  async track(silent = false) {
    if (this.busy || !this.previous) return;
    const id = this.previous;
    if (!silent) this.busy = true;
    try {
      const result = await this.api('track', { id });
      if (!result) throw Error();
      if (id === this.previous && (this.ticket || !silent)) {
        this.ticket = result;
        this.error = '';
      }
    } catch {
      this.error = 'No pudimos actualizar el estado. Conserva tu folio y reintenta.';
    } finally {
      if (!silent) this.busy = false;
      this.cd.markForCheck();
    }
  }
  async place() {
    if (this.busy || this.changed || !this.count || !this.store?.open) return;
    this.busy = true;
    this.error = '';
    try {
      const result = await this.api('place', {
        id: this.requestId,
        channel: this.channel,
        lines: this.lines,
      }).catch(() => this.api('track', { id: this.requestId }));
      if (!result) throw Error();
      if (result.changed) {
        const shop = await this.fetchStore();
        if (!shop) throw Error();
        if (shop.open) this.changed = shop;
        else this.pause(shop);
      } else {
        this.ticket = result;
        this.previous = result.id;
        this.recent = [result.id, ...this.recent.filter((id) => id !== result.id)].slice(0, 10);
        this.subscribe();
        this.qty = {};
        this.requestId = installationId();
        this.basket.nativeElement.close();
        try {
          localStorage.setItem(this.key, result.id);
          localStorage.setItem(this.key + '.recent', this.recent.join(','));
        } catch {
          this.error = 'Guarda tu folio antes de cerrar.';
        }
      }
      window.scrollTo(0, 0);
    } catch {
      const fresh = await this.fetchStore().catch(() => undefined);
      if (fresh && !fresh.open) {
        this.pause(fresh);
        return;
      }
      this.error = 'No se pudo confirmar el pedido. Reintenta para comprobar si llegó.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
}
