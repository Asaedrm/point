// bun --no-env-file tests/pos-integrity-e2e.ts after building the release API.
// Exercise the POS request projection against a disposable, loopback-only Rust API.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApi } from '../scripts/point-api';
import { initial, checkout, line, installationId, refund, type Branch } from '../src/app/model';
import { preparePos } from '../src/app/pos-commands';
import { prepareGift, giftRequest, giftReceipt, finishGift } from '../src/app/benefits-model';
import { receipt } from '../src/app/ticket-pdf';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const dir = mkdtempSync(join(tmpdir(), 'cobrario-pos-integrity-'));
let backend: Awaited<ReturnType<typeof startApi>> | undefined;
try {
  backend = await startApi({ database: join(dir, 'db.sqlite'), demo: true });
  const { env } = backend;
  let session = '';
  async function api(path: string, data?: object, expected = 200) {
    const response = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + env.POINT_API_TOKEN,
        ...(session && { 'X-Point-Session': session }),
      },
      body: data ? JSON.stringify(data) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, expected, path + ' HTTP ' + response.status);
    return response.ok ? await response.json() : response.body?.cancel();
  }
  const write = (path: string, data: object, status = 200) =>
    api('pos/' + path, { requestId: installationId(), ...data }, status);
  const snapshot = async (): Promise<Branch> => (await api('pos/snapshot')).branch;
  const project = (branch: Branch, apply: () => void) => {
    const state = { ...initial(), branches: [branch] };
    const previous = structuredClone(state);
    apply();
    const commands = preparePos(previous, state);
    assert.equal(commands.length, 1);
    return { ...commands[0].body, requestId: installationId() };
  };
  session = (
    await api('pos/register', {
      tenant: 'test-pos',
      login: 'owner',
      password: installationId(),
      name: 'Ana',
      branchName: 'Centro',
    })
  ).session;
  const first = await snapshot();
  const open = project(first, () => {
    first.boxes[0].open = true;
  });
  const result = await write('tills', open);
  assert.equal(result.shiftId, first.boxes[0].shiftId);
  for (let i = 0; i < 501; i++)
    await write('products', {
      name: 'Producto ' + i,
      code: 'sku' + i,
      category: 'Otros',
      stock: 5,
      cost: 10,
      price: 100,
    });
  const b = await snapshot();
  const [box] = b.boxes;
  assert.equal(box.shiftId, result.shiftId);
  const cart = b.products.map((p) => line(p));
  assert.throws(() => checkout(b, box, cart, 'Efectivo', 50100), /500/);
  const full = project(b, () => checkout(b, box, cart.slice(0, 500), 'Efectivo', 50000));
  assert.equal((await write('sales', full)).lines.length, 500);
  const old = project(b, () => checkout(b, box, cart.slice(0, 1), 'Efectivo', 100));
  const close = { action: 'close', box: box.name, shiftId: box.shiftId, amount: 50000 };
  await write('tills', close);
  const current = await write('tills', { action: 'open', box: box.name, amount: 2000 });
  await write('sales', old, 409);
  await write('tills', close, 409);
  assert.equal((await write('sales', full)).ref, full.ref);
  const [reopened] = (await snapshot()).boxes;
  assert.equal(reopened.shiftId, current.shiftId);
  assert.equal(reopened.open, true);
  assert.equal(reopened.cash, 0);
  assert.equal(reopened.float, 2000);

  const customer = await api('login', { name: 'Cliente', phone: '5512341122', pin: '468109' });
  const resolve = () => api('pos/resolve', { value: customer.profile.code });
  const rule = { active: true, step: 10, threshold: 2, gift: b.products[1].id };
  await write('reward-rule', rule);
  const linked = await snapshot();
  const wallet = await resolve();
  const ticket = project(linked, () => {
    checkout(linked, linked.boxes[0], cart.slice(0, 1), 'Efectivo', 100).wallet = wallet;
  });
  await write('sales', ticket);
  const branch = await snapshot();
  const history = await api('pos/history', { ref: ticket.ref });
  assert.equal(receipt(history, branch.name).points, 10);
  assert.equal(receipt(branch.sales[0], branch.name).points, 10);
  const { token } = await resolve();
  const balance = async () => (await api('pos/balance', { token })).points;
  assert.equal(await balance(), 10);
  const firstAttempt = installationId();
  prepareGift(branch, firstAttempt, token, 10);
  const stale = giftRequest(branch.pendingGift!);
  await write('reward-rule', { ...rule, threshold: 4, gift: b.products[2].id });
  await write('gifts', stale, 409);
  finishGift(branch, firstAttempt, false);
  assert.equal(await balance(), 10);
  const updated = await snapshot();
  const secondAttempt = installationId();
  prepareGift(updated, secondAttempt, token, 10);
  const operation = giftRequest(updated.pendingGift!);
  const reply = await write('gifts', operation);
  const confirmed = giftReceipt(updated.pendingGift!, reply);
  assert.equal((await write('gifts', operation)).redemption, reply.redemption);
  finishGift(updated, secondAttempt, true, confirmed.confirmed);
  assert.equal(await balance(), 6);
  assert.equal((await snapshot()).gifts?.length, 1);
  const unlinked = project(updated, () => refund(updated, updated.sales[0], updated.boxes[0]));
  await write('refunds', unlinked);
  assert.equal(receipt((await snapshot()).sales[0], branch.name).points, undefined);
  console.log(
    'OK · 500/501 líneas, turnos, reenvío, Wallet, canje desactualizado, canje único y devolución.',
  );
} finally {
  if (backend) {
    backend.api.kill();
    await backend.api.exited;
  }
  rmSync(dir, { recursive: true, force: true });
}
