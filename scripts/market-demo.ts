import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import {
  sanitizeStore,
  makeOrder,
  stages,
  type Storefront,
  type RemoteOrder,
} from '../wallet/src/market';
type DemoStore = { code: string; store: Storefront; orders: RemoteOrder[] };
// Shares demo snapshots and orders between the test clients.
export function marketDemo(file: string, base: string) {
  const data: Record<string, DemoStore> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const hosted = process.env.POINT_WALLET_HOSTED === '1';
  const persist = () => {
    writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
    renameSync(file + '.tmp', file);
  };
  return function handle(path: string, body: any) {
    const { merchant, id, code, status } = body;
    if (path === '/mock/store' || path === '/mock/place' || path === '/mock/track') {
      const item = Object.values(data).find((d) => d.code === code);
      if (!item) return null;
      if (path === '/mock/store') return item.store;
      if (!/^[a-f0-9]{32}$/.test(id)) throw Error();
      const prev = item.orders.find((o) => o.id === id);
      if (prev || path === '/mock/track') return prev ?? null;
      if (hosted && item.orders.length >= 500) throw Error();
      try {
        const order = makeOrder(item.store, body);
        item.orders.unshift(order);
        persist();
        return order;
      } catch {
        return { changed: true };
      }
    }
    if (!/^[0-9a-f]{32}-\d{1,6}$/.test(merchant)) throw Error();
    const shop = data[merchant];
    if (path === '/mock/publish') {
      if (hosted && !shop && Object.keys(data).length >= 250) throw Error();
      const store = sanitizeStore(body.store);
      const code = shop?.code ?? crypto.randomUUID().replaceAll('-', '');
      data[merchant] = { code, store, orders: shop?.orders ?? [] };
      persist();
      return { code, url: base + '#tienda/' + code };
    }
    if (path === '/mock/orders') return { orders: shop?.orders ?? [] };
    const order = shop?.orders.find((o) => o.id === id);
    if (!order || !stages.includes(status)) throw Error();
    if (order.status !== status) {
      if (
        ['Entregado', 'Cancelado'].includes(order.status) ||
        stages.indexOf(status) < stages.indexOf(order.status)
      )
        throw Error();
      order.status = status;
      persist();
    }
    return { ok: true };
  };
}
