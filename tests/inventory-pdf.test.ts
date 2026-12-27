import { expect, test } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { categoryOptions, resolveCategory, suggestCategory } from '../src/app/inventory-categories';
import { inventoryDocument, inventoryPdf } from '../src/app/inventory-pdf';
import {
  demoTotals,
  inventoryCatalog,
  inventoryReport,
  localInsights,
  periodBounds,
} from '../src/app/inventory-model';
import { initial, branch, checkout, refund, line } from '../src/app/model';
import { preparePos } from '../src/app/pos-commands';

const filters = {
  query: '',
  order: 'most',
  category: '',
  stock: '',
  weekday: null,
  hour: null,
} as const;

test('Las categorías se reutilizan aunque tengan espacios, distinta capitalización o acentos', () => {
  const shop = branch('Centro', 1);
  const [a, b, c, d] = shop.products;
  shop.products = [a, b, c, d];
  a.category = ' Bebidas    frías  ';
  b.category = 'BEBIDAS frias';
  c.category = 'Botanas';
  d.archived = true;
  const options = categoryOptions(shop.products);
  expect(options).toEqual(['Bebidas frías', 'Botanas']);
  expect(resolveCategory(' bebidas FRÍAS ', options)).toBe('Bebidas frías');
  expect(resolveCategory('  ', options)).toBe('Sin categoría');
  expect(resolveCategory(' Útiles  escolares  ', options)).toBe('Útiles escolares');
  expect(suggestCategory('Leche de almendra', shop.products)).toBe('Bebidas frías');
  expect(suggestCategory('Leche nueva', shop.products, b.id)).toBe('Lácteos');
  expect(suggestCategory('Cinta adhesiva', shop.products)).toBe('');
  expect(
    inventoryReport(inventoryCatalog(shop), localInsights([], 7, true), {
      ...filters,
      category: 'Bebidas frías',
    }).items,
  ).toHaveLength(2);
});

test('Una asignación múltiple emite únicamente los cambios de categoría versionados de esa sucursal', () => {
  const state = initial();
  state.branches.forEach((b, i) => Object.assign(b, { remoteId: 'shop-' + i }));
  const after = structuredClone(state);
  for (const item of after.branches[0].products.slice(0, 2)) item.category = 'Ofertas';
  const commands = preparePos(state, after);
  expect(commands).toEqual(
    [1, 2].map((id) => ({
      branch: 'shop-0',
      path: 'products',
      body: { id, version: 1, category: 'Ofertas' },
    })),
  );
});

test('El PDF usa importes cobrados y netos de devoluciones, respeta el horario y pagina el ranking', async () => {
  const shop = branch('Centro', 1);
  const [a, b] = shop.products;
  const now = new Date(2026, 11, 24, 13);
  const sale = checkout(shop, shop.boxes[0], [line(a, 3), line(b, 1)], 'Efectivo', 10000);
  sale.at = new Date(2026, 11, 24, 12).getTime();
  refund(shop, sale, shop.boxes[0], new Map([[a.id, 1]]));
  const other = checkout(shop, shop.boxes[0], [line(a, 3)], 'Efectivo', 10000);
  other.at = new Date(2026, 11, 23, 13).getTime();
  const totals = demoTotals(shop.sales, 30, now);
  expect(totals).toEqual({
    credited: a.price,
    total: 5 * a.price + b.price,
    count: 2,
    average: Math.round((5 * a.price + b.price) / 2),
  });
  a.price = 6000;
  shop.products.push({ ...a, id: 100, name: 'Café ☕'.repeat(12) });
  const input = {
    catalog: inventoryCatalog(shop, now),
    now,
    info: localInsights(shop.sales, 30, true, now),
    totals,
    filters: { ...filters, weekday: 3, hour: 12 },
    days: 30,
    name: shop.name,
    demo: true,
  };
  const data = inventoryDocument(input);
  expect(data.units).toBe(3);
  expect(data.days.reduce((a, b) => a + b)).toBe(3);
  expect(data.hours.reduce((a, b) => a + b)).toBe(3);
  expect(data.items[0].sold).toBe(2);
  expect(data.totals.total).toBe(12850);
  const pdf = await PDFDocument.load(await inventoryPdf(input));
  expect(pdf.getPageCount()).toBe(3);
  expect(pdf.getTitle()).toContain('Centro');
  expect(() => inventoryDocument({ ...input, info: localInsights(shop.sales, 30, false, now) })).toThrow(
    'Plan',
  );
  const bounds = periodBounds(now, 30);
  expect(bounds.to - bounds.from).toBe(30 * 86400000);
});
