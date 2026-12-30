// The offline copy is bounded by both rows and bytes. Never mix its totals with
// an authoritative result, or accept a partial response as a zero balance.
import { creditBand, methods, salesChart, type Branch, type Product, type Sale, type overview } from './model';
import type { Ledger, financials, reconcile } from './operations-model';
import type { RegisterSync } from './pos-sync';

type RankedProduct = Pick<Product, 'id' | 'name' | 'unit'> & { image?: string };
type Dashboard = Omit<ReturnType<typeof overview>, 'leaders'> & {
  leaders: { p: RankedProduct; qty: number; value: number }[];
};
type Finance = ReturnType<typeof financials>;
type Balance = ReturnType<typeof reconcile>;
const integer = Number.isSafeInteger;
const date = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const invalid = () => new Error('No se pudo verificar el periodo completo.');

export function serverDashboard(local: Dashboard, branch: Branch, raw: any): Dashboard {
  if (
    !integer(raw?.total) ||
    !integer(raw.count) ||
    !date(raw.date) ||
    !Array.isArray(raw.points) ||
    raw.points.length !== local.points.length ||
    !Array.isArray(raw.leaders) ||
    !Array.isArray(raw.payments)
  )
    throw invalid();
  const stats = local.stats.map((stat, i) => {
    const item = raw.stats?.[['today', 'week', 'month', 'average'][i]];
    if (!integer(item?.value) || !(item.pct === null || Number.isFinite(item.pct))) throw invalid();
    return { ...stat, value: item.value, pct: item.pct };
  });
  // Label the server calendar day even if this device uses another time zone.
  const points = local.points.map((_, i) => {
    const row = raw.points[i];
    if (!integer(row?.now) || !integer(row.previous)) throw invalid();
    const at = new Date(raw.date + 'T12:00:00');
    at.setDate(at.getDate() + i + 1 - raw.points.length);
    return { at: +at, now: row.now, previous: row.previous };
  });
  let offset = 0;
  const channels = local.payments.filter((entry) => entry.method !== creditBand.method);
  if (raw.payments.some((p: {method: string}) => p.method === creditBand.method)) channels.push(creditBand);
  if (channels.length !== raw.payments.length) throw invalid();
  const payments = channels.map((entry) => {
    const row = raw.payments.find((p: { method: string }) => p.method === entry.method);
    if (!integer(row?.value) || !Number.isFinite(row.pct)) throw invalid();
    const result = { ...entry, offset, value: row.value, pct: row.pct };
    offset += row.pct;
    return result;
  });
  if (
    stats[0].value !== raw.total ||
    points.at(-1)?.now !== raw.total ||
    payments.reduce((sum, p) => sum + p.value, 0) !== raw.total
  )
    throw invalid();
  const products = new Map(branch.products.map((p) => [p.id, p]));
  const leaders = raw.leaders.map((row: RankedProduct & { qty: number; value: number }) => {
    if (!integer(row?.id) || typeof row.name !== 'string' || !integer(row.qty) || !integer(row.value))
      throw invalid();
    // Archived products can be omitted from the employee's local catalogue.
    const p = products.get(row.id) ?? { id: row.id, name: row.name, unit: row.unit };
    return { p, qty: row.qty, value: row.value };
  });
  return { stats, points, ...salesChart(points), payments, leaders, count: raw.count, total: raw.total };
}

export function serverFinance(data: Ledger, raw: any): Finance {
  if (
    !date(raw?.from) ||
    !date(raw.to) ||
    !integer(raw.start) ||
    !integer(raw.end) ||
    raw.start >= raw.end ||
    !['count', 'revenue', 'cost', 'spending', 'waste', 'rewards', 'profit'].every((k) =>
      integer(raw[k]),
    ) ||
    !(raw.margin === null || Number.isFinite(raw.margin)) ||
    raw.profit !== raw.revenue - raw.cost - raw.spending - raw.waste - raw.rewards
  )
    throw invalid();
  return { ...raw, expenses: data.expenses.filter((e) => e.at >= raw.start && e.at < raw.end) };
}

export function serverBalance(raw: any, day: string, box: string): Balance {
  if (
    !date(raw?.today) ||
    !date(raw.date) ||
    raw.date !== (day || raw.today) ||
    raw.box !== box ||
    !integer(raw.charges) ||
    !integer(raw.credits) ||
    !methods.every((m) => integer(raw.expected?.[m]))
  )
    throw invalid();
  return { expected: raw.expected, charges: raw.charges, credits: raw.credits };
}

// Keep the same search, payment and date filters as the on-screen list. Do
// not grow the localStorage replica or publish a file until every page passed.
export async function salesPages(
  pos: RegisterSync,
  branch: string,
  current: () => boolean,
  append: (sales: Sale[]) => void,
) {
  let before: number | undefined, version: number | undefined;
  while (true) {
    const page = await pos.call('history', { export: true, before, version }, branch);
    if (
      !current() ||
      !integer(page?.version) ||
      (version !== undefined && version !== page.version) ||
      !Array.isArray(page.sales)
    )
      throw invalid();
    if (!page.sales.length) {
      if (page.before !== null) throw invalid();
      return;
    }
    for (const sale of page.sales) {
      if (!integer(sale.id) || sale.id <= 0 || (before !== undefined && sale.id >= before))
        throw invalid();
      before = sale.id;
    }
    if (page.before !== before) throw invalid();
    version = page.version;
    append(page.sales);
  }
}

// Server midnight may differ from device midnight. Also check on resume,
// since browsers throttle timers while the tab or computer sleeps.
export class LedgerDay {
  private timer?: number;
  private end = 0;
  constructor(private readonly reload: () => void) {}
  watch(end: number) {
    this.clear();
    if (!Number.isSafeInteger(end) || end <= 0) return;
    this.end = end;
    const delay = end - Date.now();
    this.timer = window.setTimeout(this.reload, delay <= 0 ? 60_000 : Math.min(90_000_000, delay + 250));
  }
  resume() {
    if (this.end && Date.now() >= this.end) {
      this.clear();
      this.reload();
    }
  }
  clear() {
    window.clearTimeout(this.timer);
    this.end = 0;
  }
}
