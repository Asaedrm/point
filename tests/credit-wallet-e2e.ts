// cargo build --locked --manifest-path backend/Cargo.toml
// bun --no-env-file tests/credit-wallet-e2e.ts
// Exercise the actual Rust POS, private Wallet and hosted session adapter on loopback.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { rustBridge } from '../scripts/rust-bridge';
import { walletCookie } from '../scripts/wallet-session';
import { walletOrigin } from '../src/wallet-origins';

const samplesDir = process.env.POINT_SAMPLES_DIR;
for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const base = mkdtempSync(join(tmpdir(), 'cobrario-credit-wallet-'));
const token = randomBytes(32).toString('hex');
const api = Bun.spawn([resolve(import.meta.dir, '../backend/target/debug/point-api')], {
  env: {
    POINT_API_DB: join(base, 'cuentas.sqlite'),
    POINT_API_TOKEN: token,
    POINT_API_PORT: '0',
    POINT_PARENT_PIPE: '1',
    TZ: 'America/Mexico_City',
  },
  stdin: 'pipe',
  stdout: 'pipe',
  stderr: 'inherit',
});
try {
  const first = await api.stdout.getReader().read();
  const port = Number(new TextDecoder().decode(first.value).match(/127\.0\.0\.1:(\d+)/)?.[1]);
  assert(port, 'No se inició la API de prueba.');
  const gateway = rustBridge(port, token, true);
  let staff = '';
  async function call(route: string, data: object) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/' + route, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        ...(staff && route.startsWith('pos/') ? { 'X-Point-Session': staff } : {}),
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    assert.equal(response.status, 200, route + ' HTTP ' + response.status);
    return response.json();
  }
  const pos = (path: string, data: object) => call('pos/' + path, { requestId: randomUUID(), ...data });
  staff = (
    await call('pos/register', {
      tenant: 'el-pino',
      login: 'owner',
      password: randomUUID(),
      branchName: 'El Pino Centro',
      name: 'Ana',
    })
  ).session;
  async function buyer(name: string, phone: string, pin: string) {
    const { session } = await call('login', { name, phone, pin });
    const handle = randomBytes(32).toString('hex');
    const cookie = walletCookie(handle, session).split(';')[0];
    return async (action: string, data: object = {}, status = 200, withCookie = true) => {
      const read = action === 'read';
      const response = await gateway(
        new Request('https://local.invalid/mock/' + (read ? 'read' : 'credit'), {
          method: 'POST',
          headers: {
            Origin: walletOrigin,
            'Content-Type': 'application/json',
            ...(withCookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify(read ? { session: handle } : { session: handle, action, ...data }),
        }),
      );
      assert.equal(response.status, status, action + ' HTTP ' + response.status);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      return response.json();
    };
  }
  const wallet = await buyer('Lupita', '5567890123', '470268');
  const stranger = await buyer('Luis', '5567890124', '470269');
  await wallet('list', {}, 401, false);
  const initial = await wallet('read');

  await pos('credit', { action: 'enable', enabled: true });
  const { id, account } = await pos('credit', {
    action: 'create',
    name: 'Lupita privada',
    limit: 30000,
  });
  const box = 'Caja';
  const { shiftId } = await pos('tills', { box, action: 'open', amount: 0 });
  const order = [];
  for (const [name, price] of [
    ['Leche', 2500],
    ['Surtido', 9500],
  ] as const) {
    const { id } = await pos('products', {
      name,
      price,
      stock: 4,
      cost: 100,
      code: 'abc' + price,
      category: 'Alimentos',
    });
    order.push({ id, price, qty: 1 });
  }
  const now = Date.now();
  const due = (days: number) => new Date(now + 86400000 * days).toISOString().slice(0, 10);
  const sale = await pos('sales', {
    box,
    shiftId,
    lines: order,
    payments: { Efectivo: 2000 },
    received: 2000,
    credit: { id, version: account.version, due: due(5) },
  });
  const ticket = sale.id;
  assert.equal(sale.method, 'Fiado');
  const { code } = await pos('credit', { action: 'invite', id, version: account.version + 1 });
  const invite = await wallet('preview', { code });
  assert.deepEqual(invite, { shop: 'El Pino Centro', version: 3 });
  assert.equal((await wallet('list')).accounts.length, 0);
  const claim = await wallet('accept', { code, version: invite.version });
  assert.equal(claim.id, id);
  await stranger('accept', { code, version: invite.version }, 404);
  const current = async () => (await wallet('list')).accounts[0];
  const details = async () => wallet('history', { id, version: (await current()).version });
  assert.equal((await current()).balance, 10000);
  await stranger('history', { id, version: 4 }, 404);
  await pos('credit', { action: 'pay', id, version: 4, box, shiftId, amount: 4000 });
  await wallet('history', { id, version: 4 }, 409);
  const paid = await details();
  assert.equal(paid.opening, undefined);
  assert.equal(paid.purchases[0].outstanding, 6000);
  assert.equal(paid.events[0].kind, 'Abono');
  assert.equal(paid.events[0].amount, -4000);
  await pos('credit', {
    action: 'reschedule',
    id,
    version: 5,
    ticket,
    due: due(7),
    note: 'Nueva fecha privada',
  });
  const moved = await details();
  assert.equal(moved.events[0].kind, 'Plazo');
  assert.equal(moved.events[0].amount, 0);
  assert.equal(moved.purchases[0].due, due(7));
  assert.equal((await current()).due, due(7));
  await pos('refunds', {
    box,
    shiftId,
    ref: sale.ref,
    lines: [{ id: order[0].id, qty: 1 }],
    expectedCredited: 0,
    expectedOutstanding: 6000,
  });
  const back = await details();
  assert.equal(back.events[0].amount, -2500);
  assert.equal(back.purchases[0].credited, 2500);
  assert.equal(back.purchases[0].cashRefunded, 0);
  assert.equal(back.purchases[0].lines[0].refundedQty, 1);
  assert.equal(back.purchases[0].outstanding, 3500);
  assert.doesNotMatch(JSON.stringify(back), /privada|sellerId|cost|actor|note|phone|token/);
  await pos('credit', { action: 'adjust', id, version: 7, ticket, amount: 500, note: 'Ajuste privado' });
  assert.equal((await details()).purchases[0].waived, 500);
  await pos('credit', { action: 'pay', id, version: 8, ticket, amount: 3000, box, shiftId });
  assert.equal((await details()).purchases[0].outstanding, 0);
  assert.equal((await current()).due, null);
  assert.equal((await pos('registers', {})).boxes[0].cash, 9000);

  // The second return cancels the $5 write-off. Only actual payments are refundable.
  await pos('refunds', {
    box,
    shiftId,
    ref: sale.ref,
    lines: [{ id: order[1].id, qty: 1 }],
    expectedCredited: 2500,
    expectedOutstanding: 0,
  });
  const returned = await details();
  assert.equal(returned.events[0].kind, 'Devolución');
  assert.equal(returned.events[0].amount, 0);
  assert.equal(returned.purchases[0].credited, 12000);
  assert.equal(returned.purchases[0].cashRefunded, 9000);
  assert.equal(returned.purchases[0].waived, 0);
  assert.equal(returned.purchases[0].outstanding, 0);
  assert.equal((await current()).balance, 0);
  assert.equal((await pos('registers', {})).boxes[0].cash, 0);
  const snapshot = await wallet('read');
  assert.equal(snapshot.revision, initial.revision + 7);
  assert.equal(snapshot.tickets.length, 0);
  assert.doesNotMatch(JSON.stringify(snapshot), /Leche|cashRefunded|outstanding/);
  await wallet('unlink', { id, version: 10 });
  assert.equal((await wallet('read')).revision, snapshot.revision + 1);
  assert.equal((await wallet('list')).accounts.length, 0);
  await wallet('history', { id, version: 11 }, 404);

  // A paper balance has its own lifecycle and no synthetic receipt or line items.
  const paper = await pos('credit', {
    action: 'create',
    name: 'Libreta privada',
    limit: 10000,
    opening: { amount: 7000, due: due(3), note: 'Motivo privado' },
  });
  assert.equal(paper.account.version, 2);
  const link = await pos('credit', { action: 'invite', id: paper.id, version: paper.account.version });
  const preview = await wallet('preview', { code: link.code });
  await wallet('accept', { code: link.code, version: preview.version });
  const ref = { id: paper.id, ticket: -paper.id };
  const opening = async () => wallet('history', { id: paper.id, version: (await current()).version });
  const start = await opening();
  assert.deepEqual(start.opening, { original: 7000, outstanding: 7000, waived: 0, due: due(3) });
  assert.deepEqual(start.purchases, []);
  assert.equal(start.events[0].kind, 'Apertura');
  assert.equal((await pos('registers', {})).boxes[0].cash, 0);
  const firstPay = await pos('credit', {
    action: 'pay',
    ...ref,
    version: 4,
    amount: 2000,
    box,
    shiftId,
  });
  assert.equal((await opening()).opening.outstanding, 5000);
  await pos('credit', {
    action: 'reverse',
    id: paper.id,
    version: 5,
    box,
    shiftId,
    event: firstPay.events[0].id,
    note: 'Reverso privado',
  });
  assert.equal((await opening()).opening.outstanding, 7000);
  await pos('credit', { action: 'reschedule', ...ref, version: 6, due: due(6), note: 'Plazo privado' });
  await pos('credit', { action: 'adjust', ...ref, version: 7, amount: 500, note: 'Ajuste privado' });
  await pos('credit', { action: 'pay', id: paper.id, version: 8, amount: 3000, box, shiftId });
  const updated = await opening();
  assert.deepEqual(updated.opening, { original: 7000, outstanding: 3500, waived: 500, due: due(6) });
  assert.equal((await current()).balance, 3500);
  assert.equal((await current()).due, due(6));
  assert.equal((await pos('registers', {})).boxes[0].cash, 3000);
  assert.deepEqual(updated.purchases, []);
  assert.deepEqual(
    updated.events.map((e: { kind: string }) => e.kind),
    ['Abono', 'Ajuste', 'Plazo', 'Reverso', 'Abono', 'Apertura'],
  );
  assert(updated.events.every((e: { ticket: number }) => e.ticket === ref.ticket));
  assert.doesNotMatch(JSON.stringify(updated), /privad|sellerId|cost|actor|note|phone|token/);
  assert.equal((await wallet('read')).tickets.length, 0);
  // A private buyer may authorize or silence reminders and review a specific
  // purchase. Neither a copied receipt nor a different Wallet can file for it.
  await stranger('consent', { id: paper.id, version: 9, enabled: true }, 404);
  await wallet('consent', { id: paper.id, version: 9, enabled: true });
  assert.equal((await opening()).consent, true);
  const issue = { ...ref, version: 10, question: 'Revisar mi último abono' };
  await stranger('dispute', issue, 404);
  await wallet('dispute', { ...issue, ticket }, 409);
  const dispute = await wallet('dispute', issue);
  await wallet('dispute', issue, 409);
  const review = await pos('credit-list', { id: paper.id });
  assert.equal(review.canRemind, false);
  assert.equal(review.cases[0].question, issue.question);
  assert.equal(review.cases[0].visibleInWallet, true);
  assert.equal(review.cases[0].id, dispute.id);
  assert.equal((await opening()).cases[0].closedAt, null);
  await pos('continuity', {
    action: 'resolve',
    account: paper.id,
    version: 11,
    id: dispute.id,
    answer: 'El abono ya figura en la libreta.',
  });
  assert.match((await opening()).cases[0].answer, /libreta/);
  assert.equal((await current()).balance, 3500);
  await wallet('consent', { id: paper.id, version: 12, enabled: false });
  assert.equal((await opening()).consent, false);
  assert.doesNotMatch(JSON.stringify(await wallet('read')), /último abono|dispute|libreta/);
  await wallet('unlink', { id: paper.id, version: 13 });
  await wallet('history', { id: paper.id, version: 14 }, 404);
  const secondLink = await pos('credit', { action: 'invite', id: paper.id, version: 14 });
  await stranger('accept', { code: secondLink.code, version: 15 });
  const changed = await stranger('history', { id: paper.id, version: 16 });
  assert.deepEqual(changed.cases, []);
  const relinked = await pos('credit-list', { id: paper.id });
  assert.equal(relinked.cases[0].visibleInWallet, false);
  assert.equal(changed.consent, false);
  if (process.argv.includes('--browser')) {
    const dir = 'dist/wallet-rust/browser/';
    const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }));
    assert(files.has('index.html'), 'Primero compila Wallet con build:wallet:rust.');
    const fixture = await stranger('read');
    // The hosted session cookie stays in this process, and browser requests
    // are restricted to this test account on loopback.
    const app = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (
          req.method === 'POST' &&
          req.headers.get('origin') === app.url.origin &&
          (path === '/mock/credit' || path === '/mock/read')
        ) {
          const input = await req.json();
          if (input.session !== fixture.session) return new Response(null, { status: 401 });
          const { session: _, action, ...data } = input;
          return Response.json(await stranger(path === '/mock/read' ? 'read' : action, data), {
            headers: { 'Cache-Control': 'no-store' },
          });
        }
        const file = path.slice(1) || 'index.html';
        if (!files.has(file)) return new Response(null, { status: 404 });
        const asset = Bun.file(dir + file);
        if (!file.endsWith('.js')) return new Response(asset);
        return new Response((await asset.text()).replaceAll('4303', String(app.port)), {
          headers: { 'Content-Type': 'application/javascript' },
        });
      },
    });
    try {
      const child = Bun.spawn(['node', 'tests/continuity-wallet.cjs', app.url.origin], {
        env: { ...process.env, POINT_SAMPLES_DIR: samplesDir ?? '' },
        stdin: 'pipe',
        stdout: 'inherit',
        stderr: 'inherit',
      });
      child.stdin.write(JSON.stringify(fixture));
      child.stdin.end();
      assert.equal(await child.exited, 0);
      const ownerReview = await pos('credit-list', { id: paper.id });
      assert.equal(ownerReview.account.consent, true);
      assert.equal(ownerReview.cases[0].question, '¿Pueden revisar el saldo anterior?');
      assert.equal(ownerReview.canRemind, false);
    } finally {
      app.stop(true);
    }
  }
  if (process.argv.includes('--retail')) {
    const item = await pos('products', {
      name: 'Jugo',
      price: 1200,
      stock: 24,
      cost: 600,
      code: 'jugo-01',
      category: 'Bebidas',
    });
    const pack = { code: 'jugo-06', size: 6, price: 5900, name: 'Paquete' };
    await pos('retail', {
      action: 'configure',
      id: item.id,
      version: item.version,
      retail: { packs: [pack] },
    });
    const detail = await pos('credit-list', { id: paper.id });
    const packed = await pos('sales', {
      box,
      shiftId,
      payments: { Efectivo: 6500 },
      received: 6500,
      lines: [{ id: item.id, qty: 7, price: 1200, pack: { ...pack, count: 1 }, retail: true }],
      credit: { id: paper.id, version: detail.account.version, due: due(2) },
    });
    const purchases = await stranger('history', { id: paper.id, version: detail.account.version + 1 });
    const line = purchases.purchases[0].lines[0];
    assert.equal(packed.total, 7100);
    assert.deepEqual(line.pack, { name: 'Paquete', size: 6, price: 5900, count: 1 });
    assert(!('cost' in line || 'id' in line || 'code' in line.pack));
    console.log('OK · Paquete y pieza fiados con desglose privado en Wallet y sin códigos internos.');
  }
  console.log(
    'OK · Autorización revocable, aclaración con folio, respuesta y privacidad al cambiar de Wallet.',
  );
  console.log(
    'OK · Fiado en Caja y Wallet, saldo inicial, vínculo privado, abonos, reversos, cambio de fecha, devoluciones a saldo y en efectivo, desvinculación.',
  );
} finally {
  if (api.exitCode === null) api.kill();
  await api.exited;
  rmSync(base, { recursive: true, force: true });
}
