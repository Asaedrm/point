import { describe, expect, test } from 'bun:test';
import { type Sale } from '../src/app/model';
import {
  cashSale,
  printerAddress,
  printerKey,
  printerSettings,
  ThermalAttempt,
  ticketLines,
} from '../src/app/thermal-ticket';

const sale: Sale = {
  id: 12,
  method: 'Fiado',
  at: 1700000000000,
  box: 'Caja',
  received: 2000,
  total: 12000,
  sellerId: 'privado',
  paymentRef: 'privado',
  credit: { id: 781245, due: '2030-02-11', original: 10000, outstanding: 6000 },
  lines: [
    { id: 9, name: 'Piña\x1bp\n' + 'X'.repeat(103), qty: 500, unit: 'kg', price: 24000, cost: 53823 },
  ],
};
const receipt = { branch: 'Centro', store: 'Café' };

describe('Impresión térmica', () => {
  test('El destino se guarda por sucursal y solo acepta IPv4 privada sin puerto', () => {
    expect(printerKey('tenant/centro')).not.toBe(printerKey('tenant/otra'));
    expect(printerKey('tenant/centro')).not.toBe(printerKey('otra/centro'));
    for (const ip of ['10.1.2.3', '172.16.1.1', '172.31.10.10', '192.168.2.40'])
      expect(printerAddress(ip)).toBe(true);
    for (const ip of [
      '8.8.8.8',
      '127.0.0.1',
      '::1',
      '10.0.1.255',
      '172.33.0.1',
      '10.1.2.3:9100',
      '192.168.01.2',
      'printer',
    ])
      expect(printerAddress(ip)).toBe(false);
    expect(printerSettings('{"width":80,"address":"8.8.8.8","drawer":true}')).toEqual({
      width: 80,
      address: '',
      drawer: false,
    });
    expect(printerSettings('bad').width).toBe(58);
  });
  test('Fiado a granel y devolución sin notas, costos ni secuencias de control', () => {
    for (const width of [58, 80] as const) {
      const lines = ticketLines({ ...receipt, sale, copy: true }, width);
      expect(lines.every((l) => l.length <= (width === 58 ? 32 : 48))).toBe(true);
      const text = lines.join('\n');
      expect(text).toContain('COPIA');
      expect(text).toContain('11/02/2030');
      expect(text).toContain('0.5 kg x $240.00');
      expect(text).toContain('$60.00');
      expect(text).not.toMatch(/privado|53823|781245|\x1b/);
      const back: Sale = {
        ...sale,
        credit: { ...sale.credit!, outstanding: 0 },
        refunds: [
          {
            at: 1720000000000,
            box: 'Caja',
            lines: sale.lines,
            total: 12000,
            creditReduction: 6000,
            waivedReduction: 500,
            payments: { Efectivo: 6000 },
          },
        ],
      };
      expect(cashSale(back)).toBe(false);
      const printed = ticketLines({ ...receipt, sale: back }, width).join('\n');
      expect(printed).toContain('Devolución total');
      expect(printed).toContain('Aplicado al saldo');
      expect(printed).toContain('$55.00');
      expect(printed).toContain('Ajuste cancelado');
      expect(printed).toContain('Efectivo devuelto');
      expect(printed).not.toContain('Vence el');
      const demo = ticketLines(receipt, width);
      expect(demo.length).toBeGreaterThan(4);
      expect(demo.join(' ')).not.toContain('Ticket #');
    }
  });
  test('Cajón solo con efectivo positivo y comprobantes sin reescribir la venta', () => {
    expect(cashSale(sale)).toBe(true);
    expect(cashSale({ ...sale, received: 0 })).toBe(false);
    const card = { ...sale, credit: undefined, method: 'Tarjeta', received: 12000 };
    expect(cashSale(card)).toBe(false);
    const mixed = {
      ...card,
      method: 'Mixto',
      payments: { Efectivo: 4000, Tarjeta: 8000 },
      received: 13000,
    };
    expect(cashSale(mixed)).toBe(true);
    const original = structuredClone(mixed);
    const printed = ticketLines({ ...receipt, sale: mixed }, 58).join('\n');
    expect(printed).toContain('Cambio');
    expect(printed).toContain('$10.00');
    expect(mixed).toEqual(original);
  });
  test('Un fallo ambiguo consume el primer intento y el doble toque no envía otra orden', async () => {
    const attempt = new ThermalAttempt();
    const calls: boolean[] = [];
    const first = attempt.run(async (initial) => {
      calls.push(initial);
      await Bun.sleep(15);
      throw Error('Sin respuesta');
    });
    await expect(attempt.run(async (initial) => calls.push(initial))).rejects.toThrow('en curso');
    await expect(first).rejects.toThrow('Sin respuesta');
    await attempt.run(async (initial) => calls.push(initial));
    expect(calls).toEqual([true, false]);
  });
});
