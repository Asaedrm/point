const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const catalog = require('../mobile/assets/catalog.json');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1280, height: 810 } });
  if (process.argv[2]) {
    const { resolve } = require('node:path');
    const { existsSync } = require('node:fs');
    const root = resolve(process.argv[2]);
    await p.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const path = resolve(root, url.pathname.slice(1) || 'index.html');
      return url.origin === 'http://localhost:4200' && path.startsWith(root + '/') && existsSync(path)
        ? route.fulfill({ path })
        : route.abort();
    });
  }
  p.setDefaultTimeout(5800);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const get = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')));
  const store = async () => (await get()).branches[0];
  const button = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const field = (name) => p.locator('dialog[open] [name="' + name + '"]');
  const enter = async () => {
    await p.locator('.pos input').fill(catalog[0].code);
    await p.keyboard.press('Enter');
  };
  const visit = async (page) => {
    await p.goto('http://localhost:4200/#' + page);
    await p.locator('nav [aria-current=page][href="#' + page + '"]').waitFor({ state: 'attached' });
  };
  const staff = async (name) => {
    await p.locator('dialog[open] .staff-option').filter({ hasText: name }).click();
  };
  const shot = async (name) => {
    if (process.env.POINT_SHOTS)
      await p.screenshot({ path: process.env.POINT_SHOTS + '/' + name + '.png' });
    assert.ok(
      await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('dialog[open]')].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
      ),
      name,
    );
  };
  try {
    await visit('equipo');
    await button('Editar a Omar Luna');
    await p.locator('dialog[open] [data-permission="branchSales"]').uncheck();
    await button('Guardar empleado');
    await p.locator('button.profile').click();
    await staff('Omar Luna');
    await p.waitForURL('**/#vender');
    await p.goto('http://localhost:4200/#inicio');
    await p.waitForURL('**/#vender');
    assert.equal(await p.locator('nav [href="#inicio"]').count(), 0);
    await p.locator('button.profile').click();
    await staff('Ana Martínez');
    await visit('promociones');
    await button('Nueva promoción');
    await field('promo').fill('Dúo de refrescos');
    await field('product').selectOption({ label: catalog[0].name });
    await field('percent').fill('25');
    await field('min').fill('2');
    await button('Guardar promoción');
    await visit('vender');
    const cash = (await store()).boxes[0].cash;
    await enter();
    await enter();
    const total = p.locator('.cart .total strong');
    await total.filter({ hasText: '$30.00' }).waitFor();
    await button('Quitar unidad');
    await total.filter({ hasText: '$20.00' }).waitFor();
    await enter();
    await shot('descuento');
    await button('Apartar');
    await field('deposit').fill('5');
    await shot('anticipo');
    await button('Confirmar apartado');
    await button('Listo');
    assert.equal((await store()).products[0].stock, 60);
    assert.equal((await store()).boxes[0].cash, cash + 500);
    assert.equal((await store()).sales.length, 0);
    await p.reload();
    await p.locator('button.profile').click();
    await staff('Sofía Cruz');
    await visit('apartados');
    await p.locator('button.reserve-row').waitFor();
    await shot('apartados');
    await p.setViewportSize({ width: 320, height: 620 });
    await shot('apartados-320');
    await p.locator('button.reserve-row').click();
    await field('deposit').fill('10');
    await shot('abono-320');
    await button('Registrar abono');
    assert.equal((await store()).layaways[0].paid, 1500);
    await p.setViewportSize({ width: 1280, height: 810 });
    await p.locator('button.reserve-row').click();
    await p.getByRole('button', { name: /Usar saldo completo/ }).click();
    await shot('liquidacion');
    await button('Liquidar y entregar');
    await p.getByText('Ahorro en promociones').waitFor();
    await shot('ticket');
    await button('Listo');
    const b = await store();
    assert.equal(b.layaways[0].status, 'Liquidado');
    assert.equal(b.sales[0].deposit, 1500);
    assert.equal(b.sales[0].total, 3000);
    assert.equal(b.boxes[0].cash, cash + 3000);
    assert.equal(b.products[0].stock, 60);
    assert.equal(b.sales[0].sellerId, '3');
    await p.locator('button.profile').click();
    await staff('Ana Martínez');
    await visit('vender');
    await enter();
    await button('Apartar');
    await field('deposit').fill('2');
    await button('Confirmar apartado');
    await button('Cancelar apartado');
    await button('Confirmar cancelación');
    assert.equal((await store()).products[0].stock, 60);
    assert.equal((await store()).boxes[0].cash, cash + 3000);
    await p.locator('button.profile').click();
    await staff('Sofía Cruz');
    await p.goto('http://localhost:4200/#equipo');
    await p.locator('.pos input').waitFor();
    assert.equal(await p.locator('nav [href="#equipo"]').count(), 0);
    await enterTicket();
    await button('Solicitar autorización');
    await p.locator('dialog[open]').getByRole('button', { name: 'Cambiar operador' }).click();
    await staff('Ana Martínez');
    await button('Revisar');
    await button('Aprobar');
    await p.locator('button.profile').click();
    await staff('Sofía Cruz');
    await enterTicket();
    await button('Todo');
    await button('Confirmar devolución · 2 uds.');
    await button('Listo');
    assert.equal((await get()).requests[0].status, 'Usada');
    assert.equal((await store()).products[0].stock, 62);
    assert.equal((await store()).boxes[0].cash, cash);
    await p.addInitScript(() => {
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = {
        async invoke(cmd, args) {
          if (cmd === 'save_invoice') {
            window.invoice = args;
            return 'factura-demo-' + args.number + '.pdf';
          }
        },
      };
    });
    await p.reload();
    await visit('ventas');
    await button('#9000');
    await button('Facturar ticket');
    await button('Generar y descargar PDF');
    await p.getByText(/Guardado en Descargas/).waitFor();
    const invoice = await p.evaluate(() => window.invoice);
    const doc = await PDFDocument.load(new Uint8Array(invoice.pdf));
    assert.match(doc.getTitle(), /Sin validez fiscal/);
    assert.deepEqual(errors, []);
    console.log(
      'Fase 3 OK · Descuento por volumen, apartado, abono, entrega, cancelación, autorización, reembolso y PDF hacia Tauri.',
    );
  } catch (e) {
    console.error(errors, (await p.locator('body').innerText()).slice(-700));
    if (process.env.POINT_SHOTS) await p.screenshot({ path: process.env.POINT_SHOTS + '/error.png' });
    throw e;
  } finally {
    await browser.close();
  }
  async function enterTicket() {
    await visit('ventas');
    assert.equal(await p.getByRole('button', { name: '#8999', exact: true }).count(), 0);
    await button('#9001');
    await button('Devolver o cambiar');
  }
})();
