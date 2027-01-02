import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { rustBridge } from '../scripts/rust-bridge';

test('Los avisos exigen la cookie vinculada de Admin incluso desde Flutter', async () => {
  const route = rustBridge(1, randomBytes(32).toString('hex'));
  const binding = randomBytes(16).toString('hex');
  const origin = 'http://localhost:4304';
  const admin = { Origin: origin, 'X-Point-Binding': binding };
  const cookie = 'point_admin_' + binding + '=' + randomBytes(32).toString('hex');
  for (const action of ['alerts', 'alerts-read', 'alerts-device']) {
    const check = async (headers: Record<string, string>) => {
      const request = new Request('http://localhost/api/pos/platform/' + action, { headers });
      return (await route(request, '127.0.0.1')).status;
    };
    expect(await check({ ...admin, Origin: 'http://localhost:4301', Cookie: cookie })).toBe(403);
    expect(await check({ 'X-Point-Client': 'flutter', Cookie: cookie })).toBe(403);
    expect(await check({ Origin: origin })).toBe(403);
    expect(await check(admin)).toBe(401);
    expect(await check({ ...admin, Cookie: cookie.replace('point_admin_', 'point_pos_') })).toBe(401);
    expect(await check({ ...admin, Cookie: cookie, 'X-Point-Branch': 'a' })).toBe(403);
    if (action !== 'alerts') expect(await check({ ...admin, Cookie: cookie })).toBe(405);
  }
});
