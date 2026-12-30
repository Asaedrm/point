import { displayQty, subtotal, fromBase } from './units';
import {
  type Sale,
  type initial,
  normalized,
  money,
  credited,
  remaining,
  day,
  sampleSales,
} from './model';
import { financials, ledger } from './operations-model';
import { available, dateKey } from './phase3';
import { forecast, finished } from './growth-model';
import { orderCode } from '../../wallet/src/market';

export type Answer = { text: string; details: string[]; link?: string; action?: string };
export const prompts = [
  '¿Cuánto gané este mes?',
  '¿Qué debo comprar esta semana?',
  '¿Qué se vendió más hoy?',
  '¿Qué está por vencer?',
  '¿Qué sucursal vende más?',
  '¿Cuánto tengo por cobrar?',
];

// Local mock. Supported questions use concrete register data. The free text
// never leaves this component and is not written into the audit trail.
export function ask(
  state: ReturnType<typeof initial>,
  history: Sale[],
  question: string,
  now = new Date(),
): Answer {
  const q = normalized(question);
  const b = state.branches[state.active],
    data = ledger(b, state.anchor);
  const items = b.products.filter((p) => !p.archived);
  const month = /\bmes\b|mensual/.test(q),
    week = /semana/.test(q),
    yesterday = /ayer/.test(q);
  const period = month ? 'este mes' : week ? 'esta semana' : yesterday ? 'ayer' : 'hoy';
  const start = day(
    month ? 1 - now.getDate() : week ? -((now.getDay() + 6) % 7) : yesterday ? -1 : 0,
    now,
  );
  const end = day(yesterday ? 0 : 1, now);
  const within = (s: Sale) => s.at >= start && s.at < end && !s.returned;
  const sales = history.filter(within);
  const net = (list: Sale[]) => list.reduce((t, s) => t + s.total - credited(s), 0);
  const answer = (text: string, details: string[], link: string, action: string) => ({
    text,
    details,
    link,
    action,
  });

  if (/sucursal|tiendas/.test(q)) {
    const rows = state.branches
      .map((branch, i) => {
        const all =
          state.active === i ? history : [...branch.sales, ...sampleSales(branch, state.anchor)];
        return { name: branch.name, total: net(all.filter(within)) };
      })
      .sort((a, b) => b.total - a.total);
    const ranking = rows.map((r) => r.name + ' · ' + money(r.total));
    const text = rows[0]?.total
      ? 'Ventas netas por sucursal ' + period + ', de mayor a menor.'
      : 'No se registraron ventas netas ' + period + '.';
    return state.team.find((e) => e.id === state.operator)?.role === 'Propietario'
      ? answer(text, ranking, 'propietario', 'Ver sucursales')
      : { text: 'Solo el propietario puede comparar sucursales.', details: [] };
  }
  if (/gan[ea]|utilidad|rentab|beneficio|gasto|margen/.test(q)) {
    const result = financials(b, history, data, month, yesterday ? new Date(day(-1, now)) : now);
    if (week && !month && !yesterday) {
      for (let n = -1; day(n, now) >= start; n--) {
        const other = financials(b, history, data, false, new Date(day(n, now)));
        for (const field of ['profit', 'revenue', 'cost', 'spending', 'waste', 'rewards'] as const)
          result[field] += other[field];
      }
    }
    return answer(
      'La utilidad estimada ' + period + ' es de ' + money(result.profit) + '.',
      [
        'Ventas netas · ' + money(result.revenue),
        'Costo de lo vendido · ' + money(result.cost),
        'Gastos · ' + money(result.spending),
        'Mermas · ' + money(result.waste),
        'Costo de canjes · ' + money(result.rewards),
      ],
      'finanzas',
      'Revisar finanzas',
    );
  }
  if (/cadu|venc|merma|lote/.test(q) && !/apartad/.test(q)) {
    const today = dateKey(now),
      soon = dateKey(new Date(day(7, now)));
    const lots = (b.lots ?? [])
      .filter((l) => l.qty > 0 && l.expiry <= soon)
      .sort((a, b) => a.expiry.localeCompare(b.expiry));
    return answer(
      lots.length
        ? 'Revisa estos lotes vencidos o que caducan en los próximos 7 días.'
        : 'No hay lotes registrados con caducidad vencida o próxima en 7 días.',
      lots
        .slice(0, 5)
        .map(
          (l) =>
            l.code +
            ' · ' +
            b.products.find((p) => p.id === l.productId)?.name +
            ' · ' +
            displayQty(b.products.find((p) => p.id === l.productId) ?? {}, l.qty) +
            ' · ' +
            (l.expiry < today ? 'Vencido' : l.expiry),
        ),
      'lotes',
      'Revisar lotes',
    );
  }
  if (/apartad|abono|por cobrar|deben/.test(q)) {
    const active = (b.layaways ?? []).filter((l) => l.status === 'Activo');
    return answer(
      'Quedan ' + money(active.reduce((a, l) => a + l.total - l.paid, 0)) + ' por cobrar en apartados.',
      active.slice(0, 5).map((l) => 'A' + l.id + ' · ' + money(l.total - l.paid) + ' · ' + l.due),
      'apartados',
      'Ver apartados',
    );
  }
  if (/whats|pedid|en linea/.test(q)) {
    const pending = (b.customerOrders ?? []).filter((o) => !finished(o));
    return answer(
      'Pedidos abiertos por ' +
        money(pending.reduce((t, r) => t + r.total, 0)) +
        '. Se suman a las ventas cuando se cobran.',
      pending
        .slice(0, 5)
        .map(
          (o) =>
            (o.externalId ? orderCode(o.externalId) : 'P' + o.id) +
            ' · ' +
            o.channel +
            ' · ' +
            o.status +
            ' · ' +
            money(o.total),
        ),
      'pedidos',
      'Atender pedidos',
    );
  }
  if (/compr|pedir|repon|reabaste|agot|surt|faltar/.test(q)) {
    const days = month || /30/.test(q) ? 30 : /14/.test(q) ? 14 : 7;
    const rows = forecast(b, history, data, days, now).filter((r) => r.suggested);
    return answer(
      rows.length
        ? 'Para los próximos ' +
            days +
            ' días sugiero empezar por estos productos. Desconté existencias vigentes y compras en camino de la demanda estimada con 14 días de ventas netas.'
        : 'El inventario y las compras pendientes cubren la demanda estimada para ' + days + ' días.',
      rows
        .slice(0, 5)
        .map(
          (r) =>
            r.p.name +
            ' · Pedir ' +
            displayQty(r.p, r.suggested) +
            (r.p.unit ? ' · ' : ' uds. · ') +
            displayQty(r.p, r.stock) +
            ' disponibles',
        ),
      'reabastecimiento',
      'Revisar sugerencias',
    );
  }
  if (/precio|perdid/.test(q)) {
    const list = items
      .filter((p) => p.cost >= p.price)
      .sort((a, b) => a.price - a.cost - (b.price - b.cost));
    return answer(
      list.length
        ? 'Estos precios de lista están al costo o por debajo.'
        : 'Todos los productos activos tienen un precio de lista superior al costo.',
      list.slice(0, 5).map((p) => p.name + ' · Costo ' + money(p.cost) + ' · Precio ' + money(p.price)),
      'inventario',
      'Ver precios',
    );
  }
  if (/sin vend|no (se )?(ha[n]? )?vend|sin rotacion|estancad|dejar de vend/.test(q)) {
    const days = Math.min(60, Math.max(1, Number(q.match(/(\d+) dias?/)?.[1] ?? 30)));
    const since = day(1 - days, now);
    const seen = new Set<number>();
    for (const s of history)
      if (s.at >= since && s.at < day(1, now) && !s.returned)
        for (const l of s.lines) if (remaining(s, l) > 0) seen.add(l.id);
    const idle = items
      .filter((p) => available(b, p) > 0 && !seen.has(p.id))
      .sort((a, c) => subtotal(c, available(b, c), c.cost) - subtotal(a, available(b, a), a.cost));
    return answer(
      'Hay ' +
        idle.length +
        ' productos con stock y sin ventas netas registradas en los últimos ' +
        days +
        ' días.',
      idle
        .slice(0, 5)
        .map(
          (p) =>
            p.name +
            ' · ' +
            displayQty(p, available(b, p)) +
            (p.unit ? ' · ' : ' uds. · ') +
            money(subtotal(p, available(b, p), p.cost)) +
            ' al costo',
        ),
      'inventario',
      'Revisar inventario',
    );
  }
  if (/existenc|quedan|stock|inventario/.test(q) || (/tengo/.test(q) && !/vend|vent|factur/.test(q))) {
    const list = items.filter((p) =>
      normalized(p.name)
        .split(' ')
        .some((w) => w.length >= 4 && q.includes(w)),
    );
    const low = items
      .filter((p) => available(b, p) <= p.min)
      .sort((a, other) => fromBase(a, available(b, a)) - fromBase(other, available(b, other)));
    return answer(
      list.length
        ? 'Existencias vigentes de los productos que coinciden.'
        : 'Productos con stock bajo o agotado en esta sucursal · ' + low.length + '.',
      (list.length ? list : low)
        .slice(0, 5)
        .map(
          (p) =>
            p.name +
            ' · ' +
            displayQty(p, available(b, p)) +
            ' disponibles · Mínimo ' +
            displayQty(p, p.min),
        ),
      'inventario',
      'Ver inventario',
    );
  }
  if (/vend|vent|ingreso|ticket|factur|cobr|rotacion|popular/.test(q)) {
    const totals = new Map<number, Sale['lines'][number]>();
    for (const s of sales)
      for (const l of s.lines)
        totals.set(l.id, { ...l, qty: (totals.get(l.id)?.qty ?? 0) + remaining(s, l) });
    const top = [...totals.values()]
      .filter((l) => l.qty > 0)
      .sort((a, b) => fromBase(b, b.qty) - fromBase(a, a.qty));
    return answer(
      'Ventas netas ' +
        period +
        ' de ' +
        money(net(sales)) +
        ' en ' +
        sales.length +
        ' ' +
        (sales.length === 1 ? 'ticket' : 'tickets') +
        '.' +
        (top.length ? ' Estos productos lideran en unidades.' : ''),
      top.slice(0, 5).map((l) => l.name + ' · ' + displayQty(l, l.qty) + (l.unit ? '' : ' uds.')),
      'ventas',
      'Ver ventas',
    );
  }
  return {
    text: 'No pude relacionar esa pregunta con los datos de la tienda. Prueba una de estas consultas.',
    details: prompts.slice(0, 3),
  };
}
