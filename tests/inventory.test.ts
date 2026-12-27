import { expect, test } from 'bun:test';
import {
  inventoryCatalog,
  inventoryReport,
  localInsights,
  hourRange,
  type InventoryInsights,
} from '../src/app/inventory-model';
import { branch, checkout, day, line, refund, type Sale } from '../src/app/model';
import { available, addLot, dateKey } from '../src/app/phase3';

const filters = {
  query: '',
  category: '',
  stock: '',
  order: 'most',
  weekday: null,
  hour: null,
} as const;

test('El ranking descuenta devoluciones, excluye tickets fuera del periodo e incluye productos sin venta', () => {
  const shop = branch('Centro', 1);
  const now = new Date(2026, 11, 27, 23, 59);
  const [a, b, c, d] = shop.products;
  shop.products = [a, b, c, d];
  const sell = (product: typeof a, qty: number, at: number): Sale => {
    const sale = checkout(shop, shop.boxes[0], [line(product, qty)], 'Efectivo', 100000);
    sale.at = at;
    return sale;
  };
  refund(shop, sell(a, 3, day(-6, now)), shop.boxes[0], new Map([[a.id, 1]]));
  refund(shop, sell(a, 4, +now), shop.boxes[0]);
  sell(a, 5, day(-6, now) - 1);
  sell(d, 2, +now + 1);
  sell(c, 4, +now);
  c.archived = true;
  sell(b, 3, +now);
  const insights = localInsights(shop.sales, 7, true, now);
  const catalog = inventoryCatalog(shop, now);
  const report = inventoryReport(catalog, insights, filters);
  expect(report.items.map(({ product, sold }) => [product.id, sold])).toEqual([
    [b.id, 3],
    [a.id, 2],
    [d.id, 0],
  ]);
  expect(report.days).toEqual([2, 0, 0, 0, 0, 0, 3]);
  expect(report.hours[0]).toBe(2);
  expect(report.hours[23]).toBe(3);
  expect(hourRange(23)).toBe('23:00 – 00:00');
  expect(report.units).toBe(5);
  expect(
    inventoryReport(catalog, insights, { ...filters, order: 'least' }).items.map((row) => row.sold),
  ).toEqual([0, 2, 3]);
  expect(shop.products.map((p) => p.id)).toEqual([a.id, b.id, c.id, d.id]);
});

test('Día y hora se cruzan con categoría, búsqueda, stock y las existencias vigentes', () => {
  const shop = branch('Centro', 1);
  const [a, b, c, d] = shop.products;
  shop.products = [a, b, c, d];
  addLot(shop, a.id, 'Vencido', dateKey(new Date(day(-1))), a.stock);
  addLot(shop, d.id, 'Vigente', dateKey(), d.stock);
  const insights: InventoryInsights = {
    plan: 'Pro',
    advanced: true,
    rows: [
      { id: a.id, qty: 3, weekday: 4, hour: 9 },
      { id: d.id, qty: 1, weekday: 4, hour: 9 },
      { id: a.id, qty: 2, weekday: 5, hour: 9 },
      { id: d.id, qty: 5, weekday: 4, hour: 12 },
      { id: c.id, qty: 40, weekday: 4, hour: 9 },
      { id: b.id, qty: 3, weekday: 4, hour: 9 },
      { id: 999, qty: 900, weekday: 4, hour: 9 },
    ],
  };
  const catalog = inventoryCatalog(shop);
  expect(catalog.map((p) => p.available)).toEqual(shop.products.map((p) => available(shop, p)));
  const slice = { ...filters, category: 'Bebidas', weekday: 4, hour: 9 };
  const report = inventoryReport(catalog, insights, slice);
  expect(report.items.map((row) => row.sold)).toEqual([3, 1]);
  expect(report.units).toBe(4);
  expect(report.days).toEqual([0, 0, 0, 0, 4, 2, 0]);
  expect(report.hours[12]).toBe(5);
  expect(inventoryReport(catalog, insights, { ...slice, stock: 'zero' }).units).toBe(3);
  expect(inventoryReport(catalog, insights, { ...slice, query: d.code }).units).toBe(1);
  expect(
    inventoryReport(catalog, insights, { ...filters, query: 'lacteos', stock: 'low' }).items[0].product
      .id,
  ).toBe(b.id);
});

test('Esencial muestra el total por producto sin desglosar horarios ni aplicar filtros previos de Pro', () => {
  const shop = branch('Centro', 1);
  const sale = checkout(shop, shop.boxes[0], [line(shop.products[0])], 'Efectivo', 10000);
  const basic = localInsights([sale], 7, false);
  expect(basic.rows).toEqual([{ id: 1, qty: 1 }]);
  const report = inventoryReport(inventoryCatalog(shop), basic, { ...filters, weekday: 4, hour: 9 });
  expect(report.units).toBe(1);
  expect(report.maxDay).toBe(0);
  expect(report.maxHour).toBe(0);
});
