import { test, expect } from 'bun:test';
import { initial } from '../src/app/model';
import { priced } from '../src/app/phase3';
import {
  parseStatement,
  statementTemplate,
  validStatement,
  validReference,
} from '../src/app/external-model';
import { matchesCounter } from '../src/app/counter-model';
import {
  localReserve,
  reserveBlock,
  visibleExpiry,
  prepareReservation,
  matchesReservation,
  reserveDevice,
} from '../src/app/reserved-credit';
import { creditBlocked } from '../src/app/credit-model';

test('Solo se importan medio, referencia ASCII y pesos exactos. Reporta errores por fila', () => {
  const rows = parseStatement(
    statementTemplate + 'Transferencia,00/000A,10.50\nTarjeta,TPV_1.2,9.5',
  ).rows;
  expect(rows).toEqual([
    { method: 'Transferencia', amount: 1050, reference: '00/000A' },
    { method: 'Tarjeta', amount: 950, reference: 'TPV_1.2' },
  ]);
  expect(parseStatement('importe;referencia;medio\n10,50;00/000A;transferencia').rows[0]).toEqual(
    rows[0],
  );
  const bad = parseStatement(
    statementTemplate + 'Transferencia,AAA,12\nTarjeta,aaa,12\nTarjeta,123,0.011\nTerminal,222,20',
  );
  expect(bad.errors.map((e) => e.row)).toEqual([2, 3, 4]);
  for (const r of ['!', 'A%&', 'ñaa', 'A'.repeat(81), '000\n1', '="ABC"'])
    expect(validReference(r)).toBe(false);
  expect(() => parseStatement('medio,referencia,importe,nombre\nTarjeta,000,10,Prueba')).toThrow();
  expect(() => parseStatement(statementTemplate + 'Tarjeta,111,1\n'.repeat(501))).toThrow();
  const preview = { valid: true, total: 2000, count: 2, tickets: [1, 2], errors: [] };
  expect(validStatement(rows, preview)).toBe(true);
  expect(validStatement(rows, { ...preview, tickets: [1, 1] })).toBe(false);
  expect(validStatement(rows, { ...preview, total: 1999 })).toBe(false);
  const operation = {
    path: 'continuity' as const,
    branch: '1',
    body: { requestId: 'abc', action: 'match', rows },
  };
  expect(matchesCounter(operation, { id: 1, action: 'match', count: 2, total: 2000 })).toBe(true);
  expect(matchesCounter(operation, { id: 1, action: 'match', count: 1, total: 2000 })).toBe(false);
});

function plan() {
  const shop = initial().branches[0];
  const till = shop.boxes[0];
  till.open = true;
  till.shiftId = 'turno';
  shop.promotions = [];
  shop.lots = [];
  const product = shop.products[0];
  product.price = 1450;
  product.stock = 2;
  const data = {
    id: 5,
    account: 9,
    box: till.name,
    shiftId: till.shiftId,
    amount: 3000,
    remaining: 3000,
    next: 1,
    expires: 21000,
    due: '2027-01-01',
    name: 'Nombre privado',
    actor: 'Operador privado',
  };
  const r = localReserve('local', data, 11000, 5000);
  return { shop, till, product, r, line: priced(shop, product) };
}
test('Una reserva no comparte el número secreto con otro operador ni sucursal', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
  } as Storage;
  expect(() => reserveDevice(storage, 'A', '1')).toThrow();
  const value = reserveDevice(storage, 'A', '1', true);
  expect(value).toMatch(/^[a-zA-Z0-9_-]{32,100}$/);
  expect(reserveDevice(storage, 'A', '1')).toBe(value);
  expect(() => reserveDevice(storage, 'A', '2')).toThrow();
  expect(() => reserveDevice(storage, 'B', '1')).toThrow();
});
test('El cupo caduca en el reloj del servidor, rechaza retrocesos, otro turno y excesos', () => {
  const { r, till } = plan();
  expect(JSON.stringify(r)).not.toContain('privado');
  expect(visibleExpiry(r)).toBe(15000);
  expect(reserveBlock(r, till, 3000, 14999)).toBe('');
  expect(reserveBlock(r, till, 3000, 15000)).toContain('venció');
  expect(reserveBlock({ ...r, latest: 9000 }, till, 10, 8900)).toContain('reloj');
  expect(reserveBlock(r, { ...till, shiftId: 'otro' }, 1, 8000)).toContain('turno');
  expect(reserveBlock(r, till, 3001, 8000)).toContain('insuficiente');
  const account = {
    id: 1,
    limit: 5000,
    balance: 1000,
    name: 'Ana',
    blocked: false,
    linked: false,
    version: 1,
    overdue: 0,
    nextDue: null,
    reserved: 3000,
  };
  expect(creditBlocked(account, 1000)).toBe('');
  expect(creditBlocked(account, 1001)).toContain('límite');
});
test('Cada folio descuenta inventario y cupo una vez sin cobro ni venta local de contado', () => {
  const { shop, till, product, r, line } = plan();
  const cash = till.cash;
  const sales = shop.sales.length;
  const a = prepareReservation(shop, till, [line], r, 5100);
  const b = prepareReservation(shop, till, [line], a.reservation, 5200);
  expect(product.stock).toBe(0);
  expect(till.cash).toBe(cash);
  expect(shop.sales.length).toBe(sales);
  expect(b.reservation.remaining).toBe(100);
  expect(b.reservation.next).toBe(3);
  expect(a.receipt).toContain('R5-1');
  expect(b.receipt).toContain('R5-2');
  expect(a.op.body.requestId).not.toBe(b.op.body.requestId);
  expect(a.op.body['credit']).toEqual({ id: 9, due: r.due, reservation: 5, seq: 1, createdAt: 11100 });
  expect(JSON.stringify(a.op)).not.toContain('privado');
  const receipt = {
    ...a.op.body,
    id: 10,
    total: 1450,
    method: 'Fiado',
    credit: { id: 9, original: 1450, outstanding: 1450, due: r.due, provisional: 'R5-1' },
  };
  expect(matchesReservation(a.op, receipt)).toBe(true);
  expect(
    matchesReservation(a.op, { ...receipt, credit: { ...receipt.credit, provisional: 'R5-2' } }),
  ).toBe(false);
  expect(matchesReservation(b.op, receipt)).toBe(false);
});
test('Un cambio de precio, descuento o falta de stock mantiene intacto el cupo', () => {
  const { shop, till, product, r, line } = plan();
  for (const changed of [
    { ...line, price: 1 },
    { ...line, manualDiscount: 10 },
    { ...line, qty: 3 },
  ]) {
    expect(() => prepareReservation(shop, till, [changed], r, 5500)).toThrow();
    expect(product.stock).toBe(2);
    expect(r.remaining).toBe(3000);
    expect(r.next).toBe(1);
  }
});
