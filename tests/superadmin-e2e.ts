// Isolated end-to-end test. Never loads remote credentials or uses staging.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApi } from '../scripts/point-api';
import { liveBridge } from '../scripts/live';
import { rustBridge } from '../scripts/rust-bridge';
import { adminOtp, enrollAdmin } from './admin-totp';
import {
  releaseAdminOrigins,
  releasePointOrigins,
  releaseWalletOrigins,
  gatewayOrigin,
} from '../src/wallet-origins';

for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const random = () => crypto.randomUUID().replaceAll('-', '');
const base = mkdtempSync(join(tmpdir(), 'cobrario-admin-'));
const database = join(base, 'db.sqlite');
const wallet = { phone: '5548392072', pin: '392058' };
const admin = { tenant: 'plataforma', login: 'operador', password: random() };
const agent = { tenant: 'ayuda', login: 'especialista', password: random() };
const owner = { tenant: 'pan-del-barrio', login: 'propietaria', password: random() };
const other = { tenant: 'la-huerta', login: 'propietario', password: random() };
// Synthetic, check-digit-valid GTINs. No catalog file or external data source.
const longName =
  'Café tostaddo de altura de grano entero selección especial de la sierra con tueste artesanal medio y notas de cacao';
const catalog = {
  spelling: '7509111210047',
  longName,
  pending: '7509111210016',
  conflict: '7509111210023',
  published: '7509111210030',
  corrected: { name: 'Refresco de lima 600 ml', category: 'Refrescos' },
};
let api: Awaited<ReturnType<typeof startApi>> | undefined;
const teardown: (() => void)[] = [];
try {
  api = await startApi({ database, demo: true });
  const buyer = await fetch('http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/login', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + api.env.POINT_API_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...wallet, name: 'Cliente temporal' }),
  });
  assert((await buyer.json()).session);
  for (const account of [admin, agent, owner, other]) {
    const response = await fetch('http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/pos/register', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + api.env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...account, branchName: 'Centro', name: 'Pruebas' }),
    });
    assert.equal(response.status, 200, 'Alta temporal');
    const { scope, session } = await response.json();
    if (account === owner || account === other) {
      const contribute = async (code: string, name: string, category: string) => {
        const response = await fetch(
          'http://127.0.0.1:' + api!.env.POINT_API_PORT + '/v1/pos/products',
          {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + api!.env.POINT_API_TOKEN,
              'Content-Type': 'application/json',
              'X-Point-Session': session,
            },
            body: JSON.stringify({
              code,
              name,
              category,
              shareCatalog: true,
              requestId: crypto.randomUUID(),
              price: account === owner ? 2300 : 2490,
              cost: 1750,
              stock: 9,
            }),
          },
        );
        assert.equal(response.status, 200, 'Alta consentida del negocio temporal');
      };
      if (account === owner) await contribute(catalog.pending, 'Néctar de pera 330 ml', 'Bebidas');
      await contribute(
        catalog.conflict,
        account === owner ? 'Refresco de limón 500 ml' : 'Refresco de limón 600 ml',
        'Bebidas',
      );
      await contribute(catalog.published, 'Café tostado 250 g', 'Abarrotes');
      await contribute(catalog.spelling, longName + ' 250 g', 'Café');
    }
    if (account === other) {
      const url = 'http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/pos/subscription/';
      const headers = {
        Authorization: 'Bearer ' + api.env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
        'X-Point-Session': session,
      };
      const plan = { plan: 'Plus', code: '' };
      const quote = await fetch(url + 'quote', { method: 'POST', headers, body: JSON.stringify(plan) });
      assert.equal(quote.status, 200);
      const { due, months } = await quote.json();
      const activation = await fetch(url + 'activate', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...plan, due, months, requestId: crypto.randomUUID() }),
      });
      assert.equal(activation.status, 200);
    }
    if (account === agent) process.env.POINT_SUPPORT_AGENTS = scope.tenant + '/' + scope.user;
    if (account === admin) process.env.POINT_SUPER_ADMIN = scope.tenant + '/' + scope.user;
  }
  api.api.kill();
  await api.api.exited;
  process.env.POINT_TOTP_KEY = random() + random();
  // Loading the operator in distribution must never switch on trial entitlements.
  process.env.POINT_RELEASE = '1';
  api = await startApi({ database });
  const { secret, recoveryCodes } = await enrollAdmin(
    Number(api.env.POINT_API_PORT),
    api.env.POINT_API_TOKEN,
    admin,
  );
  const root = 'http://127.0.0.1:' + api.env.POINT_API_PORT + '/v1/pos/';
  const auth = new Headers({
    Authorization: 'Bearer ' + api.env.POINT_API_TOKEN,
    'Content-Type': 'application/json',
    'X-Point-Portal': 'admin',
  });
  const login = await fetch(root + 'login', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ ...admin, otp: adminOtp(secret) }),
  });
  assert.equal(login.status, 200);
  const operator = await login.json();
  assert.ok(operator.session && !operator.deviceToken);
  assert.ok(operator.expires - Date.now() <= 3600000);
  auth.set('X-Point-Session', operator.session);
  const subscription = await (await fetch(root + 'subscription', { headers: auth })).json();
  assert.equal(subscription.superAdmin, true);
  assert.equal(subscription.sandbox, false);
  assert.equal(subscription.couponAdmin, false);
  for (const [status, code] of Object.entries({
    pending: catalog.pending,
    conflict: catalog.conflict,
    published: catalog.published,
  })) {
    const response = await fetch(root + 'platform/catalog', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ status, query: code, page: 0 }),
    });
    assert.equal(response.status, 200);
    const { items, total } = await response.json();
    assert.equal(total, 1);
    assert.equal(items[0].code, code);
    assert.equal(items[0].status, status);
    assert.equal(items[0].businesses, status === 'pending' ? 1 : 2);
    assert.equal(items[0].variants.length, status === 'conflict' ? 2 : 1);
  }
  const report = await fetch(root + 'platform/membership-sales', { headers: auth });
  assert.equal(report.status, 200);
  const amounts = await report.json();
  assert.deepEqual(amounts.sales, []);
  assert.equal(amounts.trials, undefined);
  // This isolated distribution entry must not appear when the same database
  // restarts with trials enabled. The test also reuses its external reference.
  const verify = await fetch(root + 'platform/membership-sales', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      payments: [
        {
          reference: 'cobro-pro',
          tenant: owner.tenant,
          plan: 'Pro',
          day: '2024-02-29',
          gross: 7900,
          refunded: 1250,
        },
      ],
    }),
  });
  assert.equal(verify.status, 200);
  const imported = await fetch(root + 'platform/membership-sales', { headers: auth });
  assert.equal(imported.status, 200);
  assert.deepEqual((await imported.json()).sales, [
    { day: '2024-02-29', plan: 'Pro', gross: 7900, refunded: 1250, payments: 1 },
  ]);
  assert.equal((await fetch(root + 'coupons', { headers: auth })).status, 403);
  assert.equal(
    (
      await fetch(root + 'subscription/quote', {
        headers: auth,
        method: 'POST',
        body: JSON.stringify({ plan: 'Plus', code: '' }),
      })
    ).status,
    403,
  );
  assert.equal(
    (await fetch(root + 'logout', { headers: auth, method: 'POST', body: '{}' })).status,
    200,
  );
  console.log(
    'OK · Superadmin sin cupones de prueba, plan simulado ni dispositivo recordado en distribución.',
  );
  api.api.kill();
  await api.api.exited;
  delete process.env.POINT_RELEASE;
  api = await startApi({ database, demo: true });
  const { env } = api;
  const live = liveBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN, true);
  const bridge = rustBridge(Number(env.POINT_API_PORT), env.POINT_API_TOKEN, true);
  // Exercise the actual staging clients, with their only API endpoint mapped to loopback.
  function serve(name: 'admin' | 'point' | 'wallet') {
    const root = 'dist/staging/' + name + '/browser/';
    const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true }));
    assert(files.has('main.js'), 'Compila primero los clientes de staging');
    const listener = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      websocket: live.websocket,
      async fetch(req, server) {
        const { pathname } = new URL(req.url);
        if (name === 'wallet') {
          if (pathname === '/api/pos/live') return live.upgrade(req, server);
          if (pathname.startsWith('/api/pos/') || pathname.startsWith('/mock/')) return bridge(req);
        }
        const file = pathname.slice(1) || 'index.html';
        if (!files.has(file)) return new Response(null, { status: 404 });
        const bytes = Bun.file(root + file);
        if (file.endsWith('.js'))
          return new Response((await bytes.text()).replaceAll(gatewayOrigin, apiOrigin), {
            headers: { 'Content-Type': 'application/javascript' },
          });
        return new Response(bytes);
      },
    });
    teardown.push(() => listener.stop(true));
    return listener.url.origin;
  }
  const apiOrigin = serve('wallet'),
    walletOrigin = apiOrigin;
  const adminOrigin = serve('admin'),
    appOrigin = serve('point');
  releaseAdminOrigins.splice(0, releaseAdminOrigins.length, adminOrigin);
  releaseWalletOrigins.splice(0, releaseWalletOrigins.length, walletOrigin);
  releasePointOrigins.splice(0, releasePointOrigins.length, appOrigin);
  const args = { admin, agent, owner, other, wallet, adminOrigin, appOrigin, walletOrigin, apiOrigin };
  const processTest = Bun.spawn(['node', 'tests/superadmin-ui.cjs'], {
    stdin: new Blob([JSON.stringify({ ...args, catalog, recoveryCode: recoveryCodes[0] })]),
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const result = await new Response(processTest.stdout).text();
  assert.equal(await processTest.exited, 0, 'Acceso y recuperación en Admin');
  // New secret passed privately via pipe, never written to logs.
  const renewed = JSON.parse(result);
  assert(renewed.secret && renewed.secret !== secret);
  // Read the resulting suggestions through a normal shop session on the same
  // loopback server. An admin decision never edits that shop's inventory.
  const shopHeaders = new Headers({
    Authorization: 'Bearer ' + env.POINT_API_TOKEN,
    'Content-Type': 'application/json',
  });
  const shopPost = (action: string, data: object) =>
    fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/pos/' + action, {
      method: 'POST',
      headers: shopHeaders,
      body: JSON.stringify(data),
    });
  const shopLogin = await shopPost('login', owner);
  assert.equal(shopLogin.status, 200);
  shopHeaders.set('X-Point-Session', (await shopLogin.json()).session);
  assert.equal(
    (await shopPost('platform/catalog', { status: 'pending', query: '', page: 0 })).status,
    403,
  );
  const suggestions = async (query: string) => {
    const response = await shopPost('global-catalog', { query });
    assert.equal(response.status, 200);
    return (await response.json()).products;
  };
  assert.deepEqual(await suggestions(catalog.pending), [], 'Un solo negocio no basta para publicar');
  assert.deepEqual(await suggestions(catalog.published), [], 'La ficha rechazada dejó de publicarse');
  assert.deepEqual(await suggestions(catalog.conflict), [
    { code: catalog.conflict, ...catalog.corrected },
  ]);
  const inventoryProduct = async (code: string) => {
    const response = await shopPost('catalog', { code });
    assert.equal(response.status, 200);
    return (await response.json()).products[0];
  };
  const correctedName = longName.replace('tostaddo', 'tostado') + ' 250 g';
  const changed = await inventoryProduct(catalog.spelling);
  assert.equal(changed.name, correctedName);
  assert.equal(changed.category, 'Café');
  assert.equal(changed.stock, 9);
  assert.equal(changed.cost, 1750);
  assert.equal(changed.price, 2300);
  assert.equal((await inventoryProduct(catalog.conflict)).name, 'Refresco de limón 500 ml');
  assert.equal((await inventoryProduct(catalog.published)).name, 'Café tostado 250 g');
  assert.deepEqual(await suggestions(correctedName), [
    { code: catalog.spelling, name: correctedName, category: 'Abarrotes' },
  ]);
  assert.equal((await shopPost('logout', {})).status, 200);
  console.log(
    'OK · corrección de nombre largo en inventario, misma medida y datos comerciales intactos.',
  );
  console.log('OK · Catálogo global, discrepancias, correcciones y publicación con dos negocios.');
  console.log('OK · Aislamiento de portales, segundo factor, recuperación, resumen y revocación.');
  const cross = Bun.spawn(['node', 'deploy/staging/verify-support.cjs', '--local'], {
    stdin: new Blob([JSON.stringify({ ...args, secret: renewed.secret })]),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await cross.exited;
} finally {
  for (const close of teardown) close();
  if (api && api.api.exitCode === null) {
    api.api.kill();
    await api.api.exited;
  }
  rmSync(base, { recursive: true, force: true });
}
