import { fromBase } from './units';
import { credited, day, normalized, remaining, type Branch, type Product, type Sale } from './model';
import { categoryKey } from './inventory-categories';
import { dateKey } from './phase3';

export type InventoryOrder = 'catalog' | 'most' | 'least';
export type InventoryInsights = {
  plan: 'Esencial' | 'Pro' | 'Plus';
  advanced: boolean;
  rows: { id: number; qty: number; weekday?: number; hour?: number }[];
};

export const weekdays = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
export const hourLabel = (hour: number) => String(hour % 24).padStart(2, '0') + ':00';
export const hourRange = (hour: number) => hourLabel(hour) + ' – ' + hourLabel(hour + 1);

// Demo and offline estimates only. A synchronized register gets totals from the
// entire branch history, which can be longer than its downloaded receipt list.
export function localInsights(
  sales: Sale[],
  days: number,
  demo: boolean,
  now = new Date(),
): InventoryInsights {
  const from = day(1 - days, now);
  const rows: InventoryInsights['rows'] = [];
  for (const sale of sales) {
    if (sale.returned || sale.at < from || sale.at > +now) continue;
    const at = new Date(sale.at);
    const time = demo ? { weekday: (at.getDay() + 6) % 7, hour: at.getHours() } : {};
    for (const line of sale.lines) {
      const qty = remaining(sale, line);
      if (qty > 0) rows.push({ id: line.id, qty, ...time });
    }
  }
  return { plan: demo ? 'Plus' : 'Esencial', advanced: demo, rows };
}

export function inventoryCatalog(shop: Branch, today = new Date()) {
  const expired = new Map<number, number>();
  const todayKey = dateKey(today);
  for (const lot of shop.lots ?? []) {
    if (lot.expiry < todayKey) expired.set(lot.productId, (expired.get(lot.productId) ?? 0) + lot.qty);
  }
  return shop.products
    .filter((p) => !p.archived)
    .map((product) => ({
      product,
      available: Math.max(0, product.stock - (product.pickupHeld ?? 0) - (expired.get(product.id) ?? 0)),
      search: normalized(product.name + ' ' + product.code + ' ' + product.category),
    }));
}

export type Filters = {
  query: string;
  category: string;
  stock: string;
  order: InventoryOrder;
  weekday: number | null;
  hour: number | null;
};

const byName = new Intl.Collator('es-MX', { numeric: true });
const tie = (a: Product, b: Product) => byName.compare(a.name, b.name) || a.id - b.id;

export function inventoryReport(
  catalog: ReturnType<typeof inventoryCatalog>,
  insights: InventoryInsights,
  filters: Filters,
) {
  const { query, category, stock, order } = filters;
  const term = normalized(query);
  const filterKey = category && categoryKey(category);
  const items = catalog
    .filter(
      ({ product, available, search }) =>
        (!filterKey || categoryKey(product.category) === filterKey) &&
        (!stock ||
          (stock === 'low' && available <= product.min) ||
          (stock === 'zero' && available === 0) ||
          (stock === 'uncoded' && !product.code) ||
          (stock === 'bulk' && !!product.unit) ||
          stock === (product.unit ?? 'piece')) &&
        search.includes(term),
    )
    .map(({ product, available }) => ({ product, available, sold: 0 }));
  const byId = new Map(items.map((item) => [item.product.id, item]));
  const days = Array<number>(7).fill(0);
  const hours = Array<number>(24).fill(0);
  // Never add grams, millilitres and pieces. For mixed selections, chart the
  // number of distinct products sold in each interval instead.
  const kinds = new Set(items.map((i) => i.product.unit ?? 'piece'));
  const mixed = kinds.size > 1;
  const unit = mixed ? undefined : items[0]?.product.unit;
  const dayProducts = new Set<number>();
  const hourProducts = new Set<number>();
  let units = 0;
  for (const row of insights.rows) {
    const item = byId.get(row.id);
    if (!item) continue;
    if (insights.advanced) {
      const { weekday, hour } = row;
      if (weekday === undefined || hour === undefined) continue;
      const sameDay = filters.weekday === null || filters.weekday === weekday;
      const sameHour = filters.hour === null || filters.hour === hour;
      // Each chart responds to the other, keeping all its own options selectable.
      if (mixed) {
        const dayKey = row.id * 7 + weekday,
          hourKey = row.id * 24 + hour;
        if (sameDay && row.qty > 0 && !hourProducts.has(hourKey)) {
          hourProducts.add(hourKey);
          hours[hour]++;
        }
        if (sameHour && row.qty > 0 && !dayProducts.has(dayKey)) {
          dayProducts.add(dayKey);
          days[weekday]++;
        }
      } else {
        if (sameDay) hours[hour] += row.qty;
        if (sameHour) days[weekday] += row.qty;
      }
      if (!sameDay || !sameHour) continue;
    }
    item.sold += row.qty;
    if (!mixed) units += row.qty;
  }
  if (order !== 'catalog') {
    const direction = order === 'most' ? -1 : 1;
    items.sort(
      (a, b) =>
        direction * (fromBase(a.product, a.sold) - fromBase(b.product, b.sold)) ||
        tie(a.product, b.product),
    );
  }
  if (unit) {
    units /= 1000;
    days.forEach((value, i) => (days[i] = value / 1000));
    hours.forEach((value, i) => (hours[i] = value / 1000));
  }
  if (mixed) units = items.filter((i) => i.sold > 0).length;
  return {
    items,
    units,
    mixed,
    unit,
    days,
    hours,
    maxDay: Math.max(...days),
    maxHour: Math.max(...hours),
  };
}

export type BranchTotals = {
  count: number;
  total: number;
  credited: number;
  average: number;
};

export function periodBounds(now: Date, days: number) {
  // Mirror the server's fixed UTC offset over the whole reporting period.
  const offset = -now.getTimezoneOffset();
  const date = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const to = date + 86400000 - offset * 60000;
  return { from: to - days * 86400000, to, offset };
}

// Demo only. Never calculate company revenue from today's catalog prices,
// nor from the partial local copy of a connected store.
export function demoTotals(history: Sale[], days: number, now: Date): BranchTotals {
  let total = 0,
    returned = 0,
    count = 0;
  const from = day(1 - days, now);
  for (const sale of history) {
    if (sale.at < from || sale.at > +now) continue;
    const refund = credited(sale);
    returned += refund;
    if (sale.total > refund) count++;
    total += sale.total - refund;
  }
  return { count, total, credited: returned, average: count ? Math.round(total / count) : 0 };
}
