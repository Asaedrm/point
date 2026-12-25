import { test, expect } from 'bun:test';
import { initial, day, checkout, refund, readRegister, exchange } from '../src/app/model';
import { reconcile, financials, ledger } from '../src/app/operations-model';
import {
  dateKey,
  savePromotion,
  priced,
  savings,
  available,
  addLot,
  writeOff,
  untracked,
  allowed,
  requestApproval,
  resolveApproval,
  approvalFor,
  operator,
} from '../src/app/phase3';
import { reserve, settle } from '../src/app/layaways';
import { receipt, makePdf } from '../src/app/ticket-pdf';
import { encodeTicket, decodeTicket } from '../src/app/ticket-web';
const date = (n = 0) => dateKey(new Date(day(n)));
const demo = () => {
  const state = initial(),
    b = state.branches[0],
    [box, other] = b.boxes,
    [p, q] = b.products;
  other.open = true;
  const promo = {
    id: 0,
    name: 'Par',
    productId: p.id,
    percent: 15,
    min: 2,
    start: date(),
    end: date(5),
    active: true,
  };
  return { state, b, box, other, p, q, promo };
};
test('Se aplica la mejor promoción vigente por unidad y se reembolsa al precio cobrado', () => {
  const { b, p, q, box, promo } = demo();
  savePromotion(b, promo);
  savePromotion(b, { ...promo, name: 'Especial', percent: 25 });
  savePromotion(b, { ...promo, percent: 90, start: date(1) });
  expect(priced(b, p, 1).price).toBe(2000);
  const cart = [priced(b, p, 3)];
  expect(savings(cart)).toBe(1500);
  const sale = checkout(b, box, cart, 'Efectivo', 5000);
  expect(box.cash).toBe(4500);
  b.promotions![1].active = false;
  b.promotions![2].active = false;
  expect(refund(b, sale, box, new Map([[p.id, 1]])).total).toBe(1500);
  expect(exchange(b, sale, box, new Map([[p.id, 1]]), [priced(b, q)]).difference).toBe(1350);
  expect(box.cash).toBe(4350);
});
test('Lotes vigentes salen primero, un vencido no se vende ni se duplica, la merma queda al costo histórico', () => {
  const { b, box, p } = demo();
  addLot(b, p.id, 'A', date(3), 3);
  addLot(b, p.id, 'B', date(1), 2);
  addLot(b, p.id, 'C', date(-1), 56);
  expect(untracked(b, p)).toBe(1);
  expect(available(b, p)).toBe(6);
  const before = JSON.stringify(b);
  expect(() => checkout(b, box, [priced(b, p, 7)], 'Tarjeta', 14000)).toThrow();
  expect(() => addLot(b, p.id, 'X', date(), 2)).toThrow();
  expect(JSON.stringify(b)).toBe(before);
  const sale = checkout(b, box, [priced(b, p, 4)], 'Efectivo', 8000);
  expect(b.lots!.map((l) => l.qty)).toEqual([56, 0, 1]);
  refund(b, sale, box, new Map([[p.id, 1]]));
  expect(b.lots!.map((l) => l.qty)).toEqual([56, 1, 1]);
  refund(b, sale, box);
  expect(b.lots!.map((l) => l.qty)).toEqual([56, 2, 3]);
  p.cost = 123;
  writeOff(b, p.id, 3, 56, 'Caducidad');
  const report = financials(b, b.sales, ledger(b, day(-40)), false);
  expect(report.waste).toBe(56 * 1400);
  expect(report.profit).toBe(-56 * 1400);
  expect(p.stock).toBe(6);
});
test('El QR y el PDF conservan el desglose del apartado sin enviar costos, perfiles ni credenciales', async () => {
  const { b, p, box, promo } = demo();
  savePromotion(b, promo);
  const order = reserve(b, box, [priced(b, p, 2)], date(1), 1200, { token: 'private-wallet' });
  const sale = settle(b, box, order, 2200)!;
  const r = receipt(sale, b.name);
  const ticket = decodeTicket(encodeTicket({ ...r, printedName: 'Perfil del comprador' }));
  expect(ticket.deposit).toBe(1200);
  expect(ticket.layawayId).toBe(1);
  expect(ticket.savings).toBe(600);
  expect(JSON.stringify(ticket)).not.toMatch(
    /private-wallet|Perfil del comprador|actor|operator|cost|allocations/,
  );
  expect(() => decodeTicket(encodeTicket({ ...r, deposit: r.received + 1 }))).toThrow();
  expect((await makePdf(ticket)).length).toBeGreaterThan(2000);
});
test('El anticipo congela el precio, soporta abonos entre cajas y produce un solo ticket', () => {
  const { b, box, other, p, promo } = demo();
  savePromotion(b, promo);
  const r = reserve(b, box, [priced(b, p, 2)], date(2), 1000, { token: 'private' });
  expect(b.sales.length).toBe(0);
  expect(p.stock).toBe(60);
  p.price = 8000;
  expect(settle(b, other, r, 400)).toBeUndefined();
  expect(() => settle(b, other, r, 2001)).toThrow();
  expect(box.cash).toBe(1000);
  expect(other.cash).toBe(400);
  const ticket = settle(b, other, r, 2000)!;
  expect(ticket.total).toBe(3400);
  expect(ticket.wallet?.token).toBe('private');
  expect(b.sales.length).toBe(1);
  expect(p.stock).toBe(60);
  expect(() => settle(b, other, r, 2000)).toThrow();
  expect(() => settle(b, other, r, 0, true)).toThrow();
  const cash = (name: string) => reconcile(b.sales, date(), name, b.layaways).expected.Efectivo;
  expect(cash(box.name)).toBe(1000);
  expect(cash(other.name)).toBe(2400);
  expect(cash('')).toBe(3400);
  refund(b, ticket, other);
  expect(cash('')).toBe(0);
  expect(p.stock).toBe(62);
});
test('Apartado solo con unidades vigentes hasta entrega; cancelar reintegra efectivo y lote sin venta', () => {
  const { b, p, box } = demo();
  addLot(b, p.id, 'A', date(1), 62);
  const cart = [priced(b, p, 2)];
  expect(() => reserve(b, box, cart, date(2), 500)).toThrow();
  const r = reserve(b, box, cart, date(1), 500);
  expect(b.lots![0].qty).toBe(60);
  settle(b, box, r, 0, true);
  expect(b.lots![0].qty).toBe(62);
  expect(box.cash).toBe(0);
  expect(b.sales.length).toBe(0);
  expect(reconcile([], date(), '', b.layaways).expected.Efectivo).toBe(0);
});
test('Migración y solicitudes independientes por tienda, persona, caja y folio', () => {
  const { state } = demo();
  const { operator: unused, team, audit, requests, ...old } = state;
  const current = readRegister(JSON.stringify(old));
  expect(operator(current).role).toBe('Propietario');
  current.operator = 3;
  expect(allowed(operator(current).role, 'equipo')).toBe(false);
  requestApproval(current, 9000);
  const req = current.requests[0];
  expect(() => requestApproval(current, 9000)).toThrow();
  expect(() => resolveApproval(current, req, true)).toThrow();
  current.operator = 1;
  resolveApproval(current, req, true);
  expect(() => resolveApproval(current, req, true)).toThrow();
  current.operator = 3;
  expect(approvalFor(current, 9000)?.status).toBe('Aprobada');
  current.active = 1;
  expect(approvalFor(current, 9000)).toBeUndefined();
  current.active = 0;
  current.till = 1;
  expect(approvalFor(current, 9000)).toBeUndefined();
  expect(current.audit).toHaveLength(2);
});
