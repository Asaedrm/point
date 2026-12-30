// bun --no-env-file tests/warranty-e2e.ts [dist/wallet/browser]
// Use a local Wallet build, release Rust executable and a new database. No external services.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';
import { rustPointOrigins, rustWalletOrigins } from '../src/wallet-origins';
import { coverage, reasons } from '../src/app/benefits-model';
import { installationId, type Sale } from '../src/app/model';
import { receipt } from '../src/app/ticket-pdf';
import { expires, type WalletData, type WalletTicket } from '../wallet/src/types';

const root = process.argv[2] || 'dist/wallet/browser';
const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true }));
assert(files.has('index.html'), 'Primero compila Wallet en modo local.');
for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
process.env.TZ = 'America/Mexico_City';
const dir = mkdtempSync(join(tmpdir(), 'cobrario-garantias-'));
const database = join(dir, 'local.sqlite');
let backend: Awaited<ReturnType<typeof startApi>> | undefined;
let bridge: ReturnType<typeof rustBridge>;
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.startsWith('/api/pos/') || path.startsWith('/mock/')) return bridge(req);
    const file = path === '/' ? 'index.html' : path.slice(1);
    return files.has(file)
      ? new Response(Bun.file(join(root, file)))
      : new Response(null, { status: 404 });
  },
});
const origin = server.url.origin;
rustWalletOrigins.push(origin);

async function start() {
  backend = await startApi({ database, demo: true });
  bridge = rustBridge(Number(backend.env.POINT_API_PORT), backend.env.POINT_API_TOKEN);
}

async function stop() {
  if (!backend) return;
  backend.api.kill();
  await backend.api.exited;
  backend = undefined;
}

// Age the first receipt in the temporary database while Rust is stopped and
// remove the optional store timestamps to simulate a historical purchase.
// Updating both projections lets us exercise genuine expiration checks without
// changing the computer clock or substituting a fake API response.
function ageReceipt(sale: Sale) {
  const db = new Database(database, { readwrite: true });
  const older = sale.at - 7 * 86400000;
  try {
    db.transaction(() => {
      const one = (sql: string, key: string | number) => {
        // Counting total changes would also include inventory trigger updates.
        assert.equal(db.query(sql + ' RETURNING 1').all(older, key).length, 1);
      };
      const legacy =
        "json_remove(json_set(body,'$.at',CAST(?1 AS INTEGER)),'$.lines[0].warrantyUntil','$.lines[0].warrantyDate')";
      one(`UPDATE pos_sales SET at=?1,body=${legacy} WHERE id=?2`, sale.id);
      one(`UPDATE wallet_tickets SET body=${legacy} WHERE ref=?2`, sale.ref!);
      one('UPDATE op_net_lines SET at=?1 WHERE ticket=?2', sale.id);
      one('UPDATE op_receipts SET at=?1 WHERE at=?2', sale.at);
    })();
  } finally {
    db.close();
  }
}

async function call(path: string, data?: object, expected = 200, session?: string) {
  const wallet = path.startsWith('/mock/');
  const response = await fetch(origin + (wallet ? path : '/api/pos/' + path), {
    method: data ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Origin: wallet ? origin : rustPointOrigins[0],
      ...(session && { 'X-Point-Session': session }),
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  assert.equal(
    response.status,
    expected,
    path + ' HTTP ' + response.status + ', se esperaba ' + expected,
  );
  if (!response.ok) return response.body?.cancel();
  return response.json();
}

function register(session: string) {
  return {
    get: (path: string, expected = 200) => call(path, undefined, expected, session),
    post: (path: string, data: object, expected = 200) => call(path, data, expected, session),
    write: (path: string, data: object, expected = 200) =>
      call(path, { requestId: installationId(), ...data }, expected, session),
  };
}

const read = (buyer: WalletData): Promise<WalletData> => call('/mock/read', { session: buyer.session });

function checkWallet(data: WalletData, refs: string[]) {
  assert.deepEqual(data.tickets.map((t) => t.ref).sort(), [...refs].sort());
  assert.doesNotMatch(
    JSON.stringify(data.tickets),
    /sellerId|walletToken|allocations|cost|requestId|reason|claims/,
  );
}

async function checkBrowser(current: Sale, finishReturn: () => Promise<void>) {
  const first = current.lines[0];
  const browser = Bun.spawn(
    ['node', 'tests/warranty-wallet.cjs', origin, String(first.warrantyUntil), first.warrantyDate!],
    {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    },
  );
  let complete = false;
  try {
    // Keep the same Wallet session open during the return. This also tests
    // that revision-based refresh replaces a partially refunded ticket.
    const message = await browser.stdout.getReader().read();
    assert.equal(new TextDecoder().decode(message.value).trim(), 'partial');
    await finishReturn();
    complete = true;
  } finally {
    browser.stdin.write(complete ? 'returned' : 'abort');
    await browser.stdin.end();
    await browser.exited;
  }
  assert.equal(browser.exitCode, 0, 'Wallet · devolución');
}

try {
  await start();
  const tenant = 'prueba-garantia';
  const owner = register(
    (
      await call('register', {
        tenant,
        name: 'Prueba',
        login: 'owner',
        password: installationId(),
        branchName: 'Laboratorio',
      })
    ).session,
  );
  const { scope } = await owner.get('me');
  const employee = { login: 'caja', password: installationId() };
  await owner.post('staff', {
    ...employee,
    name: 'Caja prueba',
    active: true,
    role: 'cashier',
    branch: scope.branch,
  });
  const clerk = register((await call('login', { ...employee, tenant })).session);
  const box = 'Caja prueba';
  const { shiftId } = await owner.write('tills', { action: 'open', amount: 0, box });
  const product = (name: string) =>
    owner.write('products', {
      name,
      stock: 10,
      price: 500,
      cost: 240,
      category: 'Pruebas',
    });
  const sensor = await product('Sensor');
  const watch = await product('Reloj');
  const spare = await product('Etiqueta');
  const policy = (productId: number, days: number, terms: string) =>
    owner.write('policies', { productId, days, terms });
  const createWallet = (phone: string, name: string): Promise<WalletData> =>
    call('/mock/login', { phone, name, pin: '460817' });
  const a = await createWallet('5500001001', 'Primera Prueba');
  const b = await createWallet('5500001002', 'Segunda Prueba');
  const linked = async (buyer: WalletData) =>
    (await owner.post('resolve', { value: buyer.profile.code })).token;
  const tokenA = await linked(a);
  const tokenB = await linked(b);
  const sell = (seller: typeof owner, walletToken: string, items: [number, number][]): Promise<Sale> => {
    const total = items.reduce((sum, [, qty]) => sum + qty * 500, 0);
    return seller.write('sales', {
      box,
      shiftId,
      walletToken,
      received: total,
      payments: { Efectivo: total },
      lines: items.map(([id, qty]) => ({ id, qty, price: 500 })),
    });
  };
  const issue = (ticket: number, productId: number) => ({ ticket, productId, reason: reasons[0] });
  const load = (sale: Sale): Promise<Sale & { credited: number }> =>
    owner.post('history', { ref: sale.ref });

  await policy(sensor.id, 1, 'Cobertura de un día');
  const past = await sell(owner, tokenA, [[sensor.id, 1]]);
  await stop();
  ageReceipt(past);
  await start();
  assert.equal(coverage(await load(past))[0].status, 'Vencida');
  await owner.write('claims', issue(past.id, sensor.id), 409);
  const expired = (await read(a)).tickets[0];
  assert(expires(expired.at, expired.lines[0].warrantyDays!) < Date.now());

  await policy(watch.id, 30, 'Condiciones originales');
  const current = await sell(owner, tokenA, [
    [watch.id, 3],
    [spare.id, 1],
  ]);
  await policy(watch.id, 15, 'Condiciones nuevas');
  const other = await sell(clerk, tokenB, [[watch.id, 1]]);
  await policy(watch.id, 0, '');
  assert.equal(coverage(current)[0].status, 'Vigente');
  await owner.write('claims', issue(current.id, spare.id), 400);
  const claim = { ...issue(current.id, watch.id), requestId: installationId() };
  const opened = await owner.write('claims', claim);
  assert.equal(opened.status, 'En revisión');
  assert.equal(opened.expires, expires(current.at, 30));
  assert.equal(current.lines[0].warrantyUntil, opened.expires);
  assert.match(current.lines[0].warrantyDate!, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(opened.terms, 'Condiciones originales');
  assert.deepEqual(await owner.write('claims', claim), opened);
  await owner.write('claims', issue(current.id, watch.id), 409);
  await clerk.write('claims', issue(current.id, watch.id), 404);
  await clerk.get('claims?id=' + opened.id, 404);
  assert.deepEqual((await clerk.get('claims')).items, []);

  const reviewed = await clerk.write('claims', issue(other.id, watch.id));
  assert.equal(reviewed.terms, 'Condiciones nuevas');
  await clerk.write('claims', { id: reviewed.id, accept: true }, 403);
  assert.equal((await owner.write('claims', { id: reviewed.id, accept: false })).status, 'Rechazada');
  await owner.write('claims', { id: reviewed.id, accept: true }, 409);

  const refund = (id: number, qty: number, expectedCredited: number) => ({
    box,
    shiftId,
    ref: current.ref,
    expectedCredited,
    lines: [{ id, qty }],
    requestId: installationId(),
  });
  const firstReturn = refund(watch.id, 1, 0);
  await owner.write('refunds', firstReturn);
  await owner.write('refunds', firstReturn);
  const sale = await load(current);
  assert.equal(coverage(sale)[0].qty, 2);
  assert.equal(receipt(sale, 'Laboratorio').warranties?.[0].qty, 2);
  assert.equal((await owner.get('claims?id=' + opened.id)).status, 'En revisión');
  const accepted = await owner.write('claims', { id: opened.id, accept: true });
  assert.equal(accepted.status, 'Aceptada');
  assert.equal((await load(current)).credited, 500);
  const partial = await read(a);
  const separate = await read(b);
  checkWallet(partial, [current.ref!, past.ref!]);
  checkWallet(separate, [other.ref!]);
  await call('/mock/read', { session: '0'.repeat(64) }, 401);
  const findWatch = (data: WalletData): WalletTicket => data.tickets.find((t) => t.ref === current.ref)!;
  assert.equal(findWatch(partial).credited, 500);
  assert.equal(findWatch(partial).lines[0].activeQty, 2);
  assert.equal(findWatch(partial).lines[0].warrantyTerms, 'Condiciones originales');
  assert.equal(separate.tickets[0].lines[0].warrantyDays, 15);
  assert.equal(findWatch(partial).lines[0].warrantyUntil, opened.expires);
  assert.equal(findWatch(partial).lines[0].warrantyDate, current.lines[0].warrantyDate);
  process.env.TZ = 'UTC';
  try {
    const item = coverage(sale)[0];
    assert.equal(item.end, opened.expires);
    assert.equal(new Date(item.calendar).toISOString().slice(0, 10), current.lines[0].warrantyDate);
    assert.equal(receipt(sale, 'Laboratorio').warranties?.[0].date, current.lines[0].warrantyDate);
  } finally {
    process.env.TZ = 'America/Mexico_City';
  }
  await checkBrowser(current, async () => {
    const pending = await owner.write('claims', issue(current.id, watch.id));
    await owner.write('refunds', refund(watch.id, 2, 500));
    assert.equal((await owner.get('claims?id=' + pending.id)).status, 'Producto devuelto');
    assert.equal((await owner.get('claims?id=' + opened.id)).status, 'Aceptada');
    await owner.write('claims', { id: pending.id, accept: true }, 409);
    await owner.write('claims', issue(current.id, watch.id), 409);
    const remainder = findWatch(await read(a));
    assert.equal(remainder.lines[0].activeQty, 0);
    assert.equal(remainder.returned, false);
    assert.equal(coverage(await load(current))[0].status, 'Devuelta');
    await owner.write('refunds', refund(spare.id, 1, 1500));
    const final = findWatch(await read(a));
    assert.equal(final.returned, true);
    assert.equal(final.credited, 2000);
    assert.equal(receipt(await load(current), 'Laboratorio').warranties, undefined);
    assert.deepEqual(await read(b), separate);
  });
  // Refunding a pre-upgrade ticket must not change its immutable projection.
  await owner.write('refunds', { box, shiftId, ref: past.ref, lines: [{ id: sensor.id, qty: 1 }] });
  assert.equal((await read(a)).tickets.find((t) => t.ref === past.ref)!.returned, true);
  console.log(
    'OK · garantías, vencimiento, devoluciones, permisos, dos Wallet y decisiones de reclamos.',
  );
} finally {
  await server.stop(true);
  await stop();
  rmSync(dir, { recursive: true, force: true });
}
