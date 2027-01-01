import { test, expect } from 'bun:test';
import { parseCatalog, template } from '../src/app/counter-catalog';
import { initial } from '../src/app/model';
import {
  cashProof,
  cleanPieces,
  countPieces,
  matchesCounter,
  type CounterAction,
} from '../src/app/counter-model';
import { localBatch, localCash } from '../src/app/counter-local';

test('El CSV admite nombres de 150 y conserva el límite de 100 para código y categoría', () => {
  const name = 'Á'.repeat(143) + ' 500 ml';
  const csv = (code: string, label: string, category: string) =>
    parseCatalog(template(true) + [code, label, category, 10, 5, 3, 0, 'pz'].join(','), [], true);
  const valid = csv('1'.repeat(100), name, 'B'.repeat(100));
  expect(valid.errors).toEqual([]);
  expect(valid.rows[0].name).toBe(name);
  expect(csv('123', name + 'x', 'B').errors[0].message).toContain('150');
  expect(csv('1'.repeat(101), name, 'B').errors[0].message).toContain('100');
  expect(csv('123', name, 'B'.repeat(101)).errors[0].message).toContain('100');
});

test('Una plantilla de móvil conserva las unidades al cargarla en escritorio', () => {
  const data = parseCatalog(
    'código,nombre,categoría,precio,costo,stock,mínimo,unidad\n' +
      '00123,Pan,Panadería,8.50,5.00,15,2,pz\n00456,Arroz,Abarrotes,32.00,25.00,5.250,1,kg',
    [],
    true,
  );
  expect(data.errors).toEqual([]);
  expect(data.rows[0]).toMatchObject({ code: '00123', stock: 15, price: 850 });
  expect(data.rows[1]).toMatchObject({ unit: 'kg', stock: 5250, min: 1000 });
});

test('500 códigos con ceros, decimales mexicanos, comillas y cantidades a granel', () => {
  const data = Array.from(
    { length: 500 },
    (_, i) =>
      String(i + 1).padStart(9, '0') + ',"Café, ""clásico""",Abarrotes,29.90,17.05,2.125,0.250,kg',
  ).join('\r\n');
  const result = parseCatalog(template(true) + data, [], true);
  expect(result.errors).toEqual([]);
  expect(result.rows).toHaveLength(500);
  expect(result.rows[0]).toEqual({
    code: '000000001',
    name: 'Café, "clásico"',
    category: 'Abarrotes',
    price: 2990,
    cost: 1705,
    stock: 2125,
    min: 250,
    unit: 'kg',
  });
  expect(() => parseCatalog(template(true) + data + '\n' + data, [], true)).toThrow('500');
  const es = parseCatalog('código;nombre;precio;stock;unidad\n01;Leche;12,35;1,005;L', [], false);
  expect(es.rows[0].price).toBe(1235);
  expect(es.rows[0]).not.toHaveProperty('cost');
  expect(es.rows[0].stock).toBe(1005);
});
test('Bloquea duplicados UPC/EAN, cantidades inseguras, costos sin permiso y CSV mal formado', () => {
  const errors = parseCatalog(
    template(true) +
      [
        '0012345678901,Uno,X,1,0,1,0,pieza',
        '012345678901,Dos,X,1,0,1,0,pieza',
        '0003,Tres,X,1,0,1,0,pieza',
        '0004,Cuatro,X,1.999,1,0.2,0,pieza',
        '0005,Cinco,X,0,0,-1,1,kg',
      ].join('\n'),
    [{ code: '0003' }],
    false,
  ).errors;
  expect(errors.map((e) => e.row)).toContain(2);
  expect(errors.map((e) => e.row)).toContain(3);
  expect(errors.map((e) => e.row)).toContain(4);
  expect(errors.map((e) => e.row)).toContain(5);
  expect(errors.some((e) => e.message.includes('finanzas'))).toBe(true);
  expect(() => parseCatalog('codigo,nombre,precio,stock\n001,"Queso,0,0', [], true)).toThrow('comillas');
});
test('Abre y revierte un lote local sin afectar el catálogo anterior', () => {
  const shop = initial().branches[0],
    before = structuredClone(shop.products);
  const rows = parseCatalog(template(true) + '0099,Prueba,Bebida,12,5,4,0,pieza', [], true).rows;
  localBatch(shop, 'Ana', { action: 'import', rows });
  expect(shop.products[0].code).toBe('0099');
  localBatch(shop, 'Ana', { action: 'undo', id: 1 });
  expect(shop.products).toEqual(before);
  localBatch(shop, 'Ana', { action: 'import', rows });
  shop.products[0].stock--;
  expect(() => localBatch(shop, 'Ana', { action: 'undo', id: 2 })).toThrow('modificó');
});
test('Los retiros y el gasto pagado desde caja tienen efectos financieros distintos', () => {
  const shop = initial().branches[0],
    till = shop.boxes[0];
  const write = (action: 'in' | 'out' | 'expense', amount: number) =>
    localCash(shop, till, 'Ana', Date.now(), {
      action,
      amount,
      concept: 'Mercancía',
      category: 'Insumos',
    });
  const prev = till.cash;
  write('in', 8000);
  write('out', 8000);
  expect(till.cash).toBe(prev);
  const record = write('expense', 8000);
  expect(till.cash).toBe(prev - 8000);
  expect(shop.operations?.expenses.filter((e) => e.concept === 'Mercancía')).toHaveLength(1);
  expect(cashProof(shop.name, record).lines.join(' ')).toContain('Mercancía');
  expect(() => write('out', 5_000_000)).toThrow('Falta efectivo');
});
test('Conteo en centavos y confirmación solo con turno, piezas y diferencia correctos', () => {
  const pieces = cleanPieces({ '5000': 2, '50': 1, '5': 2, '10': null, '1000': 0 });
  expect(pieces).toEqual({ '5000': 2, '50': 1, '5': 2 });
  expect(countPieces(pieces)).toBe(10060);
  expect(() => countPieces({ '5000': 1.5 })).toThrow();
  expect(() => countPieces({ '7': 2 })).toThrow();
  const op: CounterAction = {
    branch: 'Centro',
    path: 'cash',
    body: { action: 'count', requestId: 'a', box: 'Caja', shiftId: 'turno', pieces },
  };
  const ok = {
    id: 2,
    shiftId: 'turno',
    name: 'Caja',
    count: 10060,
    expected: 10100,
    difference: -40,
    open: false,
  };
  expect(matchesCounter(op, ok)).toBe(true);
  expect(matchesCounter(op, { ...ok, shiftId: 'otro' })).toBe(false);
  expect(matchesCounter(op, { ...ok, difference: 40 })).toBe(false);
  expect(matchesCounter(op, { id: 3, recount: true })).toBe(true);
  expect(matchesCounter({ ...op, body: { ...op.body, firstId: 3 } }, { id: 3, recount: true })).toBe(
    false,
  );
});
