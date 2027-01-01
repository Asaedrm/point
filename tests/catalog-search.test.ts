import { expect, test } from 'bun:test';
import {
  availableSizes,
  findProducts,
  indexProduct,
  lookup,
  productLabel,
  type Suggestion,
} from '../src/app/catalog-search';

const sample = (name: string, pack = '', code = '75009809', brand = 'Coca-Cola'): Suggestion => ({
  code,
  name,
  brand,
  pack,
  category: 'Bebidas',
});

test('el nombre incluye la presentación una sola vez, sin duplicar la marca', () => {
  expect(productLabel(sample('Coca Cola'))).toBe('Coca-Cola');
  expect(productLabel(sample('Coca-Cola Coca Cola', '500 ml'))).toBe('Coca-Cola 500 ml');
  expect(productLabel(sample('Coca-Cola 0.5 L', '500 ML'))).toBe('Coca-Cola 500 ml');
  expect(productLabel(sample('Coca Cola sin azúcar 600ml', '600 ml'))).toBe(
    'Coca Cola sin azúcar 600 ml',
  );
  expect(productLabel(sample('Coca Cola', '$22.50'))).toBe('Coca-Cola');
  const long = productLabel(sample('Coca Cola sin azúcar '.repeat(5), '1.5 l'));
  expect(long.length).toBeLessThanOrEqual(65);
  expect(long.endsWith(' 1.5 L')).toBe(true);
});

test('distingue medidas y conserva los distintos códigos de un mismo tamaño', () => {
  const rows = [
    sample('Coca Cola'),
    sample('Coca Cola', '5000 ml', 'a'),
    sample('Coca-Cola 600ml', '500 ml', 'b'),
    sample('Coca Cola', '500 ml', 'c'),
    sample('Coca Cola', '6 x 500 ml', 'd'),
    sample('Coca Cola sin azúcar 0,5 L', '', 'e'),
    sample('Agua mineral', '500 ml', 'f'),
    sample('Coca Cola', '500 g', 'g'),
  ].map(indexProduct);
  for (const q of [
    'cocacola 500 ml',
    'coca-cola 0,5L',
    'coca cola de 500ml',
    '500 mililitros coca cola',
  ]) {
    expect(findProducts(rows, q).map((p) => p.code)).toEqual(['c', 'e']);
  }
  expect(findProducts(rows, 'coca cola 500 g').map((p) => p.code)).toEqual(['g']);
  expect(findProducts(rows, 'coca cola 600').length).toBe(0);
  expect(findProducts(rows, 'coca cola 500').map((p) => p.code)).toEqual(['c', 'g', 'e']);
  expect(findProducts(rows, 'coca cola 5 L').map((p) => p.code)).toEqual(['a']);
  expect(findProducts(rows, '500').some((p) => p.code === '75009809')).toBe(false);
  expect(findProducts(rows, '75009809')[0].size).toBeUndefined();
});

test('normaliza acentos, gramos, litros y equivalencia UPC sin mezclar códigos', () => {
  const rows = [
    sample('Café molido', '1 kg', '0036000291452', 'Muestra'),
    sample('Leche', '1.5 l', '75009809', 'Muestra'),
    sample('Leche', '1 L', '7500980900099', 'Muestra'),
  ];
  expect(lookup(rows, 'cafe muestra 1kg')[0].label).toBe('Café molido Muestra 1 kg');
  expect(lookup(rows, 'café 1000 g').length).toBe(1);
  expect(lookup(rows, 'leche 1,5 l')[0].code).toBe('75009809');
  expect(lookup(rows, 'leche 1500ml')[0].code).toBe('75009809');
  expect(lookup(rows, '036000291452')[0].code).toBe('0036000291452');
  expect(lookup(rows, '75009809').map((p) => p.code)).toEqual(['75009809']);
  expect(lookup(rows, '750098090009').length).toBe(0);
});

test('catálogo mexicano real: el tamaño no proviene de la secuencia 500 del GTIN', async () => {
  const data = await Bun.file(new URL('../mobile/assets/catalogo-mx.txt', import.meta.url)).json();
  const rows = (data.products as Suggestion[]).map(indexProduct);
  const all = findProducts(rows, 'coca cola');
  expect(all.some((p) => /coca[ -]?cola.*coca[ -]?cola/i.test(p.label))).toBe(false);
  expect(availableSizes(all).slice(0, 2)).toEqual(['500 ml', '600 ml']);
  expect(all.slice(0, 2).map((p) => p.code)).toEqual(['75004699', '75007614']);
  for (const [amount, code] of [
    ['500', '75004699'],
    ['600', '75007614'],
  ]) {
    for (const text of [
      'coca ' + amount,
      'coca cola de ' + amount,
      'cocacola ' + amount + 'ml',
      'Coca-Cola 0,' + amount[0] + ' L',
    ]) {
      const hits = findProducts(rows, text);
      expect(hits[0].code).toBe(code);
      expect(hits[0].label).toBe('Coca-Cola ' + amount + ' ml');
      expect(hits.every((p) => p.size?.label === amount + ' ml')).toBe(true);
      expect(hits.some((p) => p.code === '75009809')).toBe(false);
    }
  }
  const byBarcode = findProducts(rows, '75009809');
  expect(byBarcode.length).toBe(1);
  expect(byBarcode[0].label).toBe('Coca-Cola');
  expect(byBarcode[0].size).toBeUndefined();
});
