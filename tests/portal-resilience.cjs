// Run with production builds. All HTTP and WebSocket traffic is intercepted.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');

const wallet = 'https://wallet.cobrario.com';
const admin = 'https://admin.cobrario.com';
const api = 'https://api.cobrario.com';
const builds = {
  [wallet]: resolve(process.env.WALLET_BUILD || 'dist/release/wallet/browser'),
  [admin]: resolve(process.env.ADMIN_BUILD || 'dist/release/admin/browser'),
};
const code = 'b'.repeat(32);
const shop = wallet + '/#tienda/' + code;
const orderKey = 'point.order.' + code;
const walletStorageName = 'point.wallet.private.v1';
const platformStorageName = 'point.platform.binding';
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const reconnect = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const errors = [];
  const writes = [];
  let result = null;
  let trackDown = true;
  let accessDown = true;
  let expired = false;
  let paused = false;
  let mode = 'commit';
  const catalog = {
    name: 'Tienda de prueba',
    pickup: 'Mostrador',
    status: 'active',
    products: [{ id: 9, name: 'Café', price: 1200, stock: 4, category: 'Bebidas' }],
  };
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 320, height: 760 },
    });
    context.setDefaultTimeout(9000);
    context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
    await context.routeWebSocket('**/*', () => {});
    await context.route('**/*', async (route) => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (request.method() === 'GET' && builds[origin]) {
        return route.fulfill({
          path: join(builds[origin], pathname === '/' ? 'index.html' : pathname),
        });
      }
      const from = request.headers().origin;
      if (origin !== api || !builds[from]) {
        errors.push(origin + pathname);
        return route.abort();
      }
      const headers = {
        'Access-Control-Allow-Origin': from,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'Content-Type,X-Point-Environment,X-Point-Binding',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      };
      const send = (value, status = 200) => route.fulfill({ headers, json: value, status });
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      const data = request.postDataJSON();
      switch (pathname) {
        case '/mock/store':
          return send({ ...catalog, open: !paused });
        case '/mock/store-event':
        case '/mock/logout':
        case '/api/pos/logout':
          return send({ ok: true });
        case '/mock/place': {
          writes.push(data);
          if (mode === 'changed') return send({ changed: true });
          if (mode !== 'drop') {
            result = {
              ...data,
              at: Date.now(),
              status: 'Nuevo',
              lines: data.lines.map((line) => ({ ...line, name: 'Café' })),
            };
          }
          return mode === 'accepted' ? send(result) : route.abort();
        }
        case '/mock/track':
          if (trackDown) return route.abort();
          return send(result?.id === data.id ? result : null);
        case '/mock/identity':
          return send({ verification: true });
        case '/mock/read':
          if (accessDown)
            return route.fulfill({ headers, body: '{"session":', contentType: 'application/json' });
          if (expired) return send({}, 401);
          return send({
            session: data.session,
            revision: 1,
            profile: { name: 'Daniela', code: 'PW1' + '1'.repeat(20), phone: '525511223344' },
            tickets: [],
          });
        case '/mock/support/cases':
          return send({ unread: 0 });
        case '/api/pos/me':
          if (accessDown) return route.abort();
          return send({ twoFactor: true, superAdmin: true });
        case '/api/pos/subscription':
          return send({ superAdmin: true, plan: 'Plus' });
        case '/api/pos/support/cases':
          return expired ? send({}, 401) : send({ rows: [], more: false });
        default:
          errors.push(pathname);
          return route.abort();
      }
    });

    const openCart = async (page) => {
      await button(page, 'Agregar Café').click();
      await button(page, /Ver pedido/).click();
    };
    const page = await context.newPage();
    await page.goto(shop);
    const cart = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k + '.cart')), orderKey);
    await button(page, 'Agregar Café').click();
    await button(page, 'Sumar Café').click();
    assert.deepEqual((await cart()).lines, [{ id: 9, qty: 2, price: 1200 }]);
    await page.reload();
    await button(page, /Ver pedido \(2\)/).waitFor();
    await page.getByRole('status').filter({ hasText: 'Recuperamos tu carrito' }).waitFor();
    catalog.products[0].price = 1500;
    catalog.products[0].stock = 1;
    await page.reload();
    await button(page, /Ver pedido \(1\).*15\.00/).waitFor();
    await page.getByRole('status').filter({ hasText: 'cambiaron precios' }).waitFor();
    await page.evaluate((k) => {
      const value = JSON.parse(localStorage.getItem(k + '.cart'));
      localStorage.setItem(k + '.cart', JSON.stringify({ ...value, at: Date.now() - 86400001 }));
    }, orderKey);
    catalog.products[0].price = 1200;
    catalog.products[0].stock = 4;
    await page.reload();
    await button(page, 'Agregar Café').waitFor();
    assert.equal(await cart(), null);
    assert.equal(writes.length, 0);
    console.log('OK · Recarga del carrito, precio nuevo, stock reducido y caducidad sin enviar pedidos');
    await openCart(page);
    await button(page, 'Enviar pedido').evaluate((b) => {
      b.click();
      b.click();
    });
    await page.getByText(/El pedido podría haber llegado/).waitFor();
    assert.equal(writes.length, 1);
    const pending = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key + '.pending')),
      orderKey,
    );
    assert.equal(pending.id, writes[0].id);
    assert.equal(await cart(), null);
    assert.deepEqual(pending.lines, [{ id: 9, qty: 1, price: 1200 }]);
    assert.equal(await button(page, 'Enviar pedido').isVisible(), false);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    paused = true;
    trackDown = false;
    await page.reload();
    await page.getByText('Esperando confirmación de la tienda').waitFor();
    assert.equal(writes.length, 1);
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), orderKey), pending.id);
    assert.equal(await page.evaluate((key) => localStorage.getItem(key + '.pending'), orderKey), null);
    console.log('OK · Respuesta perdida, doble clic, recarga y pedido recuperado con tienda pausada');

    paused = false;
    mode = 'drop';
    await page.reload();
    await button(page, 'Volver al catálogo').click();
    await openCart(page);
    const stale = await context.newPage();
    await stale.goto(shop);
    await button(stale, /Ver pedido/).click();
    await button(page, 'Enviar pedido').click();
    await button(page, 'Reenviar con el mismo folio').waitFor();
    await button(stale, 'Enviar pedido').click();
    await stale
      .locator('dialog[open]')
      .getByText(/otra pestaña/)
      .waitFor();
    await stale.close();
    await page.reload();
    await button(page, 'Reenviar con el mismo folio').waitFor();
    assert.equal(writes.length, 2);
    mode = 'accepted';
    await button(page, 'Reenviar con el mismo folio').click();
    await page.getByText('Esperando confirmación de la tienda').waitFor();
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[1], writes[2]);
    console.log('OK · Otra pestaña bloqueada y reenvío explícito con idéntico folio y contenido');

    mode = 'changed';
    await button(page, 'Volver al catálogo').click();
    await openCart(page);
    await button(page, 'Enviar pedido').click();
    await page.getByRole('alert').filter({ hasText: 'Revisa tu pedido antes de enviarlo' }).waitFor();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key + '.pending'), orderKey), null);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('Storage full', 'QuotaExceededError');
      };
    });
    await button(page, /Ver pedido/).click();
    await button(page, 'Enviar pedido').click();
    await page
      .locator('dialog[open]')
      .getByText(/No se envió el pedido/)
      .waitFor();
    assert.equal(writes.length, 4);
    console.log('OK · Cambio de catálogo y bloqueo de envío sin almacenamiento para el folio');

    await page.reload();
    await page.evaluate(
      (key) =>
        localStorage.setItem(
          key,
          JSON.stringify({
            session: 'synthetic-session',
            profile: { name: 'Privado' },
          }),
        ),
      walletStorageName,
    );
    await page.goto(wallet + '/#inicio');
    await button(page, 'Comprobar mi sesión').waitFor();
    assert.equal(await page.getByText(/Privado/).count(), 0);
    assert.equal(await page.locator('.pass').count(), 0);
    assert.deepEqual(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), walletStorageName), {
      session: 'synthetic-session',
    });
    accessDown = false;
    await reconnect(page);
    await page.getByText('Hola, Daniela').waitFor();
    expired = true;
    await button(page, 'Actualizar').click();
    await page.getByRole('heading', { name: 'Inicia sesión' }).waitFor();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), walletStorageName), null);
    await page.close();
    console.log('OK · Wallet oculta datos, recupera sesión tras JSON truncado y la limpia al vencer');

    accessDown = true;
    expired = false;
    const owner = await context.newPage();
    await owner.addInitScript((key) => sessionStorage.setItem(key, '1'.repeat(32)), platformStorageName);
    await owner.goto(admin + '/#soporte');
    await button(owner, 'Volver a comprobar mi sesión').waitFor();
    assert.equal(await owner.locator('point-support').count(), 0);
    accessDown = false;
    await reconnect(owner);
    await owner.locator('point-support').waitFor();
    expired = true;
    await owner.reload();
    await button(owner, 'Entrar al panel').waitFor();
    assert.equal(await owner.evaluate((key) => sessionStorage.getItem(key), platformStorageName), null);
    console.log('OK · Admin revalida al reconectar y limpia acceso al recibir 401 en soporte');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
