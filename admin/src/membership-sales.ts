import { Component, computed, input, signal } from '@angular/core';
import { Icon } from '../../src/app/icon';
import { download, money, number, stamp } from './format';
import {
  datesFor,
  exportRows,
  iso,
  periods,
  rangeLabel,
  summarize,
  type Filter,
  type MembershipReport,
  type SalesRequest,
  type ImportResult,
  type Period,
} from './membership-report';
import { PaymentImport } from './payment-import';
import { PaymentReconciliation } from './payment-reconciliation';

@Component({
  selector: 'point-membership-sales',
  imports: [Icon, PaymentImport, PaymentReconciliation],
  templateUrl: './membership-sales.html',
  styleUrl: './membership-sales.css',
})
export class MembershipSales {
  request = input.required<SalesRequest>();
  asOf = input.required<number>();
  protected readonly money = money;
  protected readonly number = number;
  protected readonly periods = periods;
  protected readonly rangeLabel = rangeLabel;
  protected readonly stamp = stamp;
  protected readonly data = signal<MembershipReport | null>(null);
  protected readonly issue = signal('');
  protected readonly saved = signal<ImportResult | null>(null);
  protected readonly period = signal<Period>('30');
  protected readonly plan = signal<Filter>('all');
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly hover = signal<number | null>(null);
  protected readonly today = computed(() => iso(this.data()?.asOf ?? this.asOf()));
  protected readonly dates = computed(() =>
    datesFor(this.data()!, this.period(), { from: this.from(), to: this.to() }),
  );
  protected readonly report = computed(() => summarize(this.data()!, this.dates(), this.plan()));
  protected readonly index = computed(() => {
    const chart = this.report()?.chart;
    return chart ? Math.min(chart.rows.length - 1, this.hover() ?? chart.peak) : 0;
  });
  private latest = 0;

  ngOnChanges() {
    void this.load();
  }

  ngOnDestroy() {
    this.latest++;
  }

  protected async load() {
    const token = ++this.latest;
    this.issue.set('');
    try {
      const data = await this.request()('platform/membership-sales');
      if (token !== this.latest) return;
      if (!Array.isArray(data.sales) || !Number.isFinite(data.asOf)) throw Error();
      this.data.set(data);
    } catch (status) {
      if (token !== this.latest) return;
      this.data.set(null);
      this.issue.set(
        status === 401 || status === 403
          ? 'Vuelve a iniciar sesión para ver los cobros.'
          : 'No se pudieron consultar los cobros. Revisa tu conexión y pulsa Actualizar.',
      );
    }
  }

  protected imported(result: ImportResult) {
    this.saved.set(result);
    this.hover.set(null);
    void this.load();
  }

  protected selectPeriod(value: Period) {
    if (value === 'custom') {
      const { from, to } = this.dates();
      this.from.set(from);
      this.to.set(to);
    }
    this.hover.set(null);
    this.period.set(value);
  }

  protected inspect(e: PointerEvent, count: number) {
    const { left, width } = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.hover.set(Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - left) * count) / width))));
  }

  protected exportCsv() {
    const rows = this.report()?.sales;
    if (!rows?.length) return;
    const { from, to } = this.dates();
    const source = this.data()?.trials ? 'membresias-prueba-' : 'membresias-';
    download(
      source + (this.plan() === 'all' ? 'todos' : this.plan()) + '-' + from + '-' + to,
      exportRows(rows),
    );
  }
}
