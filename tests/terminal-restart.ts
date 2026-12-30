// bun --no-env-file tests/terminal-restart.ts after building point-api --release.
// Reuse the end-to-end Point flow with a disposable seller and no external I/O.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const cwd = process.cwd();
const root = mkdtempSync(join(tmpdir(), 'point-mocked-'));
const localFetch = globalThis.fetch;
const seller = 'APP_USR-' + 'x'.repeat(32);
const id = 'ORD1234567890ABCDE';
const base = 'https://api.mercadopago.com/v1/orders';
const calls: string[] = [];
let ref = '';
try {
  process.chdir(root);
  mkdirSync('.tools');
  writeFileSync('.tools/mp-seller-token', seller, { mode: 0o600, flag: 'wx' });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (/^http:\/\/127\.0\.0\.1:\d+\/v1\/pos\//.test(url)) {
      const res = await localFetch(url, { ...init, redirect: 'error' });
      if (url.endsWith('/internal-terminal') && JSON.parse(String(init.body)).state === 'pending') {
        assert.deepEqual(await res.clone().json(), { ok: true, first: true });
        calls.push('bound');
      }
      return res;
    }
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + seller);
    if (url === base && init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      ref = body.external_reference;
      assert.equal(new Headers(init.headers).get('X-Idempotency-Key'), ref);
      calls.push('create');
      return Response.json({ id, type: 'point', external_reference: ref, status: 'created' });
    }
    if (url === base + '/' + id + '/events' && init.method === 'POST') {
      calls.push('event');
      // The terminal accepted the transaction but the caller lost the reply.
      throw Error('Conexión interrumpida');
    }
    assert.equal(url, base + '/' + id);
    assert.equal(init.method, 'GET');
    calls.push('read');
    const paid = { status: 'processed', status_detail: 'accredited' };
    return Response.json({
      id,
      type: 'point',
      live_mode: false,
      external_reference: ref,
      ...paid,
      transactions: { payments: [{ ...paid, amount: '24.00' }] },
    });
  }) as typeof fetch;
  await import('../scripts/test-point');
  assert.deepEqual(calls, ['create', 'bound', 'event', 'read']);
  console.log('OK · Se guardó el folio antes de la interrupción y se recuperó sin otro cobro.');
} finally {
  globalThis.fetch = localFetch;
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
}
