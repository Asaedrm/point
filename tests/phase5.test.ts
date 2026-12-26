import { test, expect } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { initial, readRegister, day, refund, checkout } from '../src/app/model';
import { addLot, dateKey, priced, allowed } from '../src/app/phase3';
import {
  createQuote,
  statusOf,
  review,
  saleItems,
  toggleFavorite,
  sameBasket,
} from '../src/app/quotes-model';
import { quotePdf } from '../src/app/quote-pdf';
import { byBarcode, setCount, reviewCount, applyCount, forgetCount } from '../src/app/stocktake-model';
import { barcode, labelPlan, labelsPdf } from '../src/app/labels';

test('Favoritos y cotizaciones aislados por sucursal, sin datos de caja ni movimiento de stock', async () => {
  const s = initial(),
    [b, other] = s.branches,
    p = b.products[0];
  toggleFavorite(b, p.id);
  expect(other.favorites).toBeUndefined();
  const lines = b.products.filter((p) => p.stock).map((p) => priced(b, p));
  const doc = createQuote(b, lines, 7);
  expect(b.sales.length).toBe(0);
  expect(p.stock).toBe(62);
  expect(statusOf(doc, day(7))).toBe('Vigente');
  expect(statusOf(doc, day(8))).toBe('Vencida');
  expect(JSON.stringify(doc)).not.toMatch(/cost|wallet|allocations/);
  const loaded = readRegister(JSON.stringify(s));
  expect(loaded.branches[0].favorites).toEqual([p.id]);
  expect(other.quotes).toBeUndefined();
  expect((await PDFDocument.load(await quotePdf(doc))).getPageCount()).toBe(2);
  expect(() => createQuote(b, lines, 0)).toThrow();
});
test('Repetición neta, revisión de promociones, precio y existencias', () => {
  const b = initial().branches[0],
    [p, m] = b.products;
  const sale = checkout(b, b.boxes[0], [priced(b, p, 3), priced(b, m)], 'Efectivo', 10000);
  refund(b, sale, b.boxes[0], new Map([[p.id, 1]]));
  const source = saleItems(sale);
  expect(source[0].qty).toBe(2);
  expect(review(b, source).changed).toBe(false);
  p.price += 100;
  p.stock = 1;
  m.archived = true;
  const r = review(b, source);
  expect(r.changed).toBe(true);
  expect(r.lines.length).toBe(1);
  expect(r.total).toBe(2100);
  expect(sameBasket(r.lines, [priced(b, p)])).toBe(true);
  expect(() => createQuote(b, source, 3)).toThrow();
});
test('El conteo descarta ajustes parciales si una venta cambia el stock y protege los lotes', () => {
  const s = initial(),
    b = s.branches[0],
    [p, q, r] = b.products;
  const untouched = r.stock;
  setCount(s, q, 0);
  setCount(s, p, 5);
  p.stock--;
  expect(reviewCount(s).blocked).toBe(true);
  expect(() => applyCount(s)).toThrow();
  expect(q.stock).toBe(4);
  expect(() => setCount(s, p, 1)).toThrow();
  setCount(s, p, 5, true);
  addLot(b, p.id, 'A', dateKey(), 6);
  expect(() => applyCount(s)).toThrow();
  setCount(s, p, 6);
  expect(applyCount(s)).toBe(2);
  expect(q.stock).toBe(0);
  expect(r.stock).toBe(untouched);
  expect(b.changes[0].reason).toBe('Conteo físico');
  expect(b.stocktake).toBeUndefined();
  expect(() => applyCount(s)).toThrow();
});
test('Conteo reanudable, códigos con ceros iniciales y permisos', () => {
  const s = initial(),
    p = s.branches[0].products[0];
  p.code = '0123456789012';
  expect(byBarcode([p], p.code.slice(1))).toBe(p);
  setCount(s, p, 2);
  const d = readRegister(JSON.stringify(s));
  expect(reviewCount(d).units).toBe(2);
  forgetCount(d, p.id);
  expect(d.branches[0].stocktake).toBeUndefined();
  s.operator = 3;
  expect(() => applyCount(s)).toThrow();
  expect(allowed('Cajero', 'cotizaciones')).toBe(true);
  expect(allowed('Cajero', 'etiquetas')).toBe(false);
});
test('Etiquetas Code 128 con dígito de control, límites y salto de hoja', async () => {
  expect(barcode('123456').symbols).toEqual([105, 12, 34, 56, 44, 106]);
  const p = initial().branches[0].products[0];
  expect(() => barcode('á')).toThrow();
  expect(() => labelPlan([{ p, copies: 101 }])).toThrow();
  const plan = labelPlan([{ p, copies: 17 }]);
  expect((await PDFDocument.load(await labelsPdf(plan))).getPageCount()).toBe(2);
  expect(labelPlan([{ p: { ...p, code: 'L'.repeat(40) }, copies: 9 }]).sheets.length).toBe(2);
});
