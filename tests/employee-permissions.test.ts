import { test, expect } from 'bun:test';
import {
  canVisit,
  defaultPermissions,
  effectivePermissions,
  permissionForCommand,
  permissionKeys,
  permits,
  visibleSale,
} from '../src/app/permissions';
import { initial, checkout, hold, inspectHold, sampleSales } from '../src/app/model';
import { saveEmployee } from '../src/app/management-model';
import { type Employee, priced, requestApproval, savePromotion } from '../src/app/phase3';
import { posCommands } from '../src/app/pos-commands';
import { basket } from '../src/app/register-recovery';
import { isPendingTerminal } from '../src/app/payment-draft';

test('Una lista vacía desactiva ventas y gestión, sin quitar el acceso al historial propio', () => {
  const [, manager, cashier] = initial().team;
  expect(effectivePermissions(cashier)).toEqual(['sell', 'orders']);
  expect(defaultPermissions('Encargado')).not.toContain('discounts');
  for (const person of [cashier, manager]) {
    person.permissions = [];
    expect(canVisit(person, 'ventas')).toBe(true);
    for (const page of [
      'inicio',
      'vender',
      'pedidos',
      'inventario',
      'tienda',
      'cajas',
      'ajustes',
      'equipo',
      'auditoria',
    ])
      expect(canVisit(person, page)).toBe(false);
    for (const path of [
      'sales',
      'claims',
      'tills',
      'favorites',
      'orders',
      'settings',
      'unknown',
      'refunds',
    ])
      expect(permissionForCommand(person, { branch: 'a', path, body: {} })).toBe(false);
  }
});
test('El cajero nunca hereda ventas de otros ni administración, ni siquiera con todos los permisos', () => {
  const s = initial();
  const [owner, manager, cashier] = s.team;
  const [mine, another] = sampleSales(s.branches[0], s.anchor);
  cashier.permissions = [...permissionKeys];
  expect(visibleSale(cashier, '3', mine)).toBe(true);
  expect(visibleSale(cashier, '3', another)).toBe(false);
  expect(visibleSale(cashier, '3', { ...mine, sellerId: undefined })).toBe(false);
  expect(visibleSale(manager, '3', another)).toBe(true);
  manager.permissions = ['orders', 'finance'];
  expect(visibleSale(manager, '3', another)).toBe(false);
  for (const person of [cashier, manager]) {
    for (const page of [
      'inicio',
      'asistente',
      'finanzas',
      'conciliacion',
      'sucursales',
      'propietario',
      'equipo',
      'auditoria',
      'ajustes',
    ])
      expect(canVisit(person, page)).toBe(false);
  }
  owner.permissions = [];
  expect(effectivePermissions(owner)).toEqual(permissionKeys);
  expect(canVisit(owner, 'equipo')).toBe(true);
  expect(visibleSale(owner, '1', mine)).toBe(true);
});
test('El propietario cambia permisos por empleado sin alterar otras cuentas ni el rol', () => {
  const state = initial();
  const employee: Employee = { ...state.team[2], permissions: ['orders', 'inventory', 'branchSales'] };
  saveEmployee(state, employee);
  const [, manager, cashier] = state.team;
  expect(permits(cashier, 'branchSales')).toBe(false);
  expect(permits(cashier, 'prices')).toBe(false);
  expect(canVisit(cashier, 'conteo')).toBe(true);
  expect(canVisit(cashier, 'pedidos')).toBe(true);
  expect(canVisit(cashier, 'vender')).toBe(false);
  expect(permits(manager, 'branchSales')).toBe(true);
  state.operator = manager.id;
  manager.permissions = ['sell'];
  requestApproval(state, 9000);
  expect(state.requests[0].actorId).toBe(manager.id);
  expect(() => saveEmployee(state, cashier)).toThrow();
});
test('Descuento por línea, promociones, permiso, pausa, terminal y cola conservan el mismo precio', () => {
  const state = initial();
  const b = state.branches[0];
  Object.assign(b, { remoteId: 'local' });
  b.boxes[0].shiftId = 'shift-caja-01';
  const p = b.products[0];
  p.price = 101;
  savePromotion(b, {
    id: 0,
    productId: p.id,
    percent: 10,
    min: 1,
    name: 'Oferta',
    start: '2020-01-01',
    end: '2099-01-01',
    active: true,
  });
  const item = priced(b, p, 2, 50);
  expect(item.price).toBe(46);
  for (const invalid of [0, 100, 2.5, -1]) expect(() => priced(b, p, 1, invalid)).toThrow();
  const pause = hold(b, b.boxes[0], [item]);
  expect(inspectHold(b, pause).lines[0].price).toBe(46);
  expect(inspectHold(b, pause, false).lines[0].price).toBe(91);
  const before = structuredClone(state);
  checkout(b, b.boxes[0], [item], 'Efectivo', 92);
  const [op] = posCommands(before, state);
  const cashier = state.team[2];
  expect(permissionForCommand(cashier, op)).toBe(false);
  cashier.permissions = ['sell', 'discounts'];
  expect(permissionForCommand(cashier, op)).toBe(true);
  expect(op.body['lines']).toEqual([{ id: p.id, qty: 2, price: 46, manualDiscount: 50 }]);
  const pending = {
    state: 'pending',
    attempt: 'a'.repeat(32),
    created: 1,
    amount: 92,
    lines: basket([item]),
  };
  expect(pending.lines).toEqual(op.body['lines']);
  expect(isPendingTerminal(pending)).toBe(true);
  expect(isPendingTerminal({ ...pending, lines: [{ ...item, manualDiscount: 100 }] })).toBe(false);
});
