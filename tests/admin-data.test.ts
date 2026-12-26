import { expect, test } from 'bun:test';
import { branchReport, inventory, merchants, report, sales } from '../admin/src/data';

const paused = new Set(merchants.filter((m) => m.suspended).map((m) => m.id));

test('Los cortes de caja y sucursal coinciden con los totales por comercio', () => {
  const { current, byMerchant } = report(30, '', paused);
  for (const store of byMerchant) {
    const branches = branchReport(store, current);
    const tills = branches.flatMap((b) => b.tills);
    expect(tills.length).toBe(store.tills);
    for (const totals of [branches, tills]) {
      expect(totals.reduce((sum, row) => sum + row.count, 0)).toBe(store.current.transactions);
      expect(totals.reduce((sum, row) => sum + row.volume, 0)).toBe(store.current.volume);
    }
  }
});

test('Los folios son únicos y el inventario corresponde a las sucursales de la demo', () => {
  expect(new Set(sales.map((s) => s.id)).size).toBe(sales.length);
  const branches = new Set(inventory.map((row) => row.merchantId + '/' + row.branch));
  expect(branches.size).toBe(merchants.reduce((sum, m) => sum + m.branches, 0));
  expect(sales.every((s) => branches.has(s.merchantId + '/' + s.branch))).toBe(true);
  expect(sales.every((s) => Boolean(s.orderId) === (s.channel !== 'Caja'))).toBe(true);
});

for (const days of [7, 30, 90] as const) {
  test(`El informe de ${days} días concilia periodos, comercios, cobros y usuarios de Wallet`, () => {
    const data = report(days, '', paused);
    expect(data.current.start).toBe(data.previous.end + 1);
    for (const key of ['current', 'previous'] as const) {
      const period = data[key];
      expect(period.daily).toHaveLength(days);
      expect(period.daily[0].at).toBe(period.start);
      expect(period.daily.at(-1)?.active).toBe(period.active);
      expect(period.daily.at(-1)?.mrr).toBe(period.mrr);
      expect(period.sales.every((s) => s.at >= period.start && s.at <= period.end)).toBe(true);
      const completed = period.sales.filter((s) => s.status === 'Completada');
      expect(period.transactions).toBe(completed.length);
      expect(period.refunds + period.transactions).toBe(period.sales.length);
      expect(period.volume).toBe(completed.reduce((sum, s) => sum + s.total, 0));
      expect(period.wallets).toBe(new Set(completed.map((s) => s.walletId).filter(Boolean)).size);
      expect(period.orders).toBe(completed.filter((s) => s.orderId).length);
      for (const breakdown of [period.methods, period.channels]) {
        expect(breakdown.reduce((sum, b) => sum + b.amount, 0)).toBe(period.volume);
        expect(breakdown.reduce((sum, b) => sum + b.count, 0)).toBe(period.transactions);
      }
      for (const field of [
        'volume',
        'transactions',
        'orders',
        'walletTickets',
        'refunds',
        'refunded',
        'newMerchants',
      ] as const) {
        expect(period.daily.reduce((sum, d) => sum + d[field], 0)).toBe(period[field]);
        expect(data.byMerchant.reduce((sum, m) => sum + m[key][field], 0)).toBe(period[field]);
      }
    }
  });
}

test('La suspensión solo afecta el estado actual y el ingreso mensual recurrente', () => {
  const shop = merchants.find((m) => !m.suspended)!;
  const before = report(7, shop.id, paused);
  const after = report(7, shop.id, new Set([...paused, shop.id]));
  expect(after.byMerchant).toHaveLength(1);
  expect(after.byMerchant[0].suspended).toBe(true);
  expect(after.current.sales.every((s) => s.merchantId === shop.id)).toBe(true);
  expect(after.current.volume).toBeGreaterThan(0);
  expect(after.current.volume).toBe(before.current.volume);
  expect(after.previous).toEqual(before.previous);
  expect(before.current.mrr).toBe(shop.fee);
  expect(after.current.mrr).toBe(0);
  expect(after.current.active).toBe(0);
});

test('Un comercio sin actividad conserva series diarias y desgloses en ceros', () => {
  const shop = merchants.find((m) => m.suspended)!;
  const { current } = report(7, shop.id, paused);
  expect(current.ticket).toBe(0);
  expect(current.daily.every((d) => d.transactions === 0)).toBe(true);
  expect(current.methods.every((m) => m.amount === 0)).toBe(true);
  expect(current.channels.every((c) => c.count === 0)).toBe(true);
  expect(report(7, shop.id, new Set()).current.mrr).toBe(shop.fee);
});
