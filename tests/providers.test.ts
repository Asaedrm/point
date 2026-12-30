import { expect, test } from 'bun:test';
import { quoteService, receipt, providerState, type ProviderItem } from '../src/app/provider-model';

test('La cotización no redondea importes inválidos ni acepta referencias reales', () => {
  expect(quoteService('bill', 'PRUEBA-999', 12000, 0)).toEqual({
    action: 'bill',
    reference: 'PRUEBA-999',
    amount: 12000,
    cash: 12500,
    fee: 500,
  });
  expect(quoteService('bill', 'PRUEBA-999', 1050.01, 0)).toBeUndefined();
  expect(quoteService('bill', '1234567890', 1000, 0)).toBeUndefined();
  expect(quoteService('topup', '5500001111', 5000, 0)?.cash).toBe(5000);
  expect(quoteService('topup', '5500001111', 5001, 0)).toBeUndefined();
  expect(quoteService('topup', '5512345678', 5000, 0)).toBeUndefined();
  expect(quoteService('fund', 'FONDEO-001', 10000, 100)?.cash).toBe(0);
  expect(quoteService('fund', 'FONDEO-001', 10000, 10001)).toBeUndefined();
});

test('Una aceptación de servicio se distingue del registro de efectivo', () => {
  const job: ProviderItem = {
    id: 8,
    state: 'pending',
    action: 'bill',
    at: 123456789,
    label: 'Agua de prueba · ••••-999',
    amount: 12000,
    cash: 12500,
    movement: null,
    cancelledBy: null,
    ticket: null,
    parent: null,
    folio: null,
  };
  expect(providerState(job)).toBe('Por confirmar');
  job.state = 'accepted';
  job.folio = 'PRUEBA-000123';
  expect(providerState(job)).toBe('Falta registrar efectivo');
  job.movement = 73;
  expect(providerState(job)).toBe('Efectivo registrado');
  expect(receipt(job)).toContain('Comisión $5.00');
  expect(receipt(job)).toContain('Total $125.00');
  expect(receipt(job)).toContain('sin valor fiscal');
});
