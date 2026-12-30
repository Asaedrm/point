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
test('Un corte al guardar el folio no dispara el evento de pago ni cambia la clave al reintentar', async () => {
  const keys: string[] = [];
  let events = 0;
  const api = sandbox(token, async (url, init) => {
    if (url.endsWith('/events')) {
      events++;
      return new Response(null, { status: 204 });
    }
    keys.push(new Headers(init.headers).get('X-Idempotency-Key')!);
    if (keys.length === 1) throw Error('sin respuesta');
    return Response.json({ id: order, external_reference: ref, status: 'created' });
  });
  const lost = async () => {
    throw Error('sin confirmación local');
  };
  await expect(api(scope, draft, lost)).rejects.toThrow('sin respuesta');
  await expect(api(scope, draft, lost)).rejects.toThrow('sin confirmación local');
  expect(events).toBe(0);
  await api(scope, draft, async (id) => {
    expect(id).toBe(order);
    expect(events).toBe(0);
    return true;
  });
  await api(scope, draft, async () => false);
  expect(events).toBe(1);
  expect(keys).toEqual([ref, ref, ref, ref]);
});
test('Si el pago pierde la respuesta, ya existe un folio y solo se consulta esa orden', async () => {
  let saved = '';
  const calls: string[] = [];
  const api = sandbox(token, async (url, init) => {
    calls.push(String(init.method));
    if (url.endsWith('/events')) {
      expect(saved).toBe(order);
      throw Error('tiempo agotado');
    }
    if (init.method === 'GET') expect(url.endsWith('/' + saved)).toBe(true);
    return Response.json({ type: 'point', id: order, external_reference: ref, status: 'created' });
  });
  const pending = await api(scope, draft, async (id) => {
    saved = id;
    return true;
  });
  expect(pending).toEqual({ order, state: 'pending' });
  expect(await api(scope, { ...draft, order: saved })).toEqual({ order, state: 'pending' });
  expect(calls).toEqual(['POST', 'POST', 'GET']);
});
test('Una orden creada con un importe, referencia o dispositivo diferente no inicia el pago', async () => {
  for (const mismatch of [
    { transactions: { payments: [{ amount: '25' }] } },
    { total_amount: '2400' },
    { currency: 'USD' },
    { config: { point: { terminal_id: 'other' } } },
    { external_reference: 'other' },
    { live_mode: true },
  ]) {
    let calls = 0;
    const api = sandbox(token, async () => {
      calls++;
      return Response.json({ id: order, external_reference: ref, status: 'created', ...mismatch });
    });
    await expect(api(scope, draft)).rejects.toThrow('order');
    expect(calls).toBe(1);
  }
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
  expect((await check({ status: 'failed' })).state).toBe('pending');
  const failed = {
    status: 'failed',
    status_detail: 'insufficient_amount',
    transactions: { payments: [{ status: 'failed', amount: '24', paid_amount: '0.00' }] },
  };
  expect((await check(failed)).state).toBe('rejected');
  expect((await check({ ...failed, status: 'expired', total_paid_amount: '24' })).state).toBe('pending');
  expect((await check({ ...failed, transactions: result.transactions })).state).toBe('pending');
  expect((await check({ ...failed, total_amount: '99.00' })).state).toBe('pending');
  const refund = { status: 'refunded', status_detail: 'refunded' };
  expect(
    (
      await check({
        ...refund,
        total_paid_amount: '24',
        transactions: { payments: [{ ...refund, amount: '24', paid_amount: '24' }] },
      })
    ).state,
  ).toBe('rejected');
  expect((await check({ total_amount: '24.10' })).state).toBe('pending');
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
