import { expect, test } from 'bun:test';
import {
  initial,
  change,
  checkout,
  exchange,
  refund,
  line,
  hold,
  day,
  type Branch,
  type Product,
} from '../src/app/model';
import {
  addLot,
  dateKey,
  logEvent,
  priced,
  requestApproval,
  resolveApproval,
  savePromotion,
  writeOff,
} from '../src/app/phase3';
import { createQuote, toggleFavorite } from '../src/app/quotes-model';
import { reserve, settle } from '../src/app/layaways';
import {
  addSupplier,
  closeOrder,
  expense,
  ledger,
  localDate,
  order,
  recordReview,
} from '../src/app/operations-model';
import { applyCount, discardCount, forgetCount, setCount } from '../src/app/stocktake-model';
import { createOrder, importOrders, move, reprice } from '../src/app/growth-model';
import {
  addClaim,
  closeClaim,
  finishGift,
  prepareGift,
  reasons,
  savePolicy,
  saveRule,
} from '../src/app/benefits-model';
import { posCommands, preparePos } from '../src/app/pos-commands';

const token = 'a'.repeat(32);
const due = dateKey(new Date(day(7)));
const version = (p: Product) => (p as Product & { version: number }).version;
const box = 'Caja 01';
const shiftId = 'shift-caja-01';

function register() {
  const state = initial();
  state.branches.forEach((b, i) => {
    Object.assign(b, { remoteId: i ? 'norte' : 'centro', demo: 0 });
    b.products = b.products.slice(0, 3);
    for (const p of b.products) Object.assign(p, { version: 7, stock: 10 });
    b.operations = ledger(b, state.anchor);
    b.storefront = Object.assign(
      { hidden: [] as number[], open: true, pickup: 'Local' },
      { version: 3, receiptNote: 'Gracias', published: false },
    );
  });
  const [b, other] = state.branches;
  const [p, q] = b.products;
  const till = b.boxes[0];
  till.shiftId = shiftId;
  let prior = structuredClone(state);
  const commit = () => {
    const result = preparePos(prior, state);
    prior = structuredClone(state);
    return result;
  };
  const only = (path: string) => {
    const result = commit();
    expect(result.map((c) => c.path)).toEqual([path]);
    expect(result[0].branch).toBe('centro');
    return result[0];
  };
  return { state, b, p, q, till, other, commit, only, preview: () => posCommands(prior, state) };
}

test('Venta mixta con descuento y Wallet conserva solo los campos permitidos y una única operación', () => {
  const { state, b, p, till, only, preview, commit } = register();
  savePromotion(b, {
    id: 0,
    name: '2 unidades',
    productId: p.id,
    min: 2,
    percent: 10,
    start: dateKey(),
    end: due,
    active: true,
  });
  expect(only('promotions').creates).toEqual({ kind: 'promotions', local: 1 });
  const sale = checkout(b, till, [priced(b, p, 2)], 'Mixto', 4000, { Efectivo: 1600, Tarjeta: 2000 });
  sale.paymentRef = 'POS-123';
  sale.wallet = Object.assign({ token }, { private: 'nunca en la cola' });
  const snapshot = structuredClone(state);
  const a = preview();
  expect(state).toEqual(snapshot);
  expect(preview()).toEqual(a);
  expect(only('sales')).toEqual({
    branch: 'centro',
    path: 'sales',
    creates: { kind: 'sales', local: sale.id },
    body: {
      box,
      shiftId,
      ref: sale.ref,
      lines: [{ id: p.id, qty: 2, price: 1800 }],
      received: 4000,
      payments: { Efectivo: 1600, Tarjeta: 2000 },
      paymentRef: 'POS-123',
      walletToken: token,
    },
  });
  expect(version(p)).toBe(8);
  expect(commit()).toEqual([]);
});

test('Una referencia creada al guardar se conserva para devoluciones parciales y cambios', () => {
  const { b, p, till, only } = register();
  const sale = checkout(b, till, [line(p, 3)], 'Efectivo', 6000);
  delete sale.ref;
  delete b.references;
  const sent = only('sales');
  expect(sent.body.ref).toMatch(/^PT1[A-F0-9]{32}$/);
  expect(sale.ref).toBe(sent.body.ref);
  refund(b, sale, till, new Map([[p.id, 1]]));
  expect(only('refunds').body).toEqual({
    ref: sale.ref,
    expectedCredited: 0,
    box,
    shiftId,
    lines: [{ id: p.id, qty: 1 }],
  });
  exchange(b, sale, till, new Map([[p.id, 1]]), [line(p)]);
  const replacement = b.sales[0];
  expect(only('refunds')).toEqual({
    path: 'refunds',
    branch: 'centro',
    creates: { kind: 'sales', local: replacement.id },
    body: {
      ref: sale.ref,
      expectedCredited: p.price,
      box,
      shiftId,
      lines: [{ id: p.id, qty: 1 }],
      replacement: [{ id: p.id, qty: 1, price: p.price }],
      replacementRef: replacement.ref,
    },
  });
  expect(version(p)).toBe(11);
  refund(b, sale, till);
  expect(only('refunds').body.lines).toEqual([{ id: p.id, qty: 1 }]);
});

test('Autorización de cajero se consume con el reembolso y se resuelve en la sucursal del ticket', () => {
  const { state, b, p, till, only } = register();
  const sale = checkout(b, till, [line(p)], 'Efectivo', p.price);
  only('sales');
  state.operator = 3;
  requestApproval(state, sale.id);
  const req = state.requests[0];
  expect(only('approvals').body).toEqual({ action: 'request', box, shiftId, ref: sale.ref });
  state.active = 1;
  state.operator = 1;
  resolveApproval(state, req, true);
  expect(only('approvals').body).toEqual({ id: req.id, action: 'approve' });
  state.active = 0;
  state.operator = 3;
  refund(b, sale, till);
  req.status = 'Usada';
  only('refunds');
});

test('Apartados generan una reserva, un abono y una liquidación o cancelación sin repetir el cobro', () => {
  const { b, p, till, only } = register();
  const doc = reserve(b, till, [line(p)], due, 500, { token });
  expect(only('layaways').body).toEqual({
    box,
    shiftId,
    due,
    deposit: 500,
    lines: [{ id: p.id, qty: 1, price: p.price }],
    walletToken: token,
  });
  settle(b, till, doc, 500);
  expect(only('layaways').body).toEqual({
    id: doc.id,
    box,
    shiftId,
    action: 'pay',
    amount: 500,
    expectedPaid: 500,
  });
  const sale = settle(b, till, doc, 1000)!;
  expect(only('layaways')).toEqual({
    branch: 'centro',
    path: 'layaways',
    creates: { kind: 'sales', local: sale.id },
    body: { id: doc.id, action: 'pay', amount: 1000, box, shiftId, ref: sale.ref, expectedPaid: 1000 },
  });
  expect(version(p)).toBe(8);
  const canceled = reserve(b, till, [line(p)], due, 1000);
  only('layaways');
  settle(b, till, canceled, 1000, true);
  expect(only('layaways').body).toEqual({
    action: 'cancel',
    box,
    shiftId,
    id: canceled.id,
    expectedPaid: 1000,
  });
  expect(version(p)).toBe(10);
});

test('Un apartado recuperado con varios abonos conserva el saldo previo a cada movimiento', () => {
  const { b, p, till, commit } = register();
  const doc = reserve(b, till, [line(p)], due, 500);
  settle(b, till, doc, 250);
  const sale = settle(b, till, doc, 1250)!;
  const ops = commit();
  expect(ops.map((op) => op.path)).toEqual(['layaways', 'layaways', 'layaways']);
  expect(ops[0].body['deposit']).toBe(500);
  expect(ops[1].body).toEqual({
    id: doc.id,
    action: 'pay',
    amount: 250,
    box,
    shiftId,
    expectedPaid: 500,
  });
  expect(ops[2].body).toEqual({
    id: doc.id,
    action: 'pay',
    amount: 1250,
    box,
    shiftId,
    ref: sale.ref,
    expectedPaid: 750,
  });
});

test('Un pedido manual recibe un identificador estable y se entrega atómicamente con su venta', () => {
  const { b, p, only, till, commit } = register();
  const doc = createOrder(b, 'WhatsApp', [line(p)]);
  const sent = only('orders');
  expect(doc.externalId).toMatch(/^[0-9a-f]{32}$/);
  const id = doc.externalId!;
  expect(sent.body).toEqual({ id, channel: 'WhatsApp', lines: [{ id: p.id, qty: 1, price: p.price }] });
  move(b, till, doc, 'En preparación');
  expect(only('order-status').body).toEqual({ id, status: 'En preparación' });
  p.price += 100;
  only('products');
  reprice(b, doc);
  expect(only('orders/reprice').body).toEqual({ id, lines: [{ id: p.id, qty: 1, price: p.price }] });
  move(b, till, doc, 'Listo');
  expect(only('order-status').body).toEqual({ id, status: 'Listo' });
  const sale = move(b, till, doc, 'Entregado');
  const command = only('sales');
  expect(command.body.orderId).toBe(id);
  expect(command.body.ref).toBe(sale!.ref);
  importOrders(b, [
    { id: token, at: Date.now(), channel: 'Tienda en línea', lines: [line(p)], status: 'Nuevo' },
  ]);
  expect(commit()).toEqual([]);
  const remote = b.customerOrders!.find((o) => o.externalId === token)!;
  move(b, till, remote, 'Cancelado');
  expect(only('order-status').body).toEqual({ id: token, status: 'Cancelado' });
});

test('Los ajustes de tienda conservan la versión y no publican ni copian credenciales', () => {
  const { b, p, only, commit } = register();
  b.storefront!.hidden.push(p.id);
  expect(only('settings').body).toEqual({
    version: 3,
    hidden: [p.id],
    open: true,
    pickup: 'Local',
    receiptNote: 'Gracias',
  });
  b.storefront!.published = true;
  expect(commit()).toEqual([]);
  b.storefront!.open = false;
  expect(only('settings').body.version).toBe(4);
});

test('Traspaso se envía solo en origen y remapea el producto nuevo en el destino', () => {
  const { b, p, other, only } = register();
  other.products = [];
  const target = { ...p, stock: 0, id: 55 };
  other.products.push(target);
  change(other, target, 2, 'Desde ' + b.name);
  change(b, p, -2, 'Hacia ' + other.name + ' · Reposición');
  expect(only('transfers')).toEqual({
    branch: 'centro',
    path: 'transfers',
    body: { id: p.id, destination: 'norte', qty: 2 },
    creates: { kind: 'products', local: target.id },
  });
  expect(version(p)).toBe(8);
  expect(version(target)).toBe(2);
  change(other, target, 1, 'Desde ' + b.name);
  change(b, p, -1, 'Hacia ' + other.name);
  expect(only('transfers').creates).toBeUndefined();
  expect(version(target)).toBe(3);
});

test('Los cambios de producto y los ajustes absolutos usan la versión local acumulada', () => {
  const { b, p, only } = register();
  const fresh = { ...p, id: 500, code: 'OTRO', stock: 6 };
  b.products.unshift(fresh);
  b.changes.unshift({ at: Date.now(), qty: 6, name: p.name, reason: 'Stock inicial' });
  expect(only('products').creates).toEqual({ kind: 'products', local: 500 });
  expect(version(fresh)).toBe(2);
  fresh.name = 'Nuevo';
  expect(only('products').body).toEqual({ id: 500, name: 'Nuevo', version: 2 });
  change(b, fresh, -1, 'Salida');
  expect(only('stock').body).toEqual({ id: 500, action: 'out', qty: 1, reason: 'Salida' });
  change(b, fresh, 2, 'Entrada · Tienda');
  expect(only('stock').body).toEqual({ id: 500, action: 'in', qty: 2, reason: 'Entrada · Tienda' });
  change(b, fresh, -7, 'Conteo · Ajuste');
  expect(only('stock').body).toEqual({
    id: 500,
    action: 'out',
    qty: 7,
    version: 5,
    reason: 'Conteo · Ajuste',
  });
  fresh.archived = true;
  expect(only('products').body).toEqual({ id: 500, archived: true, version: 6 });
  fresh.archived = false;
  expect(only('products').body).toEqual({ id: 500, archived: false, version: 7 });
});

test('Lotes, mermas y conteo físico actualizan versiones sin repetir los ajustes derivados', () => {
  const { state, b, p, q, only } = register();
  addLot(b, p.id, 'az', due, 5);
  expect(only('lots').body).toEqual({ productId: p.id, code: 'AZ', expiry: due, qty: 5 });
  writeOff(b, p.id, b.lots![0].id, 2, 'Daño');
  expect(only('stock').body).toEqual({
    id: p.id,
    action: 'waste',
    qty: 2,
    lotId: b.lots![0].id,
    reason: 'Daño',
  });
  setCount(state, p, 5);
  expect(only('counts').body).toEqual({ action: 'save', lines: [{ id: p.id, qty: 5, version: 9 }] });
  setCount(state, q, q.stock);
  only('counts');
  forgetCount(state, q.id);
  expect(only('counts').body).toEqual({ action: 'remove', id: q.id });
  applyCount(state);
  expect(only('counts').body).toEqual({ action: 'apply' });
  expect(version(p)).toBe(10);
  setCount(state, p, 5);
  only('counts');
  applyCount(state);
  expect(only('counts').body).toEqual({ action: 'apply' });
  expect(version(p)).toBe(10);
  setCount(state, q, 4);
  only('counts');
  discardCount(state);
  expect(only('counts').body).toEqual({ action: 'discard' });
});

test('Recibir una compra actualiza el costo y las existencias exclusivamente mediante purchases', () => {
  const { b, p, only } = register(),
    data = b.operations!;
  addSupplier(data, 'Proveedor', '5512345678');
  const supplier = only('suppliers');
  const row = { id: p.id, qty: 4, cost: 800 };
  const purchase = order(b, data, 'Proveedor', [{ ...row, name: p.name }]);
  expect(only('purchases').body).toEqual({ supplierId: supplier.creates!.local, lines: [row] });
  closeOrder(b, data, purchase, true);
  expect(only('purchases').body).toEqual({ id: purchase.id, action: 'receive' });
  expect(version(p)).toBe(8);
  const other = order(b, data, 'Proveedor', [{ ...row, name: p.name }]);
  only('purchases');
  closeOrder(b, data, other, false);
  expect(only('purchases').body).toEqual({ id: other.id, action: 'cancel' });
  expense(data, 'Otros', 'Traslado', 1000);
  expect(only('expenses').body).toEqual({ category: 'Otros', concept: 'Traslado', amount: 1000 });
  const actual = { Efectivo: 500, Tarjeta: 1000, Transferencia: 0, NFC: 0 };
  const expected = { ...actual, Efectivo: 501 };
  recordReview(data, localDate(), '', expected, actual);
  expect(only('reviews').body).toEqual({ date: localDate(), expected, actual });
});

test('Pausas, cotizaciones y favoritos transmiten precios revisados sin costos', () => {
  const { state, b, p, till, only, commit } = register();
  const ticket = hold(b, till, [line(p)], { token });
  const rows = [{ id: p.id, qty: 1, price: p.price }];
  expect(only('paused').body).toEqual({ action: 'hold', box, lines: rows, walletToken: token });
  b.paused!.pop();
  const swap = hold(b, till, [line(p, 2)]);
  logEvent(state, 'Venta reanudada', '');
  expect(commit().map((c) => c.body.action)).toEqual(['hold', 'resume']);
  b.paused!.pop();
  logEvent(state, 'Venta descartada', '');
  expect(only('paused').body).toEqual({ id: swap.id, action: 'discard' });
  expect(swap.id).not.toBe(ticket.id);
  const doc = createQuote(b, [line(p)], 7);
  expect(only('quotes').body).toEqual({ days: 7, lines: rows });
  doc.loaded = Date.now();
  expect(only('quotes').body).toEqual({ id: doc.id, action: 'load' });
  toggleFavorite(b, p.id);
  expect(only('favorites').body).toEqual({ productId: p.id, active: true });
  toggleFavorite(b, p.id);
  expect(only('favorites').body).toEqual({ productId: p.id, active: false });
});

test('Garantías, facturas, reglas y canjes respetan la privacidad y evitan repetir mermas', () => {
  const { b, p, till, only, commit } = register();
  const rule = { active: true, step: 1000, threshold: 10, gift: p.id };
  saveRule(b, rule);
  expect(only('reward-rule').body).toEqual(rule);
  prepareGift(b, 'canje', token, 10);
  expect(commit()).toEqual([]);
  finishGift(b, 'canje', false);
  expect(commit()).toEqual([]);
  prepareGift(b, 'nuevo', token, 10);
  expect(commit()).toEqual([]);
  finishGift(b, 'nuevo', true);
  expect(commit()).toEqual([]);
  const policy = { productId: p.id, days: 30, terms: 'Con comprobante' };
  savePolicy(b, policy);
  expect(only('policies').body).toEqual(policy);
  const sale = checkout(b, till, [line(p)], 'Efectivo', p.price);
  only('sales');
  b.policies = [];
  expect(only('policies').body).toEqual({ productId: p.id, days: 0 });
  b.invoices = [
    Object.assign({ id: 22, ticket: sale.id, at: Date.now(), total: sale.total }, { rfc: 'privado' }),
  ];
  expect(only('invoices').body).toEqual({ ticket: sale.id });
  const claim = addClaim(b, sale, p.id, reasons[0]);
  expect(only('claims').body).toEqual({ ticket: sale.id, productId: p.id, reason: reasons[0] });
  closeClaim(b, claim, false);
  expect(only('claims').body).toEqual({ id: claim.id, accept: false });
  addClaim(b, sale, p.id, reasons[1]);
  only('claims');
  refund(b, sale, till);
  only('refunds');
});

test('Crea, abre y cierra cajas con importes en centavos sin reenviar el efectivo estimado', () => {
  const { b, only } = register();
  const till = { name: 'Caja 03', open: false, cash: 0, float: 0 };
  b.boxes.push(till);
  expect(only('tills').body).toEqual({ box: till.name, action: 'create' });
  till.open = true;
  till.float = 1000;
  const open = only('tills').body;
  const shiftId = open.shiftId;
  expect(shiftId).toMatch(/^[a-f0-9]{32}$/);
  expect(open).toEqual({ box: till.name, action: 'open', amount: 1000, shiftId });
  till.open = false;
  till.float = 0;
  b.cuts.unshift({ at: Date.now(), name: till.name, count: 995, expected: 1000 });
  expect(only('tills').body).toEqual({ box: till.name, action: 'close', amount: 995, shiftId });
  till.open = true;
  expect(only('tills').body.shiftId).not.toBe(shiftId);
});

test('Las sucursales locales y la navegación no generan escrituras', () => {
  const local = initial();
  const updated = structuredClone(local);
  updated.branches[0].products[0].stock++;
  expect(posCommands(local, updated)).toEqual([]);
  const { state, commit } = register();
  state.active = 1;
  state.till = 1;
  state.operator = 2;
  state.branches.reverse();
  expect(commit()).toEqual([]);
});
