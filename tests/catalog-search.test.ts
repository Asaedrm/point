import { expect, test } from 'bun:test';
import { commercialCode, communityRows, mayShare, packSize } from '../src/app/catalog-search';
import { generateBarcode } from '../src/app/barcode-generator';
import { initial } from '../src/app/model';
import { preparePos } from '../src/app/pos-commands';
import { ProductEntry } from '../src/app/product-entry';

// Synthetic GTINs keep these tests independent from any product database.
function gtin(body: string) {
  const sum = [...body].reverse().reduce((v, n, i) => v + Number(n) * (i % 2 ? 1 : 3), 0);
  return body + ((10 - (sum % 10)) % 10);
}
const code = gtin('750123456789');
const item = { name: 'Bebida de prueba 500 ml', code, category: 'Bebidas' };

test('Separar al salir o al guardar da una sola presentación y conserva el resto del producto', () => {
  const entry = new ProductEntry();
  const draft = { ...item, name: 'Bebida de prueba 500ml' };
  expect(entry.save(draft)).toBe(item.name);
  expect(draft).toEqual({ ...item, name: 'Bebida de prueba' });
  expect(entry.presentation).toBe('500 ml');
  draft.name = 'Bebida de prueba 0,5 L';
  entry.split(draft);
  expect(draft.name).toBe('Bebida de prueba');
  expect(entry.save(draft)).toBe(item.name);
  draft.name = 'Bebida de prueba 600 ml';
  entry.split(draft);
  expect(draft.name).toBe('Bebida de prueba 600 ml');
  expect(entry.presentation).toBe('500 ml');
  expect(() => entry.save(draft)).toThrow(/medida/);
});

test('Editar el precio conserva el texto literal. Otra alta comienza sin presentación', () => {
  const entry = new ProductEntry();
  const literal = 'Bebida de prueba  500ML';
  const draft = { name: literal, price: 10 };
  entry.begin(draft, true);
  draft.price = 15;
  expect(draft.name).toBe('Bebida de prueba');
  expect(entry.presentation).toBe('500 ml');
  expect(entry.save(draft)).toBe(literal);
  entry.presentation = '600ml';
  expect(entry.save(draft)).toBe('Bebida de prueba 600 ml');
  entry.begin({ name: '' });
  expect(entry.presentation).toBe('');
  expect(entry.save({ name: 'Fruta' })).toBe('Fruta');
  entry.presentation = '500 ml';
  expect(() => entry.save({ name: 'X'.repeat(144) })).toThrow(/150/);
});

test('Una ficha abierta antes de recibir una corrección no puede sobrescribirla', () => {
  const entry = new ProductEntry();
  const source = { ...item, version: 2 };
  const draft = { ...source };
  entry.begin(draft, true);
  draft.name = 'Mi nombre';
  expect(() => entry.assertCurrent(source)).not.toThrow();
  expect(() => entry.assertCurrent({ ...source, version: 3 })).toThrow('cambió');
  const corrected = { ...source, name: 'Bebida corregida 500 ml', version: 3 };
  expect(() => entry.assertCurrent(corrected)).toThrow('cambió');
  expect(() => entry.assertCurrent({ ...corrected, version: 2 })).toThrow('cambió');
  expect(() => entry.assertCurrent(undefined)).toThrow('cambió');
  entry.begin({ ...corrected }, true);
  expect(() => entry.assertCurrent(corrected)).not.toThrow();
});

test('Editar precio después de sincronizar conserva la versión y el nombre corregido', () => {
  const state = initial();
  state.branches.forEach((b, i) => Object.assign(b, { remoteId: 'branch' + i, products: [] }));
  const product = { ...item, id: 8, version: 12, stock: 5, cost: 400, min: 1, price: 700, image: '' };
  state.branches[0].products.push(product);
  const previous = structuredClone(state);
  const entry = new ProductEntry();
  const form = { ...product };
  entry.begin(form, true);
  entry.assertCurrent(product);
  product.name = entry.save(form);
  product.price = 850;
  const edit = preparePos(previous, state).find((c) => c.path === 'products');
  expect(edit?.body).toEqual({ id: 8, version: 12, price: 850 });
});

test('Solo piezas nuevas con GTIN comercial válido pueden ofrecerse al catálogo', () => {
  for (const body of ['7501234', '12345098765', '750123456789', '1750123456789'])
    expect(commercialCode(gtin(body))).toBe(true);
  for (const body of [
    '0023456',
    '2345678',
    '9521234',
    '9771123',
    '9801234',
    '9991234',
    '20012345678',
    '40012345678',
    '201234567890',
    '041234567890',
    '020123456789',
    '000001234567',
    '951123456789',
    '952123456789',
    '980123456789',
    '999123456789',
    '9750123456789',
    '1290123456789',
    '1951123456789',
  ])
    expect(commercialCode(gtin(body))).toBe(false);
  for (const invalid of [
    '750',
    '00000000',
    '111111111111',
    'Producto privado',
    generateBarcode([]),
    code.slice(0, -1) + ((Number(code.at(-1)) + 1) % 10),
  ])
    expect(commercialCode(invalid)).toBe(false);
  expect(mayShare(item)).toBe(true);
  expect(mayShare({ ...item, id: 3 })).toBe(false);
  expect(mayShare({ ...item, unit: 'L' })).toBe(false);
  expect(mayShare({ ...item, unit: 'kg' })).toBe(false);
  expect(mayShare({ ...item, name: '  ' })).toBe(false);
});

test('Filtra presentaciones explícitas del nombre sin adivinar ni reescribir la ficha', () => {
  expect(packSize('Bebida 0,5 L')).toBe('500 ml');
  expect(packSize('Bebida 600ml')).toBe('600 ml');
  expect(packSize('Café 1.5 kg')).toBe('1.5 kg');
  expect(packSize('Café 500 gramos')).toBe('500 g');
  expect(packSize('Bebida 6 x 500 ml')).toBe('');
  expect(packSize('Bebida 500 ml o 600 ml')).toBe('');
  expect(packSize('Bebida')).toBe('');
  const other = { ...item, code: gtin('750123456788'), name: 'Bebida de prueba 600 ml' };
  const rows = [{ ...item, secret: 'nunca', price: 345 }, other];
  expect(communityRows(rows, 'Bebida')).toEqual([
    { ...item, size: '500 ml' },
    { ...other, size: '600 ml' },
  ]);
  expect(communityRows(rows, code)).toEqual([{ ...item, size: '500 ml' }]);
  expect(communityRows(rows, '0' + code)).toEqual([{ ...item, size: '500 ml' }]);
  const long = { ...item, name: 'A'.repeat(143) + ' 500 ml' };
  expect(communityRows([long], long.name)).toEqual([{ ...long, size: '500 ml' }]);
  expect(
    communityRows(
      [{ ...item, name: 'x'.repeat(151) }, { ...item, category: 'x'.repeat(101) }, null, { ...item, code: 'local' }],
      'Bebida',
    ),
  ).toEqual([]);
  expect(() => communityRows(Array(81).fill(item), 'Bebida')).toThrow();
});

test('El consentimiento solo acompaña el alta elegida, incluso si otra sucursal usa el mismo ID', () => {
  const state = initial();
  state.branches.forEach((b, i) => Object.assign(b, { remoteId: 'branch' + i, products: [] }));
  let previous = structuredClone(state);
  const draft = { ...item, id: 1, stock: 0, cost: 400, min: 0, price: 700, image: '' };
  state.branches[0].products.push(draft);
  state.branches[1].products.push({ ...draft });
  const commands = preparePos(previous, state, draft).filter((c) => c.path === 'products');
  expect(commands.length).toBe(2);
  expect(commands.find((c) => c.branch === 'branch0')?.body.shareCatalog).toBe(true);
  expect(commands.find((c) => c.branch === 'branch1')?.body).not.toHaveProperty('shareCatalog');
  expect(draft).not.toHaveProperty('shareCatalog');
  previous = structuredClone(state);
  draft.name = 'Nuevo nombre';
  const edited = preparePos(previous, state, draft).find((c) => c.path === 'products');
  expect(edited?.body.name).toBe(draft.name);
  expect(edited?.body).not.toHaveProperty('shareCatalog');
  previous = structuredClone(state);
  state.branches[0].products.push({ ...draft, id: 2 });
  const notShared = preparePos(previous, state).find((c) => c.path === 'products');
  expect(notShared?.creates?.local).toBe(2);
  expect(notShared?.body).not.toHaveProperty('shareCatalog');
});
