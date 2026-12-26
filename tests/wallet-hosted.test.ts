import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pointOrigin, walletOrigin, walletApi } from '../src/wallet-origins';

test('La caja web entrega el ticket sin acceso a la sesión de Wallet', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'point-wallet-'));
  const env = { ...process.env };
  try {
    process.env.POINT_WALLET_HOSTED = '1';
    process.env.POINT_WALLET_FILE = join(dir, 'wallet.json');
    const { respond } = await import('../scripts/wallet-demo');
    const post = (origin: string, action: string, body = {}) =>
      respond(
        new Request(walletOrigin + '/mock/' + action, {
          method: 'POST',
          headers: { origin },
          body: JSON.stringify(body),
        }),
      );
    expect(walletApi(pointOrigin)).toBe(walletOrigin + '/mock/');
    expect(walletApi('http://localhost:4200')).toBe('http://127.0.0.1:4203/mock/');
    expect((await post(pointOrigin, 'demo')).status).toBe(403);
    expect((await post('http://localhost:4200', 'info')).status).toBe(403);
    const info = await post(pointOrigin, 'info');
    expect(info.headers.get('Access-Control-Allow-Origin')).toBe(pointOrigin);
    expect(await info.json()).toEqual({ url: walletOrigin + '/' });
    const { profile, session } = await (await post(walletOrigin, 'demo')).json();
    const link = await (
      await post(pointOrigin, 'resolve', {
        merchant: 'a'.repeat(32) + '-1',
        value: profile.code,
      })
    ).json();
    expect(Object.keys(link)).toEqual(['token']);
    const ticket = {
      ref: 'PT1' + 'A'.repeat(32),
      id: 1,
      at: Date.now(),
      shop: 'Prueba',
      box: 'Caja 01',
      method: 'Efectivo',
      credited: 0,
      lines: [{ name: 'Agua', price: 1000, qty: 1 }],
    };
    for (let i = 0; i < 2; i++)
      expect((await post(pointOrigin, 'deliver', { ...link, ticket })).status).toBe(200);
    expect((await post(pointOrigin, 'read', { session })).status).toBe(403);
    const receipt = await (await post(walletOrigin, 'read', { session })).json();
    expect(receipt.tickets).toHaveLength(1);
    expect(receipt.tickets[0].ref).toBe(ticket.ref);
  } finally {
    for (const key of ['POINT_WALLET_HOSTED', 'POINT_WALLET_FILE']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
