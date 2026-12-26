import { Component, Input, OnChanges } from '@angular/core';
import { Icon } from '../../src/app/icon';
import { plans, type Report, type Totals } from './data';
import { change, date, money, number, whole } from './format';

// Interpolación cúbica sin sobrepasar los extremos de cada intervalo.
function line(values: number[], min: number, max: number) {
  const step = 600 / (values.length - 1);
  const points = values.map((v) => (200 * (max - v)) / (max - min || 1));
  return points
    .map((y, i) => {
      if (!i) return 'M0 ' + y;
      const x = i * step,
        prev = points[i - 1];
      const slope = (j: number) => {
        const a = points[j] - points[j - 1],
          b = points[j + 1] - points[j];
        return a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)) : 0;
      };
      return [
        'C',
        x - step * 0.66,
        prev + slope(i - 1) / 3,
        x - step * 0.34,
        y - slope(i) / 3,
        x,
        y,
      ].join(' ');
    })
    .join(' ');
}

const stats = {
  volume: ['Ventas totales', 'circle-dollar-sign', whole],
  transactions: ['Transacciones', 'receipt-text', number],
  active: ['Comercios activos', 'store', number],
  wallets: ['Usuarios de Wallet', 'wallet', number],
  ticket: ['Ticket promedio', 'ticket', money],
  refunded: ['Devoluciones', 'undo-2', whole],
  orders: ['Pedidos cobrados', 'shopping-bag', number],
  walletTickets: ['Tickets en Wallet', 'receipt-text', number],
  mrr: ['Ingreso mensual', 'repeat', whole],
  newMerchants: ['Nuevos comercios', 'store', number],
} as const;

type Key = keyof typeof stats;
const colors = ['#2d60f9', '#14b88b', '#9061ed', '#ff9c3e'];

@Component({
  selector: 'admin-stats',
  imports: [Icon],
  templateUrl: './stats.html',
  styleUrl: './stats.css',
})
export class Stats implements OnChanges {
  @Input({ required: true }) data!: Report;
  @Input() keys: Key[] = ['volume', 'transactions', 'active', 'wallets'];
  colors = colors;
  abs = Math.abs;
  cards: {
    label: string;
    icon: string;
    inverse: boolean;
    value: string;
    delta: number | null;
    path: string;
    tooltip: string;
  }[] = [];
  ngOnChanges() {
    const { current, previous } = this.data;
    this.cards = this.keys.map((key) => {
      const [label, icon, format] = stats[key];
      const values = current.daily.map((d) => d[key]);
      // La minigráfica toma hasta 16 muestras, incluida la última.
      const stride = Math.ceil(values.length / 16);
      const trend = values.filter((_, i) => (values.length - 1 - i) % stride === 0);
      const min = Math.min(...trend),
        max = Math.max(...trend);
      const tooltip =
        label + ' · ' + format(current[key]) + ' · Periodo anterior ' + format(previous[key]);
      return {
        label,
        icon,
        inverse: key === 'refunded',
        tooltip,
        value: format(current[key]),
        delta: change(current[key], previous[key]),
        path: line(trend, min === max ? min - 1 : min, max === min ? max + 1 : max),
      };
    });
  }
}

type Metric = 'volume' | 'transactions' | 'wallets' | 'orders' | 'mrr' | 'active';

@Component({
  selector: 'admin-charts',
  imports: [Icon],
  templateUrl: './charts.html',
  styleUrl: './charts.css',
})
export class Charts implements OnChanges {
  @Input({ required: true }) data!: Report;
  @Input() metrics: Metric[] = ['volume', 'transactions', 'wallets'];
  @Input() breakdown: 'methods' | 'channels' | 'plans' = 'methods';
  @Input() title = '';
  get caption() {
    return (
      this.title ||
      (this.metric === 'volume'
        ? 'Volumen de ventas'
        : this.metric === 'transactions'
          ? 'Transacciones diarias'
          : 'Usuarios activos por día')
    );
  }
  get total() {
    return this.breakdown === 'plans' ? this.data.current.active : this.data.current.transactions;
  }
  metric: Metric = 'volume';
  colors = colors;
  stats = stats;
  number = number;
  date = date;
  money = money;
  hover = -1;
  slice = -1;
  top = 0;
  bottom = 0;
  steps: number[] = [];
  currentPath = '';
  previousPath = '';
  ticks: number[] = [];
  parts: { name: string; amount: number; count: number; pct: number; start: number }[] = [];
  ngOnChanges() {
    this.slice = -1;
    this.plot(this.metrics.includes(this.metric) ? this.metric : this.metrics[0]);
    const { current } = this.data;
    let start = 0;
    const items =
      this.breakdown === 'plans'
        ? plans.map((name) => {
            const active = this.data.byMerchant.filter((s) => !s.suspended && s.plan === name);
            return { name, count: active.length, amount: active.reduce((sum, s) => sum + s.fee, 0) };
          })
        : current[this.breakdown];
    this.parts = items.map((item) => {
      const pct = (item.count * 100) / (this.total || 1);
      const part = { ...item, pct, start };
      start += pct;
      return part;
    });
  }
  plot(metric: Metric) {
    this.hover = -1;
    this.metric = metric;
    const now = this.data.current.daily.map((day) => day[metric]);
    const prev = this.data.previous.daily.map((day) => day[metric]);
    const min = Math.min(...now, ...prev);
    const max = Math.max(...now, ...prev);
    const range = Math.max(
      max - min,
      max * 0.3,
      this.metric === 'volume' || this.metric === 'mrr' ? 400 : 4,
    );
    const scale = 10 ** Math.floor(Math.log10(range / 4));
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10]
      .map((n) => Math.ceil(n * scale))
      .find((n) => n * 4 >= range)!;
    this.bottom = Math.max(0, Math.floor(min / step - 0.2) * step);
    const count = Math.max(4, Math.ceil((max - this.bottom) / step));
    this.top = this.bottom + step * count;
    this.steps = Array.from({ length: count + 1 }, (_, i) => this.top - i * step);
    this.currentPath = line(now, this.bottom, this.top);
    this.previousPath = line(prev, this.bottom, this.top);
    this.ticks = Array.from({ length: 7 }, (_, i) => Math.round((i * (now.length - 1)) / 6));
  }
  value(day: Totals) {
    return this.metric === 'volume' ? money(day.volume) : stats[this.metric][2](day[this.metric]);
  }
  axis(n: number) {
    const cash = this.metric === 'volume' || this.metric === 'mrr';
    const v = cash ? n / 100 : n;
    return (cash ? '$' : '') + (v >= 1000 ? +(v / 1000).toFixed(2) + 'k' : v);
  }
  x(i: number) {
    return (100 * i) / (this.data.current.daily.length - 1);
  }
  y(day: Totals) {
    return (100 * (this.top - day[this.metric])) / (this.top - this.bottom);
  }
}
