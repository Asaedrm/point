import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pointAccounts } from '../scripts/point-accounts';
import { pointOrders, fingerprint } from '../scripts/mercado-pago';

const token = 'APP_USR-' + randomBytes(24).toString('hex');
const scope = { tenant: 'abarrotes', branch: 'centro', user: 'ana' };
const device = { seller: '1092', terminal: 'NEWLAND_N950__ABC123456' };
const draft = { attempt: 'a'.repeat(32), lines: [{ id: 1, qty: 1, price: 4000 }], amount: 2500 };
const order = 'ORD12345678901000';
const base = 'https://api.mercadopago.com/v1/orders';

test('Solo el comercio y la sucursal habilitados pueden usar su terminal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'point-devices-')),
    path = join(dir, 'readers.json');
  try {
    const row = { ...scope, ...device, mode: 'live', enabled: true, token };
    writeFileSync(path, JSON.stringify([row]), { mode: 0o600 });
    const accounts = pointAccounts(path);
    expect(accounts.branches(scope.tenant, [{ id: scope.branch }, { id: 'norte' }])).toEqual(['centro']);
    expect(accounts.for({ ...scope, branch: 'norte' })).toBeUndefined();
    expect(accounts.for({ ...scope, tenant: 'vecina' })).toBeUndefined();
    expect(JSON.stringify(accounts.for(scope))).not.toContain(token);
    writeFileSync(path, JSON.stringify([row, { ...row, branch: 'norte' }]));
    expect(() => pointAccounts(path)).toThrow();
    writeFileSync(path, JSON.stringify([row]));
    chmodSync(path, 0o644);
    expect(() => pointAccounts(path)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Una cuenta ajena detiene la operación antes de crear un cobro', async () => {
  let calls = 0;
  const charge = pointOrders(token, device, async (url, init) => {
    expect(url).toBe('https://api.mercadopago.com/users/me');
    expect(init.method).toBe('GET');
    calls++;
    return Response.json({ id: '1093' });
  });
  await expect(charge(scope, draft)).rejects.toThrow('seller');
  expect(calls).toBe(1);
});

test('Point verifica el dispositivo, el resto exacto y el reembolso antes de confirmarlo', async () => {
  let terminal = device.terminal,
    refunded = 0,
    posted = 0,
    payment = '25.00',
    pending = false;
  const ref = fingerprint(scope, draft),
    created = { id: order, external_reference: ref, type: 'point', live_mode: true, user_id: 1092 };
  const charge = pointOrders(token, device, async (url, init) => {
    if (url.endsWith('/users/me')) return Response.json({ id: 1092 });
    const data = { ...created, config: { point: { terminal_id: terminal } } };
    if (url === base) {
      const post = JSON.parse(String(init.body));
      expect(post.transactions.payments).toEqual([{ amount: '25.00' }]);
      expect(post.config).toEqual(data.config);
      expect(new Headers(init.headers).get('X-Idempotency-Key')).toBe(ref);
      return Response.json({ ...data, status: 'created' });
    }
    if (url === base + '/' + order + '/refund') {
      expect(JSON.parse(String(init.body))).toEqual({
        transactions: [{ id: 'PAY12345678', amount: '5.00' }],
      });
      posted++;
      pending = true;
      return Response.json({ status: 'processing' });
    }
    expect(url).toBe(base + '/' + order);
    expect(init.method).toBe('GET');
    return Response.json({
      ...data,
      status: 'processed',
      status_detail: 'accredited',
      transactions: {
        payments: [
          {
            id: 'PAY12345678',
            amount: payment,
            payment_method: { type: 'debit_card' },
            status: 'processed',
            status_detail: 'accredited',
            refunded_amount: refunded,
          },
        ],
        refunds: pending ? [{ status: 'processing' }] : [],
      },
    });
  });
  expect(await charge(scope, draft, async () => true)).toEqual({ order, state: 'pending' });
  const poll = { ...draft, order };
  terminal = 'NEWLAND_N950__XYZ555555';
  await expect(charge(scope, poll)).rejects.toThrow('mismatch');
  terminal = device.terminal;
  payment = '24.99';
  expect((await charge(scope, poll)).state).toBe('pending');
  payment = '25.00';
  expect((await charge(scope, poll)).state).toBe('approved');
  expect(await charge.refund(scope, poll, 0, 500)).toBeFalse();
  expect(await charge.refund(scope, poll, 0, 500)).toBeFalse();
  pending = false;
  refunded = 5;
  expect(await charge.refund(scope, poll, 0, 500)).toBeTrue();
  expect(posted).toBe(1);
});
