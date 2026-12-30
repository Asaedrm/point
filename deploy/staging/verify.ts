import assert from 'node:assert/strict';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  adminOrigin,
  pointOrigin,
  releaseAdminOrigins,
  releasePointOrigins,
  walletOrigin,
} from './origins';

// Opens and revokes sessions on the staging host only. No sales, stock or order changes.
const base = 'https://api.cobrario.com';
const pilot = process.argv.includes('--pilot');
assert.ok(
  process.argv.slice(2).every((arg) => arg === '--pilot'),
  'Solo se admite --pilot.',
);
assert.ok(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Se requiere validación TLS.');
const root = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../.tools/point-staging',
  pilot ? 'hosted' : '.',
);
function privateFile(name: string) {
  const path = resolve(root, name + '.json');
  try {
    if (realpathSync(path) !== path) throw Error();
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 4096) throw Error();
      return JSON.parse(readFileSync(fd, 'utf8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    throw Error('Revisa el archivo privado de ' + name + ' y sus permisos.');
  }
}
assert.equal(pointOrigin, 'https://app.cobrario.com');
assert.deepEqual(releasePointOrigins, [
  pointOrigin,
  'https://caja.cobrario.com',
  'https://point.asaedrm.com',
  'https://point-staging.asaedrm.com',
]);
assert.equal(adminOrigin, 'https://admin.cobrario.com');
assert.deepEqual(releaseAdminOrigins, [adminOrigin]);
assert.equal(walletOrigin, 'https://wallet.cobrario.com');
type HeadersMap = Record<string, string>;
const newBinding = () => crypto.randomUUID().replaceAll('-', '');

async function check(path: string, status: number, headers: HeadersMap = {}, body?: object) {
  const preflight = !!headers['Access-Control-Request-Method'];
  const res = await fetch(base + path, {
    method: preflight ? 'OPTIONS' : body ? 'POST' : 'GET',
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(res.status, status, path + ' devolvió ' + res.status);
  if (headers.Origin && res.ok) {
    assert.equal(res.headers.get('access-control-allow-origin'), headers.Origin);
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    assert.match(res.headers.get('vary') ?? '', /\borigin\b/i);
    assert.match(res.headers.get('cache-control') ?? '', /no-store/i);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
  return res;
}

async function preflight(Origin: string, path: string, method: string, binding: boolean) {
  const requested = binding ? ['content-type', 'x-point-binding'] : ['content-type'];
  const res = await check(path, 204, {
    Origin,
    'Access-Control-Request-Method': method,
    'Access-Control-Request-Headers': requested.join(', '),
  });
  const values = (name: string) =>
    (res.headers.get('access-control-allow-' + name) ?? '').toLowerCase().split(/,\s*/);
  assert.ok(values('methods').includes(method.toLowerCase()));
  assert.ok(requested.every((h) => values('headers').includes(h)));
}

function checkCookie(res: Response, name: string, path: string, clear = false) {
  const parts = (res.headers.get('set-cookie') ?? '').split(/;\s*/);
  const [key, value] = parts[0].split('=');
  assert.ok(key === name && (clear ? value === '' : /^[a-f0-9]{64}$/.test(value)), 'Cookie inesperada');
  for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=' + path])
    assert.ok(parts.includes(attr), 'Falta el atributo ' + attr);
  assert.ok(!parts.some((p) => /^domain=/i.test(p)));
  if (clear) assert.ok(parts.includes('Max-Age=0'));
}

async function live({ Origin, Cookie }: HeadersMap, subscription: object) {
  const Socket = WebSocket as unknown as new (
    url: string,
    options: { headers: HeadersMap },
  ) => WebSocket;
  const socket = new Socket(base.replace('https:', 'wss:') + '/api/pos/live', {
    headers: { Origin, Cookie },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('WebSocket sin respuesta en ' + Origin)), 8000);
      socket.onopen = () => socket.send(JSON.stringify(subscription));
      socket.onmessage = ({ data }) => {
        if (data === 'ready') {
          clearTimeout(timer);
          resolve();
        }
      };
      socket.onclose = () => {
        clearTimeout(timer);
        reject(Error('WebSocket cerrado en ' + Origin));
      };
    });
  } finally {
    socket.close();
  }
}

async function wallet(pos: HeadersMap) {
  if (!existsSync(resolve(root, 'wallet.json'))) {
    console.log('OMITIDO · Sesión de comprador y saldo por falta de wallet.json');
    return;
  }
  const { phone, pin } = privateFile('wallet');
  assert.ok(
    typeof phone === 'string' && typeof pin === 'string' && /^\d{6}$/.test(pin),
    'Revisa wallet.json.',
  );
  const Origin = walletOrigin;
  const res = await check('/mock/login', 200, { Origin }, { phone, pin });
  const { session, profile } = await res.json();
  assert.ok(/^[a-f0-9]{64}$/.test(session), 'No se pudo iniciar sesión en Wallet');
  const name = '__Host-point_wallet_' + session;
  const auth = { Origin, Cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
  try {
    checkCookie(res, name, '/');
    assert.ok(!auth.Cookie.endsWith('=' + session), 'La referencia debe diferir de la sesión privada');
    await check('/mock/read', 401, { Origin }, { session });
    const state = await (await check('/mock/read', 200, auth, { session })).json();
    assert.ok(state.session === session && profile.code && state.profile.code === profile.code);
    await check('/mock/support/cases', 401, { Origin }, { session, countOnly: true });
    const waiting = await (
      await check('/mock/support/cases', 200, auth, { session, countOnly: true })
    ).json();
    assert.ok(Number.isInteger(waiting.unread) && waiting.unread >= 0 && !waiting.session);
    await live(auth, { kind: 'wallet', session });

    if (!pilot) {
      // The original shared staging test creates a link and audit record.
      const link = await (await check('/api/pos/resolve', 200, pos, { value: profile.code })).json();
      assert.ok(link?.token, 'Caja no pudo vincular la cuenta de Wallet');
      const balance = await (await check('/api/pos/balance', 200, pos, { token: link.token })).json();
      assert.ok(Number.isSafeInteger(balance.points));
    }
  } finally {
    checkCookie(await check('/mock/logout', 200, auth, { session }), name, '/', true);
  }
  await check('/mock/read', 401, auth, { session });
  console.log(
    'OK · Wallet, lectura, cookie, WSS y revocación' + (pilot ? '' : ' · vinculación y saldo'),
  );
}

assert.deepEqual(await (await check('/readyz', 200)).json(), {
  service: 'point-api',
  environment: 'staging',
  ready: true,
});
const mobile = { 'X-Point-Client': 'flutter' };
for (const path of ['/health', '/metrics', '/v1/pos/me', '/data/point.sqlite']) await check(path, 404);
await check('/api/pos/me', 401, mobile);
// No address, proof, session or payment draft. Neither probe can send a code
// or reach the payment provider.
await check('/api/pos/register', pilot ? 400 : 404, mobile, {});
await check('/api/pos/terminal', pilot ? 401 : 404, mobile, {});
for (const Origin of [
  'https://cobrario.com',
  'http://caja.cobrario.com',
  'https://admin.asaedrm.com',
  'https://admin-point-staging.asaedrm.com',
  walletOrigin,
])
  await check('/api/pos/login', 403, { Origin }, {});
for (const Origin of ['https://wallet.asaedrm.com', ...releasePointOrigins, adminOrigin])
  await check('/mock/login', 403, { Origin }, {});
for (const Origin of [...releasePointOrigins, ...releaseAdminOrigins]) {
  await preflight(Origin, '/api/pos/login', 'POST', true);
  await preflight(Origin, '/api/pos/me', 'GET', true);
  await check('/api/pos/me', 403, { Origin });
}
await preflight(walletOrigin, '/mock/login', 'POST', false);
await preflight(pointOrigin, '/mock/info', 'POST', false);
const info = await (await check('/mock/info', 200, { Origin: pointOrigin }, {})).json();
assert.ok(info.url === walletOrigin + '/', 'Destino de Wallet inesperado');
const config = await (
  await check('/mock/identity', 200, { Origin: walletOrigin }, { action: 'config' })
).json();
assert.ok(config.verification === false && config.legacy === false);
if (pilot) {
  const identity = await (
    await check('/api/pos/identity', 200, { Origin: pointOrigin }, { action: 'config' })
  ).json();
  assert.ok(
    identity.verification === true && identity.emailOnly === true && identity.legacy === false,
    'Falta la verificación por correo del piloto.',
  );
  await check('/api/pos/register', 403, { Origin: adminOrigin }, {});
  await check('/api/pos/terminal', 403, { Origin: adminOrigin }, {});
}
console.log(
  'OK · HTTPS, SQLite, CORS, aislamiento y ' +
    (pilot ? 'registro por correo con prueba obligatoria' : 'registro cerrado'),
);

async function verifyOwner(file: string, kind: 'pos' | 'mobile', Origin: string) {
  const { tenant, login, password } = privateFile(file);
  assert.ok(
    tenant === (pilot ? file : 'point-staging') &&
      typeof login === 'string' &&
      login.length &&
      typeof password === 'string' &&
      password.length,
    'Cuenta de prueba inesperada.',
  );
  const creds = { tenant, login, password };
  const browser = kind !== 'mobile';
  const binding = newBinding();
  const web = { Origin, 'X-Point-Binding': binding };
  const res = await check(
    '/api/pos/login',
    200,
    browser ? web : { ...mobile, 'X-Point-Remember': '1' },
    creds,
  );
  const { session, scope, deviceToken, deviceExpires, expires, twoFactorRequired } = await res.json();
  assert.ok(!twoFactorRequired, 'La cuenta requiere verificación interactiva en dos pasos.');
  const cookie = res.headers.get('set-cookie') ?? '';
  const auth: HeadersMap = browser
    ? { ...web, Cookie: cookie.split(';')[0] }
    : { ...mobile, 'X-Point-Session': session };
  const name = 'point_pos_' + binding;
  try {
    if (browser) {
      assert.ok(!session && !deviceToken && !deviceExpires);
      checkCookie(res, name, '/api/pos/');
      await check('/api/pos/me', 401, { ...auth, 'X-Point-Binding': newBinding() });
      await live(auth, { kind, binding });
    } else assert.ok(!cookie && /^[a-f0-9]{64}$/.test(session));
    assert.ok(scope?.tenant === tenant && scope.role === 'owner', 'Sesión de propietario inesperada.');
    const me = await (await check('/api/pos/me', 200, auth)).json();
    assert.equal(me.card, pilot && tenant === 'la-veracruzana' ? 'sandbox' : 'disabled');
    if (pilot) {
      assert.ok(me.verified && me.twoFactorAvailable && !me.twoFactor);
      if (kind === 'pos' && tenant !== 'la-veracruzana') await check('/api/pos/terminal', 403, auth, {});
    }
    const membership = await (await check('/api/pos/subscription', 200, auth)).json();
    assert.ok(membership.sandbox && !membership.superAdmin);
    assert.equal(membership.couponAdmin, false);
    assert.deepEqual(
      membership.plans.map((p: { price: number }) => p.price),
      [0, 7900, 14900],
    );
    {
      await check('/api/pos/platform/summary', 403, auth);
      await check('/api/pos/support/businesses', 403, auth, {});
      await check('/api/pos/support/inspect', 403, auth, { tenant, reason: 'review' });
      const overview = await (await check('/api/pos/overview', 200, auth)).json();
      assert.ok(overview.branches.some((branch: { id: string }) => branch.id === scope.branch));
      await check('/api/pos/support/cases', 200, auth, { countOnly: true });
      await check('/api/pos/coupons', 403, auth);
      const report = await (
        await check('/api/pos/inventory-insights?days=30&offsetMinutes=-360', 200, auth)
      ).json();
      assert.equal(report.plan, membership.plan);
      assert.ok(Array.isArray(report.rows));
      const quote = await (
        await check('/api/pos/subscription/quote', 200, auth, { plan: 'Pro', code: '' })
      ).json();
      assert.equal(quote.due, 7900);
      const snapshot = await (await check('/api/pos/snapshot', 200, auth)).json();
      assert.ok(snapshot.branch.remoteId === scope.branch);
      // No valid till can have this randomly generated name in the snapshot.
      // Check the membership gate without opening a shift in the shared shop.
      if (!pilot && kind === 'mobile' && !snapshot.branch.lanActive && membership.plan !== 'Plus') {
        const box = 'check-' + newBinding();
        assert.ok(!snapshot.branch.boxes.some((b: { name: string }) => b.name === box));
        await check('/api/pos/lan/open', 403, auth, {
          box,
          session: newBinding(),
          secret: newBinding(),
        });
        console.log('OK · Caja local restringida a Plus');
      }
      if (kind === 'pos' && Origin === pointOrigin && (!pilot || file === 'la-veracruzana'))
        await wallet(auth);
      if (kind === 'mobile') {
        assert.ok(/^[a-f0-9]{64}$/.test(deviceToken) && deviceToken !== session);
        // Enrollment and session creation each read the server clock.
        assert.ok(Math.abs(deviceExpires - expires - (30 * 24 - 12) * 3600000) < 5000);
        const renewed = await (
          await check('/api/pos/device-session', 200, mobile, { deviceToken })
        ).json();
        assert.ok(/^[a-f0-9]{64}$/.test(renewed.session) && renewed.session !== session);
        auth['X-Point-Session'] = renewed.session;
        await check('/api/pos/me', 401, { ...mobile, 'X-Point-Session': session });
        const profile = await (await check('/api/pos/me', 200, auth)).json();
        assert.ok(profile.scope.tenant === tenant && profile.scope.user === scope.user);
      }
    }
  } finally {
    const out = await check('/api/pos/logout', 200, auth, {});
    if (browser) checkCookie(out, name, '/api/pos/', true);
  }
  await check('/api/pos/me', 401, auth);
  if (kind === 'mobile') {
    await check('/api/pos/device-session', 401, mobile, { deviceToken });
    console.log('OK · Acceso de 30 días, renovación de sesión y revocación del dispositivo');
  }
  const label = browser ? 'Caja ' + Origin : 'API móvil';
  console.log(
    'OK · ' +
      file +
      ' · ' +
      label +
      (browser ? ', cookie y WSS' : '') +
      ' · acceso, sucursal y revocación',
  );
}

const account = pilot ? 'la-veracruzana' : 'owner';
const { tenant, login, password } = privateFile(account);
await check(
  '/api/pos/login',
  403,
  { Origin: adminOrigin, 'X-Point-Binding': newBinding() },
  { tenant, login, password },
);
console.log('OK · Un propietario de comercio no puede iniciar sesión en Admin.');
for (const origin of releasePointOrigins) await verifyOwner(account, 'pos', origin);
await verifyOwner(account, 'mobile', '');
if (pilot) await verifyOwner('papel-y-tinta', 'pos', pointOrigin);
