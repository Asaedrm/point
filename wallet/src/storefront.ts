import { watchChanges } from '../../src/live';
import { storefrontSlug } from '../../scripts/store-domain';
import { buyerApi, connectedWallet, release } from '../../src/connection';
import { setPageTitle } from '../../src/build-profile';
import { walletOrigin } from '../../src/wallet-origins';
import { ThemeButton } from '../../src/theme-button';
import {
  Component,
  inject,
  ChangeDetectorRef,
  ViewChild,
  ElementRef,
  HostListener,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { WalletIcon } from './icon';
import {
  confirmedOrder,
  readCart,
  readPending,
  releaseOrder,
  reserveOrder,
  saveCart,
  type PendingOrder,
} from './order-recovery';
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
  readonly canShare = connectedWallet;
  sharedUrl = '';
  copied = false;
  async transfer(order?:string) {
    if(this.busy||this.pending||!this.store?.open||(!order&&(!this.count||this.changed)))return;
    this.busy=true;
    this.error='';
    try {
      const result=await this.api('share-cart',order ? {order} :
        {lines:this.lines.map(({id,qty,price})=>({id,qty,price}))});
      if(!/^[a-f0-9]{32}$/.test(result?.key))throw Error();
      const target=new URL(this.home+'#carrito-'+result.key, location.origin).href;
      if(order){location.assign(target);return;}
      this.sharedUrl=target;
      this.copied=false;
      this.qty={};
      this.saveBasket();
      this.requestId=installationId();
    } catch {
      this.error='No se pudo preparar el carrito. Comprueba la conexión y actualiza el catálogo.';
    } finally { this.busy=false;this.cd.markForCheck(); }
  }
  async copyShare(){
    try{await navigator.clipboard.writeText(this.sharedUrl);this.copied=true;}
    catch{this.error='Selecciona el enlace y cópialo manualmente.';}
    this.cd.markForCheck();
  }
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
  pending?: PendingOrder;
  private unsent?: PendingOrder['lines'];
  cartNotice = '';
  notFound = false;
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
      this.pending = readPending(this.key);
      if (!this.pending) this.unsent = readCart(this.key);
    } catch {
      // Browsing remains available. Checkout requires a recoverable folio.
      this.error = 'No pudimos leer el historial de pedidos de este navegador.';
    }
  }
  async showOrder(id: string) {
    if (this.busy || this.pending || !this.recent.includes(id)) return;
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
    if (this.busy || this.pending || this.changed || !this.store?.open) return;
    this.sharedUrl='';
    this.qty[p.id] = Math.max(0, Math.min(p.stock, (this.qty[p.id] ?? 0) + delta));
    this.requestId = installationId();
    this.saveBasket();
    if (!this.count) this.basket.nativeElement.close();
  }
  private saveBasket() {
    this.cartNotice = '';
    try {
      saveCart(this.key, this.recent[0], this.lines);
    } catch {
      this.cartNotice = 'No pudimos guardar el carrito. Si cierras esta página, podrías perderlo.';
    }
  }
  private restoreBasket(latest: Map<number, Listing>) {
    if (!this.unsent || this.pending) return;
    let changed = false;
    for (const line of this.unsent) {
      const p = latest.get(line.id);
      if (!p || p.stock < line.qty || offerPrice(p, line.qty) !== line.price) changed = true;
      if (p?.stock) this.qty[p.id] = Math.min(line.qty, p.stock);
    }
    this.unsent = undefined;
    this.cartNotice = changed
      ? 'Desde tu última visita cambiaron precios o existencias. Revisa los productos disponibles y el total.'
      : 'Recuperamos tu carrito sin enviar. Revisa el total antes de hacer el pedido.';
  }
  acceptChanges() {
    if (this.busy || this.pending || !this.changed) return;
    this.updateBasket(this.changed);
  }
  private updateBasket(shop: Storefront) {
    const updated: Record<number, number> = {};
    for (const p of shop.products) {
      if (this.qty[p.id]) updated[p.id] = Math.min(this.qty[p.id], p.stock);
    }
    this.store = shop;
    this.qty = updated;
    this.saveBasket();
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
      { kind: 'store', code: this.code, id: this.pending?.id ?? this.previous ?? undefined },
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
  @HostListener('window:online')
  reconnect() {
    this.updateStore();
  }
  ngOnInit() {
    void this.load(true);
    this.interval = window.setInterval(
      () => {
        if ((connectedWallet || this.pending) && !document.hidden) {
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
      if (this.redirect && !this.previous && !this.pending) {
        location.replace(walletOrigin + '/#tienda/' + this.code);
        return;
      }
      if (!this.stop) this.subscribe();
      // The order token stays on its original origin. Tracking is available
      // even when the catalogue no longer exists or the shop was suspended.
      if (this.pending) {
        await this.checkPending();
      } else if (restore && this.previous && !this.unsent) {
        const order = await this.api('track', { id: this.previous }).catch(() => undefined);
        if (confirmedOrder(order, this.previous)) this.ticket = order;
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
        if (this.slug && data.status === 'expired' && !this.previous && !this.pending)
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
      this.restoreBasket(latest);
      setPageTitle(data.name + ' · Cobrario');
      if (!this.ticket && !this.pending) this.record();
    } catch {
      this.error = 'Sin conexión. Comprueba tu conexión y vuelve a intentarlo.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  async track(silent = false) {
    if (this.busy || this.pending || !this.previous) return;
    const id = this.previous;
    if (!silent) this.busy = true;
    try {
      const result = await this.api('track', { id });
      if (!confirmedOrder(result, id)) throw Error();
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
  private confirm(order: RemoteOrder) {
    this.ticket = order;
    this.pending = undefined;
    this.previous = order.id;
    this.recent = [order.id, ...this.recent.filter((id) => id !== order.id)].slice(0, 10);
    this.subscribe();
    this.qty = {};
    this.cartNotice = '';
    this.requestId = installationId();
    try {
      // A launch between these writes can still recover the original order.
      localStorage.setItem(this.key, order.id);
      localStorage.setItem(this.key + '.recent', this.recent.join(','));
      releaseOrder(this.key, order.id);
    } catch {
      this.error = 'Guarda tu folio antes de cerrar.';
    }
  }
  private async checkPending() {
    if (!this.pending) return;
    const { id } = this.pending;
    this.notFound = false;
    const result = await this.api('track', { id });
    if (result === null) this.notFound = true;
    else if (confirmedOrder(result, id)) this.confirm(result);
    else throw Error('order');
  }
  get pendingLines() {
    const items = new Map(this.store?.products.map((p) => [p.id, p.name]));
    return this.pending?.lines.map((l) => ({ ...l, name: items.get(l.id) ?? 'Producto ' + l.id }));
  }
  abandon() {
    if (this.busy || !this.pending || !this.notFound) return;
    try {
      releaseOrder(this.key, this.pending.id);
      this.pending = undefined;
      this.requestId = installationId();
      void this.load();
    } catch {
      this.error = 'No pudimos actualizar tu historial. Revisa el almacenamiento del navegador.';
    }
  }
  async place(retry = false) {
    if (this.busy || !this.store?.open) return;
    if (retry ? !this.pending || !this.notFound : this.pending || this.changed || !this.count) return;
    if (release && !navigator.onLine) {
      this.error = 'Sin conexión. Espera a recuperar internet para enviar el pedido.';
      return;
    }
    const draft = this.pending ?? {
      id: this.requestId,
      channel: this.channel,
      lines: this.lines.map(({ id, qty, price }) => ({ id, qty, price })),
    };
    this.busy = true;
    this.error = '';
    try {
      try {
        if (!(await reserveOrder(this.key, draft, this.recent[0], retry))) {
          this.error = 'Tu pedido cambió en otra pestaña. Recarga la tienda para comprobar el folio.';
          return;
        }
      } catch {
        this.error =
          'No se envió el pedido. Revisa el almacenamiento del navegador para guardar el folio.';
        return;
      }
      this.pending = draft;
      this.notFound = false;
      this.basket.nativeElement.close();
      window.scrollTo(0, 0);
      this.cd.markForCheck();
      const result = await this.api('place', draft).catch(() => undefined);
      if (confirmedOrder(result, draft.id)) this.confirm(result);
      else if (result?.changed === true) {
        const shop = await this.fetchStore();
        if (!shop) throw Error();
        releaseOrder(this.key, draft.id);
        this.pending = undefined;
        if (shop.open) {
          this.qty = Object.fromEntries(draft.lines.map((line) => [line.id, line.qty]));
          this.updateBasket(shop);
        } else this.pause(shop);
      } else {
        // The server may have committed the write even on a timeout or a 5xx.
        await this.checkPending();
      }
    } catch {
      this.error = 'No se pudo confirmar la entrega del pedido a la tienda.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
}
