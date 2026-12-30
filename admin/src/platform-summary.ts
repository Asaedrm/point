import { Component, computed, input, output, signal } from '@angular/core';
import { Icon } from '../../src/app/icon';
import { money, number, stamp } from './format';
import type { SalesRequest } from './membership-report';
import { MembershipSales } from './membership-sales';
import { PlatformMap } from './platform-map';
import {
  series,
  share,
  shopStates,
  slices,
  type Metric,
  type Plan,
  type Summary,
} from './platform-model';

@Component({
  selector: 'point-platform-summary',
  imports: [Icon, PlatformMap, MembershipSales],
  templateUrl: './platform-summary.html',
  styleUrl: './platform-summary.css',
})
export class PlatformSummary {
  request = input.required<SalesRequest & ((path: 'platform/summary') => Promise<Summary>)>();
  directory = output<void>();
  support = output<void>();
  protected readonly money = money;
  protected duration(ms: number | null) {
    if (ms == null) return 'Sin respuestas';
    if (ms < 60000) return '< 1 min';
    const minutes = Math.round(ms / 60000);
    return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
  }
  protected readonly data = signal<Summary | null>(null);
  protected readonly busy = signal(false);
  protected readonly issue = signal('');
  protected readonly period = signal(30);
  protected readonly metric = signal<Metric>('visits');
  protected readonly hover = signal<number | null>(null);
  protected readonly plan = signal<Plan | null>(null);
  protected readonly number = number;
  protected readonly stamp = stamp;
  protected readonly share = share;
  protected readonly shopStates = shopStates;
  protected readonly plans = computed(() => slices(this.data()!));
  protected readonly openCases = computed(
    () => this.data()?.operations?.cases.reduce((sum, row) => sum + row.open, 0) ?? 0,
  );
  protected readonly chart = computed(() => series(this.data()!.daily, this.period(), this.metric()));
  protected readonly point = computed(() => {
    const i = this.hover();
    const { rows, max } = this.chart();
    if (i == null || !rows[i]) return null;
    return {
      ...rows[i],
      x: (100 * i) / (rows.length - 1),
      y: 100 - (100 * rows[i][this.metric()]) / max,
    };
  });
  private timer = 0;
  private alive = true;

  ngOnInit() {
    void this.refresh();
    this.timer = window.setInterval(() => {
      if (!document.hidden && this.data()) void this.refresh();
    }, 60000);
  }

  ngOnDestroy() {
    this.alive = false;
    clearInterval(this.timer);
  }

  protected async refresh() {
    if (this.busy()) return;
    this.busy.set(true);
    this.issue.set('');
    try {
      const result: Summary = await this.request()('platform/summary');
      if (!this.alive) return;
      if (result.daily?.length !== 180 || !result.shops || !result.plans) throw Error();
      this.data.set(result);
    } catch (err) {
      if (!this.alive) return;
      if (err === 401 || err === 403) {
        this.data.set(null);
        this.issue.set('El acceso al resumen no está disponible. Vuelve a iniciar sesión.');
      } else {
        // Never keep geographical results visible if we cannot refresh consent.
        this.data.set(null);
        this.issue.set('No se pudo consultar el resumen. Comprueba la conexión y pulsa Actualizar.');
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected inspect(e: PointerEvent) {
    const { left, width } = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (e.clientX - left) / width));
    this.hover.set(Math.round(fraction * (this.chart().rows.length - 1)));
  }
}
