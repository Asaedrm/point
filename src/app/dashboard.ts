import { displayQty } from './units';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, signal, HostListener } from '@angular/core';
import { Icon } from './icon';
import { money, overview, Product, type Branch } from './model';
import { RegisterSync, remoteId } from './pos-sync';
import { LedgerDay, serverDashboard } from './period-reports';
import { available } from './phase3';

@Component({
  selector: 'pt-dashboard',
  templateUrl: './dashboard.html',
  imports: [CommonModule, Icon],
})
export class Dashboard {
  @Input({ required: true }) local!: ReturnType<typeof overview>;
  @Input() pos?: RegisterSync;
  @Input() ready = true;
  private readonly confirmed = signal<ReturnType<typeof serverDashboard> | undefined>(undefined);
  readonly status = signal('');
  private request = 0;
  get data() {
    return this.confirmed() ?? this.local;
  }
  ngOnChanges() {
    void this.refresh();
  }
  private readonly ledgerDay = new LedgerDay(() => this.refresh());
  @HostListener('window:focus')
  checkDay() {
    this.ledgerDay.resume();
  }
  ngOnDestroy() {
    this.ledgerDay.clear();
    this.request++;
  }
  async refresh() {
    this.ledgerDay.clear();
    const id = ++this.request;
    this.confirmed.set(undefined);
    if (!this.pos) return;
    if (!this.ready) {
      this.status.set('Totales locales parciales. Sincroniza la caja para ver el periodo completo.');
      return;
    }
    this.status.set('Totales provisionales. Consultando el periodo completo…');
    try {
      const report = await this.pos.call(
        'insights?kind=dashboard&days=' + this.days,
        undefined,
        remoteId(this.branch),
      );
      if (id !== this.request) return;
      this.confirmed.set(serverDashboard(this.local, this.branch, report));
      this.ledgerDay.watch(report.todayEnd);
      this.status.set('');
    } catch {
      if (id === this.request)
        this.status.set('Totales locales parciales. No se pudo comprobar el periodo completo.');
    }
  }
  @Input({ required: true }) low!: Product[];
  @Input({ required: true }) branch!: Branch;
  @Input() showInventory = true;
  @Input() canRestock = true;
  available = available;
  @Output() period = new EventEmitter<number>();
  @Output() navigate = new EventEmitter<string>();
  @Output() restock = new EventEmitter<Product>();
  money = money;
  displayQty = displayQty;
  hover = -1;
  icons = ['circle-dollar-sign', 'calendar-range', 'calendar-days', 'ticket'];
  confirmedDay() {
    return this.confirmed()?.points.at(-1)?.at;
  }
  get days() {
    return this.data.points.length;
  }
  axis(value: number) {
    return '$' + (value / 100).toLocaleString('es-MX', { maximumFractionDigits: 2 });
  }
}
