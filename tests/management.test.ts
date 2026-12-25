import { test, expect } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { initial, line, checkout, refund, sampleSales } from '../src/app/model';
import {
  checkFiscal,
  fiscalExample,
  saveEmployee,
  ownerOverview,
  issueInvoice,
} from '../src/app/management-model';
import { invoicePdf } from '../src/app/management-invoice';

test('El equipo solo lo modifica un propietario y conserva su propia sesión', () => {
  const state = initial();
  const record = { id: 0, name: '  María   Ortiz ', role: 'Encargado' as const, active: true };
  saveEmployee(state, record);
  const e = state.team.at(-1)!;
  expect(e.name).toBe('María Ortiz');
  expect(() => saveEmployee(state, { ...record, name: 'maria ortiz' })).toThrow();
  expect(() => saveEmployee(state, { ...state.team[0], active: false })).toThrow();
  saveEmployee(state, { ...e, active: false });
  expect(e.active).toBe(false);
  expect(state.audit[0].action).toBe('Acceso desactivado');
  state.operator = state.team[1].id;
  expect(() => saveEmployee(state, { ...e, active: true })).toThrow();
  expect(state.audit).toHaveLength(2);
});

test('Facturas de prueba excluyen datos fiscales del registro y rechazan tickets duplicados o devueltos', async () => {
  const state = initial(),
    b = state.branches[0],
    box = b.boxes[0];
  const s = checkout(b, box, [line(b.products[0], 3)], 'Efectivo', 6000);
  const fiscal = checkFiscal({ ...fiscalExample(), name: 'Ejemplo descartable' });
  expect(() => checkFiscal({ ...fiscal, zip: 'wrong' })).toThrow();
  refund(b, s, box, new Map([[1, 1]]));
  const invoice = issueInvoice(state, s, b.sales);
  expect(invoice.total).toBe(4000);
  expect(() => issueInvoice(state, s, b.sales)).toThrow();
  const other = checkout(b, box, [line(b.products[0])], 'Efectivo', 2000);
  refund(b, other, box);
  expect(() => issueInvoice(state, other, b.sales)).toThrow();
  expect(Object.keys(b.invoices![0]).sort()).toEqual(['at', 'id', 'ticket', 'total']);
  expect(JSON.stringify(state)).not.toContain(fiscal.name);
  const pdf = await PDFDocument.load(await invoicePdf(b.name, s, invoice, fiscal));
  expect(pdf.getTitle()).toContain('Sin validez fiscal');
  refund(b, s, box);
  const copy = await PDFDocument.load(await invoicePdf(b.name, s, invoice));
  expect(copy.getPageCount()).toBe(1);
  expect(invoice.total).toBe(4000);
});

test('La vista del propietario consolida ventas netas, alertas y cajas entre sucursales', () => {
  const state = initial();
  const [a, b] = state.branches;
  const overview = () => ownerOverview(state, [...a.sales, ...sampleSales(a, state.anchor)]);
  const start = overview();
  const sale = checkout(b, b.boxes[0], [line(b.products[0], 2)], 'Efectivo', 4000);
  refund(b, sale, b.boxes[0], new Map([[1, 1]]));
  const result = overview();
  expect(result.total - start.total).toBe(2000);
  expect(result.open).toBe(2);
  expect(result.branches.every((s) => s.low > 0)).toBe(true);
  expect(result.count - start.count).toBe(1);
});
