import type { ShopStatus } from '../../src/app/shop-model';
import { line } from './chart-line';

export const bands = ['5–9', '10–24', '25–49', '50+'] as const;
export const plans = ['Esencial', 'Pro', 'Plus'] as const;
export type Plan = (typeof plans)[number];
export type Band = (typeof bands)[number];
export type Metric = 'visits' | 'orders';
export type Daily = { day: string; visits: number; orders: number };
export type Summary = {
  asOf: number;
  sandbox: boolean;
  businesses: number;
  branches: number;
  plans: Record<Plan, number>;
  shops: Record<ShopStatus | 'total', number>;
  daily: Daily[];
  operations?: {
    sales: { net: number; tickets: number; merchants?: number };
    wallet: { accounts: number; receipts: number; redemptions: number };
    cases: { channel: 'app' | 'wallet'; open: number; waiting: number; avgMs: number | null }[];
  };
  mapEnabled: boolean;
  regions: { code: string; band: Band }[];
};

export const shopStates = [
  ['active', 'Activas'],
  ['inactive', 'Pausadas'],
  ['unpublished', 'Sin publicar'],
  ['grace', 'En gracia'],
  ['expired', 'Plus vencido'],
  ['suspended', 'Suspendidas'],
] as const satisfies readonly [ShopStatus, string][];

const percent = new Intl.NumberFormat('es-MX', { style: 'percent', maximumFractionDigits: 1 });
export function share(n: number, total: number) {
  if (!total) return '—';
  if (n > 0 && n / total < 0.001) return '<0.1%';
  if (n < total && n / total > 0.999) return '>99.9%';
  return percent.format(n / total);
}

export function slices({ plans: counts, businesses }: Summary) {
  let offset = 0;
  const gap = plans.filter((name) => counts[name]).length > 1 ? 0.65 : 0;
  return plans.map((name) => {
    const count = counts[name];
    const width = businesses ? (100 * count) / businesses : 0;
    const trim = Math.min(width / 3, gap);
    const start = offset + trim / 2;
    offset += width;
    return { name, count, start, width: width - trim, share: share(count, businesses) };
  });
}

// Shop traffic is grouped by UTC day in Rust, even if the browser is in Mexico.
const utc = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export function series(daily: Daily[], period: number, metric: Metric) {
  const rows = daily.slice(-period).map((r) => ({ ...r, label: utc.format(new Date(r.day)) }));
  const values = rows.map((r) => r[metric]);
  const peak = Math.max(0, ...values);
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(peak / 4 || 1)));
  const max = 4 * Math.ceil((peak || 1) / 4 / unit) * unit;
  const labels = [0, 1, 2, 3, 4].map((n) => {
    const i = Math.round(((rows.length - 1) * n) / 4);
    return { label: rows[i]?.label, x: (i * 100) / (rows.length - 1) };
  });
  return {
    rows,
    max,
    labels,
    path: line(values, 0, max),
    ticks: [max, max * 0.75, max / 2, max / 4, 0],
    visits: rows.reduce((n, r) => n + r.visits, 0),
    orders: rows.reduce((n, r) => n + r.orders, 0),
  };
}
