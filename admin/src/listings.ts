import { inventory, merchants, type Sale, type Merchant, type Report } from './data';
import { money, number, stamp, normalize, change } from './format';

export type Area =
  | 'resumen'
  | 'comercios'
  | 'ventas'
  | 'pedidos'
  | 'wallet'
  | 'inventario'
  | 'suscripciones'
  | 'crecimiento';
export const names = new Map(merchants.map((m) => [m.id, m.name]));
export type Wallet = { id: string; tickets: Sale[]; amount: number };
export type Info = { store: Merchant } | { sale: Sale } | { wallet: Wallet };
type Row = {
  label: string;
  detail: string;
  values: string[];
  badge?: string;
  info?: Info;
  filter?: string;
  search?: string;
  index?: string;
};
export type Listing = {
  title: string;
  headers: string[];
  rows: Row[];
  filter?: string;
  placeholder: string;
};

export function wallets(sales: Sale[]) {
  const accounts = new Map<string, Wallet>();
  for (const s of sales) {
    if (!s.walletId || s.status === 'Devuelta') continue;
    const id = s.walletId;
    const account = accounts.get(id) ?? { id, amount: 0, tickets: [] };
    account.tickets.push(s);
    account.amount += s.total;
    accounts.set(id, account);
  }
  return [...accounts.values()];
}

export function stock(merchantId: string) {
  return inventory.filter((item) => !merchantId || item.merchantId === merchantId);
}

export function matches(row: Row, term: string) {
  if (!term) return true;
  row.index ??= normalize([row.label, row.detail, ...row.values, row.badge, row.search].join(' '));
  return row.index.includes(term);
}

export function listing(area: Area, data: Report, merchantId: string): Listing {
  const { byMerchant, current } = data;
  switch (area) {
    case 'crecimiento': {
      return {
        title: 'Adopción por comercio',
        headers: [
          'Comercio',
          'Ventas vs. anterior',
          'Usuarios de Wallet',
          'Ventas con Wallet',
          'Ventas por pedido',
        ],
        placeholder: 'Buscar comercio o ciudad',
        rows: byMerchant.map((store) => {
          const c = store.current;
          const share = (n: number) =>
            c.transactions ? ((n * 100) / c.transactions).toFixed(1) + '%' : '—';
          const growth = change(c.volume, store.previous.volume);
          return {
            label: store.name,
            detail: store.city,
            info: { store },
            values: [
              growth === null ? 'Nuevo' : growth + '%',
              number(c.wallets),
              share(c.walletTickets),
              share(c.orders),
            ],
          };
        }),
      };
    }
    case 'comercios':
    case 'resumen':
    case 'suscripciones': {
      const plans = area === 'suscripciones';
      return {
        title: plans ? 'Planes por comercio' : 'Directorio de comercios',
        headers: plans
          ? ['Comercio', 'Plan', 'Cuota mensual', 'Ingreso mensual', 'Estado']
          : ['Comercio', 'Sucursales', 'Cajas', 'Transacciones', 'Ventas netas', 'Estado'],
        placeholder: 'Buscar comercio o ciudad',
        filter: plans ? 'Todos los planes' : 'Todos los estados',
        rows: byMerchant.map((store) => ({
          label: store.name,
          detail: store.city,
          values: plans
            ? [store.plan, money(store.fee), money(store.current.mrr)]
            : [
                number(store.branches),
                number(store.tills),
                number(store.current.transactions),
                money(store.current.volume),
              ],
          badge: store.suspended ? 'Suspendido' : 'Activo',
          filter: plans ? store.plan : store.suspended ? 'Suspendido' : 'Activo',
          info: { store },
          search: store.id + ' ' + store.owner,
        })),
      };
    }
    case 'ventas':
    case 'pedidos': {
      const orders = area === 'pedidos';
      return {
        title: orders ? 'Historial de pedidos cobrados' : 'Historial de ventas',
        headers: [
          orders ? 'Pedido' : 'Ticket',
          'Comercio',
          'Sucursal',
          'Canal',
          'Pago',
          'Importe',
          'Estado',
        ],
        placeholder: 'Buscar folio o comercio',
        filter: orders ? 'Todos los canales' : 'Todos los pagos',
        rows: current.sales
          .filter((s) => !orders || s.orderId)
          .map((s) => ({
            label: orders ? s.orderId! : s.id,
            detail: stamp(s.at),
            values: [names.get(s.merchantId)!, s.branch, s.channel, s.method, money(s.total)],
            badge: s.status,
            filter: orders ? s.channel : s.method,
            info: { sale: s },
            search: [s.walletId, s.id, s.orderId, s.till].join(' '),
          })),
      };
    }
    case 'wallet': {
      return {
        title: 'Usuarios activos',
        headers: ['Wallet', 'Último comercio', 'Tickets', 'Compras', 'Ticket promedio'],
        placeholder: 'Buscar Wallet o comercio',
        rows: wallets(current.sales).map((w) => ({
          label: w.id,
          detail: stamp(w.tickets[0].at),
          values: [
            names.get(w.tickets[0].merchantId)!,
            number(w.tickets.length),
            money(w.amount),
            money(w.amount / w.tickets.length),
          ],
          info: { wallet: w },
        })),
      };
    }
    case 'inventario': {
      return {
        title: 'Existencias por sucursal',
        headers: ['Producto', 'Comercio', 'Sucursal', 'Unidades', 'Mínimo', 'Costo total', 'Estado'],
        placeholder: 'Buscar producto o SKU',
        filter: 'Todos los estados',
        rows: stock(merchantId)
          .sort((a, b) => a.stock - b.stock)
          .map((item) => {
            const badge =
              item.stock === 0 ? 'Agotado' : item.stock <= item.min ? 'Stock bajo' : 'Disponible';
            return {
              label: item.product,
              detail: item.sku,
              values: [
                names.get(item.merchantId)!,
                item.branch,
                number(item.stock),
                number(item.min),
                money(item.cost * item.stock),
              ],
              filter: badge,
              badge,
            };
          }),
      };
    }
  }
}

export function highlights(data: Report, merchantId: string) {
  const { current, byMerchant } = data;
  const items = stock(merchantId);
  const online = current.channels.slice(1);
  return {
    comercios: [
      ['Comercios registrados', number(byMerchant.length)],
      ['Sucursales', number(byMerchant.reduce((total, m) => total + m.branches, 0))],
      ['Cajas registradas', number(byMerchant.reduce((total, m) => total + m.tills, 0))],
      ['Suspendidos', number(byMerchant.length - current.active)],
    ],
    pedidos: [
      ['Pedidos cobrados', number(current.orders)],
      ['Importe de pedidos', money(online.reduce((sum, c) => sum + c.amount, 0))],
      ...online.map((c) => [c.name, number(c.count)]),
    ],
    wallet: [
      ['Usuarios activos', number(current.wallets)],
      ['Tickets en Wallet', number(current.walletTickets)],
      [
        'Adopción en ventas',
        ((100 * current.walletTickets) / (current.transactions || 1)).toFixed(1) + '%',
      ],
      ['Tickets por usuario', (current.walletTickets / (current.wallets || 1)).toFixed(1)],
    ],
    inventario: [
      ['Unidades', number(items.reduce((sum, i) => sum + i.stock, 0))],
      ['Valor a costo', money(items.reduce((sum, i) => sum + i.stock * i.cost, 0))],
      ['Stock bajo', number(items.filter((i) => i.stock > 0 && i.stock <= i.min).length)],
      ['Agotados', number(items.filter((i) => i.stock === 0).length)],
    ],
  };
}

export function ranking(data: Report) {
  return data.byMerchant.slice(0, 5).map((store) => ({
    store,
    delta: change(store.current.volume, store.previous.volume),
  }));
}
