// Build point first. All traffic stays in Playwright, including the virtual terminal.
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { chromium } = require('playwright-core');
const root = resolve(process.argv[2] || 'dist/point/browser');
const origin = 'http://localhost:4301';
const key = 'point.pos.v1/local-test/ana/cashier/centro';
const order = 'ORD1234567890VIRTUAL';

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 820 },
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(5500);
  await page.routeWebSocket('**/*', (ws) => ws.close());
  const scope = { tenant: 'local-test', user: 'ana', role: 'cashier', branch: 'centro' };
  const branch = {
    name: 'Centro',
    remoteId: 'centro',
    sales: [],
    changes: [],
    cuts: [],
    returns: {},
    demo: 0,
    boxes: [{ name: 'Caja 01', open: true, float: 0, cash: 0 }],
    products: [
      {
        id: 5,
        name: 'Café',
        category: 'Otros',
        code: '1234',
        price: 1500,
        cost: 200,
        stock: 12,
        min: 1,
        image: '',
      },
    ],
  };
  const calls = [],
    sales = [];
  let card = 'sandbox',
    mode = 'lost',
    pending = null,
    failRead = false,
    saleMode = 'lost';
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Headers': 'Content-Type,X-Point-Binding,X-Point-Branch',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) {
      const path = resolve(root, url.pathname.slice(1) || 'index.html');
      return path.startsWith(root + '/') && existsSync(path) ? route.fulfill({ path }) : route.abort();
    }
    if (url.origin !== 'http://localhost:4303' || !url.pathname.startsWith('/api/pos/'))
      return route.abort();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const reply = (value) =>
      route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify(value) });
    const action = url.pathname.slice('/api/pos/'.length);
    if (action === 'me') return reply({ scope, card, name: 'Ana', branches: [{ id: 'centro' }] });
    if (action === 'snapshot')
      return reply({ cursor: 1, branch, audit: [], requests: [], truncated: [] });
    if (action === 'terminal/pending') return failRead ? route.abort() : reply(pending);
    if (action === 'terminal') {
      const data = req.postDataJSON();
      calls.push(data);
      pending = { ...data, order, created: Date.now(), state: 'pending' };
      if (mode === 'lost') return route.abort();
      if (mode === 'wrong') return reply({ order: order + 'X', state: 'approved' });
      if (mode === 'bad') return reply({ order, state: 'unknown' });
      if (mode === 'rejected') {
        pending = null;
        return reply({ order: order + 'B', state: mode });
      }
      if (mode === 'approved') pending.state = mode;
      return reply({ order, state: mode });
    }
    if (action === 'sales') {
      const body = req.postDataJSON();
      sales.push(body);
      if (saleMode === 'lost') return route.abort();
      if (saleMode === 'expired') return route.fulfill({ headers, status: 409, json: null });
      if (saleMode === 'mismatch') return reply({ id: 45, ref: 'wrong', total: 1500 });
      const sale = { ...body, id: 45, at: Date.now(), total: 1500, method: 'Tarjeta' };
      branch.sales = [sale];
      pending = null;
      return reply(sale);
    }
    return reply({ unread: 0 });
  });
  await page.addInitScript(
    ({ scope }) => {
      if (!sessionStorage.getItem('point.pos.session.1'))
        sessionStorage.setItem(
          'point.pos.session.1',
          JSON.stringify({ scope, expires: Date.now() + 3600000, binding: 'a'.repeat(32) }),
        );
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, raw) {
        if (
          key.startsWith('point.pos.v1/') &&
          (window.full === 'all' ||
            (window.full === 'sale' && JSON.parse(raw).queue.some((op) => op.path === 'sales')))
        )
          throw new DOMException('Full', 'QuotaExceededError');
        if (key.startsWith('point.carts.') && window.full === 'scan')
          throw new DOMException('Full', 'QuotaExceededError');
        return set.call(this, key, raw);
      };
    },
    { scope },
  );
  const state = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
  const btn = (name) => page.getByRole('button', { name, exact: true }).first();
  const status = (text) => page.locator('dialog[open]').getByText(text).first().waitFor();
  const pay = () => page.keyboard.press('F4');
  const close = () => page.keyboard.press('Escape');
  const scan = () => page.locator('.sale-product .item').first().click();
  const retry = () => btn('Consultar orden pendiente').click();
  const full = (value) => page.evaluate((v) => (window.full = v), value);
  const reload = async () => {
    await page.reload();
    await page.locator('[data-pos-sync]').waitFor();
  };
  try {
    await page.goto(origin + '/#vender');
    await full('scan');
    await scan();
    await page.getByText(/ticket solo está en memoria/).waitFor();
    await full('');
    await btn('Guardar ticket').click();
    // A product created offline was assigned a different ID during upload.
    await page.evaluate((k) => {
      const replica = JSON.parse(localStorage.getItem(k));
      replica.ids['centro/products/5'] = 77;
      localStorage.setItem(k, JSON.stringify(replica));
    }, key);
    await reload();
    await page.getByText(/Recuperamos los productos/).waitFor();
    await pay();
    await btn('Tarjeta').click();
    await full('all');
    await btn('Confirmar cobro').click();
    await status(/No se pudo guardar el intento/);
    assert.equal(calls.length, 0);
    await full('');
    await btn('Confirmar cobro').click();
    await status(/terminal no confirmó/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].lines[0].id, 77);
    assert.equal((await state()).state.recovery.terminal.attempt, calls[0].attempt);
    assert(await btn('Efectivo').isDisabled());
    await close();
    failRead = true;
    await reload();
    await btn('Revisar cobro').click();
    await status(/No se pudo comprobar la terminal/);
    assert(await btn('Efectivo').isDisabled());
    assert(await btn('Consultar orden pendiente').isDisabled());
    await page.setViewportSize({ width: 320, height: 720 });
    assert(await page.locator('dialog[open]').evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await page.setViewportSize({ width: 1280, height: 820 });
    assert.equal(calls.length, 1);
    failRead = false;
    await btn('Revisar terminal').click();
    await status(/El ticket coincide/);
    for (mode of ['bad', 'wrong']) {
      await retry();
      await status(/terminal no confirmó/);
      assert(await btn('Efectivo').isDisabled());
      assert.equal(sales.length, 0);
    }
    mode = 'approved';
    await full('sale');
    await retry();
    await status(/No cobres de nuevo/);
    assert.equal((await state()).state.recovery.terminal.state, 'approved');
    assert.equal((await state()).state.branches[0].sales.length, 0);
    await reload();
    await btn('Revisar cobro').click();
    await status(/El ticket coincide/);
    await retry();
    await page
      .locator('#modal-title')
      .filter({ hasText: /Ticket #/ })
      .waitFor();
    await page.waitForFunction(() =>
      document.querySelector('[data-pos-sync]').innerText.includes('Sin conexión'),
    );
    const snapshot = await state();
    assert.equal(snapshot.queue.length, 1);
    assert.equal(snapshot.queue[0].body.paymentRef, 'MP-' + order);
    assert.equal(snapshot.state.recovery.terminal, undefined);
    assert.deepEqual(snapshot.state.recovery.carts, []);
    assert.equal(snapshot.state.branches[0].products[0].stock, 11);
    assert(calls.every((c) => c.attempt === calls[0].attempt));
    assert(calls.slice(1).every((c) => c.order === order));
    await btn('Listo').click();
    await scan();
    await pay();
    await status(/ya tiene un ticket/);
    assert(await btn('Confirmar cobro').isDisabled());
    await close();
    saleMode = 'mismatch';
    await btn('Actualizar').click();
    await page.waitForFunction(() =>
      document.querySelector('[data-pos-sync]').innerText.includes('Revisar conexión'),
    );
    assert.equal((await state()).queue.length, 1);
    saleMode = 'expired';
    await btn('Actualizar').click();
    await page.waitForFunction((k) => !!JSON.parse(localStorage.getItem(k)).conflict, key);
    const before = calls.length;
    saleMode = 'ok';
    await btn('Actualizar').click();
    await page.waitForFunction((k) => !JSON.parse(localStorage.getItem(k)).queue.length, key);
    assert.equal(calls.length, before + 1);
    assert.equal(calls.at(-1).order, order);
    assert.equal(calls.at(-1).attempt, calls[0].attempt);
    assert.equal(sales.length, 4);
    assert.equal(sales[0].lines[0].id, 77);
    assert(sales.every((s) => s.requestId === sales[0].requestId && s.ref === sales[0].ref));
    assert.equal((await state()).state.branches[0].sales.length, 1);
    await pay();
    await btn('Tarjeta').click();
    mode = 'rejected';
    await btn('Confirmar cobro').click();
    await status(/Pago rechazado/);
    await btn('Cambiar método').click();
    assert(await btn('Efectivo').isEnabled());
    assert.equal((await state()).state.recovery.terminal, undefined);
    await close();
    mode = 'lost';
    await pay();
    await btn('Tarjeta').click();
    await btn('Confirmar cobro').click();
    await status(/terminal no confirmó/);
    const lostAttempt = calls.at(-1).attempt;
    assert.notEqual(lostAttempt, calls[0].attempt);
    await close();
    pending = null;
    await reload();
    await btn('Revisar cobro').click();
    await status(/No aparece una orden activa/);
    assert(await btn('Consultar orden pendiente').isDisabled());
    // A delayed reservation must be picked up by the second read, even if
    // the operator already clicked to release the local attempt.
    pending = { ...calls.at(-1), state: 'pending', order: order + 'C', created: Date.now() };
    page.once('dialog', (d) => d.accept());
    await btn('Revisar conciliación').click();
    await status(/El ticket coincide/);
    assert.equal((await state()).state.recovery.terminal.order, order + 'C');
    await close();
    pending = null;
    await btn('Revisar cobro').click();
    await status(/No aparece una orden activa/);
    page.once('dialog', (d) => d.accept());
    await btn('Revisar conciliación').click();
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    assert.equal((await state()).state.recovery?.terminal, undefined);
    assert.equal(await page.locator('.cart-line').count(), 0);
    assert.equal(calls.at(-1).attempt, lostAttempt);
    assert.equal(sales.length, 4);
    await scan();
    await page.context().setOffline(true);
    await pay();
    await status(/No se pudo comprobar la terminal/);
    assert(await btn('Confirmar cobro').isDisabled());
    await page.getByRole('checkbox', { name: /Confirmo que/ }).check();
    await btn('Confirmar cobro').click();
    await page
      .locator('#modal-title')
      .filter({ hasText: /Ticket #/ })
      .waitFor();
    const cash = await state();
    assert.equal(cash.queue.length, 1);
    assert.deepEqual(cash.queue[0].body.payments, { Efectivo: 1500 });
    assert.equal(sales.length, 4);
    await page.context().setOffline(false);
    await page.waitForFunction((k) => !JSON.parse(localStorage.getItem(k)).queue.length, key);
    assert.equal(sales.length, 5);
    assert.equal(sales.at(-1).requestId, cash.queue[0].key);
    assert.deepEqual(errors, []);
    console.log(
      'OK · reinicio, cuota agotada, orden incierta, folio incorrecto, aprobación sin espacio, respuesta perdida y rechazo explícito.',
    );
  } catch (e) {
    console.error(errors, (await page.locator('body').innerText()).slice(-1150));
    throw e;
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
