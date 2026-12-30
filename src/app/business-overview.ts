import { Component, computed, input, output, signal, type SimpleChanges } from '@angular/core';
import { DatePipe } from '@angular/common';
import type { ownerOverview } from './management-model';
import { money } from './model';
import type { RegisterSync } from './pos-sync';
import { Icon } from './icon';

type Overview = ReturnType<typeof ownerOverview>;
type Comparison = {
  id: string;
  name: string;
  total: number;
  previous: number;
  tickets: number;
};

@Component({
  selector: 'point-business-overview',
  imports: [DatePipe, Icon],
  templateUrl: './business-overview.html',
  styleUrl: './business-overview.css',
})
export class BusinessOverview {
  readonly pos = input<RegisterSync>();
  readonly local = input.required<Overview>();
  readonly navigate = output<string>();
  readonly periods = [7, 30, 90, 365];
  readonly period = signal(30);
  readonly busy = signal(false);
  readonly updated = signal(0);
  readonly error = signal('');
  readonly plan = signal('');
  readonly comparison = signal<Comparison[]>([]);
  readonly comparisonScale = computed(() =>
    this.comparison().reduce((n, b) => Math.max(n, b.total, b.previous), 1),
  );
  readonly money = money;
  private readonly server = signal<Overview | null>(null);
  readonly report = computed(() => this.server() ?? this.local());
  private timer?: number;
  private destroyed = false;
  private changedWhileLoading = false;

  ngOnChanges(changes: SimpleChanges) {
    // A WebSocket notification refreshes the register snapshot, including
    // branches other than the active one. Refresh its server-wide totals too.
    if (!changes['local'] || changes['local'].firstChange || !this.pos()) return;
    if (this.busy()) this.changedWhileLoading = true;
    else void this.refresh();
  }

  ngOnInit() {
    if (!this.pos()) return;
    void this.refresh();
    this.timer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) void this.refresh();
    }, 30000);
  }

  ngOnDestroy() {
    this.destroyed = true;
    clearInterval(this.timer);
  }

  async refresh(days = this.period()) {
    const pos = this.pos();
    const scope = pos?.scope;
    if (!pos || scope?.role !== 'owner' || this.busy() || !this.periods.includes(days)) return;
    this.busy.set(true);
    if (days !== this.period()) this.comparison.set([]);
    this.period.set(days);
    this.error.set('');
    try {
      const [overview, membership] = await Promise.all([
        pos.call('overview'),
        pos.call('subscription').catch(() => null),
      ]);
      if (this.destroyed || pos.scope !== scope) return;
      this.server.set(overview);
      this.updated.set(Date.now());
      this.plan.set(membership?.plan ?? '');
      if (!membership) this.error.set('No pudimos verificar tu plan para consultar la comparación.');
      if (membership?.plan !== 'Plus') {
        this.comparison.set([]);
        return;
      }
      const result = await pos
        .call('branch-comparison?days=' + days + '&offsetMinutes=' + -new Date().getTimezoneOffset())
        .catch(() => null);
      if (this.destroyed || pos.scope !== scope) return;
      this.comparison.set(result?.branches ?? []);
      if (!result) this.error.set('No pudimos actualizar la comparación de sucursales.');
    } catch {
      if (!this.destroyed && pos.scope === scope) {
        this.error.set(
          this.server()
            ? 'No pudimos actualizar las ventas. Se conserva la última consulta.'
            : 'Sin respuesta del servidor. El historial de este dispositivo puede estar incompleto.',
        );
      }
    } finally {
      this.busy.set(false);
      if (this.changedWhileLoading && !this.destroyed) {
        this.changedWhileLoading = false;
        void this.refresh();
      }
    }
  }
}
