import { expect, test } from 'bun:test';
import { paymentHeaders } from '../admin/src/payment-csv';
import { readSettlement, settlementNotice } from '../admin/src/settlement';

const today = '2026-12-30';
const rates = [
  { plan: 'Pro' as const, version: 1, effective: '1970-01-01', gross: 7900, months: 1 },
  { plan: 'Plus' as const, version: 1, effective: '1970-01-01', gross: 14900, months: 1 },
];
function record(values: string[] = []) {
  const fields = new FormData();
  const valid = ['ext-1', 'tienda', today, 'Pro', '79.00', '0'];
  paymentHeaders.forEach((key, i) => fields.set(key, values[i] ?? valid[i]));
  return fields;
}

test('Conciliar un pago requiere una sola referencia y todos los importes exactos', () => {
  const fields = record();
  const payment = readSettlement(fields, today, rates);
  expect(payment).toEqual({
    reference: 'ext-1',
    tenant: 'tienda',
    paidAt: today,
    rateVersion: 1,
    plan: 'Pro',
    gross: 7900,
    refunded: 0,
    currency: 'MXN',
    status: 'paid',
  });
  fields.set('reembolsado_mxn', '0.01');
  expect(readSettlement(fields, today, rates).status).toBe('refunded');
  for (const [key, value] of [
    ['negocio', ''],
    ['plan', 'Plus'],
    ['referencia', 'ref,otro'],
    ['referencia', 'ref\notro'],
    ['fecha_utc', '2026-12-31'],
    ['reembolsado_mxn', '80'],
    ['cobrado_mxn', '79.005'],
  ]) {
    const invalid = record();
    invalid.set(key, value);
    expect(() => readSettlement(invalid, today, rates)).toThrow();
  }
});

test('Un acuse incompleto o para otro plan no confirma una conciliación', () => {
  const row = readSettlement(record(), today, rates);
  const reply = {
    status: row.status,
    plan: row.plan,
    rateVersion: 1,
    active: true,
    unchanged: false,
    starts: Date.UTC(2026, 11, 30),
    until: Date.UTC(2027, 0, 30),
  };
  expect(settlementNotice(row, reply)).toContain('2027-01-30');
  expect(settlementNotice(row, { ...reply, unchanged: true })).toContain('ya estaba');
  expect(() => settlementNotice(row, { ...reply, plan: 'Plus' })).toThrow();
  expect(() => settlementNotice(row, { ...reply, until: null })).toThrow();
  expect(() => settlementNotice(row, { ...reply, status: 'refunded' })).toThrow();
});

test('La fecha del comprobante fija la tarifa aunque haya versiones posteriores', () => {
  const schedule = [
    ...rates,
    { plan: 'Pro' as const, version: 2, effective: '2026-12-01', gross: 8000, months: 1 },
    { plan: 'Pro' as const, version: 3, effective: '2027-01-01', gross: 8100, months: 1 },
  ];
  const fields = record();
  fields.set('fecha_utc', '2026-11-30');
  expect(readSettlement(fields, today, schedule).rateVersion).toBe(1);
  fields.set('fecha_utc', '2026-12-01');
  expect(() => readSettlement(fields, today, schedule)).toThrow('80.00');
  fields.set('cobrado_mxn', '80');
  fields.set('reembolsado_mxn', '1.00');
  const payment = readSettlement(fields, today, schedule);
  expect(payment.rateVersion).toBe(2);
  expect(() => readSettlement(fields, today, [])).toThrow();
  const reply = {
    status: payment.status,
    plan: payment.plan,
    rateVersion: 2,
    starts: null,
    until: null,
    active: false,
    unchanged: false,
  };
  expect(settlementNotice(payment, reply)).toContain('no concede vigencia');
  expect(() => settlementNotice(payment, { ...reply, rateVersion: 1 })).toThrow();
  expect(() => settlementNotice(payment, { ...reply, active: true })).toThrow();
});
