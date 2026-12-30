// Disposable HTTP test. No .env files, external accounts, gateways or providers.
// cargo build --offline --locked && bun --no-env-file verify-memberships.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { adminOtp, enrollAdmin } from '../tests/admin-totp';

const key = () => crypto.randomUUID().replaceAll('-', '');
const token = key() + key();
const binary = resolve(process.env.POINT_BINARY || join(import.meta.dir, 'target/debug/point-api'));
const base = mkdtempSync(join(tmpdir(), 'point-memberships-'));
const env = {
  POINT_API_DB: join(base, 'test.sqlite'),
  POINT_API_TOKEN: token,
  POINT_API_PORT: '0',
  POINT_TOTP_KEY: key() + key(),
  TZ: 'America/Mexico_City',
};
let child: ReturnType<typeof Bun.spawn> | undefined;
let port = 0;

async function stop() {
  if (child?.exitCode === null) child.kill();
  if (child) await child.exited;
}
async function restart(options: Record<string, string>) {
  await stop();
  const api = Bun.spawn([binary], {
    env: { ...env, ...options },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  child = api;
  const timeout = setTimeout(() => api.kill('SIGKILL'), 30000);
  try {
    const { value } = await api.stdout.getReader().read();
    port = Number(new TextDecoder().decode(value).match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1]);
    assert(port > 0 && port <= 65535);
  } finally {
    clearTimeout(timeout);
  }
}

const login = { tenant: 'platform', login: 'admin', password: key() };
const merchant = 'merchant';
const route = 'platform/membership-sales';
const compare = 'branch-comparison?days=365&offsetMinutes=0';
const day = new Date().toISOString().slice(0, 10);
const payment = {
  reference: 'bank:' + key(),
  tenant: merchant,
  plan: 'Plus',
  day,
  gross: 14900,
  refunded: 0,
};
const review = {
  reference: payment.reference,
  tenant: merchant,
  plan: 'Plus',
  paidAt: day,
  gross: 14900,
  refunded: 0,
  currency: 'MXN',
  status: 'paid',
  confirmed: true,
  rateVersion: 1,
};
let admin = '';

async function request(path: string, body?: object, session = '', expected = 200, platform = false) {
  const res = await fetch('http://127.0.0.1:' + port + '/v1/pos/' + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(platform ? { 'X-Point-Portal': 'admin' } : {}),
      ...(session ? { 'X-Point-Session': session } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.text();
  assert.equal(res.status, expected, path + ' · HTTP ' + res.status);
  assert(!data.includes(payment.reference));
  return res.ok ? JSON.parse(data) : null;
}
const report = (body?: object, status = 200) => request(route, body, admin, status, true);
const settle = (fields: object = {}, status = 200) =>
  report({ reconciliation: { ...review, ...fields } }, status);
const register = (tenant: string) =>
  request('register', { ...login, tenant, name: 'Prueba local', branchName: 'Centro' });
const cursor = async (session: string) => (await request('snapshot', undefined, session)).cursor;

try {
  await restart({});
  const { scope } = await register(login.tenant);
  let { session: owner } = await register(merchant);
  let { session: other } = await register('other-shop');
  const operator = { POINT_SUPER_ADMIN: scope.tenant + '/' + scope.user, POINT_RELEASE: '1' };
  const enabled = { ...operator, POINT_MEMBERSHIP_SETTLEMENTS: '1' };

  await restart({ ...enabled, POINT_TRIALS: '1' });
  const { secret } = await enrollAdmin(port, token, login);
  const loginStep = Math.floor(Date.now() / 30000);
  admin = (await request('login', { ...login, otp: adminOtp(secret) }, '', 200, true)).session;
  assert(admin);
  assert.equal((await report()).reconciliationEnabled, false);
  await report({ payments: [payment] });
  await settle({}, 403);
  await request(
    'subscription/activate',
    { plan: 'Pro', months: 1, due: 7900, code: '', requestId: crypto.randomUUID() },
    owner,
  );
  assert.equal((await request('subscription', undefined, owner)).plan, 'Pro');

  await restart(operator);
  assert.deepEqual((await report()).sales, []);
  assert.equal((await report()).reconciliationEnabled, false);
  await settle({}, 403);
  assert.equal((await request('subscription', undefined, owner)).plan, 'Esencial');

  for (const flags of [
    { POINT_RELEASE: '0' },
    { POINT_WALLET_DEMO: '1' },
    { POINT_TRIALS: 'unknown' },
  ]) {
    await restart({ ...enabled, ...flags });
    await report(undefined, 403);
    await report({ payments: [payment] }, 403);
    await settle({}, 403);
  }
  await restart(enabled);
  assert.equal((await report()).reconciliationEnabled, true);
  assert.deepEqual(
    (await report()).rates.map((r: { plan: string; version: number; gross: number }) => [
      r.plan,
      r.version,
      r.gross,
    ]),
    [
      ['Plus', 1, 14900],
      ['Pro', 1, 7900],
    ],
  );
  await request(route, { reconciliation: review }, owner, 403);
  await request(route, { reconciliation: review }, admin, 403);
  await settle({}, 409); // The only payment so far belongs to trials.
  await report({ payments: [payment] });
  await request(compare, undefined, owner, 403);
  await request(
    'subscription/activate',
    { plan: 'Plus', months: 1, due: 14900, code: '', requestId: crypto.randomUUID() },
    owner,
    403,
  );
  await report({ payments: [payment], reconciliation: review }, 400);
  for (const fields of [
    { confirmed: false },
    { gross: 1 },
    { status: 'pending' },
    { currency: 'USD' },
    { sandbox: false },
    { starts: 1 },
  ])
    await settle(fields, 400);
  for (const fields of [
    { tenant: 'other-shop' },
    { rateVersion: 2 },
    { reference: key() },
    { plan: 'Pro', gross: 7900 },
    { paidAt: '2001-01-01' },
    { refunded: 1, status: 'refunded' },
  ])
    await settle(fields, 409);
  await request(compare, undefined, owner, 403);

  assert.deepEqual((await report()).review, { pending: 1, refunds: 0, offRate: 0 });
  const write = (path: string, params: object) => request(path, { requestId: key(), ...params }, owner);
  await write('credit', { action: 'enable', enabled: true });
  const opening = await write('credit', {
    action: 'create',
    name: 'Lupita de prueba',
    limit: 30000,
    opening: {
      amount: 10000,
      due: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      note: 'Libreta de prueba',
    },
  });
  const box = 'Caja';
  const { shiftId } = await write('tills', { action: 'open', box, amount: 0 });
  const before = await cursor(owner);
  let unrelated = await cursor(other);
  const pair = await Promise.all([settle(), settle()]);
  const active = await cursor(owner);
  assert(active > before);
  assert.equal(await cursor(other), unrelated);
  assert.deepEqual(pair.map((v) => v.unchanged).sort(), [false, true]);
  assert.equal(pair[0].starts, Date.parse(day + 'T00:00:00Z'));
  assert.equal(pair[0].until, pair[1].until);
  assert.equal(pair[0].active, true);
  const subscription = await request('subscription', undefined, owner);
  assert.equal(subscription.until, pair[0].until);
  assert.equal(subscription.lastPayment.rateVersion, 1);
  assert.equal(subscription.lastPayment.gross, 14900);
  assert.equal(subscription.paidThrough, pair[0].until);
  assert.equal(subscription.cancelAtEnd, false);
  assert.equal(subscription.commercial, true);
  assert.equal((await report()).review.pending, 0);
  assert.equal((await request('subscription', undefined, other)).plan, 'Esencial');
  await request(compare, undefined, owner);
  await request(compare, undefined, other, 403);
  assert.equal((await request('platform/summary', undefined, admin, 200, true)).plans.Plus, 1);

  await restart({ POINT_MEMBERSHIP_SETTLEMENTS: '1' });
  await request(compare, undefined, owner, 403);
  await restart(operator);
  await request(compare, undefined, owner, 403);
  await restart(enabled);
  assert.equal((await settle()).unchanged, true);
  assert.equal(await cursor(owner), active);
  await request(compare, undefined, owner);
  // Keep a verified backup with the original payment, then recover the
  // cancellation from this backup before exercising the refund path.
  const cancel = {
    requestId: crypto.randomUUID(),
    throughId: subscription.throughId,
    untilMs: subscription.paidThrough,
  };
  await request('subscription/cancel', {}, owner, 400);
  await request('subscription/cancel', cancel, other, 409);
  await request('subscription/cancel', { ...cancel, untilMs: cancel.untilMs + 1 }, owner, 409);
  const cancelled = await request('subscription/cancel', cancel, owner);
  assert.equal(cancelled.nextPlan, 'Esencial');
  assert.equal(cancelled.cancelAtEnd, true);
  assert.equal(cancelled.until, pair[0].until);
  assert.equal(cancelled.plan, 'Plus');
  const cursorAfterCancel = await cursor(owner);
  assert(cursorAfterCancel > active);
  await stop();
  const copy = join(base, 'recovered.sqlite');
  assert.equal(Bun.spawnSync([binary, 'backup', copy], { env }).exitCode, 0);
  env.POINT_API_DB = copy;
  assert.equal(Bun.spawnSync([binary, 'verify'], { env }).exitCode, 0);
  await restart(enabled);
  await request('subscription/cancel', cancel, owner, 401);
  await report(undefined, 401);
  owner = (await request('login', { ...login, tenant: merchant })).session;
  other = (await request('login', { ...login, tenant: 'other-shop' })).session;
  if (Math.floor(Date.now() / 30000) === loginStep) await Bun.sleep(30050 - (Date.now() % 30000));
  admin = (await request('login', { ...login, otp: adminOtp(secret) }, '', 200, true)).session;
  const restored = await cursor(owner);
  unrelated = await cursor(other);
  assert.deepEqual(await request('subscription/cancel', cancel, owner), cancelled);
  assert.equal((await settle()).until, pair[0].until);
  assert.equal(await cursor(owner), restored);
  await request(compare, undefined, owner);
  await report({ payments: [{ ...payment, refunded: 1 }] });
  assert.equal((await report()).review.refunds, 1);
  const revoked = await cursor(owner);
  assert(revoked > restored);
  assert.equal(await cursor(other), unrelated);
  await request(compare, undefined, owner, 403);
  await settle({}, 409);
  const partial = await settle({ refunded: 1, status: 'refunded' });
  assert.deepEqual(partial, {
    active: false,
    rateVersion: 1,
    plan: 'Plus',
    status: 'refunded',
    starts: null,
    until: null,
    unchanged: false,
  });
  await report({ payments: [payment] }, 409);
  await report({ payments: [{ ...payment, refunded: 14900 }] });
  await settle({ refunded: 14900, status: 'refunded' });
  assert.equal((await settle({ refunded: 14900, status: 'refunded' })).unchanged, true);
  assert.equal(await cursor(owner), revoked);
  assert.equal((await request('subscription', undefined, owner)).plan, 'Esencial');
  assert.equal((await request('platform/summary', undefined, admin, 200, true)).plans.Plus, 0);

  const revokedPlan = await request('subscription', undefined, owner);
  assert.equal(revokedPlan.lastPayment.refunded, 14900);
  assert.equal(revokedPlan.cancelAtEnd, false);
  assert.equal((await report()).review.refunds, 0);
  const historical = { ...payment, reference: key(), day: '2020-01-31' };
  await report({ payments: [historical] });
  const expired = await settle({ reference: historical.reference, paidAt: historical.day });
  assert.equal(expired.active, false);
  assert.equal(expired.until, Date.parse('2020-02-29T00:00:00Z'));
  assert.equal((await request('subscription', undefined, owner)).plan, 'Esencial');
  const debt = await request('credit-list', { id: opening.id }, owner);
  assert.equal(debt.account.balance, 10000);
  const abono = {
    requestId: key(),
    action: 'pay',
    version: debt.account.version,
    id: opening.id,
    box,
    shiftId,
    amount: 4000,
  };
  assert.equal((await request('credit', abono, owner)).account.balance, 6000);
  assert.equal((await request('credit', abono, owner)).account.balance, 6000);
  assert.equal((await request('credit-list', { id: opening.id }, owner)).account.balance, 6000);
  // In a release configuration an expired shop can still take a manually
  // checked payment. A bare electronic method must remain forbidden.
  const rows = [
    { method: 'Transferencia', reference: 'TR-000123', amount: 12050 },
    { method: 'Tarjeta', reference: 'T-123456', amount: 4800 },
  ];
  for (const { method, reference, amount } of rows) {
    const { id } = await write('products', {
      name: 'Artículo ' + method,
      category: 'Alimentos',
      code: 'producto' + amount,
      price: amount,
      cost: 100,
      stock: 1,
    });
    const sale = {
      box,
      shiftId,
      lines: [{ id, price: amount, qty: 1 }],
      payments: { [method]: amount },
      received: amount,
    };
    await request('sales', { ...sale, requestId: key() }, owner, 403);
    const checked = { ...sale, external: { reference, verified: true }, requestId: key() };
    const ticket = await request('sales', checked, owner);
    assert.equal(ticket.external.reference, reference);
    assert.deepEqual(await request('sales', checked, owner), ticket);
  }
  assert.equal((await request('continuity-list', { rows }, owner)).valid, true);
  const batch = { requestId: key(), action: 'match', rows };
  const matched = await request('continuity', batch, owner);
  assert.equal(matched.total, 16850);
  assert.deepEqual(await request('continuity', batch, owner), matched);
  await request('continuity', { ...batch, requestId: key() }, owner, 409);
  console.log('CONTINUITY_RELEASE_OK · pago manual y extracto de prueba en Esencial sin duplicados');
  await restart({ ...enabled, POINT_TRIALS: '1' });
  await request('subscription/cancel', cancel, owner, 400);
  assert.equal((await request('subscription', undefined, owner)).plan, 'Pro');
  assert.equal((await report()).sales[0].refunded, 0);
  await settle({}, 403);
  console.log(
    'MEMBERSHIP_HTTP_OK · admin TOTP, aislamiento, confirmaciones simultáneas, avisos, cancelación, respaldo recuperado, reembolso y cobro de fiado tras vencer',
  );
} finally {
  await stop();
  rmSync(base, { recursive: true, force: true });
}
