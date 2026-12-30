import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brevoConfig, fallbackConfig, twilioConfig, verification } from '../scripts/identity-codes';
import { appleSigningKey, providerClaim } from '../scripts/identity-social';
import { rustBridge } from '../scripts/rust-bridge';
import { pointOrigin, walletOrigin } from '../src/wallet-origins';

test('Twilio no recurre al token de la cuenta si la clave de API está incompleta', () => {
  const base = {
    POINT_TWILIO_SID: 'AC' + 'a'.repeat(32),
    POINT_TWILIO_TOKEN: 'legacy',
    POINT_TWILIO_FROM: '+12025550123',
  };
  expect(twilioConfig(base)?.user).toBe(base.POINT_TWILIO_SID);
  const key = { ...base, POINT_TWILIO_KEY_SID: 'SK' + 'a'.repeat(32) };
  expect(twilioConfig(key)).toBeUndefined();
  expect(twilioConfig({ ...base, POINT_TWILIO_KEY_SECRET: 'fake' })).toBeUndefined();
  expect(twilioConfig({ ...key, POINT_TWILIO_KEY_SECRET: 'fake' })?.user).toBe(key.POINT_TWILIO_KEY_SID);
  expect(twilioConfig({ ...base, POINT_TWILIO_FROM: 'local' })).toBeUndefined();
});

test('Brevo requiere una clave y un único remitente de correo válido', () => {
  const env = {
    POINT_BREVO_USER: 'test@smtp-brevo.com',
    POINT_BREVO_PASSWORD: 'x'.repeat(32),
    POINT_MAIL_FROM: 'seguridad@avisos.cobrario.com',
  };
  expect(brevoConfig(env)?.sender).toBe(env.POINT_MAIL_FROM);
  expect(brevoConfig({ ...env, POINT_BREVO_PASSWORD: '' })).toBeUndefined();
  for (const sender of ['a@b', 'x@x.org, y@y.org', 'A\n<y@y.org>', 'Nombre <a@b>'])
    expect(brevoConfig({ ...env, POINT_MAIL_FROM: sender })).toBeUndefined();
});

test('Resend solo se habilita con proveedor explícito y clave válida', () => {
  const env = { POINT_MAIL_FALLBACK: 'resend', POINT_RESEND_KEY: 're_' + 'a'.repeat(32) };
  expect(fallbackConfig(env)?.host).toBe('smtp.resend.com');
  const { POINT_RESEND_KEY } = env;
  expect(fallbackConfig({ POINT_RESEND_KEY })).toBeUndefined();
  expect(fallbackConfig({ ...env, POINT_MAIL_FALLBACK: 'smtp.example.test' })).toBeUndefined();
  for (const key of ['', 're_small', 're_ ' + 'a'.repeat(32), 'a'.repeat(32)])
    expect(fallbackConfig({ ...env, POINT_RESEND_KEY: key })).toBeUndefined();
});

test('Apple solo acepta una clave P-256 válida y exige un archivo privado si se monta por ruta', () => {
  const dir = mkdtempSync(join(tmpdir(), 'point-key-'));
  const file = join(dir, 'apple.p8');
  const pem = (namedCurve: string) =>
    generateKeyPairSync('ec', { namedCurve })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
  try {
    const key = pem('prime256v1');
    const config = { POINT_APPLE_PRIVATE_KEY_FILE: file };
    expect(appleSigningKey(config)).toBeUndefined();
    expect(appleSigningKey({ POINT_APPLE_PRIVATE_KEY: pem('secp384r1') })).toBeUndefined();
    expect(appleSigningKey({ POINT_APPLE_PRIVATE_KEY: key.replaceAll('\n', '\\n') })).toBeDefined();
    writeFileSync(file, key, { mode: 0o600 });
    expect(appleSigningKey(config)).toBeDefined();
    expect(appleSigningKey({ ...config, POINT_APPLE_PRIVATE_KEY: key })).toBeUndefined();
    symlinkSync(file, file + '.link');
    expect(appleSigningKey({ POINT_APPLE_PRIVATE_KEY_FILE: file + '.link' })).toBeUndefined();
    chmodSync(file, 0o640);
    expect(appleSigningKey(config)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const person = {
  tenant: 'centro',
  login: 'ana',
  phone: '55 3456 7890',
  email: 'Ana@Example.invalid',
  purpose: 'signup',
};
function fixture() {
  let time = 1;
  const messages: Record<string, string>[] = [];
  const codes = verification(
    true,
    async (message) => {
      messages.push(message);
    },
    () => time,
  );
  return {
    codes,
    messages,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
test('Los códigos requieren el mismo negocio, correo, teléfono, finalidad y usuario, y se consumen juntos', async () => {
  const { codes, messages } = fixture();
  const sent = await codes.send('pos', person);
  expect(Object.keys(sent).sort()).toEqual(['challenge', 'local']);
  const proof = { ...person, ...messages[0] };
  expect(proof.emailCode).not.toEqual(proof.smsCode);
  for (const patch of [
    { tenant: 'otra' },
    { phone: '5512340001' },
    { email: 'otra@example.test' },
    { login: 'otra' },
  ]) {
    expect(() => codes.verify('pos', { ...proof, ...patch }, 'signup')).toThrow();
  }
  expect(() => codes.verify('wallet', proof, 'signup')).toThrow();
  expect(() => codes.verify('pos', proof, 'reset')).toThrow();
  expect(() => codes.verify('pos', { ...proof, smsCode: proof.emailCode }, 'signup')).toThrow();
  const result = codes.verify('pos', proof, 'signup');
  expect(result.contact).toEqual({ email: 'ana@example.invalid', phone: '525534567890' });
  expect(() => codes.verify('pos', proof, 'signup')).toThrow();
});
test('El reenvío sustituye el desafío anterior y la verificación caduca en diez minutos', async () => {
  const { codes, messages, advance } = fixture();
  await codes.send('wallet', person);
  await expect(codes.send('wallet', person)).rejects.toMatchObject({ status: 429 });
  advance(60000);
  await codes.send('wallet', person);
  expect(() => codes.verify('wallet', messages[0], 'signup')).toThrow();
  advance(600000);
  expect(() => codes.verify('wallet', messages[1], 'signup')).toThrow();
});
test('Un reenvío fallido conserva el código anterior hasta que venza', async () => {
  let now = 1;
  const messages: Record<string, string>[] = [];
  const codes = verification(
    true,
    async (message) => {
      messages.push(message);
      if (messages.length === 2) throw Error('SMTP');
    },
    () => now,
    true,
  );
  const data = { ...person, purpose: 'reset' };
  await codes.send('pos', data);
  now += 60000;
  await expect(codes.send('pos', data)).rejects.toThrow('SMTP');
  expect(() => codes.verify('pos', { ...data, ...messages[1] }, 'reset')).toThrow();
  expect(codes.verify('pos', { ...data, ...messages[0] }, 'reset').target.app).toBe('pos');
});

test('El cambio de contraseña cancela también un correo en tránsito', async () => {
  const messages: Record<string, string>[] = [];
  let resume!: () => void;
  const codes = verification(
    true,
    async (message) => {
      messages.push(message);
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
    },
    Date.now,
    true,
  );
  const sending = codes.send('pos', { ...person, purpose: 'reset' });
  const proof = { ...person, ...messages[0] };
  expect(() => codes.verify('pos', proof, 'reset')).toThrow();
  codes.invalidateResets({ app: 'pos', tenant: person.tenant, login: person.login });
  resume();
  await expect(sending).rejects.toMatchObject({ status: 401 });
  expect(() => codes.verify('pos', proof, 'reset')).toThrow();
});

test('Cinco intentos fallidos invalidan los dos códigos y se rechazan destinos fuera de México', async () => {
  const { codes, messages } = fixture();
  await codes.send('wallet', person);
  const proof = messages[0];
  for (let i = 0; i < 5; i++)
    expect(() => codes.verify('wallet', { ...proof, emailCode: proof.smsCode }, 'signup')).toThrow();
  expect(() => codes.verify('wallet', proof, 'signup')).toThrow();
  await expect(codes.send('wallet', { ...person, phone: '+12025550124' })).rejects.toMatchObject({
    status: 400,
  });
});
test('OIDC exige un correo acreditado, proveedor autorizado, nonce y audiencia correctos', () => {
  const claim = { email: 'usuario@gmail.com', email_verified: true, sub: 'id', nonce: 'nonce' };
  expect(providerClaim('google', claim, 'nonce', 'client').subject).toEqual('id');
  expect(
    providerClaim('apple', { ...claim, email_verified: 'true' }, 'nonce', 'client').subject,
  ).toEqual('id');
  for (const patch of [
    { email_verified: false },
    { email: 'a@example.invalid' },
    { sub: '' },
    { nonce: 'old' },
    { azp: 'foreign' },
  ]) {
    expect(() => providerClaim('google', { ...claim, ...patch }, 'nonce', 'client')).toThrow();
  }
});
test('Los clientes de caja y Wallet no pueden cruzar orígenes de identidad ni pedir claves privadas', async () => {
  const bridge = rustBridge(1, '1'.repeat(64), true);
  const request = (path: string, origin: string, action: string) =>
    bridge(
      new Request(walletOrigin + path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      }),
    );
  expect((await request('/mock/identity', pointOrigin, 'config')).status).toBe(403);
  expect((await request('/api/pos/identity', walletOrigin, 'config')).status).toBe(403);
  expect((await request('/mock/identity', walletOrigin, 'get')).status).toBe(400);
  expect((await request('/mock/identity', walletOrigin, 'enroll-options')).status).toBe(401);
  const result = await request('/api/pos/identity', pointOrigin, 'config');
  expect(Object.keys(await result.json()).sort()).toEqual([
    'apple',
    'emailOnly',
    'google',
    'legacy',
    'recoveryKey',
    'verification',
  ]);
});

test('El canje biométrico queda fuera de la web, la caja de escritorio y las rutas GET', async () => {
  const bridge = rustBridge(1, '1'.repeat(64), true);
  const url = 'http://localhost/api/pos/device-session';
  const mobile = { 'X-Point-Client': 'flutter' };
  for (const Origin of [pointOrigin, walletOrigin, 'tauri://localhost', 'null']) {
    const headers = { ...mobile, Origin, 'X-Point-Remember': '1' };
    expect((await bridge(new Request(url, { method: 'POST', headers }))).status).toBe(403);
  }
  expect((await bridge(new Request(url, { headers: mobile }))).status).toBe(405);
});

test('Producción detiene Caja de piloto antes de enviar credenciales o ventas al backend', async () => {
  const bridge = rustBridge(1, '1'.repeat(64), true, undefined, undefined, true);
  for (const client of [
    { Origin: pointOrigin },
    { Origin: 'tauri://localhost' },
    { 'X-Point-Client': 'flutter' },
  ] as Record<string, string>[]) {
    const send = (path: string, channel?: string) => bridge(new Request('https://localhost/api/pos/' + path, {
      method: 'POST',
      headers: {
        ...client, 'Content-Type': 'application/json',
        ...(channel ? { 'X-Point-Environment': channel } : {}),
      },
      body: JSON.stringify({ action: 'config' }),
    }));
    expect((await send('login')).status).toBe(412);
    expect((await send('sales', 'staging')).status).toBe(412);
    expect((await send('identity', 'production')).status).toBe(200);
  }
});
