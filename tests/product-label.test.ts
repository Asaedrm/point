import { expect, test } from 'bun:test';
import { previewLabel, productLabel, splitLabel } from '../src/app/product-label';

test('Separa la medida final sin inventar ni duplicar la presentación', () => {
  expect(splitLabel('Coca-Cola 500ml')).toEqual({ name: 'Coca-Cola', presentation: '500 ml' });
  expect(productLabel('Coca-Cola', '500ml')).toBe('Coca-Cola 500 ml');
  expect(productLabel('Coca-Cola 500ml', '0,5 L')).toBe('Coca-Cola 0,5 L');
  expect(productLabel('Leche 1.5 litros')).toBe('Leche 1.5 L');
  expect(productLabel('Frijoles 1kg', '1000 gramos')).toBe('Frijoles 1000 g');
  expect(productLabel('Cápsulas', '500 mg')).toBe('Cápsulas 500 mg');
  expect(productLabel('Huevos 12 piezas')).toBe('Huevos 12 pzas');
  expect(productLabel('Agua', 'Botella retornable')).toBe('Agua Botella retornable');
  for (const name of [
    'Café',
    'Equipo A500ml',
    '7UP',
    'Agua 6 x 500 ml',
    'Bebidas 6×500ml',
    'Jugo 1 L + 250 ml',
    '12 kg',
    'Pila modelo 12 G',
  ]) {
    expect(splitLabel(name)).toEqual({ name, presentation: '' });
    expect(productLabel(name)).toBe(name);
  }
});
test('Impide cantidades incompatibles y nombres fuera del límite', () => {
  expect(() => productLabel('Agua 500 ml', '600 ml')).toThrow('cantidad');
  expect(() => productLabel('Agua 1,000 ml', '1 ml')).toThrow('cantidad');
  expect(productLabel('Agua 1,000ml', '1,000 ml')).toBe('Agua 1,000 ml');
  expect(productLabel('Café 0.250 kg', '250 g')).toBe('Café 250 g');
  expect(() => productLabel('Agua 500 ml', '500 g')).toThrow('cantidad');
  expect(() => productLabel('Agua', '0ml')).toThrow('cero');
  expect(() => productLabel('a'.repeat(144), '500ml')).toThrow('150');
  expect(() => productLabel(' ', '1 kg')).toThrow('nombre');
});

test('El contador incluye la medida normalizada y cuenta unidades UTF-16 sin truncar', () => {
  const name = '🍋'.repeat(71) + 'A';
  const full = name + ' 500 ml';
  expect(full.length).toBe(150);
  expect(previewLabel(name, '500ml')).toBe(full);
  expect(productLabel(name, '500ml')).toBe(full);
  expect(productLabel(name + ' 0,5 L', '500 ml')).toBe(full);
  expect(splitLabel(full)).toEqual({ name, presentation: '500 ml' });
  expect(previewLabel(name + 'B', '500ml')).toHaveLength(151);
  expect(() => productLabel(name + 'B', '500ml')).toThrow('150');
  expect(productLabel('a'.repeat(109), 'b'.repeat(40))).toHaveLength(150);
  expect(() => productLabel('Agua', 'b'.repeat(41))).toThrow('40');
});

test('Conserva modelos, medidas dentro del nombre y presentación libre', () => {
  expect(productLabel('Teléfono 5G')).toEqual('Teléfono 5G');
  expect(productLabel('Agua 500 ml', 'Botella')).toBe('Agua 500 ml Botella');
  expect(productLabel('Leche 1 L entera', '1000 ml')).toBe('Leche 1 L entera');
  expect(productLabel('Papas 125 g', '0.125 kg')).toBe('Papas 0.125 kg');
  expect(() => productLabel('Jarabe 100 ml infantil', '200 ml')).toThrow('medida');
  expect(() => productLabel('Café', 'a\u0000')).toThrow('imprimibles');
});
