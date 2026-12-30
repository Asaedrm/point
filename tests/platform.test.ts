import { expect, test } from 'bun:test';
import { bands, series, share, slices, type Daily, type Summary } from '../admin/src/platform-model';
import { mexicoStates } from '../src/app/mexico-states';
import { mexicoPaths } from '../admin/src/mexico-paths';

test('Las 32 entidades del formulario coinciden con la cartografía del superadmin', () => {
  const codes = Array.from({ length: 32 }, (_, i) => String(i + 1).padStart(2, '0'));
  expect(Object.keys(mexicoStates).sort()).toEqual(codes);
  expect(Object.keys(mexicoPaths).sort()).toEqual(codes);
  for (const d of Object.values(mexicoPaths)) expect(d).toMatch(/^M[.0-9 MZzLl,-]+[Zz]$/);
  expect(bands).toEqual(['5–9', '10–24', '25–49', '50+']);
});

test('La gráfica de planes tolera una base vacía y segmentos pequeños', () => {
  const plans = { Esencial: 0, Pro: 0, Plus: 0 };
  const view = (businesses: number) => slices({ businesses, plans } as Summary);
  expect(view(0).every((row) => row.width === 0 && row.share === '—')).toBe(true);
  plans.Esencial = 9999;
  expect(view(9999)[0].width).toBe(100);
  plans.Plus = 1;
  expect(view(10000)[2].width).toBeGreaterThan(0);
  expect(share(1, 10000)).toBe('<0.1%');
  expect(share(9999, 10000)).toBe('>99.9%');
});

test('El periodo termina en el día UTC del servidor y conserva los ceros', () => {
  const daily: Daily[] = Array.from({ length: 180 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 11, 29 + i - 179)).toISOString().slice(0, 10),
    visits: i === 149 ? 120 : i === 179 ? 5 : 0,
    orders: 0,
  }));
  const month = series(daily, 30, 'visits');
  expect(month.visits).toBe(5);
  expect(month.max).toBeGreaterThanOrEqual(5);
  expect(month.rows.at(-1)?.label).toMatch(/29/);
  expect(series(daily, 90, 'visits').visits).toBe(125);
  const quiet = series(daily, 180, 'orders');
  expect(quiet.orders).toBe(0);
  expect(quiet.path).not.toMatch(/NaN|Infinity/);
  expect(quiet.max).toBeGreaterThan(0);
});
