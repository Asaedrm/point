// Run after building Point. All pages use a disposable profile and local assets.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { resolve, sep } = require('node:path');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 850 },
      serviceWorkers: 'block',
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(6000);
    const root = resolve(process.env.POINT_BUILD || 'dist/point/browser');
    const connected = !!process.env.POINT_BULK_LOCAL;
    const origin = connected ? process.env.POINT_BULK_LOCAL : 'http://localhost:4200';
    if (connected) assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    if (!connected)
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
        return url.origin === origin && path.startsWith(root + sep)
          ? route.fulfill({ path })
          : route.abort();
      });
    const button = (name) => page.getByRole('button', { name, exact: true }).first().click();
    const field = (name, value) => page.locator('dialog[open] [name="' + name + '"]').fill(value);
    const idle = async () => {
      if (connected)
        await page.waitForFunction(
          () => {
            const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
            if (!key) return false;
            const db = JSON.parse(localStorage.getItem(key));
            if (db.conflict) throw Error(db.conflict + ' ' + db.queue[0]?.path);
            return !db.dirty && !db.queue.length;
          },
          undefined,
          { timeout: 15000 },
        );
    };
    const shop = async () => {
      await idle();
      return page.evaluate(() => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
        const state = key
          ? JSON.parse(localStorage.getItem(key)).state
          : JSON.parse(localStorage.getItem('point.demo.1'));
        return state.branches[0];
      });
    };
    const scan = async (value) => {
      await page.locator('.pos input').first().fill(value);
      await page.keyboard.press('Enter');
    };
    const capture = async (name) => {
      if (process.env.POINT_PREVIEW)
        await page
          .locator('dialog[open]')
          .first()
          .screenshot({ path: process.env.POINT_PREVIEW + '/' + name + '.png' });
    };
    if (connected) {
      await page.goto(origin);
      await button('Crear un negocio');
      for (const [name, value] of Object.entries({
        tenant: 'medidas',
        login: 'ana',
        password: require('node:crypto').randomBytes(20).toString('hex'),
        owner: 'Ana',
        branchName: 'Centro',
      }))
        await page.locator('.pos-entry [name="' + name + '"]').fill(value);
      await page.locator('.pos-entry .primary').click();
      await page.locator('[data-pos-sync]').waitFor();
      await idle();
      await page.locator('nav a[href="#cajas"]').click();
      await button('Abrir caja');
      await field('cash', '50');
      await page.locator('dialog[open] .primary').click();
      await idle();
      await page.locator('nav a[href="#inventario"]').click();
    } else await page.goto(origin + '/?demo=1#inventario');
    await page.keyboard.press('F1');
    await page
      .locator('dialog[open] .quick-guide')
      .getByText(/El producto no aparece/)
      .waitFor();
    await page.locator('select[name=helpTopic]').selectOption('bulk');
    await page
      .locator('.quick-guide')
      .getByText(/375 gramos/)
      .waitFor();
    if (connected) {
      await button('Pedir ayuda');
      await page.locator('dialog[open] point-support [name=subject]').waitFor();
      assert.equal(await page.locator('point-support [name=category]').inputValue(), 'bulk');
      assert.equal(new URL(page.url()).origin, origin);
      assert.equal(page.context().pages().length, 1);
    }
    await capture('ayuda');
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    for (const name of ['Bolsa sin código', 'Arroz a granel']) {
      await button('Nuevo producto');
      await field('name', name);
      if (name.startsWith('Arroz'))
        await page.locator('select[name=unit]').selectOption({ label: 'A granel · Kilogramo (kg)' });
      await field('cost', '30');
      await field('price', '79.90');
      await field('stock', name.startsWith('Arroz') ? '1.250' : '2');
      await field('min', '1');
      if (name.startsWith('Arroz')) await capture('producto');
      await button('Guardar producto');
      await page.locator('dialog[open]').waitFor({ state: 'hidden' });
      await idle();
    }
    assert.deepEqual(
      (await shop()).products.slice(0, 2).map((p) => p.code),
      ['', ''],
    );
    await page.getByLabel('Existencias', { exact: true }).selectOption('uncoded');
    await page.waitForFunction(() => document.querySelectorAll('point-inventory tbody tr').length === 2);
    assert.equal(await page.locator('point-inventory tbody tr').count(), 2);
    await page.locator('nav a[href="#vender"]').click();
    await scan('Arroz a granel');
    await button('g');
    await field('measure', '1300');
    await button('Agregar al ticket');
    await page.getByText('La cantidad supera las existencias disponibles.').waitFor();
    await field('measure', '375');
    await page.locator('.measured-total').getByText('$29.96').waitFor();
    await capture('granel');
    await page.setViewportSize({ width: 320, height: 680 });
    assert.ok(await page.locator('dialog[open]').evaluate((d) => d.scrollWidth <= d.clientWidth));
    await capture('granel-movil');
    await page.setViewportSize({ width: 1280, height: 850 });
    await button('Agregar al ticket');
    await button('Cambiar cantidad de Arroz a granel');
    assert.equal(await page.locator('[name=measure]').inputValue(), '0.375');
    await button('Actualizar cantidad');
    await page.keyboard.press('F4');
    await field('tender', '30');
    await button('Confirmar cobro');
    await button('Listo');
    const after = await shop();
    assert.equal(after.sales[0].total, 2996);
    assert.equal(after.products.find((p) => p.unit === 'kg').stock, 875);
    await scan(after.sales[0].ref);
    await button('Todo');
    await page.locator('pt-return-panel [type=number]').fill('0.125');
    await capture('reembolso');
    await button('Confirmar devolución · 0.125 kg');
    await button('Listo');
    assert.equal((await shop()).products.find((p) => p.unit === 'kg').stock, 1000);
    await scan(after.sales[0].ref);
    await button('Lo pendiente');
    await button('Confirmar devolución · 0.25 kg');
    await button('Listo');
    assert.equal((await shop()).products.find((p) => p.unit === 'kg').stock, 1250);
    assert.equal(
      (await shop()).sales[0].refunds.reduce((sum, r) => sum + r.total, 0),
      2996,
    );
    await page.locator('nav a[href="#inventario"]').click();
    await page
      .locator('tr')
      .filter({ hasText: 'Arroz a granel' })
      .getByRole('button', { name: 'Sin código' })
      .click();
    await button('Generar');
    await page.waitForFunction(() => document.querySelector('dialog[open] [name=code]')?.value);
    const code = await page.locator('dialog[open] [name=code]').inputValue();
    assert.match(code, /^2\d{12}$/);
    await button('Guardar producto');
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    await idle();
    await page.reload();
    await page.locator('nav a[href="#vender"]').click();
    await scan(code);
    await field('measure', '0.5');
    await button('Agregar al ticket');
    await page.locator('.cart .total').getByText('$39.95').waitFor();
    assert.deepEqual(errors, []);
    console.log('OK · Alta sin código, granel, venta, devolución parcial, código generado y lectura');
  } finally {
    await browser.close();
  }
})();
