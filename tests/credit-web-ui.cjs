// Launched only by credit-web-e2e.ts. Exercises the real POS and Rust API.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 850 },
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(5500);
  const btn = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const field = (name, v) =>
    page
      .locator('[name="' + name + '"]')
      .last()
      .fill(v);
  const nav = (name) => page.locator('nav a[href="#' + name + '"]').click();
  const dialog = page.locator('dialog[open]');
  const shop = () =>
    page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'))),
        ).state.branches[0],
    );
  const idle = () =>
    page.waitForFunction(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      if (!key) return false;
      const db = JSON.parse(localStorage.getItem(key));
      if (db.conflict) throw Error(db.conflict);
      return !db.dirty && !db.queue.length && !db.creditPending;
    });
  const narrow = async () => {
    await page.setViewportSize({ width: 320, height: 750 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth);
    if (process.env.CREDIT_CAPTURE)
      await page.screenshot({ path: process.env.CREDIT_CAPTURE + '/fiado-320.png', fullPage: true });
    await page.setViewportSize({ width: 1280, height: 850 });
  };
  const scan = async (advance = false) => {
    await page.locator('.pos input').first().fill('123400');
    await page.keyboard.press('Enter');
    await page.keyboard.press('F4');
    if (advance) await field('tender', '20');
    await btn(advance ? 'Fiar el resto · $80.00' : 'Vender fiado');
    await btn('Doña Prueba · Cuenta 1');
  };
  try {
    await page.goto(origin);
    await btn('Crear un negocio');
    for (const [key, value] of Object.entries({
      tenant: 'fiado',
      login: 'ana',
      password: randomBytes(20).toString('hex'),
      owner: 'Ana',
      branchName: 'Centro',
    }))
      await page.locator('.pos-entry [name="' + key + '"]').fill(value);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
    await idle();
    await nav('cajas');
    await btn('Abrir caja');
    await field('cash', '50');
    await dialog.locator('.primary').click();
    await idle();
    await nav('inventario');
    await btn('Nuevo producto');
    for (const [key, value] of Object.entries({
      name: 'Café de prueba',
      code: '123400',
      price: '100',
      cost: '30',
      stock: '3',
      min: '1',
    }))
      await field(key, value);
    await btn('Guardar producto');
    await dialog.waitFor({ state: 'hidden' });
    await idle();
    await nav('fiado');
    await btn('Activar fiado en esta sucursal');
    await btn('Nueva cuenta');
    await field('accountName', 'Doña Prueba');
    await field('creditLimit', '150');
    await btn('Crear cuenta');
    await page.locator('pt-credit summary').filter({hasText:'Cobrario Wallet'}).click();
    await btn('Generar código de vinculación');
    const code = await page.locator('.invite').textContent();
    assert.match(code, /^[A-F0-9]{12}$/);
    await btn('Ocultar código');
    await btn('Cancelar código vigente');
    await page.getByText('Cambios guardados.').waitFor();
    await nav('vender');
    await scan(true);
    assert.equal(Number(await dialog.locator('[name=initialCash]').inputValue()), 20);
    await dialog.getByText('$80.00', { exact: true }).waitFor();
    let calls = 0;
    await page.route('**/api/pos/sales', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      calls++;
      const result = await route.fetch();
      if (!result.ok()) throw Error('La venta no se registró ' + result.status());
      await route.abort();
    });
    await btn('Confirmar venta fiada');
    await page.getByRole('button', { name: 'Consultar y completar el mismo intento' }).waitFor();
    await page.reload();
    await btn('Consultar y completar el mismo intento');
    await dialog.getByText('Por cobrar', { exact: true }).waitFor();
    assert.equal(calls, 1);
    assert.equal((await shop()).sales.length, 1);
    assert.equal((await shop()).boxes[0].cash, 2000);
    assert.equal((await shop()).products[0].stock, 2);
    await page.unroute('**/api/pos/sales');
    await btn('Consultar cuenta de fiado');
    await btn('Registrar abono');
    await field('amount', '30');
    await page.getByRole('button', { name: /Confirmar abono en/ }).click();
    await dialog.locator('.credit-proof').waitFor();
    assert.match(await dialog.innerText(), /\$50\.00/);
    assert.equal((await shop()).boxes[0].cash, 5000);
    await btn('Listo');
    await page.getByText('Movimientos', { exact: true }).last().waitFor();
    if (process.env.CREDIT_CAPTURE)
      await page.screenshot({ path: process.env.CREDIT_CAPTURE + '/fiado.png' });
    await narrow();
    await btn('Revertir este abono');
    await field('reason', 'Corrección del abono de prueba');
    await btn('Confirmar reverso');
    await dialog.locator('.credit-proof').waitFor();
    assert.equal((await shop()).boxes[0].cash, 2000);
    await btn('Listo');
    await btn('Condonar');
    await field('amount', '10');
    await field('reason', 'Motivo de prueba');
    await btn('Confirmar condonación');
    await page.getByText('Cambios guardados.').waitFor();
    await nav('vender');
    await idle();
    await scan();
    await dialog.getByText(/supera el límite/).waitFor();
    await field('initialCash', '30');
    await btn('Confirmar venta fiada');
    await dialog.getByText('Por cobrar', { exact: true }).waitFor();
    await btn('Devolver productos');
    await btn('Todo');
    await page.getByRole('button', { name: /Confirmar devolución/ }).click();
    await dialog.getByText('Devuelto', { exact: true }).first().waitFor();
    await dialog.getByText(/Efectivo devuelto .30.00/).waitFor();
    assert.equal((await shop()).boxes[0].cash, 2000);
    assert.equal((await shop()).products[0].stock, 2);
    await btn('Listo');
    await nav('fiado');
    await page.locator('pt-credit summary').click();
    await page.getByText('Operadores de hoy').waitFor();
    await narrow();
    const download = page.waitForEvent('download');
    await btn('Exportar saldos CSV');
    assert.match((await download).suggestedFilename(), /^fiado-.*\.csv$/);
    await btn('Nueva cuenta');
    await field('accountName', 'Libreta anterior');
    await field('creditLimit', '100');
    await page.getByText('Traer saldo anterior', { exact: true }).click();
    await field('openingAmount', '55');
    await field('openingNote', 'Referencia de prueba');
    const confirm = page.locator('input[name="confirmOpening"]');
    await confirm.check();
    // Wait for Angular to finish binding the reviewed amount before editing it.
    await page.locator('pt-credit button[type="submit"]:enabled').waitFor();
    await field('openingAmount', '45');
    await page.locator('pt-credit button[type="submit"]:disabled').waitFor();
    await page.locator('input[name="confirmOpening"]:not(:checked)').waitFor();
    assert.equal(await confirm.isChecked(), false);
    await confirm.check();
    await btn('Crear cuenta');
    await page.locator('pt-credit .debt').getByText('Saldo inicial', { exact: true }).first().waitFor();
    assert.equal((await shop()).boxes[0].cash, 2000);
    assert.equal((await shop()).sales.length, 2);
    assert.equal((await shop()).products[0].stock, 2);
    await btn('Cambiar plazo');
    const due = page.locator('input[name="due"]');
    await due.fill(await due.getAttribute('max'));
    await field('reason', 'Acordado en tienda');
    await btn('Guardar nuevo plazo');
    await page.getByText('Cambios guardados.').waitFor();
    await btn('Abonar');
    await field('amount', '5');
    await page.getByRole('button', { name: /Confirmar abono en/ }).click();
    await dialog.locator('.credit-proof').waitFor();
    assert.match(await dialog.innerText(), /Saldo inicial/);
    assert.doesNotMatch(await dialog.innerText(), /#-/);
    assert.equal((await shop()).boxes[0].cash, 2500);
    await btn('Listo');
    await btn('Condonar');
    await field('amount', '5');
    await field('reason', 'Ajuste de prueba');
    await btn('Confirmar condonación');
    await page.getByText('Cambios guardados.').waitFor();
    await page.locator('pt-credit dd').filter({ hasText: '$35.00' }).waitFor();
    assert.equal((await shop()).boxes[0].cash, 2500);
    assert.equal((await shop()).sales.length, 2);
    const data = await page.evaluate(() => JSON.stringify(localStorage));
    assert(
      !data.includes('Doña Prueba') &&
        !data.includes(code) &&
        !data.includes('Motivo de prueba') &&
        !data.includes('Referencia de prueba') &&
        !data.includes('Libreta anterior'),
    );
    assert.deepEqual(errors, []);
    console.log(
      'Fiado web OK · alta, invitación, venta con respuesta perdida y recarga, abono, reverso, condonación, límite, devolución, 320px, CSV, cartera y saldo anterior con plazo, abono y ajuste',
    );
  } catch (e) {
    console.error(
      errors,
      (await page.locator('body').innerText()).replace(/\b[A-F0-9]{12,}\b/g, '[oculto]').slice(-1250),
    );
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
