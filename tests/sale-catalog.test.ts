import { expect, test } from 'bun:test';
import { branch, day } from '../src/app/model';
import { saleCatalog } from '../src/app/sale-catalog';
import { available, dateKey } from '../src/app/phase3';

test('Caja indexa todas las páginas y respeta filtros, favoritos, reservas y lotes', () => {
  const b = branch('Centro', 1);
  const now = new Date(2026, 11, 25);
  const template = b.products[0];
  b.products = Array.from({ length: 500 }, (_, index) => ({
    ...template,
    id: index + 1,
    name: 'Café ' + (index + 1),
    category: 'Abarrotes',
    code: String(7500000000000 + index + 1),
    stock: 15,
    min: 5,
    archived: index === 1,
  }));
  b.favorites = [500, 2];
  const last = b.products[499];
  last.pickupHeld = 4;
  b.lots = [
    { id: 1, productId: last.id, code: 'OLD', expiry: dateKey(new Date(day(-1, now))), qty: 6 },
    { id: 2, productId: last.id, code: 'OK', expiry: dateKey(now), qty: 4 },
  ];
  const menu = saleCatalog(b, now);
  expect(menu.products).toHaveLength(499);
  expect(menu.stock.get(last.id)).toBe(available(b, last, dateKey(now)));
  expect(menu.low).toEqual([last]);
  expect(menu.search('cafe 500', 'abarrotes', false)).toEqual([last]);
  expect(menu.search('7500000000500', '', false)).toEqual([last]);
  expect(menu.search('', '', true)).toEqual([last]);
  expect(menu.search('', 'Limpieza', true)).toEqual([]);
  expect(menu.search('', '', false).length).toEqual(499);
  expect(saleCatalog(b, new Date(day(1, now))).stock.get(last.id)).toBe(1);
  last.pickupHeld = 12;
  expect(saleCatalog(b, now).stock.get(last.id)).toBe(0);
});
