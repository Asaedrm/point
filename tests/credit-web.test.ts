import { test, expect } from 'bun:test';
import {
  creditAmount,
  creditOpening,
  creditProof,
  creditBlocked,
  creditCsv,
  creditDate,
  creditSale,
  durableIntent,
  matchesCredit,
  reversiblePayment,
  type CreditAccount,
} from '../src/app/credit-model';
import { initial, overview, saleStatus, type Sale } from '../src/app/model';
import { defaultPermissions, canVisit } from '../src/app/permissions';
import { localDate, reconcile } from '../src/app/operations-model';
import { receipt, makePdf } from '../src/app/ticket-pdf';
import { decodeTicket, encodeTicket } from '../src/app/ticket-web';
import { serverDashboard } from '../src/app/period-reports';

const account: CreditAccount = {
  id: 83,
  name: '=SUM(A1)',
  balance: 3000,
  limit: 10000,
  blocked: false,
  linked: false,
  version: 1,
  nextDue: '2026-12-31',
  overdue: 0,
};
const sale: Sale = {
  id: 12,
  method: 'Fiado',
  received: 2000,
  payments: { Efectivo: 5000 },
  total: 10000,
  lines: [{ id: 1, price: 10000, qty: 1, name: 'Frijol' }],
  at: Date.now(),
  box: 'Caja 01',
  credit: { id: account.id, original: 8000, outstanding: 4500, waived: 500, due: '2026-12-31' },
};

test('Solo el dueño tiene fiado por defecto. El permiso sin venta es de consulta', () => {
  for (const role of ['Cajero', 'Encargado'] as const) {
    expect(defaultPermissions(role)).not.toContain('credit');
    expect(canVisit({ role, permissions: ['credit'] }, 'fiado')).toBe(true);
    expect(canVisit({ role, permissions: ['credit'] }, 'vender')).toBe(false);
  }
  expect(defaultPermissions('Propietario')).toContain('credit');
});

test('Solo se revierte la parte del abono que autoriza el servidor', () => {
  const paid = {
    id: 2,
    kind: 'Abono',
    amount: -500,
    at: 1,
    balance: 0,
    box: 'A',
    actor: 'A',
    ticket: 1,
    note: '',
  };
  const events = [
    { ...paid, id: 4, kind: 'Reverso', amount: 500, ticket: 2 },
    { ...paid, id: 3, ticket: 2 },
    paid,
  ];
  expect(reversiblePayment({ events, reversible: 2 })).toEqual(paid);
  expect(reversiblePayment({ events, reversible: 4 })).toBeUndefined();
  expect(reversiblePayment({ events })).toBeUndefined();
  expect(reversiblePayment({ events: [paid] })).toEqual(paid);
  expect(reversiblePayment({ events: [paid], reversible: null })).toBeUndefined();
});

test('Importes y topes de fiado, plazo de año bisiesto, bloqueo y vencimiento', () => {
  for (const invalid of [null, -1, 0.001, NaN, Infinity, 1_000_000_000])
    expect(creditAmount(invalid)).toBe(-1);
  expect(creditAmount(0)).toBe(0);
  expect(creditAmount(9.99)).toBe(999);
  expect(creditDate('2028-02-28', 1)).toBe('2028-02-29');
  expect(creditBlocked(account, 7000)).toBe('');
  expect(creditBlocked(account, 7001)).toContain('límite');
  expect(creditBlocked({ ...account, overdue: 1 }, 1)).toContain('vencido');
  expect(creditBlocked({ ...account, blocked: true }, 1)).toContain('bloqueada');
  expect(creditCsv([account])).toContain("'=SUM");
});

test('Venta y abonos no se duplican en caja ni se interpretan como pagos de contado', () => {
  const branch = initial().branches[0];
  const report = overview([sale], branch.products, 7);
  expect(report.total).toBe(10000);
  expect(report.payments.find((p) => p.method === 'Fiado')!.value).toBe(5000);
  expect(report.payments.find((p) => p.method === 'Efectivo')!.value).toBe(5000);
  const raw = {
    ...report,
    date: localDate(),
    stats: {
      today: report.stats[0],
      week: report.stats[1],
      month: report.stats[2],
      average: report.stats[3],
    },
    leaders: [],
  };
  expect(serverDashboard(overview([], branch.products, 7), branch, raw).payments).toHaveLength(5);
  expect(reconcile([sale], localDate(), sale.box).expected.Efectivo).toBe(2000);
  expect(saleStatus(sale)).toBe('Por cobrar');
  expect(saleStatus({ ...sale, credit: { ...sale.credit!, outstanding: 0 } })).toBe('Con ajuste');
  expect(saleStatus({ ...sale, credit: { ...sale.credit!, outstanding: 0, waived: 0 } })).toBe(
    'Liquidado',
  );
});

test('El PDF y QR de fiado excluyen identificadores de cuenta y rechazan saldos inválidos', async () => {
  const copy = receipt(sale, 'Centro');
  expect(copy.paid).toBe(false);
  expect(copy.credit).not.toHaveProperty('id');
  expect(decodeTicket(encodeTicket(copy)).credit?.outstanding).toBe(4500);
  expect(() => decodeTicket(encodeTicket({ ...copy, paid: true }))).toThrow();
  expect(() =>
    decodeTicket(encodeTicket({ ...copy, credit: { ...copy.credit!, outstanding: 12000 } })),
  ).toThrow();
  expect((await makePdf(copy)).length).toBeGreaterThan(1000);
});

test('La recuperación verifica importe, líneas, cuenta y referencia, sin guardar motivos', () => {
  const intent = creditSale('centro', { box: sale.box, shiftId: 'turno-0001' }, sale.lines, {
    id: 83,
    version: 1,
    due: sale.credit!.due,
    cash: 2000,
  });
  const confirm = {
    ...sale,
    ref: intent.body['ref'],
    payments: { Efectivo: 2000 },
    credit: { ...sale.credit!, outstanding: 8000, waived: 0 },
  };
  expect(matchesCredit(intent, confirm)).toBe(true);
  expect(matchesCredit(intent, { ...confirm, ref: 'PT1' })).toBe(false);
  expect(matchesCredit(intent, { ...confirm, credit: { ...confirm.credit, id: 9 } })).toBe(false);
  expect(matchesCredit(intent, { ...confirm, lines: [] })).toBe(false);
  const pay = {
    branch: 'centro',
    path: 'credit' as const,
    body: {
      requestId: 'intento-01',
      box: sale.box,
      shiftId: 'turno-0001',
      action: 'pay',
      amount: 3000,
      id: 83,
    },
  };
  const result = {
    account,
    events: [-1000, -2000].map((amount) => ({ kind: 'Abono', amount, box: sale.box })),
  };
  expect(matchesCredit(pay, result)).toBe(true);
  expect(matchesCredit(pay, { ...result, events: result.events.slice(0, 1) })).toBe(false);
  expect(
    durableIntent({ ...pay, body: { ...pay.body, note: 'motivo privado' } }).body,
  ).not.toHaveProperty('note');
});

test('Saldo anterior exige importe, fecha real, referencia, límite y aceptación expresa', () => {
  const check = (confirmed = true, amount = 2500, due = '2028-02-29', note = 'Folio 42') =>
    creditOpening(true, confirmed, amount, 2500, due, '2028-02-28', note);
  expect(check()).toEqual({ amount: 2500, due: '2028-02-29', note: 'Folio 42' });
  expect(check(false)).toBeNull();
  expect(check(true, 0)).toBeNull();
  expect(check(true, 2501)).toBeNull();
  for (const d of ['2028-02-30', '2028-02-27', '2029-02-28']) expect(check(true, 10, d)).toBeNull();
  expect(check(true, 100, '2028-02-29', '   ')).toBeNull();
  expect(creditOpening(false, false, 0, 0, '', '', '')).toBeUndefined();
  const proof = creditProof(
    'Centro',
    [
      {
        id: 1,
        at: Date.now(),
        ticket: -9,
        amount: -100,
        kind: 'Abono',
        actor: 'a',
        box: 'Caja 01',
        balance: 1000,
        note: '',
      },
    ],
    1000,
  );
  expect(proof).toContain('Saldo inicial');
  expect(proof).not.toContain('#-');
});
