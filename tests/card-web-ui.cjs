const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/pos/'))
      console.log('HTTP', r.status(), new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(16000);
  const password = randomBytes(20).toString('hex');
  const btn = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const nav = (id) => page.locator('nav a[href="#' + id + '"]').click();
  const dialog = page.locator('point-app > dialog[open]');
  const field = (k, v) => {
    const index = { packName0: 0, packCode0: 2, packPrice0: 3, returned0: 0, paid0: 1 }[k];
    if (index != null) return dialog.locator('.set input').nth(index).fill(v);
    return page
      .locator('[name="' + k + '"]')
      .last()
      .fill(v);
  };
  const done = () => dialog.waitFor({ state: 'hidden' });
  const idle = () =>
    page.waitForFunction(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      if (!key) return false;
      const db = JSON.parse(localStorage.getItem(key));
      if (db.conflict) throw Error(db.conflict);
      return !db.dirty && !db.queue.length && !db.counterPending;
    });
  const login = async (login, register = false) => {
    if (register) await btn('Crear un negocio');
    const fields = { tenant: 'fase5', login, password };
    if (register) Object.assign(fields, { owner: 'Ana', branchName: 'Centro' });
    for (const [k, v] of Object.entries(fields))
      await page.locator('.pos-entry [name="' + k + '"]').fill(v);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
  };
  const scan = async (code) => {
    const search = page.locator('.pos input').first();
    await search.fill(code);
    await search.press('Enter');
  };
  const narrow = async (name) => {
    if (process.env.CARD_CAPTURE) {
      await page.locator('.toast').waitFor({ state: 'hidden' });
      await page.screenshot({ path: process.env.CARD_CAPTURE + '/' + name + '-escritorio.png' });
    }
    await page.setViewportSize({ width: 320, height: 740 });
    await page.waitForFunction(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        Array.from(document.querySelectorAll('dialog[open]')).every(
          (d) => d.scrollWidth <= d.clientWidth + 1,
        ),
    );
    if (process.env.CARD_CAPTURE) {
      await page.setViewportSize({ width: 410, height: 920 });
      await page.screenshot({ path: process.env.CARD_CAPTURE + '/' + name + '.png' });
    }
    await page.setViewportSize({ width: 1280, height: 840 });
  };
  try {
    await page.goto(origin);
    await login('ana', true);
    await idle();
    await nav('cajas');
    await btn('Abrir caja');
    await field('cash', '100');
    await dialog.locator('.primary').click();
    await done();
    await idle();
    await nav('vender');
    await nav('inventario');
    await btn('Nuevo producto');
    for (const [k, v] of Object.entries({
      name: 'Café de olla',
      code: '1111',
      price: 40,
      cost: 16,
      stock: 20,
      min: 1,
    }))
      await field(k, String(v));
    await btn('Guardar producto');
    await done();
    await idle();
    await nav('vender');
    await scan('1111');
    await page.keyboard.press('F4');

    await field('tender', '15');
    await btn('Completar con tarjeta');
    await narrow('mixto');
    await btn('Cobrar $25.00 con tarjeta');
    await dialog.getByText(/Orden Point/).waitFor();
    await btn('Listo');
    await idle();
    await nav('cajas');
    await btn('Cobros con Point');
    const panel = page.locator('pt-card-ledger');
    await panel.getByText('Sin cotejar').click();
    await panel.getByLabel('Folio del depósito').fill('DEMO-15');
    await field('fee', '1');
    await field('net', '24');
    await narrow('deposito');
    await btn('Confirmar cotejo');
    await panel.getByText('Cotejado · DEMO-15').waitFor();
    assert.deepEqual(errors, []);
    console.log('OK · Chrome 1280 y 320 px, efectivo, cargo por la diferencia y cotejo.');
  } catch (err) {
    console.error(
      await page
        .locator('body')
        .innerText()
        .then((x) => x.slice(-780)),
    );
    console.error(errors);
    throw err;
  } finally {
    await browser.close();
  }
})();
