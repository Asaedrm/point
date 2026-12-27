import { expect, test } from 'bun:test';
import { fingerprint, sandbox, virtualTerminal } from '../scripts/mercado-pago';
import { rustBridge } from '../scripts/rust-bridge';

const scope = { tenant: 'alpha', branch: 'north', user: 'owner' };
const draft = { amount: 2400, attempt: 'a'.repeat(32), lines: [{ id: 12, qty: 2, price: 1200 }] };
const order = 'ORD1234567890ABCDE';
const ref = fingerprint(scope, draft);
const token = 'APP_USR-' + 'a'.repeat(32);

test('La terminal usa centavos, referencia por cuenta e idempotencia y solo el dispositivo virtual', async () => {
  const calls: any[] = [];
  const api = sandbox(token, async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers });
    return url.endsWith('/events')
      ? new Response(null, { status: 204 })
      : Response.json({ id: order, external_reference: ref, status: 'created' });
  });
  expect((await api(scope, draft)).state).toBe('pending');
  expect(calls[0].headers['X-Idempotency-Key']).toBe(ref);
  expect(calls[0].body.transactions.payments[0].amount).toEqual('24.00');
  expect(calls[0].body.config.point.terminal_id).toEqual(virtualTerminal);
  expect(calls[1].url.endsWith('/' + order + '/events')).toBe(true);
  expect(fingerprint({ ...scope, user: 'other' }, draft)).not.toBe(ref);
});
test('Solo un pago acreditado por el importe y referencia correctos puede cerrar la venta', async () => {
  const ok = { status: 'processed', status_detail: 'accredited' };
  const result = {
    type: 'point',
    id: order,
    external_reference: ref,
    ...ok,
    transactions: { payments: [{ amount: '24', ...ok }] },
  };
  const check = (data: object) =>
    sandbox(token, async () => Response.json({ ...result, ...data }))(scope, { ...draft, order });
  expect((await check({})).state).toBe('approved');
  expect((await check({ status: 'at_terminal' })).state).toBe('pending');
  expect((await check({ status: 'failed' })).state).toBe('rejected');
  expect((await check({ total_paid_amount: '24.10' })).state).toBe('pending');
  expect((await check({ currency: 'USD' })).state).toBe('pending');
  await expect(check({ external_reference: 'otra' })).rejects.toThrow();
  await expect(check({ live_mode: true })).rejects.toThrow();
});
test('El puente cerrado no expone aprobaciones, demo, registro público ni sandbox', async () => {
  const bridge = rustBridge(1, '1'.repeat(64), true);
  for (const path of [
    '/mock/demo',
    '/mock/deliver',
    '/api/pos/register',
    '/api/pos/internal-approval',
    '/api/pos/internal-terminal',
    '/api/pos/terminal/pending',
    '/api/pos/terminal',
  ]) {
    const response = await bridge(
      new Request('http://localhost' + path, {
        method: 'POST',
        headers: { 'X-Point-Client': 'flutter' },
      }),
    );
    expect(response.status).toBe(404);
  }
});
