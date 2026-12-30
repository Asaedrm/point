// Exercise the production policy with a disposable DB and real loopback sockets.
import nodemailer from 'nodemailer';
import { SignJWT, generateKeyPair, exportJWK, exportPKCS8 } from 'jose';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { startApi } from './point-api';
import { rustBridge } from './rust-bridge';
import { liveBridge } from './live';
import { gatewayOrigin, adminOrigin, pointOrigin, walletOrigin } from '../src/wallet-origins';

const id = () => crypto.randomUUID().replaceAll('-', '');
process.env.POINT_RELEASE = '1';
delete process.env.POINT_MP_TENANT;
const issuerKeys = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(issuerKeys.publicKey)), kid: 'test-provider', alg: 'RS256' };
const appleKey = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey);
let providerToken = '';
const dir = mkdtempSync(join(tmpdir(), 'point-test-release-'));
const { api, env } = await startApi({ database: join(dir, 'isolated.sqlite') });
const port = Number(env.POINT_API_PORT);
// Never send to a provider, even on a machine with credentials configured.
// Simulate the documented provider responses while exercising real application HTTP.
for (const name of Object.keys(process.env))
  if (/^POINT_(TWILIO|BREVO|RESEND|MAIL|GOOGLE|APPLE)_/.test(name)) delete process.env[name];
let bridge = rustBridge(port, env.POINT_API_TOKEN, true);
const loopback = globalThis.fetch;
let smsCode = '',
  emailCode = '';
globalThis.fetch = Object.assign(async (input: any, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.hostname === '127.0.0.1') return loopback(input, init);
  if (
    ['https://www.googleapis.com/oauth2/v3/certs', 'https://appleid.apple.com/auth/keys'].includes(
      url.href,
    )
  )
    return Response.json({ keys: [jwk] });
  if (
    ['https://oauth2.googleapis.com/token', 'https://appleid.apple.com/auth/token'].includes(url.href)
  ) {
    const body = init?.body as URLSearchParams;
    assert.ok(body.get('client_secret'));
    if (url.hostname === 'oauth2.googleapis.com') assert.ok(body.get('code_verifier'));
    return Response.json({ id_token: providerToken });
  }
  if (url.hostname === 'api.twilio.com') {
    assert.equal(url.pathname, '/2010-04-01/Accounts/AC' + 'a'.repeat(32) + '/Messages.json');
    const auth = new Headers(init!.headers).get('Authorization');
    assert.equal(auth, 'Basic ' + Buffer.from('SK' + 'b'.repeat(32) + ':fake').toString('base64'));
    assert.match((init!.body as URLSearchParams).get('To')!, /^\+52\d{10}$/);
    const text = (init!.body as URLSearchParams).get('Body')!;
    assert.ok(text.length <= 70 && text.includes('No lo compartas.'));
    smsCode = text.match(/\b\d{6}\b/)![0];
  } else throw Error('Conexión externa bloqueada en la prueba.');
  return Response.json({}, { status: 201 });
}, loopback);
let smtpFailure: { code?: string; responseCode?: number } | undefined;
let primaryAttempts = 0;
let alternateDeliveries = 0;
const confirmations: string[] = [];
nodemailer.createTransport = ((options: any) => ({
  async sendMail(data: any) {
    assert.equal(options.requireTLS, true);
    assert.equal(options.tls.rejectUnauthorized, true);
    assert.equal(data.from.address, 'point@example.test');
    assert.ok(data.html.includes('Cobrario') && data.attachments[0].cid);
    const code = data.text.match(/^\d{6}$/m)?.[0];
    if (options.host === 'smtp.resend.com') {
      assert.ok(smtpFailure && options.auth.user === 'resend');
      assert.equal(options.auth.pass, process.env.POINT_RESEND_KEY);
      if (code) assert.equal(code, emailCode);
      alternateDeliveries++;
    } else {
      assert.equal(options.host, 'smtp-relay.brevo.com');
      primaryAttempts++;
      if (code) emailCode = code;
      if (smtpFailure) throw Object.assign(Error('Simulación de caída SMTP'), smtpFailure);
    }
    if (code) assert.ok(data.html.includes(code) && !data.subject.includes(code));
    else {
      assert.ok(data.text.includes('Cerramos todas tus sesiones'));
      confirmations.push(data.to);
    }
  },
})) as any;
const live = liveBridge(port, env.POINT_API_TOKEN, true);
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  websocket: live.websocket,
  fetch(req, s) {
    return new URL(req.url).pathname === '/api/pos/live' ? live.upgrade(req, s) : bridge(req);
  },
});
try {
  const creds = { tenant: 'smoke-' + id(), login: 'owner', password: id() };
  const created = await fetch('http://127.0.0.1:' + port + '/v1/pos/register', {
    method: 'POST',
    body: JSON.stringify({ ...creds, name: 'Owner', branchName: 'Local' }),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.POINT_API_TOKEN },
  });
  assert.equal(created.status, 200);
  await created.body?.cancel();
  async function send(
    path: string,
    origin: string,
    body?: object,
    headers: Record<string, string> = {},
    status = 200,
  ) {
    const r = await fetch(new URL(path, server.url), {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(r.status, status, path + ' devolvió ' + r.status);
    const cookie = r.headers.get('set-cookie');
    if (cookie)
      for (const attr of ['Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(cookie.includes(attr));
    return { data: r.ok ? await r.json() : null, cookie: cookie?.split(';')[0] ?? '' };
  }
  const pos = (p: string) => '/api/pos/' + p;
  const binding = { 'X-Point-Binding': id() };
  await send(pos('register'), pointOrigin, creds, binding, 404);
  await send(pos('login'), pointOrigin, creds, {}, 403);
  const staff = await send(pos('login'), pointOrigin, creds, binding);
  assert.ok(!staff.data.session && staff.cookie);
  const headers = { ...binding, Cookie: staff.cookie };
  assert.equal((await send(pos('me'), pointOrigin, undefined, headers)).data.card, 'disabled');
  await send(pos('overview'), pointOrigin, undefined, headers);
  await send(pos('overview'), adminOrigin, undefined, headers, 403);
  await send(pos('login'), adminOrigin, creds, binding, 403);
  await send(pos('me'), adminOrigin, undefined, headers, 401);
  await send(pos('platform/summary'), pointOrigin, undefined, headers, 403);
  await send(pos('support/businesses'), pointOrigin, {}, headers, 403);
  await send(pos('support/cases'), pointOrigin, { countOnly: true }, headers);
  await send('/mock/support/cases', walletOrigin, {}, {}, 401);
  await send('/mock/support/cases', pointOrigin, {}, {}, 403);
  await send('/mock/support/cases', 'https://tienda.cobrario.com', {}, {}, 403);
  const plan = (await send(pos('subscription'), pointOrigin, undefined, headers)).data;
  assert.equal(plan.sandbox, false);
  assert.equal(plan.couponAdmin, false);
  assert.equal(plan.plan, 'Esencial');
  await send(pos('coupons'), adminOrigin, undefined, headers, 401);
  await send(pos('subscription/quote'), pointOrigin, { plan: 'Plus', code: '' }, headers, 403);
  await send(
    pos('subscription/activate'),
    pointOrigin,
    { plan: 'Plus', code: '', requestId: id(), months: 1, due: 14900 },
    headers,
    403,
  );
  await send(pos('subscription/cancel'), pointOrigin, {}, headers, 403);
  await send(pos('inventory-insights?days=90&offsetMinutes=-360'), pointOrigin, undefined, headers, 403);
  await send(pos('branch-comparison?days=30&offsetMinutes=0'), adminOrigin, undefined, headers, 403);
  console.log('OK · Distribución sin canje, activación simulada ni acceso a métricas de pago');
  await send(pos('products'), adminOrigin, {}, headers, 403);
  const product = (
    await send(
      pos('products'),
      pointOrigin,
      { requestId: id(), name: 'Pan', category: 'Pan', price: 2400, cost: 500, stock: 2, code: '10000' },
      headers,
    )
  ).data;
  const shiftId = id();
  await send(
    pos('tills'),
    pointOrigin,
    { requestId: shiftId, action: 'open', amount: 0, box: 'Caja 01' },
    headers,
  );
  const sale = {
    box: 'Caja 01',
    shiftId,
    lines: [{ id: product.id, qty: 1, price: 2400 }],
    received: 2400,
  };
  await send(
    pos('sales'),
    pointOrigin,
    { ...sale, requestId: id(), payments: { Tarjeta: 2400 } },
    headers,
    403,
  );
  await send(
    pos('sales'),
    pointOrigin,
    { ...sale, requestId: id(), payments: { Efectivo: 2400 } },
    headers,
  );
  const reference = 'TEST-' + id();
  const external = {
    ...sale,
    requestId: id(),
    payments: { Tarjeta: 2400 },
    external: { reference, verified: true },
  };
  const receipt = (await send(pos('sales'), pointOrigin, external, headers)).data;
  assert.equal(receipt.external.reference, reference);
  const attempt = { attempt: external.requestId };
  await send(pos('continuity-list'), adminOrigin, attempt, headers, 403);
  const replay = (await send(pos('continuity-list'), pointOrigin, attempt, headers)).data;
  assert.deepEqual(replay.result, receipt);
  const rows = [{ method: 'Tarjeta', reference, amount: 2400 }];
  const match = { action: 'match', rows, requestId: id() };
  await send(pos('continuity'), adminOrigin, match, headers, 403);
  await send(pos('continuity'), pointOrigin, match, headers);
  await send(pos('continuity'), pointOrigin, { ...match, requestId: id() }, headers, 409);
  console.log('OK · Cobro externo en Caja, recuperación y cotejo único en el portal autorizado');
  const account = { phone: '5545678912', pin: '516284', name: 'Prueba', email: 'persona@example.test' };
  const closed = await send('/mock/login', walletOrigin, account);
  assert.ok(!closed.data.session && !closed.cookie);
  assert.equal(
    (await send('/mock/identity', walletOrigin, { action: 'config' })).data.verification,
    false,
  );
  const access = (await send(pos('identity'), pointOrigin, { action: 'config' })).data;
  assert.equal(access.verification, false);
  assert.equal(access.recoveryKey, true);
  const generate = { action: 'generate', password: creds.password };
  await send(pos('recovery-key'), adminOrigin, generate, headers, 403);
  const generated = await send(pos('recovery-key'), pointOrigin, generate, headers);
  assert.ok(generated.data.recoveryKey && !generated.cookie);
  const recover = {
    ...creds,
    action: 'reset-key',
    recoveryKey: generated.data.recoveryKey,
    password: id(),
  };
  await send('/mock/identity', walletOrigin, recover, {}, 400);
  const concurrent = await Promise.all(
    [1, 2].map(() =>
      fetch(new URL(pos('identity'), server.url), {
        method: 'POST',
        headers: { Origin: pointOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify(recover),
      }),
    ),
  );
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 401]);
  for (const response of concurrent) {
    assert.equal(response.headers.get('set-cookie'), null);
    if (response.ok) assert.deepEqual(await response.json(), { ok: true });
    else await response.body?.cancel();
  }
  await send(pos('me'), pointOrigin, undefined, headers, 401);
  for (let n = 0; n < 4; n++) await send(pos('identity'), pointOrigin, recover, {}, 401);
  await send(pos('identity'), pointOrigin, { ...recover, login: 'OWNER' }, {}, 429);
  await send(pos('login'), pointOrigin, { ...creds, password: recover.password }, binding);
  console.log('OK · Sin SMTP, la clave admite un solo canje concurrente y conserva el acceso normal');
  Object.assign(process.env, {
    POINT_APPLE_ID: 'org.example.point',
    POINT_APPLE_TEAM: 'sample-team',
    POINT_APPLE_KEY_ID: 'test-app',
    POINT_APPLE_PRIVATE_KEY: appleKey,
    POINT_GOOGLE_ID: 'client-test.apps.googleusercontent.com',
    POINT_GOOGLE_SECRET: 'fake',
    POINT_TWILIO_SID: 'AC' + 'a'.repeat(32),
    POINT_TWILIO_KEY_SID: 'SK' + 'b'.repeat(32),
    POINT_TWILIO_KEY_SECRET: 'fake',
    POINT_TWILIO_FROM: '+12025550123',
    POINT_BREVO_USER: 'test@smtp-brevo.com',
    POINT_BREVO_PASSWORD: 'fake'.repeat(8),
    POINT_MAIL_FROM: 'point@example.test',
  });
  bridge = rustBridge(port, env.POINT_API_TOKEN, true);
  const proof = async (app: 'pos' | 'wallet', data: object, purpose: string) => {
    const target = app === 'pos' ? pos('identity') : '/mock/identity';
    smsCode = emailCode = '';
    const { data: result } = await send(target, app === 'pos' ? pointOrigin : walletOrigin, {
      ...data,
      action: 'send',
      purpose,
    });
    assert.ok(
      result.challenge &&
        (app === 'wallet' ? smsCode : !smsCode) &&
        emailCode &&
        !result.local &&
        !result.smsCode &&
        !result.emailCode,
    );
    return { challenge: result.challenge, smsCode, emailCode };
  };
  const owner = {
    ...creds,
    tenant: 'new-owner',
    branchName: 'Centro',
    name: 'Punto',
    email: 'owner@example.test',
    business: { businessName: 'Abarrotes Aurora', address: 'Avenida Prueba 101, Centro' },
  };
  await send(pos('register'), pointOrigin, owner, binding, 400);
  const ownerProof = await proof('pos', owner, 'signup');
  await send(pos('register'), pointOrigin, { ...owner, ...ownerProof, tenant: 'changed' }, binding, 401);
  const signed = await send(pos('register'), pointOrigin, { ...owner, ...ownerProof }, binding);
  assert.ok(signed.cookie && !signed.data.session && signed.data.scope.tenant === owner.tenant);
  await send(pos('register'), pointOrigin, { ...owner, ...ownerProof }, binding, 401);
  const profileHeaders = { ...binding, Cookie: signed.cookie };
  const profile = await send(pos('business'), pointOrigin, undefined, profileHeaders);
  assert.equal(profile.data.businessName, owner.business.businessName);
  assert.equal(profile.data.latitude, null);
  const location = { ...owner.business, version: 1, latitude: 19.1, longitude: -99.2 };
  await send(pos('business'), pointOrigin, location, profileHeaders, 400);
  await send(pos('business'), pointOrigin, { ...location, consent: true }, profileHeaders);
  await send(pos('business'), pointOrigin, { ...location, consent: true }, profileHeaders, 409);
  await send(pos('business'), pointOrigin, { ...owner.business, version: 2 }, profileHeaders);
  assert.equal(
    (await send(pos('business'), pointOrigin, undefined, profileHeaders)).data.latitude,
    null,
  );
  const codes = await proof('wallet', account, 'signup');
  const buyer = await send('/mock/login', walletOrigin, { ...account, ...codes });
  assert.equal(buyer.data.profile.verified, true);
  await send('/mock/login', walletOrigin, { ...account, ...codes }, {}, 401);
  // Follow both code flows with signed synthetic tokens. No token or temporary
  // confirmation code goes to a provider, the console or the test artifacts.
  for (const [provider, isPos] of [
    ['google', true],
    ['google', false],
    ['apple', true],
    ['apple', false],
  ] as const) {
    const isGoogle = provider === 'google';
    const origin = isPos ? pointOrigin : walletOrigin;
    const user = isPos ? owner : account;
    const endpoint = isPos ? pos('identity') : '/mock/identity';
    const { data: start } = await send(endpoint, origin, { ...user, action: 'social', provider });
    const url = new URL(start.url);
    const redirect = new URL(url.searchParams.get('redirect_uri')!);
    assert.equal(redirect.origin, gatewayOrigin);
    assert.equal(redirect.pathname, '/mock/identity/' + provider);
    providerToken = await new SignJWT({
      nonce: url.searchParams.get('nonce'),
      email: user.email,
      email_verified: isGoogle ? true : 'true',
      ...(isGoogle ? { hd: 'example.test' } : {}),
    })
      .setProtectedHeader({ kid: 'test-provider', alg: 'RS256' })
      .setIssuedAt()
      .setExpirationTime('2m')
      .setIssuer(url.origin)
      .setAudience(url.searchParams.get('client_id')!)
      .setSubject('external-user')
      .sign(issuerKeys.privateKey);
    const params = new URLSearchParams({ code: 'fake-code', state: url.searchParams.get('state')! });
    const callback = () =>
      fetch(
        new URL(redirect.pathname + (isGoogle ? '?' + params : ''), server.url),
        isGoogle ? {} : { method: 'POST', body: params },
      );
    const result = await callback();
    assert.equal(result.status, 200, 'Verificación de ' + provider);
    assert.equal((await callback()).status, 400, 'El estado de autorización es de un solo uso');
    const code = (await result.text()).match(/<strong>(\d{8})<\/strong>/)?.[1];
    assert.ok(code);
    const proof = { request: start.request, code };
    const path = isPos ? pos('login') : '/mock/login';
    const client = isPos ? binding : {};
    await send(
      isPos ? '/mock/login' : pos('login'),
      isPos ? walletOrigin : pointOrigin,
      proof,
      isPos ? {} : binding,
      401,
    );
    const issued = await send(path, origin, proof, client);
    assert.ok(issued.cookie);
    await send(path, origin, proof, client, 401);
  }
  const session = buyer.data.session;
  assert.ok(session && buyer.cookie.startsWith('__Host-point_wallet_' + session + '='));
  assert.notEqual(session, buyer.cookie.split('=')[1]);
  const jar = { Cookie: buyer.cookie };
  await send('/mock/read', walletOrigin, { session }, {}, 401);
  assert.equal((await send('/mock/read', walletOrigin, { session }, jar)).data.session, session);
  const ws = new WebSocket('ws://127.0.0.1:' + server.port + '/api/pos/live', {
    headers: { Origin: walletOrigin, ...jar },
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Sin WebSocket de Wallet')), 4500);
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'wallet', session }));
    ws.onmessage = (event) => {
      if (event.data === 'ready') {
        clearTimeout(timeout);
        resolve();
      }
    };
  });
  const revoked = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('La sesión sigue activa')), 4500);
    ws.onclose = (e) => {
      clearTimeout(timeout);
      if (e.code === 4401) resolve();
      else reject(Error('Cierre inesperado ' + e.code));
    };
  });
  await send('/mock/identity', walletOrigin, { action: 'enroll-options', session }, {}, 401);
  const keyOptions = await send(
    '/mock/identity',
    walletOrigin,
    { action: 'enroll-options', session },
    jar,
  );
  assert.equal(keyOptions.data.options.rp.id, 'wallet.cobrario.com');
  assert.equal(keyOptions.data.options.authenticatorSelection.userVerification, 'required');
  // A fresh gateway has no stale code or resend state, but can still use the same DB.
  bridge = rustBridge(port, env.POINT_API_TOKEN, true);
  const reset = await proof('wallet', account, 'reset');
  await send('/mock/identity', walletOrigin, { ...account, ...reset, action: 'reset', pin: '167829' });
  await revoked;
  // Simulate the temporary loss of the primary provider. The same email
  // challenge should be usable through the explicitly configured backup.
  process.env.POINT_MAIL_FALLBACK = 'resend';
  process.env.POINT_RESEND_KEY = 're_' + id();
  bridge = rustBridge(port, env.POINT_API_TOKEN, true);
  smtpFailure = { code: 'ETIMEDOUT' };
  const resetPos = await proof('pos', owner, 'reset');
  assert.equal(alternateDeliveries, 1);
  smtpFailure = undefined;
  const password = id();
  await send(pos('identity'), pointOrigin, { ...owner, ...resetPos, action: 'reset', password });
  await send(pos('me'), pointOrigin, undefined, { ...binding, Cookie: signed.cookie }, 401);
  const newStaff = await send(
    pos('login'),
    pointOrigin,
    { tenant: owner.tenant, login: owner.login, password },
    binding,
  );
  assert.ok(newStaff.cookie);
  assert.deepEqual(confirmations, [account.email, owner.email]);
  const keyReply = await send(
    pos('recovery-key'),
    pointOrigin,
    { action: 'generate', password },
    { ...binding, Cookie: newStaff.cookie },
  );
  bridge = rustBridge(port, env.POINT_API_TOKEN, true);
  const pending = await proof('pos', owner, 'reset');
  const replaced = await send(pos('identity'), pointOrigin, {
    ...owner,
    action: 'reset-key',
    recoveryKey: keyReply.data.recoveryKey,
    email: 'ignored@example.test',
    password: id(),
  });
  assert.deepEqual(replaced.data, { ok: true });
  await send(pos('identity'), pointOrigin, { ...owner, ...pending, action: 'reset', password }, {}, 401);
  assert.deepEqual(confirmations, [account.email, owner.email, owner.email]);
  process.env.POINT_MAIL_ALLOWLIST = account.email;
  bridge = rustBridge(port, env.POINT_API_TOKEN, true);
  const reads = primaryAttempts;
  smtpFailure = { responseCode: 421 };
  await send(pos('identity'), pointOrigin, { ...owner, action: 'send', purpose: 'reset' }, {}, 403);
  assert.equal(primaryAttempts, reads);
  await proof('wallet', account, 'reset');
  assert.equal(alternateDeliveries, 2);
  smtpFailure = { responseCode: 550 };
  bridge = rustBridge(port, env.POINT_API_TOKEN, true);
  smsCode = '';
  await send('/mock/identity', walletOrigin, { ...account, action: 'send', purpose: 'reset' }, {}, 503);
  assert.equal(alternateDeliveries, 2);
  assert.equal(smsCode, '');
  smtpFailure = undefined;
  console.log('OK · SMTP de respaldo solo ante fallos temporales y para destinatarios autorizados');
  assert.ok((await send('/mock/login', walletOrigin, account)).data.invalidPin);
  const renewed = await send('/mock/login', walletOrigin, { phone: account.phone, pin: '167829' });
  assert.ok(renewed.cookie);
  await send(
    '/mock/logout',
    walletOrigin,
    { session: renewed.data.session },
    { Cookie: renewed.cookie },
  );
  await send('/mock/read', walletOrigin, { session }, jar, 401);
  console.log(
    'OK · Release local · altas verificadas, Google y Apple simulados, recuperación en Cobrario y Wallet, efectivo, cookies y revocación WebSocket',
  );
} finally {
  server.stop(true);
  api.kill();
  await api.exited;
  rmSync(dir, { recursive: true, force: true });
}
