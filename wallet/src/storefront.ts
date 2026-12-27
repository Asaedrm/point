import { watchChanges } from '../../src/live';
import { buyerApi, connectedWallet, release } from '../../src/connection';
import { setPageTitle } from '../../src/build-profile';
import { ThemeButton } from '../../src/theme-button';
import { Component, inject, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { WalletIcon } from './icon';
import {
  type Storefront,
  type RemoteOrder,
  type Listing,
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
})
export class StorefrontPage {
  readonly release = release;
  @ViewChild('basket') basket!: ElementRef<HTMLDialogElement>;
  code = location.hash.slice('#tienda/'.length);
  key = 'point.order.' + this.code;
  store?: Storefront;
  channel: RemoteOrder['channel'] = 'Tienda en línea';
  ticket?: RemoteOrder;
  previous = localStorage.getItem(this.key);
  requestId = installationId();
  qty: Record<number, number> = {};
  error = '';
  query = '';
  category = '';
  busy = false;
  money = money;
  orderCode = orderCode;
  price = offerPrice;
  orderTotal = orderTotal;
  cd = inject(ChangeDetectorRef);
  stages = stages.slice(0, 4);
  interval = 0;
  get items() {
    const q = normalized(this.query);
    return (
      this.store?.products.filter(
        (p) =>
          (!this.category || p.category === this.category) &&
          normalized(p.name + ' ' + p.category).includes(q),
      ) ?? []
    );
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
    if (this.busy) return;
    this.qty[p.id] = Math.max(0, Math.min(p.stock, (this.qty[p.id] ?? 0) + delta));
    this.requestId = installationId();
    if (!this.count) this.basket.nativeElement.close();
  }
  async api(path: string, body: object = {}) {
    const response = await fetch(buyerApi + path, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, code: this.code }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error();
    return response.json();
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
    if (this.busy || this.count) {
      if (!this.busy && this.ticket) void this.track(true);
      // Do not change a basket the customer has already priced.
      this.deferred = window.setTimeout(() => this.updateStore(), 2500);
      return;
    }
    void this.load(true);
  }
  ngOnInit() {
    this.subscribe();
    void this.load(true);
    this.interval = window.setInterval(
      () => {
        if (connectedWallet && !document.hidden && !this.count) {
          void this.load(true);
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
      const data = await this.api('store');
      if (!data) {
        this.error = 'No encontramos esta tienda. Solicita un enlace actualizado.';
        return;
      }
      this.store = data;
      setPageTitle(data.name + ' · Cobrario');
      if (restore && this.previous) this.ticket = await this.api('track', { id: this.previous });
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
    if (this.busy || !this.count || !this.store?.open) return;
    this.busy = true;
    this.error = '';
    try {
      const result = await this.api('place', {
        id: this.requestId,
        channel: this.channel,
        lines: this.lines,
      });
      if (!result || result.changed) {
        this.basket.nativeElement.close();
        this.store = await this.api('store');
        this.qty = {};
        this.error = 'Cambió la disponibilidad o el precio. Revisa el catálogo antes de volver a pedir.';
      } else {
        this.ticket = result;
        this.previous = result.id;
        this.subscribe();
        this.qty = {};
        this.requestId = installationId();
        this.basket.nativeElement.close();
        try {
          localStorage.setItem(this.key, result.id);
        } catch {
          this.error = 'Guarda tu folio antes de cerrar.';
        }
      }
      window.scrollTo(0, 0);
    } catch {
      this.error = 'No se pudo confirmar el pedido. Reintenta para comprobar si llegó.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
}
