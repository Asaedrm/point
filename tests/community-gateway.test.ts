import { test, expect } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { rustBridge } from '../scripts/rust-bridge';

test('El catálogo protege la consulta antes de acceder al servicio privado', async () => {
  const key = () => randomBytes(32).toString('hex');
  const route = rustBridge(1, key());
  const check = async (
    method: string,
    status: number,
    headers: Record<string, string> = {},
    suffix = '',
    body?: string,
  ) => {
    const req = new Request('http://localhost/api/pos/global-catalog' + suffix, {
      method,
      headers: { 'X-Point-Client': 'flutter', ...headers },
      body,
    });
    expect((await route(req, '127.0.0.1')).status).toBe(status);
  };
  const auth = { 'X-Point-Session': key() };
  await check('POST', 401);
  await check('GET', 405, auth);
  await check('POST', 400, auth, '?query=latte');
  await check('POST', 403, { ...auth, Origin: 'http://localhost:4304' });
  await check('POST', 403, { ...auth, Origin: 'https://example.org' });
  await check('POST', 413, { ...auth, 'Content-Length': '1025' });
  await check('POST', 413, auth, '', 'á'.repeat(513));
});

test('La moderación requiere el portal de Superadmin y su sesión vinculada', async () => {
  const route = rustBridge(1, randomBytes(32).toString('hex'));
  const binding = randomBytes(16).toString('hex');
  const cookie = 'point_admin_' + binding + '=' + randomBytes(32).toString('hex');
  for (const action of ['catalog', 'catalog-review', 'catalog-preview']) {
    const check = async (
      expected: number,
      headers: Record<string, string>,
      options: { suffix?: string; body?: string; method?: string } = {},
    ) => {
      const request = new Request(
        'http://localhost/api/pos/platform/' + action + (options.suffix || ''),
        {
          method: options.method || 'POST',
          headers,
          body: options.body,
        },
      );
      expect((await route(request, '127.0.0.1')).status).toBe(expected);
    };
    const admin = {
      Origin: 'http://localhost:4304',
      'X-Point-Binding': binding,
      'Content-Type': 'application/json',
    };
    const bound = { ...admin, Cookie: cookie };
    await check(403, { ...bound, Origin: 'http://localhost:4301' });
    await check(403, { 'X-Point-Client': 'flutter', Cookie: cookie });
    await check(403, { Origin: admin.Origin });
    await check(401, admin);
    await check(401, { ...bound, Cookie: cookie.replace('point_admin_', 'point_pos_') });
    await check(403, { ...bound, 'X-Point-Branch': '1' });
    await check(403, { ...bound, 'X-Point-Session': randomBytes(32).toString('hex') });
    await check(405, bound, { method: 'GET' });
    await check(400, bound, { suffix: '?query=agua' });
    await check(415, { ...bound, 'Content-Type': 'text/plain' });
    await check(413, bound, { body: 'a'.repeat(4097) });
  }
});
