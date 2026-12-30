// Only for disposable test accounts served by a local Rust child.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

export function adminOtp(secret: string, offset = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac('sha1', key).update(step).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export async function enrollAdmin(
  port: number,
  token: string,
  account: { tenant: string; login: string; password: string },
): Promise<{ secret: string; recoveryCodes: string[] }> {
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const headers = new Headers({
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
    'X-Point-Portal': 'admin',
  });
  async function post(path: string, body: object) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/pos/' + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
    });
    assert.equal(response.status, 200, 'Enrolamiento de prueba · ' + path);
    return response.json();
  }
  const login = await post('login', account);
  assert(login.enrollmentRequired && login.session);
  headers.set('X-Point-Session', login.session);
  const { password } = account;
  const { secret } = await post('two-factor', { action: 'begin', password });
  // Give the server enough time to accept the preceding window before it
  // rolls out, leaving the current window available for the first UI login.
  const left = 30000 - (Date.now() % 30000);
  if (left < 2000) await Bun.sleep(left + 10);
  const { ok, recoveryCodes } = await post('two-factor', {
    action: 'enable',
    password,
    otp: adminOtp(secret, -1),
  });
  assert(ok && recoveryCodes?.length === 8);
  return { secret, recoveryCodes };
}
