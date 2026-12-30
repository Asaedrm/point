import { test, expect } from 'bun:test';
import { datesFor, exportRows, summarize, type MembershipReport } from '../admin/src/membership-report';

const report: MembershipReport = {
  asOf: Date.UTC(2024, 2, 1, 0, 1),
  importedAt: Date.UTC(2024, 2, 1),
  sales: [
    { day: '2023-12-31', plan: 'Plus', gross: 14900, refunded: 0, payments: 1 },
    { day: '2024-02-28', plan: 'Pro', gross: 15800, refunded: 1101, payments: 2 },
    { day: '2024-02-29', plan: 'Plus', gross: 14900, refunded: 14900, payments: 1 },
    { day: '2024-03-01', plan: 'Pro', gross: 3950, refunded: 0, payments: 1 },
    { day: '2024-03-01', plan: 'Plus', gross: 14900, refunded: 1000, payments: 1 },
  ],
  trials: [
    { day: '2023-11-01', plan: 'Pro', activations: 1, due: 7900, coupons: 0 },
    { day: '2024-02-29', plan: 'Pro', activations: 2, due: 7900, coupons: 1 },
    { day: '2024-03-01', plan: 'Plus', activations: 1, due: 0, coupons: 1 },
  ],
};
const custom = { from: '2024-02-28', to: '2024-03-01' };
const range = (p: Parameters<typeof datesFor>[1]) => datesFor(report, p, custom);

test('Los periodos usan el reloj del servidor, incluyen extremos y toman el año bisiesto en UTC', () => {
  expect(range('today')).toEqual({ from: custom.to, to: custom.to });
  expect(range('month')).toEqual(range('today'));
  expect(range('lastMonth')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
  expect(range('year').from).toBe('2024-01-01');
  expect(range('7').from).toBe('2024-02-24');
  expect(range('30').from).toBe('2024-02-01');
  expect(range('90').from).toBe('2023-12-03');
  expect(range('all').from).toBe('2023-11-01');
  expect(range('custom')).toEqual(custom);
  const january = { ...report, asOf: Date.UTC(2025, 0, 1) };
  expect(datesFor(january, 'lastMonth', custom)).toEqual({ from: '2024-12-01', to: '2024-12-31' });
});

test('El neto descuenta devoluciones una sola vez y excluye todas las pruebas', () => {
  const s = summarize(report, range('custom'), 'all')!;
  expect(s.payments).toBe(5);
  expect(s.gross).toBe(49550);
  expect(s.refunded).toBe(17001);
  expect(s.net).toBe(32549);
  expect(s.average).toBe(6510);
  expect(s.plans).toEqual([
    { name: 'Pro', payments: 3, net: 18649 },
    { name: 'Plus', payments: 2, net: 13900 },
  ]);
  expect(s.trials).toEqual({ activations: 3, coupons: 2, due: 7900 });
  expect(s.chart!.rows.map((row) => row.net)).toEqual([14699, 0, 17850]);
  expect(s.chart!.peak).toBe(2);
  const plus = summarize(report, range('today'), 'Plus')!;
  expect(plus.net).toBe(13900);
  expect(plus.trials).toEqual({ activations: 1, coupons: 1, due: 0 });
  expect(exportRows(plus.sales).slice(1)).toEqual([
    ['2024-03-01', 'Plus', 1, '149.00', '10.00', '139.00'],
  ]);
});

test('Todo el historial agrupa solo las barras. Hay días vacíos y el CSV mantiene la granularidad diaria', () => {
  const all = summarize(report, range('all'), 'all')!;
  expect(all.chart!.rows.length).toBeLessThanOrEqual(31);
  expect(all.chart!.rows[0].payments).toBe(0);
  expect(all.chart!.rows.reduce((n, r) => n + r.Pro + r.Plus, 0)).toBe(all.net);
  expect(all.net).toBe(47449);
  expect(exportRows(all.sales)).toHaveLength(report.sales.length + 1);
  const noSales = summarize({ ...report, sales: [], importedAt: null }, custom, 'Pro')!;
  expect(noSales.average).toBeNull();
  expect(noSales.chart).toBeNull();
  expect(noSales.trials?.activations).toBe(2);
  expect(summarize({ ...report, trials: undefined }, custom, 'Pro')?.trials).toBeUndefined();
});

test('No confunde un filtro incompleto, invertido o futuro con cero ventas', () => {
  for (const to of ['', '2024-01-01', '2024-03-02'])
    expect(summarize(report, { ...custom, to }, 'all')).toBeNull();
});
