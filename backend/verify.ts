import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiReady, serveUntilShutdown, startApi } from '../scripts/point-api';
import { reconciliation } from '../scripts/reconcile-point';
import { branch, installationId } from '../src/app/model';
import { publicCatalog } from '../src/app/growth-model';
import { makeOrder, sanitizeStore } from '../wallet/src/market';

const dir = mkdtempSync(join(tmpdir(), 'point-api-'));
const file = join(dir, 'test.sqlite');
const store = publicCatalog(branch('Centro', 1));
const merchant = installationId() + '-1';
const item = store.products[0];
const draft = {
  id: installationId(),
  channel: 'Tienda en línea' as const,
  lines: [{ id: item.id, qty: 1, price: item.price, name: item.name }],
};
function databaseCommand(database: string, args: string[], expected = true) {
  const cmd = Bun.spawnSync([join(import.meta.dir, 'target/release/point-api'), ...args], {
    env: { POINT_API_DB: database },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  assert.equal(cmd.success, expected, args[0] + ' ' + cmd.stderr.toString());
}
// A missing production volume must fail startup before creating a file.
// A finite deadline also catches an accidental regression to an empty server.
const missing = Bun.spawn([join(import.meta.dir, 'target/release/point-api')], {
  env: {
    POINT_API_DB: file,
    POINT_RELEASE: '1',
    POINT_API_PORT: '0',
    POINT_API_TOKEN: installationId() + installationId(),
  },
  stdout: 'pipe',
  stderr: 'pipe',
});
const stopMissing = setTimeout(() => missing.kill('SIGKILL'), 5000);
const status = await missing.exited;
clearTimeout(stopMissing);
assert.equal(status, 1);
assert.equal(existsSync(file), false);
databaseCommand(file, ['init']);
databaseCommand(file, ['init'], false);
databaseCommand(file, ['verify']);
let service = await startApi({ database: file, demo: true, requireExisting: true });
async function api(action: string, body: object | undefined, session?: string, expected = 200) {
  const response = await fetch('http://127.0.0.1:' + service.env.POINT_API_PORT + '/v1/' + action, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + service.env.POINT_API_TOKEN,
      ...(session ? { 'X-Point-Session': session } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, expected, action);
  if (expected !== 200) {
    await response.body?.cancel();
    return;
  }
  return response.json();
}

async function verifyClients(
  respond: (request: Request) => Promise<Response>,
  credentials: { tenant: string; login: string; password: string },
  saleId: number,
) {
  const origin = 'http://localhost:4301';
  const mobile = { 'X-Point-Client': 'flutter' };
  const first = installationId();
  const second = installationId();
  const send = async (path: string, headers: Record<string, string>, data?: object, status = 200) => {
    const response = await respond(
      new Request('http://localhost:4303' + path, {
        method: data ? 'POST' : 'GET',
        headers,
        body: data ? JSON.stringify(data) : undefined,
      }),
    );
    assert.equal(response.status, status, path);
    if (status !== 200) {
      assert.ok(!response.headers.has('Set-Cookie'));
      assert.ok(!response.headers.has('Access-Control-Allow-Origin') || headers.origin === origin);
      await response.body?.cancel();
    }
    return response;
  };
  async function web(action: string, binding: string, data: object) {
    const res = await send(
      '/api/pos/' + action,
      {
        ...mobile,
        origin,
        'X-Point-Binding': binding,
        'X-Point-Remember': '1',
      },
      data,
    );
    const payload = await res.json();
    assert.ok(!('session' in payload));
    assert.ok(!('deviceToken' in payload) && !('deviceExpires' in payload));
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const cookie = res.headers.get('Set-Cookie') ?? '';
    assert.match(cookie, new RegExp('^point_pos_' + binding + '=[0-9a-f]{64};'));
    for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/api/pos/', 'Max-Age=43200'])
      assert.ok(cookie.split('; ').includes(flag), flag);
    return { cookie: cookie.split(';')[0], branch: payload.scope.branch };
  }

  const path = '/api/pos/snapshot';
  const a = await web('login', first, credentials);
  const b = await web('register', second, {
    ...credentials,
    tenant: 'second-shop',
    name: 'Eva',
    branchName: 'Norte',
  });
  // Two tabs share a cookie jar. Each binding must select only its own session.
  const cookie = b.cookie + '; ' + a.cookie;
  const tab = { origin, cookie, 'X-Point-Binding': first };
  const other = { ...tab, 'X-Point-Binding': second };
  const { cursor, branch } = await (await send(path, tab)).json();
  assert.equal(branch.remoteId, a.branch);
  assert.equal(branch.sales[0].id, saleId);
  assert.ok(cursor > 0);
  assert.deepEqual(await (await send(path + '?after=' + cursor, tab)).json(), { cursor });
  const empty = await (await send(path, other)).json();
  assert.equal(empty.branch.remoteId, b.branch);
  assert.deepEqual(empty.branch.sales, []);
  await send(path, { origin, cookie }, undefined, 401);
  await send(path, { ...tab, cookie: b.cookie }, undefined, 401);
  await send(path, { ...tab, 'X-Point-Binding': 'invalid' }, undefined, 403);
  for (const bad of ['http://localhost:4303', 'https://example.org', 'null'])
    await send(path, { ...tab, origin: bad }, undefined, 403);

  await send('/mock/login', mobile, {}, 403);
  await send(path, mobile, undefined, 401);
  const native = await send('/api/pos/login', { ...mobile, 'X-Point-Remember': '1' }, credentials);
  assert.ok(!native.headers.has('Set-Cookie'));
  const { session, deviceToken, deviceExpires } = await native.json();
  assert.match(session, /^[0-9a-f]{64}$/);
  assert.match(deviceToken, /^[0-9a-f]{64}$/);
  assert.ok(deviceExpires > Date.now());
  const phone = { ...mobile, 'X-Point-Session': session };
  assert.equal((await (await send(path, phone)).json()).branch.sales[0].id, saleId);
  await send(path, { 'X-Point-Session': session }, undefined, 403);
  await send(path, { ...phone, origin: 'https://example.org' }, undefined, 403);
  await send(path, { ...phone, 'X-Point-Binding': first }, undefined, 403);
  await send(path, { ...tab, cookie: b.cookie, 'X-Point-Session': session }, undefined, 401);

  const logout = await send('/api/pos/logout', tab, {});
  assert.deepEqual(await logout.json(), { ok: true });
  const cleared = logout.headers.get('Set-Cookie') ?? '';
  assert.ok(cleared.startsWith('point_pos_' + first + '=;'));
  assert.ok(cleared.split('; ').includes('Max-Age=0'));
  await send(path, tab, undefined, 401);
  assert.equal((await (await send(path, other)).json()).branch.remoteId, b.branch);
  const refreshed = await (await send(path + '?after=' + cursor, phone)).json();
  assert.ok(refreshed.cursor > cursor);
  assert.equal(refreshed.branch.remoteId, a.branch);
  const exchange = '/api/pos/device-session';
  await send(exchange, tab, { deviceToken }, 403);
  const renewed = await (await send(exchange, mobile, { deviceToken })).json();
  assert.ok(!('deviceToken' in renewed));
  assert.ok(renewed.session !== session);
  await send(path, phone, undefined, 401);
  const current = { ...mobile, 'X-Point-Session': renewed.session };
  assert.equal((await (await send(path, current)).json()).branch.remoteId, a.branch);
  await (await send('/api/pos/logout', current, {})).json();
  await send(path, current, undefined, 401);
  await send(exchange, mobile, { deviceToken }, 401);
  console.log('OK · Cookies HttpOnly por pestaña, origen, sesión Flutter y snapshot');
}

async function verify() {
  Object.assign(process.env, service.env, {
    POINT_WALLET_HOSTED: '0',
    POINT_WALLET_FILE: join(dir, 'wallet.json'),
  });
  const { respond } = await import('../scripts/wallet-demo');
  for (const [action, origin] of [
    ['orders', 'http://localhost:4303'],
    ['place', 'http://localhost:4301'],
    ['publish', 'https://example.org'],
    ['publish', ''],
  ]) {
    const blocked = await respond(
      new Request('http://localhost:4303/mock/' + action, { method: 'POST', headers: { origin } }),
    );
    assert.equal(blocked.status, 403);
  }
  async function wallet(action: string, data: object, status = 200) {
    const response = await respond(
      new Request('http://localhost:4303/mock/' + action, {
        method: 'POST',
        headers: {
          origin: ['place', 'store', 'track', 'login', 'logout', 'demo', 'read'].includes(action)
            ? 'http://localhost:4303'
            : 'http://localhost:4301',
        },
        body: JSON.stringify(data),
      }),
    );
    assert.equal(response.status, status, action);
    return response.json();
  }
  const { code, url } = await wallet('publish', { merchant, store });
  assert.equal(url, 'http://localhost:4303/#tienda/' + code);
  assert.deepEqual(await wallet('store', { code }), sanitizeStore(store));
  const order = await wallet('place', { code, ...draft });
  assert.deepEqual(order, { ...makeOrder(store, draft), at: order.at });
  assert.deepEqual(await wallet('orders', { merchant }), { orders: [order] });
  const ref = { code, id: draft.id };
  await wallet('order-status', { merchant, id: draft.id, status: 'Listo' });
  const ready = { ...order, status: 'Listo' };
  assert.deepEqual(await wallet('track', ref), ready);
  let session = '';
  async function pos(action: string, data?: object, expected = 200) {
    const response = await respond(
      new Request('http://localhost:4303/api/pos/' + action, {
        method: data ? 'POST' : 'GET',
        headers: { origin: 'http://localhost:4301', 'X-Point-Session': session },
        body: data ? JSON.stringify(data) : undefined,
      }),
    );
    assert.equal(response.status, expected, action);
    return response.json();
  }
  await pos('me', undefined, 401);
  const credentials = { tenant: 'test-shop', login: 'owner', password: installationId() };
  session = (await pos('register', { ...credentials, name: 'Ana', branchName: 'Centro' })).session;
  const { scope } = await pos('me');
  assert.equal(scope.role, 'owner');
  const customer = await wallet('login', { name: 'Cliente', phone: '5512341122', pin: '468109' });
  const { token } = await pos('resolve', { value: customer.profile.code });
  assert.ok(token);
  const product = await pos('products', {
    ...item,
    code: 'abc',
    cost: 100,
    stock: 3,
    id: undefined,
    requestId: installationId(),
  });
  const { shiftId } = await pos('tills', {
    requestId: installationId(),
    action: 'open',
    box: 'Caja',
    amount: 0,
  });
  await pos('reward-rule', {
    requestId: installationId(),
    active: true,
    gift: product.id,
    step: 100,
    threshold: 10,
  });
  const charge = {
    requestId: installationId(),
    walletToken: token,
    box: 'Caja',
    shiftId,
    lines: [{ id: product.id, qty: 1, price: item.price }],
    payments: { Efectivo: item.price },
    received: item.price,
  };
  const [sale, ...replays] = await Promise.all(Array.from({ length: 6 }, () => pos('sales', charge)));
  for (const replay of replays) assert.deepEqual(replay, sale);
  await pos('sales', { ...charge, received: item.price + 1 }, 409);
  assert.equal(sale.total, item.price);
  assert.deepEqual(await pos('sales', charge), sale);
  assert.equal((await pos('balance', { token })).points, Math.floor(item.price / 100));
  const walletSession = { session: customer.session };
  const receipt = (await wallet('read', walletSession)).tickets[0];
  assert.equal(receipt.ref, sale.ref);
  assert.ok(!('cost' in receipt.lines[0]));
  assert.ok((await pos('changes?after=0')).events.length > 0);
  assert.equal((await pos('history', { ref: sale.ref })).id, sale.id);
  await verifyClients(respond, credentials, sale.id);
  await wallet('logout', walletSession);
  await wallet('read', walletSession, 401);
  assert.equal(statSync(file).mode & 0o077, 0);
  // Back up a live WAL, keeping the durable receipt but revoking old sessions.
  const restored = join(dir, 'restored.sqlite');
  databaseCommand(file, ['backup', restored]);
  databaseCommand(file, ['backup', restored], false);
  databaseCommand(restored, ['verify']);
  assert.deepEqual(reconciliation(restored, credentials.tenant, scope.branch), {
    attempts: [],
    unlinked: [],
    openLan: null,
  });
  service.api.kill('SIGKILL');
  await service.api.exited;
  await wallet('place', { code, ...draft }, 503);
  assert.equal(await apiReady(service.env), false);
  service = await startApi({ database: file, demo: true, requireExisting: true });
  assert.equal(await apiReady(service.env), true);
  assert.deepEqual(await api('track', ref), ready);
  assert.deepEqual(await api('place', { code, ...draft }), ready);
  assert.deepEqual(await api('orders', { merchant }), { orders: [ready] });
  assert.deepEqual(await api('pos/sales', charge, session), sale);
  assert.equal((await api('pos/summary', {}, session)).count, 1);
  service.api.kill();
  await service.api.exited;
  service = await startApi({ database: file, requireExisting: true });
  await api('demo', {}, undefined, 403);
  await api('publish', { merchant, store }, undefined, 404);
  await api('orders', { merchant }, undefined, 404);
  await api('resolve', { merchant, value: customer.profile.code }, undefined, 403);
  await api('pos/summary', {}, undefined, 401);
  assert.equal((await api('pos/summary', {}, session)).count, 1);
  console.log('OK · Acceso, caja, Wallet, puntos, pedidos y recuperación tras SIGKILL');
  service.api.kill();
  await service.api.exited;
  service = await startApi({ database: restored, requireExisting: true });
  await api('pos/summary', {}, session, 401);
  const again = (await api('pos/login', credentials)).session;
  assert.deepEqual(await api('pos/sales', charge, again), sale);
  assert.equal((await api('pos/summary', {}, again)).count, 1);
  const snapshot = await api('pos/snapshot', undefined, again);
  assert.equal(snapshot.branch.products[0].stock, 2);
  assert.equal(snapshot.branch.sales.length, 1);
  console.log('OK · Copia en caliente, acceso revocado y reintento sin repetir venta ni inventario');

  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch() {
      started.resolve();
      await finish.promise;
      return Response.json(await api('pos/sales', charge, again));
    },
  });
  const draining = serveUntilShutdown(service.api, [listener], { close: () => finish.resolve() });
  const pending = fetch(listener.url, { signal: AbortSignal.timeout(6000) });
  await started.promise;
  process.emit('SIGTERM', 'SIGTERM');
  assert.deepEqual(await (await pending).json(), sale);
  assert.equal(await draining, 0);
  console.log('OK · Reinicio programado con una solicitud en curso');
  service = await startApi({ database: restored, requireExisting: true });
  const checks = await Promise.all(Array.from({ length: 48 }, () => apiReady(service.env)));
  assert.ok(checks.every(Boolean));
  await service.api.stdin.end();
  const timeout = setTimeout(() => service.api.kill('SIGKILL'), 6000);
  const exit = await service.api.exited;
  clearTimeout(timeout);
  assert.equal(exit, 0);
  assert.equal(await apiReady(service.env), false);
  console.log('OK · El proceso privado termina al perder el enlace con la pasarela');
}

async function measure(action: string, count: number, parallel: number, run: () => Promise<void>) {
  const times: number[] = [];
  const start = performance.now();
  await Promise.all(
    Array.from({ length: parallel }, async (_, worker) => {
      for (let i = worker; i < count; i += parallel) {
        const before = performance.now();
        await run();
        times.push(performance.now() - before);
      }
    }),
  );
  const seconds = (performance.now() - start) / 1000;
  times.sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(count * p) - 1].toFixed(2);
  console.log(
    `${action} · n=${count} c=${parallel} · ${Math.round(count / seconds)} req/s · p50 ${percentile(0.5)} ms · p95 ${percentile(0.95)} ms · p99 ${percentile(0.99)} ms`,
  );
}

async function bench() {
  const { code } = await api('publish', { merchant, store });
  console.log(
    `HTTP local · ${store.products.length} productos · SQLite FULL · ${process.platform} ${process.arch}`,
  );
  const read = async () =>
    assert.equal((await api('store', { code })).products.length, store.products.length);
  for (let i = 0; i < 100; i++) await read();
  await measure('store', 20000, 16, read);
  await measure('place', 400, 8, async () => {
    const id = installationId();
    const order = await api('place', { code, ...draft, id });
    assert.equal(order.id, id);
    assert.equal(order.status, 'Nuevo');
  });
  const orders = (await api('orders', { merchant })).orders;
  assert.equal(new Set(orders.map((o: { id: string }) => o.id)).size, 400);
  const { session } = await api('pos/register', {
    tenant: 'benchmark',
    login: 'owner',
    password: installationId(),
    name: 'Ana',
    branchName: 'Centro',
  });
  const product = await api(
    'pos/products',
    { ...item, id: undefined, code: 'abc', cost: 100, stock: 1000, requestId: installationId() },
    session,
  );
  for (const [i, p] of store.products.slice(1).entries()) {
    await api(
      'pos/products',
      { ...p, id: undefined, code: 'sku-' + i, cost: 100, stock: 1, requestId: installationId() },
      session,
    );
  }
  const offer = await api('pos/subscription/quote', { plan: 'Plus', code: '' }, session);
  await api(
    'pos/subscription/activate',
    { plan: 'Plus', code: '', months: offer.months, due: offer.due, requestId: installationId() },
    session,
  );
  await api('pos/settings', { version: 0, open: true, pickup: 'Caja', hidden: [] }, session);
  const live = await api('pos/publish', {}, session);
  const readLive = async () =>
    assert.equal((await api('store', live)).products.length, store.products.length);
  for (let i = 0; i < 100; i++) await readLive();
  await measure('store-live', 20000, 16, readLive);
  const { shiftId } = await api(
    'pos/tills',
    { box: 'Caja', amount: 0, action: 'open', requestId: installationId() },
    session,
  );
  await measure('sales', 1000, 8, async () => {
    const sale = await api(
      'pos/sales',
      {
        box: 'Caja',
        shiftId,
        requestId: installationId(),
        lines: [{ id: product.id, qty: 1, price: item.price }],
        payments: { Efectivo: item.price },
        received: item.price,
      },
      session,
    );
    assert.equal(sale.total, item.price);
  });
  const summary = await api('pos/summary', {}, session);
  assert.equal(summary.count, 1000);
  assert.equal(summary.total, 1000 * item.price);
  assert.equal(summary.units, store.products.length - 1);
  const remaining = (await api('store', live)).products;
  assert.equal(remaining.length, store.products.length - 1);
  assert.ok(remaining.every((p: { id: number }) => p.id !== product.id));
  const snapshot = await api('pos/snapshot', undefined, session);
  const { cursor } = snapshot;
  assert.ok(cursor > 0);
  assert.equal(snapshot.branch.sales.length, 500);
  assert.ok(snapshot.truncated.includes('sales'));
  const poll = 'pos/snapshot?after=' + cursor;
  await measure('snapshot-cursor', 10000, 16, async () => {
    assert.deepEqual(await api(poll, undefined, session), { cursor });
  });
  await measure('snapshot-full', 50, 2, async () => {
    const data = await api('pos/snapshot', undefined, session);
    assert.equal(data.cursor, cursor);
    assert.equal(data.branch.sales.length, 500);
    assert.equal(data.branch.products.length, store.products.length);
  });
  const rss = Bun.spawnSync(['ps', '-o', 'rss=', '-p', String(service.api.pid)]);
  if (rss.success)
    console.log(
      'RSS final del servidor · ' + (Number(rss.stdout.toString()) / 1024).toFixed(1) + ' MiB',
    );
}

try {
  if (process.argv.includes('--bench')) await bench();
  else await verify();
} finally {
  service.api.kill();
  await service.api.exited;
  rmSync(dir, { recursive: true, force: true });
}
