// Run on the production Point and Wallet bundles. Every request, including
// the cross-origin manifest probe and WebSocket, stays inside this browser.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { deflateSync } = require('node:zlib');
const point = resolve(process.env.POINT_BUILD || 'dist/release/point/browser');
const buyer = resolve(process.env.WALLET_BUILD || 'dist/release/wallet/browser');
const app = 'https://app.cobrario.com';
const legacy = 'https://caja.cobrario.com';
const wallet = 'https://wallet.cobrario.com';
const api = 'https://api.cobrario.com';
const getButton = (page, name) => page.getByRole('button', { name, exact: true });
const session = 'disposable-wallet-handle';
const branch = {
  remoteId: 'centro',
  name: 'Sucursal Centro',
  boxes: [{ name: 'Caja 01', open: true, cash: 1000, float: 1000 }],
  products: [
    { id: 1, name: 'Café', category: 'Bebidas', code: '1', price: 2400, cost: 1800, stock: 20, min: 5 },
  ],
  sales: [],
  changes: [],
  cuts: [],
  returns: {},
};
async function signIn(page, origin, hash = '') {
  if (origin) await page.goto(origin + '/' + hash);
  for (const [name, value] of Object.entries({
    tenant: 'pruebas',
    login: 'operador',
    password: 'Contraseña desechable de prueba',
  }))
    await page.locator('point-access [name=' + name + ']').fill(value);
  await getButton(page, 'Iniciar sesión').click();
}
async function widths(page, view) {
  for (const width of [1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 860 });
    await page.evaluate(() => document.fonts.ready);
    assert(
      await page.evaluate(() => {
        const modal = document.querySelector('dialog[open]');
        return (
          document.documentElement.scrollWidth <= window.innerWidth &&
          (!modal || modal.scrollWidth <= modal.clientWidth + 1)
        );
      }),
      view + ' ' + width,
    );
    if (process.env.POINT_PREVIEW)
      await page.screenshot({
        path: join(process.env.POINT_PREVIEW, view + '-' + width + '.png'),
        animations: 'disabled',
      });
  }
  await page.setViewportSize({ width: 1280, height: 860 });
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ locale: 'es-MX', serviceWorkers: 'block' });
    const errors = [];
    let role = 'owner';
    let appAvailable = false;
    let logoutCount = 0;
    let plan = 'Plus';
    let period;
    let creationDisabled = false;
    const pages = [];
    ctx.on('page', (page) => {
      page.setDefaultTimeout(6000);
      page.on('pageerror', (e) => errors.push(e.message));
      pages.push(page);
    });
    await ctx.routeWebSocket('**/*', () => {});
    await ctx.route('**/*', (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const origin = req.headers().origin;
      if (url.origin === app && origin === legacy && url.pathname === '/manifest.webmanifest') {
        assert.equal(req.headers().cookie, undefined);
        assert.equal(req.headers().referer, undefined);
        return appAvailable
          ? route.fulfill({
              path: join(point, 'manifest.webmanifest'),
              headers: { 'Access-Control-Allow-Origin': legacy },
            })
          : route.abort();
      }
      if ([wallet, app, legacy].includes(url.origin) && req.method() === 'GET') {
        return route.fulfill({
          path: join(
            url.origin === wallet ? buyer : point,
            url.pathname === '/' ? 'index.html' : url.pathname,
          ),
        });
      }
      if (url.origin !== api || ![wallet, app, legacy].includes(origin)) {
        errors.push('Destino inesperado ' + url.origin + url.pathname);
        return route.abort();
      }
      const headers = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'Content-Type,X-Point-Environment, X-Point-Binding, X-Point-Branch',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname.startsWith('/api/pos/'))
        assert.equal(req.headers()['x-point-environment'], 'production');
      const data = req.postDataJSON();
      const json = (value, status = 200) => route.fulfill({ json: value, status, headers });
      const scope = { tenant: 'pruebas', branch: branch.remoteId, role, user: 'test' };
      const prefix = origin === wallet ? '/mock/' : '/api/pos/';
      assert(url.pathname.startsWith(prefix));
      switch (url.pathname.slice(prefix.length)) {
        case 'identity':
          return json({ verification: true });
        case 'login':
          return json({ expires: Date.now() + 3600000, scope });
        case 'me':
          return json({ scope, name: 'Alex', branches: [{ id: branch.remoteId, name: branch.name }] });
        case 'staff':
          return json({ staff: [{ id: 'test', role, name: 'Alex', active: true }] });
        case 'insights':
          return json(require('./dashboard-fixture.cjs')(req));
        case 'snapshot':
          return json({ cursor: 1, branch, requests: [], audit: [], truncated: [] });
        case 'overview': {
          assert.equal(role, 'owner');
          const totals = { total: 248000, count: 62, week: 1440200, month: 4250000, open: 1 };
          return json({
            ...totals,
            branches: [
              {
                ...totals,
                id: branch.remoteId,
                name: branch.name,
                low: 4,
                pending: 2,
                expired: 0,
                expiring: 1,
                due: 0,
              },
            ],
          });
        }
        case 'subscription':
          return json({ plan });
        case 'branch-comparison': {
          assert.equal(plan, 'Plus');
          period = url.searchParams.get('days');
          return json({
            branches: [
              {
                id: branch.remoteId,
                name: branch.name,
                total: 4250000,
                previous: 3015000,
                tickets: 154,
              },
              { id: 'sur', name: 'Sucursal Sur', total: 2120000, previous: 2672000, tickets: 74 },
            ],
          });
        }
        case 'logout':
          logoutCount++;
          return json({ ok: true });
        case 'read':
          assert.equal(data.session, session);
          return json({
            session,
            revision: 1,
            profile: {
              name: 'Dani',
              phone: '525511223344',
              code: 'PW112345678901234567890',
              demo: false,
            },
            tickets: [],
          });
        case 'support/cases':
          if (origin === wallet) assert.equal(data.session, session);
          else assert.equal(data.session, undefined);
          return json({ unread: 2, rows: [], creationDisabled });
        default:
          errors.push('Ruta sin simular ' + url.pathname);
          return json({}, 400);
      }
    });
    const page = await ctx.newPage();
    await signIn(page, app, '#soporte?modulo=bulk');
    await page.locator('point-support [name=category]').waitFor();
    assert.equal(await page.locator('point-support [name=category]').inputValue(), 'bulk');
    await widths(page, 'app-caso');
    await page.keyboard.press('Escape');
    await page.locator('nav a[href="#propietario"]').click();
    await page.locator('.comparison .result').first().waitFor();
    await page.getByText('Autorizaciones', { exact: true }).waitFor();
    await page.getByLabel('Periodo de comparación').selectOption('365');
    await page.locator('.comparison .result').first().waitFor();
    assert.equal(period, '365');
    await widths(page, 'mi-negocio');
    plan = 'Esencial';
    await getButton(page, 'Actualizar resumen').click();
    await page.locator('.comparison').waitFor({ state: 'detached' });
    await page.close();
    for (role of ['manager', 'cashier']) {
      const staff = await ctx.newPage();
      await signIn(staff, app);
      await staff.locator('.catalog .item').click();
      assert.equal(new URL(staff.url()).hash, '#vender');
      assert.equal(await staff.locator('nav a[href="#propietario"]').count(), 0);
      await staff.keyboard.press('F1');
      await staff.locator('dialog[open]').getByRole('button', { name: 'Pedir ayuda' }).click();
      await staff.locator('point-support [name=subject]').waitFor();
      assert.equal(await staff.locator('point-support [name=branch] option').count(), 1);
      await staff.keyboard.press('Escape');
      await staff.locator('.cart-line').waitFor();
      await staff.close();
    }
    role = 'owner';
    const old = await ctx.newPage();
    await signIn(old, legacy);
    await getButton(old, 'Cambiar a App').click();
    const move = getButton(old, 'Sincronizar, cerrar sesión y abrir App');
    assert(await move.isDisabled());
    await widths(old, 'transicion');
    await old.locator('dialog .confirmation input').check();
    await ctx.setOffline(true);
    await old.waitForFunction(() => !navigator.onLine);
    await move.click();
    await old.getByText(/Necesitas conexión para cambiar/).waitFor();
    assert.equal(logoutCount, 0);
    await ctx.setOffline(false);
    await old.waitForFunction(() => navigator.onLine);
    const other = 'point.pos.release.v1/pruebas/test2/cashier/centro';
    const replica = JSON.stringify({ queue: [{ key: 'pending' }], state: { branches: [] } });
    await old.evaluate(([key, data]) => localStorage.setItem(key, data), [other, replica]);
    await move.click();
    await old.getByText(/Hay operaciones sin confirmar/).waitFor();
    assert.equal(await old.evaluate((key) => localStorage.getItem(key), other), replica);
    for (const [branch, warning] of [
      [{ lanActive: true }, /Cierra y concilia el turno/],
      [{ pendingGift: {} }, /Termina el canje pendiente/],
    ]) {
      const pending = JSON.stringify({ queue: [], state: { branches: [branch] } });
      await old.evaluate(([key, value]) => localStorage.setItem(key, value), [other, pending]);
      await move.click();
      await old.getByText(warning).waitFor();
      assert.equal(await old.evaluate((key) => localStorage.getItem(key), other), pending);
    }
    await old.evaluate((key) => localStorage.removeItem(key), other);
    await move.click();
    await old.getByText(/No pudimos comprobar/).waitFor();
    assert.equal(logoutCount, 0);
    assert.equal(new URL(old.url()).origin, legacy);
    appAvailable = true;
    await move.click();
    await old.waitForURL(app + '/#bienvenida');
    assert.equal(logoutCount, 1);
    await old.goto(legacy);
    await old.getByText('Este equipo ya usa Cobrario App').waitFor();
    assert.equal(await old.locator('[data-pos-sync]').count(), 0);
    const receipt = {
      number: 9,
      date: '29/12/2026',
      branch: 'Centro',
      box: 'Caja 01',
      received: 100,
      method: 'Efectivo',
      paid: true,
      items: [['Leche', 1, 100]],
    };
    const ticket = deflateSync(JSON.stringify(receipt)).toString('base64url');
    for (const origin of [app, legacy]) {
      const qr = await ctx.newPage();
      await qr.goto(origin + '/#ticket/' + ticket);
      await qr.getByText('Ticket #9 · Centro').waitFor();
      await qr.close();
    }
    await old.goto(legacy + '/#registro');
    assert.equal(
      await old.getByRole('link', { name: 'Continuar en App' }).getAttribute('href'),
      app + '/#registro',
    );
    await getButton(old, 'Recuperar pendientes en Caja').click();
    await old.goto(legacy + '/#login');
    await signIn(old);
    await getButton(old, 'Sincronizar pendientes').waitFor();
    assert.equal(await old.locator('[data-pos-sync]').count(), 0);
    await old.locator('summary').click();
    const rollback = getButton(old, 'Reactivar Caja');
    assert(await rollback.isDisabled());
    await old.locator('.terminal-transfer .confirmation input').check();
    await rollback.click();
    await old.locator('[data-pos-sync]').waitFor();
    await old.close();
    const w = await ctx.newPage();
    await w.addInitScript(
      (handle) => localStorage.setItem('point.wallet.private.v1', JSON.stringify({ session: handle })),
      session,
    );
    await w.goto(wallet);
    await w.locator('.support-inbox b').waitFor();
    await widths(w, 'wallet');
    await w.locator('.support-inbox').click();
    await getButton(w, 'Abrir caso').click();
    await w.locator('point-support [name=subject]').waitFor();
    assert.equal(await w.locator('point-support [name=branch]').count(), 0);
    await widths(w, 'wallet-caso');
    await getButton(w, 'Tickets').click();
    await w.getByRole('heading', { name: 'Comprobantes de compra' }).waitFor();
    creationDisabled = true;
    await w.locator('.support-inbox').click();
    await w.getByText(/La apertura de casos está en pausa/).waitFor();
    assert(await getButton(w, 'Abrir caso').isDisabled());
    assert.equal(pages.length, 7);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Mi negocio, permisos, carrito, soporte, Wallet, transición por equipo y QR de ambos dominios',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
