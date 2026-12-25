const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const button = (name) => page.getByRole('button', { name, exact: true }).click();
  const input = (name) => page.locator('dialog[open] [name="' + name + '"]');
  const shop = () => page.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')).branches[0]);
  const capture = async (name) => {
    if (process.env.POINT_SHOTS)
      await page.screenshot({ path: process.env.POINT_SHOTS + '/' + name + '.png', fullPage: true });
  };
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  };
  const go = async (pageName) => {
    await page.goto((process.env.POINT_ORIGIN || 'http://localhost:4200/') + '#' + pageName);
    await page.locator('point-operations').waitFor();
  };
  try {
    await go('compras');
    await button('Nuevo proveedor');
    await input('supplierName').fill('Solo para pruebas');
    await button('Guardar proveedor');
    await button('Pedir a Solo para pruebas');
    await input('product').fill('7501000000012');
    await input('product').press('Enter');
    await page.getByLabel('Cantidad').first().fill('7');
    await page.getByLabel('Costo unitario').first().fill('15.25');
    await page.getByRole('button', { name: /Leche entera/ }).click();
    await page.locator('.draft').filter({ hasText: 'Leche entera' }).getByLabel('Cantidad').fill('2');
    await capture('nuevo-pedido');
    await button('Guardar pedido');
    assert.equal((await shop()).operations.orders[0].total, 14665);
    await page.reload();
    await page.locator('.purchase').first().waitFor();
    await capture('compras');
    await page.locator('.purchase').first().click();
    await button('Recibir mercancía');
    const branch = await shop();
    assert.equal(branch.products[0].stock, 69);
    assert.equal(branch.products[0].cost, 1525);
    assert.equal(branch.products[1].stock, 6);
    assert.equal(branch.operations.orders[0].status, 'Recibido');
    await resize(375);
    await page.locator('.purchase').last().click();
    await button('Cancelar pedido');
    await button('Sí, cancelar pedido');
    assert.equal((await shop()).operations.orders[1].status, 'Cancelado');
    await capture('compras-375');
    await go('finanzas');
    await button('Registrar gasto');
    await input('concept').fill('Prueba de gasto');
    await input('amount').fill('28.41');
    await button('Guardar gasto');
    assert.equal((await shop()).operations.expenses[0].amount, 2841);
    await page.getByText('Prueba de gasto').waitFor();
    await capture('finanzas-375');
    await resize(1280);
    await page.getByLabel('Periodo de rentabilidad').selectOption({ label: 'Este mes' });
    await capture('finanzas');
    await go('conciliacion');
    await page.getByLabel('Caja a conciliar').selectOption({ label: 'Caja 02' });
    await button('Copiar esperados');
    await page.getByLabel('Efectivo recibido').fill('111.10');
    await button('Guardar conciliación');
    const record = (await shop()).operations.reviews[0];
    assert.equal(record.box, 'Caja 02');
    assert.equal(record.actual.Efectivo, 11110);
    assert.equal(record.actual.Tarjeta, record.expected.Tarjeta);
    await capture('conciliacion');
    await page.reload();
    await resize(375);
    await page.locator('point-operations button.entry').first().click();
    await page.locator('dialog[open]').getByText('$111.10', { exact: false }).first().waitFor();
    await button('Cerrar');
    await page.getByLabel('Caja a conciliar').selectOption({ label: 'Caja 02' });
    await page.getByText(/Última revisión guardada/).waitFor();
    assert.equal(Number(await page.getByLabel('Efectivo recibido').inputValue()), 111.1);
    await capture('conciliacion-375');
    await resize(320);
    await page.getByLabel('Caja a conciliar').selectOption({ label: 'Todas las cajas' });
    await button('Importar reporte demo');
    await page.getByText(/Abono pendiente/).waitFor();
    await page.getByLabel('Efectivo recibido').fill('2000');
    await capture('abono-320');
    await resize(1280);
    await capture('abono');
    await button('Guardar conciliación');
    const pending = (await shop()).operations.reviews[0];
    assert.equal(pending.report.settled, false);
    assert.equal(pending.expected.Tarjeta - pending.actual.Tarjeta, pending.report.ticket.amount);
    await page.reload();
    await button('Marcar recibido');
    await button('Guardar conciliación');
    const settled = (await shop()).operations.reviews[0];
    assert.equal(settled.report.settled, true);
    assert.equal(settled.expected.Tarjeta, settled.actual.Tarjeta);
    await page.reload();
    await button('Importar reporte demo');
    await page.getByText(/Abono recibido/).waitFor();
    assert.deepEqual(errors, []);
    console.log('OK Operaciones');
  } catch (e) {
    console.error(e, errors);
    await capture('fallo');
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
