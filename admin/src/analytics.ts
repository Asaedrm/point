import { Component, EventEmitter, Input, Output, OnChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from '../../src/app/icon';
import { Charts, Stats } from './charts';
import type { Report } from './data';
import { Area, Listing, Info, highlights, listing, matches, names, ranking } from './listings';
import { date, download, initials, money, normalize, number, stamp, whole } from './format';

@Component({
  selector: 'admin-analytics',
  imports: [FormsModule, Icon, Charts, Stats],
  templateUrl: './analytics.html',
  styleUrl: './analytics.css',
})
export class Analytics implements OnChanges {
  @Input({ required: true }) page!: Area;
  @Input({ required: true }) data!: Report;
  @Input({ required: true }) merchantId = '';
  @Output() inspect = new EventEmitter<Info>();
  money = money;
  whole = whole;
  number = number;
  initials = initials;
  stamp = stamp;
  names = names;
  highlights!: ReturnType<typeof highlights>;
  top: ReturnType<typeof ranking> = [];
  list!: Listing;
  rows: Listing['rows'] = [];
  options: string[] = [];
  filter = '';
  query = '';
  index = 0;
  readonly size = 10;

  ngOnChanges() {
    this.list = listing(this.page, this.data, this.merchantId);
    this.highlights = highlights(this.data, this.merchantId);
    this.top = ranking(this.data);
    this.query = this.filter = '';
    this.options = [...new Set(this.list.rows.flatMap((r) => (r.filter ? [r.filter] : [])))];
    this.apply();
  }

  apply() {
    this.index = 0;
    const term = normalize(this.query.trim());
    this.rows = this.list.rows.filter(
      (r) => (!this.filter || r.filter === this.filter) && matches(r, term),
    );
  }

  export() {
    const { current } = this.data;
    const period = this.page === 'inventario' ? 'actual' : current.daily.length + 'd';
    const file = [this.page, this.merchantId, period].filter(Boolean).join('-');
    if (this.page === 'resumen') {
      download(file, [
        [
          'Fecha',
          'Comercio',
          'Ventas netas MXN',
          'Transacciones',
          'Ticket promedio MXN',
          'Comercios activos',
          'Nuevos comercios',
          'Usuarios Wallet',
          'Tickets Wallet',
          'Pedidos cobrados',
          'Devoluciones MXN',
          'Ingreso mensual MXN',
        ],
        ...current.daily.map((d) => [
          date(d.at) + ' ' + new Date(d.at).getFullYear(),
          names.get(this.merchantId) ?? 'Todos',
          d.volume / 100,
          d.transactions,
          d.ticket / 100,
          d.active,
          d.newMerchants,
          d.wallets,
          d.walletTickets,
          d.orders,
          d.refunded / 100,
          d.mrr / 100,
        ]),
      ]);
      return;
    }
    const [first, ...rest] = this.list.headers;
    download(file, [
      [first, 'Detalle', ...rest],
      ...this.rows.map((r) => [r.label, r.detail, ...r.values, ...(r.badge ? [r.badge] : [])]),
    ]);
  }
}
