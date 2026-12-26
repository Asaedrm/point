const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
const { PDFDocument } = require('pdf-lib');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1280, height: 810 } });
  p.setDefaultTimeout(5000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const hit = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const go = async (page) => {
    await p.goto('http://localhost:4200/#' + page);
    await p.locator('nav a.selected[href="#' + page + '"]').waitFor({ state: 'attached' });
  };
  const read = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')).branches[0]);
  const shot = async (name) => {
    if (process.env.POINT_SHOTS)
      await p.screenshot({
        path: process.env.POINT_SHOTS + '/' + name + '.png',
        animations: 'disabled',
      });
    assert.ok(
      await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('dialog[open]')].every(
            (d) => d.scrollWidth <= d.clientWidth + 1,
          ),
      ),
      name,
    );
  };
  const download = async (name) => {
    const wait = p.waitForEvent('download');
    await hit('Descargar PDF');
    const path = await (await wait).path();
    const bytes = fs.readFileSync(path);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
    if (process.env.POINT_SHOTS) fs.copyFileSync(path, process.env.POINT_SHOTS + '/' + name + '.pdf');
  };
  const scan = async (target) => {
    const el = p.locator(target);
    await el.fill('7501000000012');
    await el.press('Enter');
  };
  try {
    await go('vender');
    await p.locator('.star').first().click();
    await p.reload();
    await hit('Favoritos');
    await p.locator('.categories [aria-pressed=true]').waitFor();
    assert.equal(await p.locator('.item').count(), 1);
    await p.locator('.item').first().click();
    await scan('.pos input');
    await hit('Cotizar');
    await hit('Guardar cotización');
    const doc = (await read()).quotes[0];
    assert.equal(doc.total, 4000);
    assert.equal((await read()).products[0].stock, 62);
    await download('web-cotizacion');
    await hit('Cerrar');
    await go('cotizaciones');
    await p.reload();
    await p.locator('.quote-row').first().click();
    await hit('Pasar a venta');
    await hit('Cargar en Vender');
    await p.locator('.cart .total').getByText('$40.00').waitFor();
    await p.keyboard.press('F4');
    await p.locator('[name=tender]').fill('40');
    await hit('Confirmar cobro');
    await hit('Listo');
    await go('ventas');
    await hit('#9001');
    await hit('Repetir venta');
    await hit('Cargar en Vender');
    await p.locator('.cart .total').getByText('$40.00').waitFor();
    assert.equal((await read()).products[0].stock, 60);
    await go('conteo');
    await scan('.tools input');
    await scan('.tools input');
    await p.reload();
    await p.locator('.stock article').first().waitFor();
    assert.equal((await read()).stocktake[0].qty, 2);
    await hit('Revisar conteo');
    await hit('Confirmar conteo');
    assert.equal((await read()).products[0].stock, 2);
    assert.equal((await read()).products[1].stock, 4);
    await go('etiquetas');
    await scan('.tools input');
    await hit('Vista previa');
    await shot('web-etiquetas');
    await download('web-etiquetas');
    await go('vender');
    await scan('.pos input');
    await scan('.pos input');
    await p.locator('.cart .total').getByText('$40.00').waitFor();
    await p.setViewportSize({ width: 375, height: 760 });
    await go('inventario');
    await p.locator('header .quick-sell').click();
    await p.locator('.show-cart').filter({ hasText: '$40.00' }).waitFor();
    for (const w of [320, 375, 768, 1280, 1920]) {
      await p.setViewportSize({ width: w, height: 780 });
      for (const name of ['conteo', 'etiquetas', 'cotizaciones', 'vender']) {
        await go(name);
        await shot(name + '-' + w);
        if (name === 'cotizaciones') {
          await p.locator('.quote-row').first().click();
          await shot('folio-' + w);
          await hit('Cerrar');
        }
      }
    }
    assert.deepEqual(errors, []);
    console.log(
      'OK · Favoritos, cotización y PDF, cobro, repetición, conteo reanudado, etiquetas y acceso a venta.',
    );
  } catch (err) {
    console.log(errors, (await p.locator('body').innerText()).slice(-340));
    if (process.env.POINT_SHOTS) await p.screenshot({ path: process.env.POINT_SHOTS + '/failure.png' });
    throw err;
  } finally {
    await browser.close();
  }
})();
