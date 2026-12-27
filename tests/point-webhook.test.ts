import { expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { pointWebhook } from '../scripts/point-webhook';
import { fingerprint } from '../scripts/mercado-pago';
test('Webhook de Point solo concilia órdenes conocidas consultadas con el vendedor de prueba', async () => {
  const secret = 'x'.repeat(40),
    event = 'notification-1',
    order = 'ORD12345678901234';
  const scope = { tenant: 'demo', user: 'owner', branch: 'centro' };
  const draft = {
    attempt: 'd'.repeat(32),
    amount: 2450,
    lines: [{ id: 1, price: 2450, qty: 1 }],
    order,
  };
  const state = { status: 'processed', status_detail: 'accredited' };
  let calls = 0,
    saved = '';
  const transport = (async (url: string, req: RequestInit) => {
    calls++;
    if (url.endsWith('/v1/point/event')) {
      const data = JSON.parse(String(req.body));
      if (data.state) {
        saved = data.state;
        return Response.json({ ok: true });
      }
      return Response.json(saved ? null : { scope, draft });
    }
    expect(url).toBe('https://api.mercadopago.com/v1/orders/' + order);
    expect(req.method).toBe('GET');
    return Response.json({
      type: 'point',
      ...state,
      id: order,
      live_mode: false,
      external_reference: fingerprint(scope, draft),
      transactions: { payments: [{ ...state, amount: '24.50' }] },
    });
  }) as typeof fetch;
  const endpoint = pointWebhook(1234, 'a'.repeat(64), 'APP_USR-' + 't'.repeat(30), secret, transport);
  function payload(key = secret, live = false, ts = Date.now()) {
    const hash = createHmac('sha256', key)
      .update('id:' + order + ';request-id:' + event + ';ts:' + ts + ';')
      .digest('hex');
    return new Request('https://api.cobrario.com/webhooks/point/staging?type=order&data.id=' + order, {
      method: 'POST',
      headers: { 'x-request-id': event, 'x-signature': 'ts=' + ts + ',v1=' + hash },
      body: JSON.stringify({ type: 'order', data: { id: order }, live_mode: live, status: 'failed' }),
    });
  }
  expect((await pointWebhook(1, 'x')(payload())).status).toBe(404);
  expect((await endpoint(payload('invalid'))).status).toBe(401);
  expect((await endpoint(payload(secret, false, Date.now() - 3600000))).status).toBe(401);
  expect((await endpoint(payload(secret, true))).status).toBe(400);
  expect(calls).toBe(0);
  expect((await endpoint(payload())).status).toBe(200);
  expect(saved).toBe('approved');
  expect((await endpoint(payload(secret, false, Math.floor(Date.now() / 1000)))).status).toBe(200);
  expect(calls).toBe(4);
});
