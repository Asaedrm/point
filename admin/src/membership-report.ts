import type { Payment } from './payment-csv';

type Plan = Payment['plan'];
type Sale = Pick<Payment, 'plan' | 'day' | 'gross' | 'refunded'> & { payments: number };
type Trial = Pick<Payment, 'plan' | 'day'> & { activations: number; due: number; coupons: number };

export type ImportResult = { inserted: number; updated: number; unchanged: number };
export type Rate = {
  plan: Plan;
  version: number;
  effective: string;
  gross: number;
  months: number;
};
export type Reconciliation = Omit<Payment, 'day'> & {
  coupon?: string;
  paidAt: string;
  rateVersion: number;
  currency: 'MXN';
  status: 'paid' | 'refunded';
  confirmed: true;
};
export type SettlementResult = Pick<Reconciliation, 'status' | 'plan' | 'rateVersion'> & {
  starts: number | null;
  until: number | null;
  active: boolean;
  unchanged: boolean;
};
export type SalesRequest = {
  (path: 'platform/membership-sales'): Promise<MembershipReport>;
  (path: 'platform/membership-sales', body: { payments: Payment[] }): Promise<ImportResult>;
  (
    path: 'platform/membership-sales',
    body: { reconciliation: Reconciliation },
  ): Promise<SettlementResult>;
};
export type MembershipReport = {
  asOf: number;
  importedAt: number | null;
  sales: Sale[];
  trials?: Trial[];
  reconciliationEnabled?: boolean;
  rates?: Rate[];
  review?: { pending: number; refunds: number; offRate: number };
};

export const periods = [
  ['today', 'Hoy'],
  ['7', 'Últimos 7 días'],
  ['30', 'Últimos 30 días'],
  ['90', 'Últimos 90 días'],
  ['month', 'Este mes'],
  ['lastMonth', 'Mes anterior'],
  ['year', 'Este año'],
  ['all', 'Todo el historial'],
  ['custom', 'Elegir fechas'],
] as const;
export type Period = (typeof periods)[number][0];
export type Filter = Plan | 'all';
type Dates = { from: string; to: string };

const dayMs = 86400000;
const shift = (day: string, days: number) => iso(Date.parse(day) + days * dayMs);
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const short = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmt = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
export const rangeLabel = (from: string, to: string) => fmt.formatRange(new Date(from), new Date(to));

export function datesFor(report: MembershipReport, period: Period, custom: Dates): Dates {
  const today = iso(report.asOf);
  const monthStart = today.slice(0, 8) + '01';
  switch (period) {
    case 'custom':
      return custom;
    case 'today':
      return { from: today, to: today };
    case 'all': {
      const sale = report.sales[0]?.day ?? today;
      const trial = report.trials?.[0]?.day ?? today;
      return { from: sale < trial ? sale : trial, to: today };
    }
    case 'year':
      return { from: today.slice(0, 4) + '-01-01', to: today };
    case 'month':
      return { from: monthStart, to: today };
    case 'lastMonth': {
      const to = shift(monthStart, -1);
      return { from: to.slice(0, 8) + '01', to };
    }
    default:
      return { from: shift(today, 1 - Number(period)), to: today };
  }
}

export function summarize(report: MembershipReport, dates: Dates, plan: Filter) {
  const { from, to } = dates;
  if (
    from.length !== 10 ||
    to.length !== 10 ||
    from > to ||
    from < '1970-01-01' ||
    to > iso(report.asOf)
  )
    return null;
  const match = (row: Sale | Trial) =>
    row.day >= from && row.day <= to && (plan === 'all' || row.plan === plan);
  const sales = report.sales.filter(match);
  const trials = report.trials?.filter(match);
  const payments = sales.reduce((sum, s) => sum + s.payments, 0);
  const gross = sales.reduce((sum, s) => sum + s.gross, 0);
  const refunded = sales.reduce((sum, s) => sum + s.refunded, 0);
  const net = gross - refunded;
  const plans = (['Pro', 'Plus'] as const)
    .filter((p) => plan === 'all' || plan === p)
    .map((name) => {
      const rows = sales.filter((r) => r.plan === name);
      return {
        name,
        payments: rows.reduce((sum, s) => sum + s.payments, 0),
        net: rows.reduce((sum, s) => sum + s.gross - s.refunded, 0),
      };
    });
  return {
    sales,
    payments,
    gross,
    refunded,
    net,
    plans,
    average: payments ? Math.round(net / payments) : null,
    trials: trials && {
      activations: trials.reduce((sum, t) => sum + t.activations, 0),
      due: trials.reduce((sum, t) => sum + t.due, 0),
      coupons: trials.reduce((sum, t) => sum + t.coupons, 0),
    },
    chart: payments ? bars(sales, dates) : null,
  };
}

// Keep gaps in the time series. Only the chart groups dates, the CSV stays daily.
function bars(sales: Sale[], { from, to }: Dates) {
  const days = (Date.parse(to) - Date.parse(from)) / dayMs + 1;
  const step = Math.ceil(days / 31);
  const rows = Array.from({ length: Math.ceil(days / step) }, (_, index) => {
    const start = shift(from, index * step);
    const end = shift(from, Math.min((index + 1) * step, days) - 1);
    return {
      tick: short.format(new Date(start)),
      label: rangeLabel(start, end),
      Pro: 0,
      Plus: 0,
      payments: 0,
      net: 0,
    };
  });
  const first = Date.parse(from);
  for (const sale of sales) {
    const index = Math.floor((Date.parse(sale.day) - first) / dayMs / step);
    const row = rows[index];
    row[sale.plan] += sale.gross - sale.refunded;
    row.net += sale.gross - sale.refunded;
    row.payments += sale.payments;
  }
  const peak = rows.reduce((best, row, i) => (row.net > rows[best].net ? i : best), 0);
  const unit = Math.max(2, 10 ** Math.floor(Math.log10(rows[peak].net / 4 || 1)));
  const max = Math.ceil(rows[peak].net / unit) * unit;
  const ticks = rows.filter(
    (_, i) => i === 0 || i === rows.length - 1 || (rows.length > 3 && i === Math.floor(rows.length / 2)),
  );
  return { rows, peak, step, max, ticks };
}

export function exportRows(sales: Sale[]) {
  const pesos = (cents: number) => (cents / 100).toFixed(2);
  return [
    ['Fecha UTC', 'Plan', 'Pagos', 'Cobrado MXN', 'Reembolsado MXN', 'Neto MXN'],
    ...sales.map((s) => [
      s.day,
      s.plan,
      s.payments,
      pesos(s.gross),
      pesos(s.refunded),
      pesos(s.gross - s.refunded),
    ]),
  ];
}
