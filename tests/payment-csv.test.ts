import { expect, test } from 'bun:test';
import { parsePayments, paymentHeaders } from '../admin/src/payment-csv';

const today = '2026-12-29';
const header = 'referencia,negocio,fecha_utc,plan,cobrado_mxn,reembolsado_mxn';
const row = ['mp:1/P-2._3', 'pan_1@ejemplo.mx', today, 'Plus', '149.00', '10.1'];
const parse = (content: string) => parsePayments(header + '\n' + content, today);
function replace(index: number, value: string) {
  return row.map((cell, i) => (i === index ? value : cell)).join(',');
}

test('Lee CSV de Excel con BOM, CRLF, punto y coma y comillas en el encabezado y los pagos', () => {
  expect(paymentHeaders.join(',')).toBe(header);
  const excel = [paymentHeaders, row].map((cells) => '"' + cells.join('";"') + '"');
  expect(parsePayments('\uFEFF' + excel.join('\r\n') + '\r\n', today)).toEqual([
    { reference: row[0], tenant: row[1], day: today, plan: 'Plus', gross: 14900, refunded: 1010 },
  ]);
});

test('Conserva referencias, centavos exactos y reembolsos completos en las fechas límite', () => {
  const payments = parse(
    '0001,abc,1970-01-01,Pro,0.01,0\n"R2",abc,2024-02-29,Pro,1.15,1.15\n' +
      'x'.repeat(128) +
      ',' +
      'y'.repeat(64) +
      ',' +
      today +
      ',Plus,1000000,0.00',
  );
  expect(payments[0].reference).toBe('0001');
  expect(payments.map((p) => [p.gross, p.refunded])).toEqual([
    [1, 0],
    [115, 115],
    [100000000, 0],
  ]);
});

test('Exige seis columnas en orden, delimitador uniforme y comillas bien formadas', () => {
  for (const invalid of [header + ',otro', header.replace('plan', 'tipo'), header.slice(1), ''])
    expect(() => parsePayments(invalid + '\n' + row.join(','), today)).toThrow(/Línea 1/);
  for (const invalid of [
    row.slice(0, 5).join(','),
    row.join(',') + ',',
    row.join(';'),
    replace(0, '"sin cierre'),
    replace(0, '"ref""1"'),
    replace(0, '"ref\n1"'),
    replace(4, '"149,00"'),
  ])
    expect(() => parse(invalid)).toThrow(/Línea 2/);
});

test('Rechaza el lote si un pago no identifica al negocio, al plan o a una referencia única', () => {
  for (const reference of ['', 'pago 1', '=123', 'x'.repeat(129)])
    expect(() => parse(replace(0, reference))).toThrow(/referencia/);
  for (const tenant of ['', 'mañana', 'a/b', 'x'.repeat(65)])
    expect(() => parse(replace(1, tenant))).toThrow(/negocio/);
  for (const plan of ['', 'Esencial', 'PRO', 'Plus '])
    expect(() => parse(replace(3, plan))).toThrow(/plan/);
  expect(() => parse(row.join(',') + '\n' + replace(1, 'otro'))).toThrow(/Línea 3.*repite/);
});

test('Rechaza fechas imposibles, ambiguas, futuras o anteriores a 1970', () => {
  for (const day of [
    '2026-02-29',
    '2024-13-01',
    '2025-04-31',
    '2026-1-3',
    '29/12/2026',
    '2026-12-30',
    '1969-12-31',
  ])
    expect(() => parse(replace(2, day))).toThrow(/Línea 2.*fecha/);
});

test('Rechaza importes ambiguos, negativos o fuera de rango sin redondearlos', () => {
  for (const amount of ['', ' 1', '+1', '1.', '.5', '-1', '1e2', '1.000', '1,00', '1,000.00', 'NaN'])
    for (const i of [4, 5]) expect(() => parse(replace(i, amount))).toThrow(/Línea 2/);
  for (const amount of ['0', '0.00', '1000000.01'])
    expect(() => parse(replace(4, amount))).toThrow(/cobro/);
  expect(() => parse(replace(5, '149.01'))).toThrow(/reembolso/);
});

test('Solo acepta lotes de 1 a 250 pagos y no trunca el excedente', () => {
  const rows = Array.from({ length: 250 }, (_, i) => replace(0, String(i))).join('\n');
  expect(parse(rows + '\n')).toHaveLength(250);
  expect(() => parse('')).toThrow(/1 a 250/);
  expect(() => parse(rows + '\n' + row.join(',') + '\n')).toThrow(/1 a 250/);
});
