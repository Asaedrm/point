// bun deploy/staging/isolated-lan.ts --local    (fresh empty temporary DB)
// bun /isolated-lan.ts    (disposable API image, --network none, no /data volume,
// only a verified SQLite backup mounted :ro at /backup.sqlite and this script)
// Exercises the POS API replay protocol, not the physical device transport.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';

const local = process.argv[2] === '--local';
assert.equal(process.argv.length, local ? 3 : 2);
if (!local) {
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
  assert.equal(process.env.POINT_API_DB, '/data/point.sqlite');
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split(' ').slice(4, 6));
  assert.ok(!mounts.some(([path]) => /^\/data(\/|$)/.test(path)), 'Unmount /data');
  assert.ok(
    mounts.some(([path, flags]) => path === '/backup.sqlite' && flags.split(',').includes('ro')),
    'Mount /backup.sqlite :ro',
  );
  assert.ok(statSync('/backup.sqlite').isFile());
}

const dir = mkdtempSync('/tmp/cobrario-lan-');
const db = dir + '/test.sqlite';
const token = randomBytes(32).toString('hex');
const key = () => randomBytes(16).toString('hex');
const binary = local
  ? resolve(import.meta.dir, '../../backend/target/release/point-api')
  : '/app/backend/target/release/point-api';
try {
  if (!local) {
    copyFileSync('/backup.sqlite', db);
    chmodSync(db, 0o600);
  }
  const server = Bun.spawn([binary], {
    env: {
      POINT_API_TOKEN: token,
      POINT_API_DB: db,
      POINT_API_PORT: '0',
      POINT_TRIALS: '1',
      TZ: 'America/Mexico_City',
    },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  try {
    let ready = '';
    const reader = server.stdout.getReader();
    while (!ready.includes('\n')) {
      const { done, value } = await reader.read();
      assert.ok(!done, 'API failed to start');
      ready += new TextDecoder().decode(value);
    }
    const host = ready.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(host, 'Expected a loopback listener');
    await verify(host);
  } finally {
    server.kill();
    await server.exited;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

async function verify(host: string) {
  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
  };
  async function request(path: string, body?: object) {
    return fetch(host + '/v1/pos/' + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
  }
  async function pos(path: string, body?: object, expected = 200) {
    const res = await request(path, body);
    assert.equal(res.status, expected, path + ' HTTP ' + res.status);
    if (res.ok) return res.json();
    await res.arrayBuffer();
  }
  const login = await pos('register', {
    tenant: 'lan-' + key(),
    name: 'Test',
    login: 'owner',
    branchName: 'Centro',
    password: key(),
  });
  headers['X-Point-Session'] = login.session;
  const box = 'Caja';
  const { shiftId } = await pos('tills', { requestId: key(), box, action: 'open', amount: 500 });
  const { id } = await pos('products', {
    requestId: key(),
    name: 'Producto LAN',
    category: 'Test',
    code: '10001',
    cost: 500,
    price: 1000,
    stock: 3,
  });
  const shift = { box, shiftId, session: key(), secret: key() };
  await pos('lan/open', shift, 403);
  const selection = { plan: 'Plus', code: '' };
  const { months, due } = await pos('subscription/quote', selection);
  const subscription = await pos('subscription/activate', {
    ...selection,
    months,
    due,
    requestId: crypto.randomUUID(),
  });
  assert.equal(subscription.plan, 'Plus');
  assert.equal(subscription.sandbox, true);
  const snapshot = await pos('lan/open', shift);
  assert.equal(snapshot.products.length, 1);
  assert.equal(snapshot.products[0].id, id);
  assert.equal(snapshot.products[0].stock, 3);
  assert.equal((await pos('lan/open', shift)).opened, snapshot.opened);
  await pos('lan/open', { ...shift, secret: key() }, 409);
  const line = { id, price: 1000, qty: 1 };
  const regular = {
    requestId: key(),
    box,
    shiftId,
    lines: [line],
    payments: { Efectivo: 1000 },
    received: 1000,
  };
  const cut = { requestId: key(), box, shiftId, action: 'close', amount: 3500 };
  await pos('sales', regular, 409);
  await pos('tills', cut, 409);

  const sale = (seq: number, source: 'mobile' | 'pc', qty = 1) => ({
    ...shift,
    requestId: key(),
    ref: 'PT1' + key().toUpperCase(),
    at: snapshot.opened,
    seq,
    source,
    lines: [{ ...line, qty }],
    received: qty * line.price,
  });
  const concurrency = 8;
  const first = sale(1, 'mobile', 2);
  await pos('lan/sale', sale(2, 'pc'), 409);
  const copies = await Promise.all(Array.from({ length: concurrency }, () => pos('lan/sale', first)));
  assert.equal(copies[0].total, 2000);
  for (const copy of copies) assert.deepEqual(copy, copies[0]);
  await pos('lan/sale', { ...first, received: 2500 }, 409);
  assert.equal((await pos('summary', {})).units, 1);

  // Different receipts compete for the same final unit and sequence number.
  const attempts = Array.from({ length: concurrency }, () => sale(2, 'pc'));
  const results = await Promise.all(attempts.map((body) => request('lan/sale', body)));
  const winner = results.findIndex((r) => r.status === 200);
  assert.ok(winner >= 0);
  for (const [i, result] of results.entries()) {
    assert.equal(result.status, i === winner ? 200 : 409);
    await result.arrayBuffer();
  }
  await pos('lan/sale', sale(3, 'mobile'), 409); // next valid sequence, no stock
  await pos('lan/close', { ...shift, count: 1 }, 409);
  const close = { ...shift, count: 2 };
  const closed = await pos('lan/close', close);
  assert.equal(closed.closed, true);
  assert.deepEqual(await pos('lan/close', close), closed);
  assert.deepEqual(await pos('lan/sale', first), copies[0]);
  await pos('sales', regular, 409);
  const history = (await pos('history', {})).sales;
  assert.equal(history.length, 2);
  for (const ticket of [first, attempts[winner]]) {
    const stored = history.find((item: { ref: string }) => item.ref === ticket.ref);
    assert.equal(stored?.lanSource, ticket.source);
    assert.equal(stored.lanSeq, ticket.seq);
    assert.equal(stored.at, ticket.at);
  }
  const summary = await pos('summary', {});
  assert.equal(summary.units, 0);
  assert.equal(summary.total, 3000);
  assert.equal(summary.count, 2);
  assert.equal((await pos('registers', {})).boxes[0].cash, 3000);
  const receipt = await pos('tills', cut);
  assert.equal(receipt.expected, 3500);
  assert.equal(receipt.difference, 0);
  assert.equal(receipt.open, false);
  console.log(
    'LAN_OK',
    JSON.stringify({
      mode: local ? 'local' : 'isolated',
      concurrency,
      tickets: summary.count,
      totalCents: summary.total,
      stock: summary.units,
      cutDifference: receipt.difference,
    }),
  );
}
