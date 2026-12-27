import { Component, input, signal } from '@angular/core';
import type { Counts, ShopStats } from './shop-model';
import { conversion } from './shop-model';
import { money } from './model';

const digits = new Intl.NumberFormat('es-MX');
const percent = new Intl.NumberFormat('es-MX', { style: 'percent', maximumFractionDigits: 1 });
const metrics = [
  { key: 'visits', label: 'Visitas' },
  { key: 'orders', label: 'Pedidos recibidos' },
  { key: 'completed', label: 'Pedidos completados' },
  { key: 'rate', label: 'Conversión' },
  { key: 'sales', label: 'Ventas de la tienda' },
] as const;
type Metric = (typeof metrics)[number]['key'];

@Component({
  selector: 'point-shop-stats',
  templateUrl: './shop-stats.html',
  styleUrl: './shop-stats.css',
})
export class ShopStatistics {
  request = input.required<(days: number) => Promise<ShopStats>>();
  shop = input.required<string>();
  protected period = 30;
  protected busy = signal(false);
  protected error = signal(false);
  protected stats = signal<ShopStats | null>(null);
  protected readonly metrics = metrics;
  protected readonly digits = digits;
  protected readonly money = money;
  protected metric: Metric = 'orders';
  protected maximum = 1;
  ngOnInit() {
    void this.load(this.period);
  }
  async load(days: number) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(false);
    this.period = days;
    try {
      const stats = await this.request()(days);
      this.maximum = Math.max(1, ...stats.products.map((p) => p.views));
      this.stats.set(stats);
    } catch {
      this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
  protected value(data: Counts, key: Metric) {
    if (key === 'rate') {
      const rate = conversion(data);
      return rate === null ? '—' : percent.format(rate);
    }
    return key === 'sales' ? money(data.sales) : digits.format(data[key]);
  }
  protected choose(value: string) {
    this.metric = metrics.find((m) => m.key === value)?.key ?? 'orders';
  }
}
