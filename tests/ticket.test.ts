import { test, expect } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { receipt, makePdf, sum } from '../src/app/ticket-pdf';
import { decodeTicket, encodeTicket } from '../src/app/ticket-web';

const sale = {
  id: 9012,
  at: Date.now(),
  box: 'Caja 02',
  client: 'Cliente privado',
  method: 'Efectivo',
  received: 5000,
  total: 4850,
  lines: [
    { id: 1, name: 'Café molido', price: 2000, qty: 1 },
    { id: 2, name: 'Leche entera', price: 2850, qty: 1 },
  ],
};
test('El QR web conserva precios y acentos sin datos del cliente ni identificadores de catálogo', () => {
  const r = receipt(sale, 'Sucursal Centro');
  const value = decodeTicket(encodeTicket(r));
  expect(value).toEqual(r);
  expect(sum(value)).toBe(sale.total);
  expect(JSON.stringify(value)).not.toContain(sale.client);
  expect(value.items[0]).toEqual(['Café molido', 1, 2000]);
  expect(() => decodeTicket('#ticket/no-valido')).toThrow();
});
test('El ticket conserva nombres de 150 sin ampliar el límite de otros datos', async () => {
  const name = 'Á'.repeat(143) + ' 500 ml';
  const renamed = (name: string) =>
    receipt({ ...sale, lines: sale.lines.map((line) => ({ ...line, name })) }, 'Sucursal Centro');
  const r = renamed(name);
  expect(decodeTicket(encodeTicket(r)).items[0][0]).toBe(name);
  expect((await makePdf(r)).length).toBeGreaterThan(0);
  expect(() => decodeTicket(encodeTicket({ ...r, branch: 'a'.repeat(101) }))).toThrow();
  expect(() => decodeTicket(encodeTicket(renamed(name + 'x')))).toThrow();
});
test('Los tickets largos de una venta devuelta se distribuyen en varias páginas', async () => {
  const lines = Array.from({ length: 42 }, (_, id) => ({
    id,
    name: 'Café de grano tostado y molido, presentación familiar ' + (id + 1),
    price: 8900,
    qty: 2,
  }));
  const r = receipt(
    { ...sale, returned: Date.now(), lines, total: 747600, received: 747600 },
    'Sucursal Norte',
  );
  expect(r.paid).toBe(false);
  const pdf = await PDFDocument.load(await makePdf(r));
  expect(pdf.getPageCount()).toBeGreaterThan(1);
  expect(pdf.getTitle()).toBe('Cobrario · Ticket #9012');
});

test('La caja y el QR público omiten los datos antiguos. Solo Wallet personaliza su PDF', async () => {
  const legacy = {
    ...sale,
    customerId: '525511112222',
    printedName: 'Ana Privada',
    wallet: { token: 'private-token' },
  };
  const anonymous = receipt(legacy, 'Centro');
  expect(anonymous).not.toHaveProperty('printedName');
  const personal = { ...anonymous, printedName: 'Ana Privada' };
  const value = decodeTicket(encodeTicket(personal));
  expect(JSON.stringify(value)).not.toMatch(/Ana Privada|525511112222|private-token/);
  expect((await PDFDocument.load(await makePdf(personal))).getPageCount()).toBe(1);
});
