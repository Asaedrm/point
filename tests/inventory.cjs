// Run after bun run build:point. Use only a fresh browser context with demo records.
const { chromium } = require('playwright-core');
const { readFile } = require('node:fs/promises');
const { resolve, sep } = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1320, height: 840 },
      serviceWorkers: 'block',
      locale: 'es-MX',
    });
    const errors = [];
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => errors.push(e.message));
    const root = resolve('dist/point/browser');
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (url.origin !== 'http://localhost:4200' || !file.startsWith(root + sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    const inventory = page.locator('point-inventory');
    const field = (label) => inventory.getByLabel(label, { exact: true });
    const button = (name) => inventory.getByRole('button', { name });
    const sold = () =>
      inventory.evaluate(async (list) => {
        await new Promise(requestAnimationFrame);
        return Array.from(list.querySelectorAll('tbody .sold'), (cell) => parseInt(cell.innerText, 10));
      });
    const expectOrder = async (direction) => {
      const counts = await sold();
      assert.ok(counts.length > 1);
      assert.deepEqual(
        counts,
        [...counts].sort((a, b) => direction * (a - b)),
      );
    };
    const total = async () => (await sold()).reduce((n, m) => n + m, 0);
    const capture = async (name) => {
      if (process.env.POINT_INVENTORY_PREVIEW)
        await page.screenshot({ path: '.tools/inventory-' + name + '.png' });
    };
    await page.goto('http://localhost:4200/?demo=1#inventario');
    await field('Orden de productos').selectOption('most');
    await expectOrder(-1);
    await page.evaluate(() => document.fonts.ready);
    await capture('desktop');
    const [report] = await Promise.all([page.waitForEvent('download'), button('Informe PDF').click()]);
    if (process.env.POINT_INVENTORY_PREVIEW) await report.saveAs('.tools/inventory-sample.pdf');
    assert.match(report.suggestedFilename(), /^inventario-[0-9]{8}\.pdf$/);
    const { PDFDocument } = require('pdf-lib');
    assert.equal((await PDFDocument.load(await readFile(await report.path()))).getPageCount(), 2);
    await field('Categoría').selectOption({ label: 'Bebidas' });
    const drinks = await total();
    await button(/^Viernes/).click();
    const friday = await total();
    assert.ok(friday > 0 && friday < drinks);
    await button(/^12:00/).click();
    const noon = await total();
    assert.ok(noon < friday, JSON.stringify({ drinks, friday, noon }));
    await capture('selected');
    await field('Orden de productos').selectOption('least');
    await expectOrder(1);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Exportar' }).click(),
    ]);
    const csv = (await readFile(await download.path(), 'utf8')).split('\r\n');
    assert.match(csv.shift(), /Unidades netas.*30 días.*Viernes.*12:00/);
    assert.ok(csv.every((line) => line.includes('"Bebidas"')));
    assert.deepEqual(
      csv.map((line) => +line.split('"').at(-2)),
      await sold(),
    );
    await button('Quitar filtro de día y hora').click();
    assert.equal(await total(), drinks);
    await field('Periodo de ventas').selectOption({ label: 'Últimos 7 días' });
    assert.ok((await total()) < drinks);
    await field('Buscar').fill('No existe');
    await button('Quitar filtros').click();
    assert.equal((await sold()).length, 20);
    await field('Buscar').fill('lacteos');
    await field('Existencias').selectOption('low');
    await inventory.getByText('Leche entera 1 L').waitFor();
    await field('Buscar').fill('');
    await field('Existencias').selectOption('');
    await field('Orden de productos').selectOption('most');
    for (const width of [1024, 820, 390, 320]) {
      await page.setViewportSize({ width, height: 860 });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'overflow ' + width,
      );
      await capture(width);
    }
    await page.setViewportSize({ width: 1320, height: 840 });
    await field('Categoría').selectOption({ label: 'Bebidas' });
    await button(/^Viernes/).click();
    await page.getByRole('button', { name: 'Sucursal Centro' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /Sucursal Norte/ })
      .click();
    await page.locator('header').getByRole('button', { name: 'Sucursal Norte' }).waitFor();
    assert.equal(await field('Categoría').inputValue(), '');
    assert.equal(await button('Quitar filtro de día y hora').count(), 0);
    const edit = page.getByRole('dialog');
    const input = (k) => edit.locator('[name="' + k + '"]');
    for (const [name, code, category] of [
      ['Leche deslactosada', '22301', 'Lácteos'],
      ['Producto especial', '22302', 'Sin categoría'],
    ]) {
      await page.getByRole('button', { name: 'Nuevo producto' }).click();
      await input('name').fill(name);
      await input('code').fill(code);
      await input('price').fill('20');
      if (category === 'Lácteos') {
        await edit.getByRole('button', { name: 'Usar Lácteos' }).click();
        await edit.getByRole('button', { name: 'Usar Lácteos' }).waitFor({ state: 'detached' });
        assert.equal(await input('category').inputValue(), 'Lácteos');
      }
      await edit.getByRole('button', { name: 'Guardar producto' }).click();
      await inventory
        .locator('tr')
        .filter({ hasText: name })
        .getByText(category, { exact: true })
        .waitFor();
    }
    await button('Asignar categoría').click();
    for (const name of ['Leche deslactosada', 'Producto especial'])
      await field('Seleccionar ' + name).check();
    await field('Nueva categoría').fill('  bEBiDAS  ');
    await button('Aplicar a 2 productos').click();
    for (const name of ['Leche deslactosada', 'Producto especial'])
      await inventory
        .locator('tr')
        .filter({ hasText: name })
        .getByText('Bebidas', { exact: true })
        .waitFor();
    await page.reload();
    await field('Categoría').selectOption({ label: 'Bebidas' });
    await inventory.getByText('Producto especial').waitFor();
    await inventory.getByText('Leche deslactosada').waitFor();
    assert.deepEqual(errors, []);
    console.log('OK inventario, gráficos, filtros, CSV y cambio de sucursal');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
