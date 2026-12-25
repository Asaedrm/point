// Public storefront snapshot: no cost, private inventory fields, or buyer profile.
export type Listing = {
  id: number;
  name: string;
  price: number;
  stock: number;
  category: string;
  image?: string;
  offers?: { min: number; percent: number }[];
};
export type Storefront = { name: string; open: boolean; pickup: string; products: Listing[] };
export type RemoteOrder = {
  id: string;
  at: number;
  channel: 'WhatsApp' | 'Tienda en línea';
  lines: { id: number; qty: number; price: number; name: string }[];
  status: string;
};
export const stages = ['Nuevo', 'En preparación', 'Listo', 'Entregado', 'Cancelado'];
export function offerPrice(p: Listing, qty: number) {
  const off = (p.offers ?? []).reduce((best, o) => (o.min <= qty ? Math.max(best, o.percent) : best), 0);
  return Math.max(1, Math.round((p.price * (100 - off)) / 100));
}
export const orderTotal = (lines: RemoteOrder['lines']) =>
  lines.reduce((n, l) => n + l.qty * l.price, 0);
export const orderCode = (id: string) => id.slice(0, 8).toUpperCase();
export function sanitizeStore(data: Storefront): Storefront {
  const number = (n: number, min = 1) => Number.isSafeInteger(n) && n >= min;
  const string = (s: string, max = 100) => typeof s === 'string' && s.length <= max;
  if (
    !data ||
    !string(data.name) ||
    !data.name.trim() ||
    !string(data.pickup, 200) ||
    typeof data.open !== 'boolean' ||
    !Array.isArray(data.products) ||
    data.products.length > 500
  )
    throw Error('Catálogo inválido');
  const seen = new Set<number>();
  const products = data.products.map((p) => {
    if (
      !number(p.id) ||
      seen.has(p.id) ||
      !string(p.name) ||
      !p.name.trim() ||
      !number(p.stock, 0) ||
      !number(p.price) ||
      !string(p.category)
    )
      throw Error('Producto inválido');
    seen.add(p.id);
    const offers = (p.offers ?? []).map(({ min, percent }) => {
      if (!number(min) || !number(percent) || percent > 99) throw Error('Oferta inválida');
      return { min, percent };
    });
    return {
      id: p.id,
      name: p.name,
      category: p.category,
      stock: p.stock,
      price: p.price,
      offers,
      ...(p.image && /^(?:[1-9]|1[0-9]|20)\.png$/.test(p.image) ? { image: p.image } : {}),
    };
  });
  return { name: data.name, pickup: data.pickup, open: data.open, products };
}
export function makeOrder(
  store: Storefront,
  draft: Pick<RemoteOrder, 'id' | 'lines' | 'channel'>,
): RemoteOrder {
  if (
    !store.open ||
    !Array.isArray(draft.lines) ||
    !draft.lines.length ||
    draft.lines.length > store.products.length ||
    !['WhatsApp', 'Tienda en línea'].includes(draft.channel) ||
    !/^\w{32}$/.test(draft.id)
  )
    throw Error('Pedido inválido');
  const seen = new Set<number>();
  const lines = draft.lines.map(({ id, qty, price }) => {
    const p = store.products.find((x) => x.id === id);
    if (
      !p ||
      seen.has(id) ||
      !Number.isSafeInteger(qty) ||
      qty <= 0 ||
      qty > p.stock ||
      price !== offerPrice(p, qty)
    )
      throw Error('Catálogo actualizado');
    seen.add(id);
    return { id, qty, price, name: p.name };
  });
  if (!Number.isSafeInteger(orderTotal(lines))) throw Error('Importe inválido');
  return { id: draft.id, at: Date.now(), status: 'Nuevo', channel: draft.channel, lines };
}
