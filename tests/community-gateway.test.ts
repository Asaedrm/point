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
