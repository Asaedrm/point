// Run with node tests/labels.cjs after building the POS. All requests use local files.
const { chromium } = require('playwright-core');
const { PDFDocument } = require('pdf-lib');
const { resolve, sep } = require('node:path');
const { readFile } = require('node:fs/promises');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      serviceWorkers: 'block',
    });
    const errors = [];
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => errors.push(e.message));
    const root = resolve(process.env.POINT_LABELS_BUILD || 'dist/point/browser');
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (url.origin !== 'http://localhost:4200' || !file.startsWith(root + sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    const go = (name) => page.goto('http://localhost:4200/?demo=1#' + name);
    const button = (name) => page.getByRole('button', { name, exact: true }).click();
    const field = (name) => page.locator('dialog[open] [name=' + name + ']');
    const shot = async (name) => {
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('dialog[open]')].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
        ),
        name,
      );
      if (process.env.POINT_SHOTS)
        await page.screenshot({ path: resolve(process.env.POINT_SHOTS, name + '.png') });
    };
    const name = 'Arroz integral a granel';
    await go('inventario');
    await button('Nuevo producto');
    await field('name').fill(name);
    await field('unit').selectOption('kg');
    for (const [key, value] of Object.entries({
      stock: '1.25',
      price: '79.90',
      cost: '48',
      min: '0.25',
    })) {
      await field(key).fill(value);
    }
    await button('Guardar producto');
    await go('etiquetas');
    const row = page.locator('point-stocktake article').filter({ hasText: name });
    await row.getByText('Sin código', { exact: false }).waitFor();
    assert.equal(await row.locator('input').count(), 0);
    await row.getByRole('button', { name: 'Asignar código' }).click();
    await button('Generar');
    await page.waitForFunction(() => document.querySelector('dialog[open] [name=code]')?.value);
    const code = await field('code').inputValue();
    assert.match(code, /^2\d{12}$/);
    await button('Guardar producto');
    const scan = async () => {
      const input = page.locator('point-stocktake .tools input');
      await input.fill(code);
      await input.press('Enter');
    };
    await scan();
    await button('Vista previa');
    const preview = page.locator('dialog[open] .paper');
    await page.getByLabel('Encabezado opcional').fill('Mercado La Ronda');
    await preview.getByText('Mercado La Ronda').waitFor();
    await preview.getByText('$79.90 / kg').waitFor();
    await shot('a4');
    await page.getByLabel('Formato').selectOption('thermal');
    await page.getByLabel('Precio de venta').uncheck();
    await preview.getByText('$79.90 / kg').waitFor({ state: 'detached' });
    await page.locator('dialog[open] .paper.thermal').waitFor();
    assert.doesNotMatch(await preview.textContent(), /\$79\.90/);
    for (const width of [1280, 820, 390, 320]) {
      await page.setViewportSize({ width, height: 840 });
      await shot('rollo-' + width);
    }
    const [download] = await Promise.all([page.waitForEvent('download'), button('Descargar PDF')]);
    const doc = await PDFDocument.load(await readFile(await download.path()));
    assert.equal(doc.getPageCount(), 1);
    assert.equal(Math.round((doc.getPage(0).getWidth() * 25.4) / 72), 58);
    await go('conteo');
    await scan();
    await page.getByText(/Indica la cantidad en kg/).waitFor();
    const count = page.getByLabel('Conteo de ' + name);
    assert.equal(await count.inputValue(), '');
    await count.fill('1.124');
    await count.press('Enter');
    await row.getByText('-0.126 kg').waitFor();
    await shot('conteo');
    await button('Revisar conteo');
    await page.getByText('1.25 kg → 1.124 kg').waitFor();
    await shot('diferencias');
    await button('Confirmar conteo');
    await row.getByText(/Stock 1.124 kg/).waitFor();
    assert.deepEqual(errors, []);
    console.log('OK · Alta sin código, EAN-13, etiquetas A4 y térmica, PDF y conteo a granel.');
  } finally {
    await browser.close();
  }
})();
