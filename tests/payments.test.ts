import { test, expect } from 'bun:test';
import {
  checkout,
  exchange,
  line,
  netPayments,
  refund,
  branch,
  hold,
  inspectHold,
  overview,
} from '../src/app/model';
import { PaymentDraft } from '../src/app/payment-draft';
import { receipt, makePdf } from '../src/app/ticket-pdf';
import { decodeTicket, encodeTicket } from '../src/app/ticket-web';

test('El efectivo aplicado al pago mixto excluye el cambio. Se informa cada medio por separado', async () => {
  const shop = branch('Tienda', 1),
    [p] = shop.products,
    box = shop.boxes[0];
  const draft = new PaymentDraft(6000);
  draft.method = 'Mixto';
  draft.parts = { Efectivo: 20, Tarjeta: 30 };
  expect(draft.ready).toBe(false);
  draft.fillRemainder('NFC');
  draft.parts['Transferencia'] = 5;
  expect(draft.ready).toBe(true);
  expect(draft.delta).toBe(500);
  expect(draft.channels).toEqual(['Tarjeta', 'Transferencia', 'NFC']);
  const sale = checkout(shop, box, [line(p, 3)], draft.method, draft.received, draft.applied);
  expect(box.cash).toBe(1500);
  expect(sale.payments).toEqual({ Efectivo: 1500, Tarjeta: 3000, Transferencia: 500, NFC: 1000 });
  const ticket = decodeTicket(encodeTicket(receipt(sale, shop.name)));
  expect(ticket.payments).toEqual(sale.payments);
  expect(JSON.stringify(ticket)).not.toContain('cost');
  expect((await makePdf(ticket)).length).toBeGreaterThan(500);
  const event = refund(shop, sale, box, new Map([[p.id, 1]]));
  expect(event.payments).toEqual({ Efectivo: 1500, Tarjeta: 500 });
  expect(box.cash).toBe(0);
  expect(overview(shop.sales, shop.products, 7).payments.map((p) => p.value)).toEqual([
    0, 2500, 500, 1000,
  ]);
  expect(netPayments(sale)).toEqual({ Efectivo: 0, Tarjeta: 2500, Transferencia: 500, NFC: 1000 });
  refund(shop, sale, box);
  expect(Object.values(netPayments(sale)).every((v) => v === 0)).toBe(true);
});

test('El cambio de un ticket mixto liquida solo la diferencia y admite una segunda devolución', () => {
  for (const id of [1, 2]) {
    const b = branch('Demo', 1),
      box = b.boxes[0],
      p = b.products[0],
      next = b.products[id];
    const ticket = checkout(b, box, [line(p)], 'Mixto', 2000, { Efectivo: 500, Tarjeta: 1500 });
    const held = box.cash;
    exchange(b, ticket, box, new Map([[p.id, 1]]), [line(next)]);
    expect(box.cash).toBe(held + next.price - p.price);
    expect(b.sales[0].payments).toEqual({ Efectivo: box.cash, Tarjeta: 1500 });
    refund(b, b.sales[0], box);
    expect(box.cash).toBe(0);
  }
});

test('Importes incompatibles, solo un medio y sobrepagos electrónicos se bloquean antes del registro', () => {
  const b = branch('Demo', 1),
    box = b.boxes[0],
    p = b.products[0];
  const before = JSON.stringify(b);
  const bad = [
    { Tarjeta: 1700, NFC: 299 },
    { Efectivo: -50, NFC: 2050 },
    { NFC: 2000 },
    { NFC: 500, Otro: 1500 },
  ];
  for (const parts of bad) expect(() => checkout(b, box, [line(p)], 'Mixto', 2000, parts)).toThrow();
  expect(() => checkout(b, box, [line(p)], 'NFC', 2050)).toThrow();
  expect(JSON.stringify(b)).toBe(before);
});

test('Pausar conserva únicamente el vínculo de Wallet, sin reservar stock. Recuperar revisa precios y cantidades', () => {
  const b = branch('Demo', 1),
    box = b.boxes[0],
    p = b.products[0];
  const original = p.stock;
  const ticket = hold(b, box, [line(p, 2)], { ...{ phone: 'privado' }, token: 'token' });
  expect(JSON.stringify(b.paused)).not.toContain('privado');
  expect(b.sales).toHaveLength(0);
  expect(p.stock).toBe(original);
  p.stock = 1;
  p.price++;
  const result = inspectHold(b, ticket);
  expect(result.updated).toBe(true);
  expect(result.lines[0].qty).toBe(1);
  expect(result.problems).toHaveLength(1);
  p.archived = true;
  expect(inspectHold(b, ticket).lines).toHaveLength(0);
});
