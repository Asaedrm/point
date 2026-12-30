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
    rewardRule: { active: true, step: 10, threshold: 2, gift: 5, version: 'regla-1' },
    boxes: [{ name: 'Caja 01', open: true, shiftId: 'shift-caja-01', float: 0, cash: 0 }],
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
    gifts = [],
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
    if (action === 'registers') return reply({ boxes: branch.boxes });
    if (action === 'snapshot')
      return reply({ cursor: 1, branch, audit: [], requests: [], truncated: [] });
    if (action === 'resolve') return reply({ token: 'b'.repeat(32) });
    if (action === 'history') {
      const existing = branch.sales.find((s) => s.ref === req.postDataJSON().ref);
      return existing ? reply(existing) : route.fulfill({ headers, status: 404, json: null });
    }
    if (action === 'reward-rule') return reply(branch.rewardRule);
    if (action === 'balance') return reply({ points: 10 });
    if (action === 'gifts') {
      const body = req.postDataJSON();
      gifts.push(body);
      if (body.ruleVersion !== branch.rewardRule.version || body.points !== branch.rewardRule.threshold)
        return route.fulfill({ headers, status: 409, json: null });
      if (gifts.length === 2) return route.abort();
      const gift = {
        id: 1,
        at: Date.now(),
        redemption: 'canje-1',
        balance: 6,
        points: 4,
        productId: 5,
        product: 'Café confirmado',
        ruleVersion: 'regla-2',
      };
      branch.gifts = [gift];
      branch.products[0].stock--;
      return reply(gift);
    }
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
      if (!body.shiftId || body.shiftId === 'turno-anterior') return route.fulfill({ headers, status: 409, json: null });
      if (body.lines.length > 500) return route.fulfill({ headers, status: 400, json: null });
      if (saleMode === 'lost') return route.abort();
      if (saleMode === 'expired') return route.fulfill({ headers, status: 409, json: null });
      if (saleMode === 'mismatch') return reply({ id: 45, ref: 'wrong', total: 1500 });
      const sale = {
        ...body,
        id: 45,
        sellerId: scope.user,
        at: Date.now(),
        total: 1500,
        method: body.payments.Efectivo ? 'Efectivo' : 'Tarjeta',
      };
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
    assert.equal(snapshot.queue[0].body.shiftId, 'shift-caja-01');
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
    // An older client allowed a single oversized sale to block unrelated
    // tickets. Only the rejected cash operation can be retired after review.
    await reload();
    await page.evaluate(
      ({ k, cash }) => {
        const replica = JSON.parse(localStorage.getItem(k));
        const original = cash.queue[0];
        const operation = (digit, count) => ({
          ...original,
          key: digit.repeat(32),
          creates: { kind: 'sales', local: 9000 + Number(digit) },
          body: {
            ...original.body,
            requestId: digit.repeat(32),
            ref: 'PT1' + digit.repeat(32),
            lines: Array.from({ length: count }, (_, i) => ({ id: 5 + i, qty: 1, price: 1500 })),
            received: 1500 * count,
            payments: { Efectivo: 1500 * count },
          },
        });
        replica.queue = [operation('1', 501), operation('2', 1)];
        delete replica.queue[0].body.shiftId;
        replica.dirty = true;
        localStorage.setItem(k, JSON.stringify(replica));
      },
      { k: key, cash },
    );
    await reload();
    await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).conflictStatus === 409, key);
    assert.equal((await state()).queue.length, 2);
    await page.locator('[data-pos-sync]').click();
    page.once('dialog', (d) => d.accept());
    const copy = page.waitForEvent('download');
    await btn('Conciliar solo el ticket rechazado').click();
    assert.equal((await copy).suggestedFilename(), 'point-pendientes.json');
    await page.waitForFunction((k) => {
      const s = JSON.parse(localStorage.getItem(k));
      return !s.queue.length && !s.dirty && !s.conflict && !s.refreshingAccess;
    }, key);
    assert.deepEqual(
      sales.slice(-2).map((s) => s.requestId),
      ['1'.repeat(32), '2'.repeat(32)],
    );
    assert.equal((await state()).state.branches[0].sales[0].ref, 'PT1' + '2'.repeat(32));
    // A rejected sale from a previous opening can be isolated while the
    // independent sale after it keeps its original request identifier.
    await page.evaluate(({k,cash}) => {
      const replica = JSON.parse(localStorage.getItem(k));
      const first = cash.queue[0];
      replica.queue = ['3','4'].map(d => ({
        ...first, key: d.repeat(32), creates:{kind:'sales',local:9100 + Number(d)},
        body:{ ...first.body, requestId:d.repeat(32), ref:'PT1'+d.repeat(32),
          shiftId: d === '3' ? 'turno-anterior' : first.body.shiftId },
      }));
      replica.dirty = true;
      localStorage.setItem(k,JSON.stringify(replica));
    }, {k:key,cash});
    await reload();
    await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).conflictStatus === 409, key);
    await page.locator('[data-pos-sync]').click();
    page.once('dialog', d => d.accept());
    const oldBackup = page.waitForEvent('download');
    await btn('Revisar movimiento de otro turno').click();
    assert.equal((await oldBackup).suggestedFilename(), 'point-pendientes.json');
    await page.waitForFunction((k) => {
      const s = JSON.parse(localStorage.getItem(k));
      return !s.queue.length && !s.dirty && !s.conflict;
    }, key);
    assert.deepEqual(sales.slice(-2).map(s => s.requestId), ['3'.repeat(32), '4'.repeat(32)]);
    assert.equal((await state()).state.branches[0].sales[0].ref, 'PT1' + '4'.repeat(32));
    await page.locator('nav a[href="#recompensas"]').click();
    const identify = async () => {
      await btn('Consultar y canjear').click();
      await page.getByLabel('Celular o QR personal').fill('5512341122');
      await btn('Buscar Wallet').click();
      await btn('Confirmar canje').waitFor();
    };
    await identify();
    branch.rewardRule = { ...branch.rewardRule, threshold: 4, version: 'regla-2' };
    await btn('Confirmar canje').click();
    await page
      .getByRole('alert')
      .filter({ hasText: /No se autorizó el canje/ })
      .waitFor();
    await page.waitForFunction(
      (k) => JSON.parse(localStorage.getItem(k)).state.branches[0].rewardRule.version === 'regla-2',
      key,
    );
    assert.equal((await state()).state.branches[0].products[0].stock, 12);
    assert.equal(gifts[0].productId, 5);
    assert.equal(gifts[0].ruleVersion, 'regla-1');
    assert.equal(gifts[0].points, 2);
    await identify();
    await btn('Confirmar canje').click();
    await page
      .getByRole('alert')
      .filter({ hasText: /Canje pendiente de verificación/ })
      .waitFor();
    await reload();
    await btn('Verificar canje').click();
    await page.getByText(/Entrega 1 × Café confirmado por 4 pts/).waitFor();
    assert.deepEqual(gifts[1], gifts[2]);
    assert.equal(gifts[2].ruleVersion, 'regla-2');
    assert.equal((await state()).state.branches[0].products[0].stock, 11);
    assert.equal((await state()).state.branches[0].gifts.length, 1);
    assert.deepEqual(errors, []);
    console.log(
      'OK · reinicio, cuota agotada, terminal, cola de 501 líneas, cambio de regalo y canje único.',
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
