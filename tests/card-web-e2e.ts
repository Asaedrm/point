import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { runRegisterUI } from './credit-web-e2e';
import { rustBridge } from '../scripts/rust-bridge';
const local = globalThis.fetch;
const order = 'ORD12345678901000',
  provider = 'https://api.mercadopago.com/v1/orders';
let charges = 0,
  ref = '';
try {
  await runRegisterUI('card-web-ui.cjs', (base, port, token) => {
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (String(url).startsWith('http://127.0.0.1:' + port + '/')) return local(url, init);
      if (url === provider) {
        const data = JSON.parse(String(init.body));
        assert.equal(data.transactions.payments[0].amount, '25.00');
        charges++;
        ref = data.external_reference;
        return Response.json({
          id: order,
          external_reference: ref,
          status: 'created',
          live_mode: false,
        });
      }
      if (url === provider + '/' + order + '/events') return new Response(null, { status: 204 });
      assert.equal(url, provider + '/' + order);
      return Response.json({
        id: order,
        external_reference: ref,
        type: 'point',
        live_mode: false,
        status: 'processed',
        status_detail: 'accredited',
        transactions: {
          payments: [
            { id: 'PAY1234567890', status: 'processed', status_detail: 'accredited', amount: '25.00' },
          ],
        },
      });
    }) as typeof fetch;
    const cwd = process.cwd();
    try {
      process.chdir(base);
      mkdirSync('.tools');
      writeFileSync('.tools/mp-seller-token', 'APP_USR-' + randomBytes(16).toString('hex'), {
        mode: 0o600,
        flag: 'wx',
      });
      process.env.POINT_MP_TENANT = 'fase5';
      return rustBridge(port, token);
    } finally {
      process.chdir(cwd);
    }
  });
  if (!process.exitCode) assert.equal(charges, 1);
} finally {
  globalThis.fetch = local;
  delete process.env.POINT_MP_TENANT;
}
