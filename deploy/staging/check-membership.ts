// Read-only except for the optional, explicit creation of one staging campaign.
// Never activate a membership or use up an offer in the shared test business.
import assert from 'node:assert/strict';
import { adminOrigin, pointOrigin } from './origins';

const api = 'https://api.cobrario.com';
const code = 'PRUEBA-PLUS2';
const create = Bun.argv.includes('--create-example');
const read = async (path: string, headers: Record<string, string> = {}, body?: object) => {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(response.status, 200, path + ' HTTP ' + response.status);
  return { response, data: await response.json() };
};
assert.deepEqual((await read('/readyz')).data, {
  service: 'point-api',
  environment: 'staging',
  ready: true,
});
const { tenant, login, password } = await Bun.file('.tools/point-staging/owner.json').json();
assert.equal(tenant, 'point-staging');
for (const Origin of [adminOrigin, pointOrigin]) {
  const headers = { 'X-Point-Binding': crypto.randomUUID().replaceAll('-', ''), Origin };
  const { response } = await read('/api/pos/login', headers, { tenant, login, password });
  const auth = { ...headers, Cookie: (response.headers.get('Set-Cookie') ?? '').split(';')[0] };
  const request = async (path: string, body?: object) =>
    (await read('/api/pos/' + path, auth, body)).data;
  try {
    const status = await request('subscription');
    assert.ok(status.sandbox && status.couponAdmin);
    if (Origin === adminOrigin) {
      const find = async () =>
        (await request('coupons')).coupons.find((c: { code: string }) => c.code === code);
      let offer = await find();
      if (!offer && create) {
        const starts = Math.floor(Date.now() / 60000) * 60000;
        await request('coupons/save', {
          code,
          plan: 'Plus',
          kind: 'months',
          benefit: 2,
          starts,
          ends: starts + 30 * 86400000,
          maxUses: 1,
          active: true,
          version: 0,
        });
        offer = await find();
      }
      if (offer)
        console.log(code, {
          used: offer.used,
          maxUses: offer.maxUses,
          ends: new Date(offer.ends).toISOString(),
        });
    } else {
      if (create) {
        const preview = await request('subscription/quote', { plan: 'Plus', code });
        assert.equal(preview.due, 0);
        assert.equal(preview.months, 2);
        console.log('OK · Cotización Plus por 2 meses sin cargo. Cupón sin consumir.');
      }
      const ms: number[] = [];
      for (let n = 0; n < 24; n++) {
        const start = performance.now();
        const data = await request('inventory-insights?days=30&offsetMinutes=-360');
        assert.equal(data.plan, status.plan);
        ms.push(performance.now() - start);
        if (!n) console.log('Filas de inventario con ventas', data.rows.length, 'Plan', status.plan);
      }
      ms.sort((a, b) => a - b);
      console.log('24 lecturas secuenciales HTTPS de inventario, ms', {
        p50: ms[11],
        p95: ms[22],
        max: ms[23],
      });
    }
  } finally {
    await request('logout', {});
  }
}
