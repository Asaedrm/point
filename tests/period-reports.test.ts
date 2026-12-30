import { expect, test } from 'bun:test';
import { confirmedForecast } from '../src/app/growth-model';
import { initial, methods, overview } from '../src/app/model';
import { salesPages, serverBalance, serverDashboard, serverFinance } from '../src/app/period-reports';
import type { RegisterSync } from '../src/app/pos-sync';

test('El resumen conserva productos archivados y exige que coincidan ventas, gráfica y pagos', () => {
  const branch = initial().branches[0];
  const local = overview([], [], 7);
  const stat = { value: 100, pct: null };
  const raw = {
    date: '2026-12-30',
    total: 100,
    count: 1,
    stats: { today: stat, week: stat, month: stat, average: stat },
    points: local.points.map((p, i) => ({ ...p, now: i === 6 ? 100 : 0 })),
    payments: local.payments.map((p, i) => ({ ...p, value: i ? 0 : 100, pct: i ? 0 : 100 })),
    leaders: [{ id: 80000, name: 'Producto retirado', qty: 1, value: 100 }],
  };
  const result = serverDashboard(local, branch, raw);
  expect(result.leaders[0].p.name).toBe('Producto retirado');
  expect(new Date(result.points.at(-1)!.at).getDate()).toBe(30);
  expect(() => serverDashboard(local, branch, { ...raw, total: 99 })).toThrow();
  expect(() => serverDashboard(local, branch, { ...raw, payments: raw.payments.slice(1) })).toThrow();
  expect(() => serverDashboard(local, branch, { ...raw, points: local.points })).toThrow();
});

test('Finanzas respeta los límites del servidor aunque el desglose de gastos esté incompleto', () => {
  const expenses = [9, 10, 19, 20].map((at) => ({ at, amount: 100, category: 'Otros', concept: 'Luz' }));
  const data = { expenses, suppliers: [], orders: [], reviews: [] };
  const raw = {
    from: '2026-12-30',
    to: '2026-12-30',
    start: 10,
    end: 20,
    revenue: 1000,
    count: 10,
    spending: 300,
    profit: 700,
    margin: 70,
    cost: 0,
    waste: 0,
    rewards: 0,
  };
  const report = serverFinance(data, raw);
  expect(report.expenses.map((e) => e.at)).toEqual([10, 19]);
  expect(report.spending).toBe(300);
  expect(() => serverFinance(data, { ...raw, profit: 800 })).toThrow();
});

test('Conciliación rechaza fechas, cajas y métodos que no corresponden a la consulta', () => {
  const expected = Object.fromEntries(methods.map((m) => [m, 0]));
  const today = '2026-12-30';
  const raw = { today, date: today, box: 'Caja', expected, charges: 0, credits: 0 };
  expect(serverBalance(raw, '', 'Caja').expected).toEqual(expected);
  expect(() => serverBalance(raw, '2026-12-29', 'Caja')).toThrow();
  expect(() => serverBalance(raw, today, '')).toThrow();
  expect(() => serverBalance({ ...raw, expected: {} }, today, 'Caja')).toThrow();
});

test('El CSV se interrumpe si se repite un folio, cambia el corte o se pierde la sesión', async () => {
  for (const next of [
    { before: 2, sales: [{ id: 2 }], version: 7 },
    { before: 1, sales: [{ id: 1 }], version: 8 },
    { before: 3, sales: [], version: 7 },
    null,
  ]) {
    const pages = [{ before: 2, sales: [{ id: 2 }], version: 7 }, next];
    const pos = { call: async () => pages.shift() } as unknown as RegisterSync;
    const ids: number[] = [];
    const download = salesPages(
      pos,
      'centro',
      () => pages.length > 0 || next !== null,
      (sales) => ids.push(...sales.map((s) => s.id)),
    );
    await expect(download).rejects.toThrow();
    expect(ids).toEqual([2]);
  }
});

test('El pronóstico usa ventas netas completas y rechaza un corte que no coincide con el catálogo', () => {
  const branch = initial().branches[0];
  const p = branch.products[0];
  branch.products = [p];
  const item = {
    id: p.id,
    name: p.name,
    unit: p.unit,
    cost: p.cost,
    stock: 2,
    sold: 501,
    pending: 7,
    demand: 251,
    suggested: 242,
  };
  const report = { days: 7, items: [item] };
  const result = confirmedForecast(branch, 7, report);
  expect(result[0].qty).toBe(242);
  expect(result[0].p).toBe(p);
  expect(() => confirmedForecast(branch, 14, report)).toThrow();
  expect(() => confirmedForecast(branch, 7, { ...report, items: [] })).toThrow();
  for (const bad of [{ sold: 500 }, { stock: 1 }, { suggested: 241 }, { name: 'Otro' }, { pending: -1 }])
    expect(() => confirmedForecast(branch, 7, { ...report, items: [{ ...item, ...bad }] })).toThrow();
});
