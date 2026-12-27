import { categoryKey, categoryOptions } from './inventory-categories';
import { inventoryCatalog } from './inventory-model';
import { type Branch, normalized, type Product } from './model';
import { dateKey } from './phase3';

// One index per committed branch snapshot and date. The scanner searches the
// whole catalog even when the grid only displays the first screen of results.
export function saleCatalog(shop: Branch, now = new Date()) {
  const rows = inventoryCatalog(shop, now);
  const products = rows.map((r) => r.product);
  const categories = categoryOptions(products);
  const low = rows
    .filter((r) => r.available <= r.product.min)
    .sort((a, b) => a.available - b.available)
    .map((r) => r.product);
  const stock = new Map(rows.map((r) => [r.product.id, r.available]));
  const favorites = new Set(shop.favorites);
  let last: { query: string; category: string; starred: boolean; items: Product[] } | undefined;
  return {
    shop,
    date: dateKey(now),
    products,
    categories,
    low,
    stock,
    favorites,
    search(query: string, category: string, starred: boolean) {
      if (last && last.query === query && last.category === category && last.starred === starred)
        return last.items;
      const q = normalized(query);
      const filter = category && categoryKey(category);
      const items =
        !q && !filter && !starred
          ? products
          : rows
              .filter(
                ({ product: p, search }) =>
                  (!starred || favorites.has(p.id)) &&
                  (!filter || categoryKey(p.category) === filter) &&
                  (!q || search.includes(q)),
              )
              .map((r) => r.product);
      last = { query, category, starred, items };
      return items;
    },
  };
}
