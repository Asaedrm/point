// Local only. An intercepted Point simulator shares no credentials with staging.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { rustBridge } from '../scripts/rust-bridge';
for (const k of Object.keys(process.env)) if (k.startsWith('POINT_')) delete process.env[k];
const key = () => randomBytes(16).toString('hex');
const cwd = process.cwd(),
  dir = mkdtempSync(join(tmpdir(), 'split-'));
const tenant = 'card-' + key(),
  token = key() + key(),
  bin = resolve('backend/target/debug/point-api');
const file = join(dir, 'test.sqlite');
const local = globalThis.fetch;
const managed = process.argv.includes('--managed');
const device = { seller: '1092', terminal: 'NEWLAND_N950__ABC123456' };
const evidence = managed
  ? { live_mode: true, user_id: device.seller, config: { point: { terminal_id: device.terminal } } }
  : { live_mode: false };
let profileActive = false;
const loseCreation = process.argv.includes('--lost-create');
const order = 'ORD12345678901000',
  payments = 'https://api.mercadopago.com/v1/orders';
const env: Record<string, string | undefined> = {
  PATH: process.env.PATH,
  POINT_TRIALS: '1',
  POINT_WALLET_DEMO: '1',
  POINT_MP_TENANT: tenant,
  POINT_API_DB: file,
  POINT_API_TOKEN: token,
  POINT_API_PORT: '0',
  POINT_PARENT_PIPE: '1',
};
async function boot() {
  const api = Bun.spawn([bin], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
  const first = await api.stdout.getReader().read();
  const port = Number(new TextDecoder().decode(first.value).match(/127\.0\.0\.1:(\d+)/)?.[1]);
  assert.ok(port);
  return { api, bridge: rustBridge(port, token, profileActive, undefined, undefined, profileActive) };
}
let session = '',
  external = '',
  returned = 0,
  charges = 0,
  refunds = 0;
let app: Awaited<ReturnType<typeof boot>> | undefined;
async function call(route: string, data?: object, expected = 200) {
  const res = await app!.bridge(
    new Request('http://localhost/api/pos/' + route, {
      method: data ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Point-Client': 'flutter',
        'X-Point-Session': session,
        'X-Point-Environment': 'production',
      },
      body: data ? JSON.stringify(data) : undefined,
    }),
  );
  assert.equal(res.status, expected, route + ' ' + res.status);
  return res.ok ? await res.json() : undefined;
}
async function restart() {
  if (app) {
    app.api.kill();
    await app.api.exited;
  }
  app = await boot();
}
try {
  process.chdir(dir);
  mkdirSync('.tools');
  writeFileSync('.tools/mp-seller-token', 'APP_USR-' + key(), { mode: 0o600, flag: 'wx' });
  process.env.POINT_MP_TENANT = tenant;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (/^http:\/\/127\.0\.0\.1:\d+\/v1\/pos\//.test(url)) return local(url, init);
    if (profileActive && url === 'https://api.mercadopago.com/users/me')
      return Response.json({ id: 1092 });
    assert.ok(url.startsWith(payments));
    if (url === payments) {
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.transactions.payments[0].amount, '25.00');
      if (profileActive) assert.equal(payload.config.point.terminal_id, device.terminal);
      external = payload.external_reference;
      charges++;
      if (loseCreation) throw Error('Lost creation response');
      return Response.json({
        id: order,
        external_reference: external,
        status: 'created',
        ...evidence,
      });
    }
    if (!profileActive && url === payments + '/' + order + '/events')
      return new Response(null, { status: 204 });
    if (url === payments + '/' + order + '/refund') {
      assert.ok(new Headers(init.headers).get('X-Idempotency-Key'));
      const tx = JSON.parse(String(init.body)).transactions[0];
      assert.equal(tx.id, 'PAY1234567890');
      returned += Math.round(Number(tx.amount) * 100);
      if (++refunds === 1) throw Error('Lost refund response');
      return Response.json({ status: 'processing' });
    }
    assert.equal(url, payments + '/' + order);
    return Response.json({
      id: order,
      external_reference: external,
      type: 'point',
      ...evidence,
      status: 'processed',
      status_detail: 'accredited',
      transactions: {
        payments: [
          {
            id: 'PAY1234567890',
            status: 'processed',
            status_detail: 'accredited',
            amount: '25.00',
            payment_method: { type: 'debit_card' },
            refunded_amount: (returned / 100).toFixed(2),
          },
        ],
      },
    });
  }) as typeof fetch;
  await restart();
  session = (
    await call('register', { tenant, login: 'ana', password: key(), name: 'Ana', branchName: 'Centro' })
  ).session;
  const { id } = await call('products', {
    requestId: key(),
    name: 'Arroz',
    price: 1000,
    cost: 500,
    category: 'Despensa',
    stock: 6,
    code: '10000',
  });
  const box = 'Caja 01';
  const { shiftId } = await call('tills', { box, action: 'open', amount: 0, requestId: key() });
  if (managed) {
    const { scope } = await call('me');
    const path = join(dir, 'accounts.json');
    writeFileSync(
      path,
      JSON.stringify([
        {
          tenant,
          branch: scope.branch,
          ...device,
          token: 'APP_USR-' + key(),
          mode: 'live',
          enabled: true,
        },
      ]),
      { mode: 0o600, flag: 'wx' },
    );
    delete process.env.POINT_MP_TENANT;
    process.env.POINT_CARD_ACCOUNTS = path;
    delete env.POINT_MP_TENANT;
    delete env.POINT_TRIALS;
    Object.assign(env, { POINT_WALLET_DEMO: '0', POINT_RELEASE: '1', POINT_CARD_ORDERS: '1' });
    profileActive = true;
    await restart();
    const profile = await call('me');
    assert.equal(profile.card, 'live');
    assert.deepEqual(profile.cardBranches, [scope.branch]);
  }
  const lines = [{ id, price: 1000, qty: 4 }];
  const draft = { lines, box, shiftId, amount: 4000, card: 2500, attempt: key() };
  await call('terminal', { ...draft, card: 0 }, 400);
  if (loseCreation) await call('terminal', draft, 503);
  else assert.equal((await call('terminal', draft)).order, order);
  await restart();
  if (loseCreation) {
    const { created: at } = await call('terminal/pending');
    await call('terminal/recover', { order, at: at + 1 }, 409);
    assert.equal((await call('terminal/recover', { order, at })).linked, true);
    await call('terminal/recover', { order, at }, 409);
  }
  assert.equal((await call('terminal/pending')).card, 2500);
  await call('terminal', { ...draft, order, card: 2499 }, 409);
  assert.equal((await call('terminal', { ...draft, order })).state, 'approved');
  await restart();
  const sale = {
    lines,
    box,
    shiftId,
    received: 4000,
    payments: { Tarjeta: 2500, Efectivo: 1500 },
    paymentRef: 'MP-' + order,
    requestId: key(),
  };
  await call('sales', { ...sale, payments: { Tarjeta: 2400, Efectivo: 1600 } }, 409);
  const ticket = await call('sales', sale);
  assert.equal(ticket.method, 'Mixto');
  assert.equal((await call('sales', sale)).id, ticket.id);
  const list = async () => (await call('card-list', {})).orders[0];
  assert.equal((await list()).card, 2500);
  const movement = {
    action: 'match',
    order,
    ticket: ticket.id,
    reference: 'DEPOSITO-1',
    fee: 100,
    net: 2400,
    returned: 0,
    requestId: key(),
  };
  await call('card-settlement', { ...movement, net: 2500 }, 409);
  await call('card-settlement', movement);
  await call('card-settlement', { ...movement, requestId: key() }, 409);
  for (const credited of [0, 2000]) {
    const body = {
      box,
      shiftId,
      ref: ticket.ref,
      lines: [{ id, qty: 2 }],
      expectedCredited: credited,
      requestId: key(),
    };
    await call('refunds', body);
    await call('refunds', body);
    const first = await list();
    assert.equal(first.due, credited ? 2000 : 500);
    if (!credited) {
      await call('terminal/refund', { id: first.next }, 503);
      await restart();
    }
    assert.equal((await call('terminal/refund', { id: first.next })).confirmed, true);
    assert.equal((await call('terminal/refund', { id: first.next })).confirmed, true);
  }
  const final = await list();
  assert.deepEqual([charges, refunds, returned, final.returned, final.next], [1, 2, 2500, 2500, null]);
  assert.equal((await call('catalog', { id })).products[0].stock, 6);
  assert.equal((await call('cash-list', {})).summary.sold, 0);
  app!.api.kill();
  await app!.api.exited;
  app = undefined;
  const verify = Bun.spawnSync([bin, 'verify'], { env });
  assert.equal(verify.exitCode, 0, verify.stderr.toString());
  console.log(
    'OK · $40 mixtos, $15 en efectivo, un único cargo por $25, conciliación y reembolsos de $5 y $20 tras tres reinicios.',
  );
} finally {
  if (app) {
    app.api.kill();
    await app.api.exited;
  }
  globalThis.fetch = local;
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
}
