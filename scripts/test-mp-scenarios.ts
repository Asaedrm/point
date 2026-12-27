// Only the documented Point virtual device. Each order is new and belongs to this run.
import { readFileSync, lstatSync } from 'node:fs';
import { sandbox, virtualTerminal } from './mercado-pago';
import assert from 'node:assert/strict';
const file = '.tools/mp-seller-token';
if (!lstatSync(file).isFile() || lstatSync(file).mode & 0o077) throw Error('Protege el token');
const token = readFileSync(file, 'utf8').trim();
const scope = { tenant: 'sandbox', branch: 'centro', user: 'test' };
const id = () => crypto.randomUUID().replaceAll('-', '');
for (const state of ['processed', 'failed', 'canceled', 'action_required']) {
  let last = '',
    order = '';
  const terminal = sandbox(token, async (url, init) => {
    if (url.endsWith('/events')) {
      assert.ok(order && url.endsWith('/' + order + '/events'));
      init.body = JSON.stringify(
        state === 'failed'
          ? { ...JSON.parse(String(init.body)), status: state, status_detail: 'insufficient_amount' }
          : state === 'processed'
            ? JSON.parse(String(init.body))
            : { status: state },
      );
    }
    const result = await fetch(url, { ...init, cache: 'no-store' });
    const data = await result
      .clone()
      .json()
      .catch(() => ({}));
    if (!result.ok) console.log(state, 'HTTP', result.status, String(data.error ?? '').slice(0, 50));
    if (data.id && !url.endsWith('/events')) {
      assert.ok(
        data.live_mode !== true &&
          data.type === 'point' &&
          (!data.config?.point?.terminal_id || data.config.point.terminal_id === virtualTerminal),
      );
      if (!order) order = data.id;
      assert.equal(data.id, order);
      if (last !== data.status) console.log(state, '→', data.status, data.status_detail);
      last = data.status;
    }
    return result;
  });
  const draft = { amount: 2400, attempt: id(), lines: [{ id: 1, qty: 1, price: 2400 }] };
  const poll = async (expected: string) => {
    for (let i = 0; i < 32; i++) {
      await Bun.sleep(2000);
      const v = await terminal(scope, { ...draft, order });
      if (last === expected) {
        assert.equal(
          v.state,
          expected === 'processed'
            ? 'approved'
            : expected === 'action_required'
              ? 'pending'
              : 'rejected',
        );
        return;
      }
    }
    throw Error('Sin confirmación de ' + expected + ', último estado ' + last);
  };
  try {
    await terminal(scope, draft);
    await poll(state);
    if (state === 'processed') {
      const response = await fetch('https://api.mercadopago.com/v1/orders/' + order + '/events', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'refunded' }),
      });
      assert.ok(response.ok);
      await poll('refunded');
    }
  } catch (err) {
    console.error(state, err instanceof Error ? err.message : 'Error del proveedor');
    process.exitCode = 1;
  }
}
