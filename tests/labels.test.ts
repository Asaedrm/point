import { expect, spyOn, test } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { generateBarcode } from '../src/app/barcode-generator';
import { barcode, labelPlan, labelsPdf } from '../src/app/labels';
import { initial } from '../src/app/model';
import { applyCount, byBarcode, reviewCount, setCount } from '../src/app/stocktake-model';

test('El EAN-13 interno conserva el control y resuelve colisiones aun con productos archivados', () => {
  const products = initial().branches[0].products;
  const random = spyOn(crypto, 'getRandomValues').mockImplementation((buffer) => buffer);
  try {
    const first = generateBarcode(products);
    expect(first).toBe('2000000000008');
    products[0].code = first;
    products[0].archived = true;
    const other = generateBarcode(products);
    expect(other).toBe('2000000000015');
    expect(barcode(other).symbols[0]).toBe(105);
  } finally {
    random.mockRestore();
  }
});

test('Un producto sin código sí admite conteos, pero nunca se identifica con un escaneo vacío', () => {
  const state = initial();
  const products = state.branches[0].products;
  const [coffee, milk, bread] = products;
  Object.assign(coffee, { code: '', stock: 2000, unit: 'kg' });
  Object.assign(milk, { code: '', stock: 500, unit: 'L' });
  bread.stock = 2;
  expect(byBarcode(products, '  ')).toBeUndefined();
  expect(() => labelPlan([{ p: coffee, copies: 1 }])).toThrow('Asigna un código');
  setCount(state, coffee, 1575);
  setCount(state, milk, 755);
  setCount(state, bread, 3);
  const review = reviewCount(state);
  expect(review.counted).toBe('3 uds. · 1.575 kg · 0.755 L');
  expect(review.differences).toBe('Faltan 0.425 kg · Sobran 1 uds. · 0.255 L');
  expect(applyCount(state)).toBe(3);
  expect(coffee.stock).toBe(1575);
  expect(milk.stock).toBe(755);
  expect(state.audit[0].detail).toContain(review.differences);
});

test('Precio por kilo y encabezado en la vista previa y el PDF de rollo de 58 × 40 mm', async () => {
  const p = initial().branches[0].products[0];
  p.unit = 'kg';
  p.name = 'Fresas de temporada 🍓';
  const header = 'Frutería Ñandú';
  const plan = labelPlan([{ p, copies: 2 }], { format: 'thermal', header });
  const label = plan.sheets[0][0];
  expect(plan.guides).toBe(false);
  expect(label.price).toBe('$20.00 / kg');
  expect(label.text.map((t) => t.text)).toEqual([header, 'Fresas de temporada', label.price, p.code]);
  expect((label.unit * 203) / 25.4).toBeCloseTo(3);
  expect(label.offset).toBeGreaterThanOrEqual(2);
  expect(label.bars[0].x).toBe(10);
  const doc = await PDFDocument.load(await labelsPdf(plan));
  expect(doc.getPageCount()).toBe(2);
  expect((doc.getPage(0).getWidth() * 25.4) / 72).toBeCloseTo(58);
  expect((doc.getPage(0).getHeight() * 25.4) / 72).toBeCloseTo(40);
});

test('A4 ancho permite dejar sólo las barras y la lectura humana sin guías de corte', async () => {
  const p = initial().branches[0].products[0];
  const plan = labelPlan([{ p, copies: 9 }], {
    format: 'wide',
    price: false,
    name: false,
    guides: false,
  });
  expect(plan.guides).toBe(false);
  expect(plan.perPage).toBe(8);
  expect(plan.sheets[0][0].text.map((t) => t.text)).toEqual([p.code]);
  const doc = await PDFDocument.load(await labelsPdf(plan));
  expect(doc.getPageCount()).toBe(2);
  expect((doc.getPage(0).getWidth() * 25.4) / 72).toBeCloseTo(210);
  expect((doc.getPage(0).getHeight() * 25.4) / 72).toBeCloseTo(297);
});

test('Un código largo exige A4 y el editor valida contenido y límites antes de descargar', () => {
  const p = initial().branches[0].products[0];
  p.code = 'A'.repeat(40);
  const items = [{ p, copies: 1 }];
  expect(() => labelPlan(items, { format: 'thermal' })).toThrow('Elige una hoja A4');
  expect(labelPlan(items).width).toBe(190);
  expect(() => labelPlan(items, { header: 'A'.repeat(33) })).toThrow();
  expect(() => labelPlan(items, { header: 'Hola 💙' })).toThrow();
  expect(() => labelPlan(Array(6).fill({ p, copies: 100 }))).toThrow();
  expect(() => labelPlan([{ p, copies: 1.5 }])).toThrow();
  p.archived = true;
  expect(() => labelPlan(items)).toThrow();
});

test('El conteo impide ajustar mercancía reservada, sin aplicar las demás líneas', () => {
  const state = initial();
  const [coffee, bread] = state.branches[0].products;
  Object.assign(coffee, { stock: 8, pickupHeld: 5 });
  bread.stock = 9;
  setCount(state, bread, 6);
  setCount(state, coffee, 4);
  expect(reviewCount(state).rows[0].issue).toContain('reservadas');
  expect(() => applyCount(state)).toThrow();
  expect(bread.stock).toBe(9);
  setCount(state, coffee, 5);
  expect(applyCount(state)).toBe(2);
  expect(coffee.stock).toBe(5);
});

test('La etiqueta térmica reserva altura para las barras aun con dos renglones y precio por litro', () => {
  const p = initial().branches[0].products[0];
  Object.assign(p, {
    name: 'Leche entera pasteurizada de vaca con avena y vainilla',
    unit: 'L',
    code: '2'.repeat(13),
  });
  const plan = labelPlan([{ p, copies: 1 }], { format: 'thermal', header: 'Suc. Zapopan' });
  const label = plan.sheets[0][0];
  expect(label.text.length).toBe(5);
  expect(label.price).toContain('/ L');
  expect(label.barHeight).toBeGreaterThan(10);
  expect(label.barY + label.barHeight).toBeLessThan(plan.height - 5);
});
