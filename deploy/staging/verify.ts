import assert from 'node:assert/strict';
import { adminOrigin, pointOrigin, releasePointOrigins, walletOrigin } from './origins';

// Opens and revokes sessions on the staging host only. No sales, stock or order changes.
const base = 'https://api.cobrario.com';
assert.equal(pointOrigin, 'https://caja.cobrario.com');
assert.deepEqual(releasePointOrigins, [
  pointOrigin,
  'https://point.asaedrm.com',
  'https://point-staging.asaedrm.com',
]);
assert.equal(adminOrigin, 'https://admin.cobrario.com');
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
  const socket = new WebSocket(base.replace('https:', 'wss:') + '/api/pos/live', {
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
  const buyer = Bun.file('.tools/point-staging/wallet.json');
  if (!(await buyer.exists())) {
    console.log('OMITIDO · Sesión de comprador y saldo por falta de wallet.json');
    return;
  }
  const { phone, pin } = await buyer.json();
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
    await live(auth, { kind: 'wallet', session });

    // Resolution creates a link and audit record. It does not spend points.
    const link = await (await check('/api/pos/resolve', 200, pos, { value: profile.code })).json();
    assert.ok(link?.token, 'Caja no pudo vincular la cuenta de Wallet');
    const balance = await (await check('/api/pos/balance', 200, pos, { token: link.token })).json();
    assert.ok(Number.isSafeInteger(balance.points));
  } finally {
    checkCookie(await check('/mock/logout', 200, auth, { session }), name, '/', true);
  }
  await check('/mock/read', 401, auth, { session });
  console.log('OK · Wallet, lectura, cookie, WSS, vinculación con caja, saldo y revocación');
}

assert.deepEqual(await (await check('/readyz', 200)).json(), {
  service: 'point-api',
  environment: 'staging',
  ready: true,
});
const mobile = { 'X-Point-Client': 'flutter' };
for (const path of ['/health', '/metrics', '/v1/pos/me', '/data/point.sqlite']) await check(path, 404);
await check('/api/pos/me', 401, mobile);
await check('/api/pos/register', 404, mobile, {});
await check('/api/pos/terminal', 404, mobile, {});
for (const Origin of [
  'https://cobrario.com',
  'http://caja.cobrario.com',
  'https://admin.asaedrm.com',
  walletOrigin,
])
  await check('/api/pos/login', 403, { Origin }, {});
for (const Origin of ['https://wallet.asaedrm.com', ...releasePointOrigins, adminOrigin])
  await check('/mock/login', 403, { Origin }, {});
for (const Origin of [...releasePointOrigins, adminOrigin]) {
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
console.log('OK · HTTPS, SQLite, CORS, enlace a Wallet, aislamiento, rutas internas y registro cerrado');

const { tenant, login, password } = await Bun.file('.tools/point-staging/owner.json').json();
assert.equal(tenant, 'point-staging');
const creds = { tenant, login, password };
for (const [kind, Origin] of [
  ['admin', adminOrigin],
  ...releasePointOrigins.map((origin) => ['pos', origin] as const),
  ['mobile', ''],
] as const) {
  const browser = kind !== 'mobile';
  const binding = newBinding();
  const web = { Origin, 'X-Point-Binding': binding };
  const res = await check(
    '/api/pos/login',
    200,
    browser ? web : { ...mobile, 'X-Point-Remember': '1' },
    creds,
  );
  const { session, scope, deviceToken, deviceExpires, expires } = await res.json();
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
    assert.equal(scope.tenant, tenant);
    assert.equal((await (await check('/api/pos/me', 200, auth)).json()).card, 'disabled');
    const membership = await (await check('/api/pos/subscription', 200, auth)).json();
    assert.ok(membership.sandbox && membership.couponAdmin);
    assert.deepEqual(
      membership.plans.map((p: { price: number }) => p.price),
      [0, 7900, 14900],
    );
    if (kind === 'admin') {
      assert.ok(Array.isArray((await (await check('/api/pos/coupons', 200, auth)).json()).coupons));
      await check('/api/pos/subscription/activate', 403, auth, {});
      const overview = await (await check('/api/pos/overview', 200, auth)).json();
      assert.ok(overview.branches.some((branch: { id: string }) => branch.id === scope.branch));
      await check('/api/pos/snapshot', 403, auth);
    } else {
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
      if (kind === 'mobile' && !snapshot.branch.lanActive && membership.plan !== 'Plus') {
        const box = 'check-' + newBinding();
        assert.ok(!snapshot.branch.boxes.some((b: { name: string }) => b.name === box));
        await check('/api/pos/lan/open', 403, auth, {
          box,
          session: newBinding(),
          secret: newBinding(),
        });
        console.log('OK · Caja local restringida a Plus');
      }
      if (kind === 'pos' && Origin === pointOrigin) await wallet(auth);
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
  const label = kind === 'admin' ? 'Admin y panel' : browser ? 'Caja ' + Origin : 'API móvil';
  console.log('OK · ' + label + (browser ? ', cookie y WSS' : '') + ' · acceso, sucursal y revocación');
}
