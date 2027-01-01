const { chromium } = require('playwright-core');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');

(async () => {
  const origin = process.env.POINT_BULK_LOCAL;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const code = '7501234567893';
  const item = { name: 'Café de prueba 500 ml', code, category: 'Bebidas' };
  const field = (page, name) => page.locator('dialog[open] [name="' + name + '"]');
  const open = async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
    });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Crear un negocio' }).click();
    for (const [key, value] of Object.entries({
      tenant: 'cata-' + randomBytes(6).toString('hex'),
      login: 'ana',
      password: randomBytes(20).toString('hex'),
      branchName: 'Centro',
      owner: 'Ana',
    }))
      await page.locator('.pos-entry [name="' + key + '"]').fill(value);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
    await page.locator('nav a[href="#inventario"]').click();
    await page.getByRole('button', { name: 'Nuevo producto', exact: true }).first().click();
    return page;
  };
  const response = (page, path) =>
    page.waitForResponse((r) => r.url().endsWith('/api/pos/' + path) && r.request().method() === 'POST');
  const contribute = async () => {
    const page = await open();
    const consent = field(page, 'shareCatalog');
    const name = field(page, 'name');
    const presentation = field(page, 'presentation');
    await name.fill('Café de prueba 500ml');
    assert.equal(await name.inputValue(), 'Café de prueba 500ml');
    assert.equal(await presentation.inputValue(), '');
    await name.blur();
    await page.waitForFunction(
      () => document.querySelector('dialog[open] [name=presentation]')?.value === '500 ml',
    );
    assert.equal(await name.inputValue(), 'Café de prueba');
    assert.equal(await presentation.inputValue(), '500 ml');
    const longName = 'Café '.padEnd(143, 'X');
    await name.fill(longName);
    await page.locator('#productLength').filter({ hasText: '150 / 150' }).waitFor();
    assert.equal(await name.inputValue(), longName);
    const dialog = page.locator('dialog[open]');
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
    await page.locator('dialog[open]').getByRole('button', { name: 'Generar', exact: true }).click();
    await page.waitForFunction(() => !!document.querySelector('dialog[open] [name=code]')?.value);
    assert.match(await field(page, 'code').inputValue(), /^2\d{12}$/);
    assert.equal(await consent.count(), 0);
    for (const [k, v] of Object.entries({ ...item, price: '19', cost: '7', stock: '12' })) {
      await field(page, k).fill(v);
    }
    assert.equal(await consent.isChecked(), false);
    assert.match(await page.locator('#catalogTerms').innerText(), /correcciones\s+ortográficas/);
    await consent.check();
    await presentation.fill('600 ml');
    await page.waitForFunction(
      () => document.querySelector('dialog[open] [name=shareCatalog]')?.checked === false,
    );
    assert.equal(await consent.isChecked(), false);
    await presentation.fill('500 ml');
    assert.equal(await consent.isChecked(), false);
    await consent.check();
    const saved = response(page, 'products');
    await page.locator('dialog[open]').getByRole('button', { name: 'Guardar producto' }).click();
    const r = await saved;
    assert.ok(r.ok(), 'alta de producto');
    const body = r.request().postDataJSON();
    assert.equal(body.shareCatalog, true);
    assert.equal(body.name, item.name);
    assert.equal('presentation' in body, false);
    await page.close();
  };
  try {
    await contribute();
    const observer = await open();
    const catalog = observer.locator('pt-global-catalog');
    await catalog.locator('summary').click();
    const query = async (q) => {
      await catalog.locator('input[type=search]').fill(q);
      const result = response(observer, 'global-catalog');
      await catalog.locator('button.primary').click();
      const r = await result;
      assert.equal(r.status(), 200);
      assert.equal(r.request().postDataJSON().query, q);
      return r.json();
    };
    assert.deepEqual(await query(code), { products: [] });
    assert.deepEqual(await query('Producto '.padEnd(150, 'X')), { products: [] });
    await contribute();
    assert.deepEqual(await query('cafe de prueba 600'), { products: [] });
    assert.deepEqual(await query('cafe de prueba 0,5 L'), { products: [item] });
    await catalog.locator('.results button').click();
    await observer.waitForFunction(() => !!document.querySelector('dialog[open] [name=code]')?.value);
    for (const [key, value] of Object.entries({ ...item, name: 'Café de prueba', presentation: '500 ml' }))
      assert.equal(await field(observer, key).inputValue(), value);
    for (const key of ['price', 'stock', 'cost'])
      assert.equal(Number(await field(observer, key).inputValue()), 0);
    assert.equal(await field(observer, 'shareCatalog').isChecked(), false);
    console.log('OK · tres negocios aislados · consentimiento · internos · presentación · privacidad');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
