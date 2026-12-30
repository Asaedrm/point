// Reuse the isolated gateway, browser bundle and temporary database from bulk-e2e.ts.
const { chromium } = require('playwright-core');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const origin = process.env.POINT_BULK_LOCAL;
assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/);

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const password = randomBytes(20).toString('hex');
  const open = async () => {
    const page = await browser.newPage({
      viewport: { width: 1320, height: 890 },
      serviceWorkers: 'block',
    });
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(9000);
    await page.goto(origin);
    return page;
  };
  const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click();
  const navigate = (page, pageId) => page.locator('nav a[href="#' + pageId + '"]').click();
  const field = (page, name, value) => page.locator('dialog[open] [name="' + name + '"]').fill(value);
  const login = async (page, login, register = false) => {
    if (register) await click(page, 'Crear un negocio');
    const fields = { tenant: 'permisos', login, password };
    if (register) Object.assign(fields, { owner: 'Ana', branchName: 'Centro' });
    for (const [name, value] of Object.entries(fields))
      await page.locator('.pos-entry [name="' + name + '"]').fill(value);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
    await idle(page);
  };
  const idle = (page) =>
    page.waitForFunction(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      if (!key) return false;
      const { dirty, queue, conflict } = JSON.parse(localStorage.getItem(key));
      if (conflict) throw Error(conflict + ' ' + queue[0]?.path);
      return !dirty && !queue.length;
    });
  const dialog = (page) => page.locator('dialog[open]');
  const permission = (page, id) => dialog(page).locator('[data-permission="' + id + '"]');
  const saved = async (page) => {
    await dialog(page).waitFor({ state: 'hidden' });
    await idle(page);
  };
  const preview = async (page, name) => {
    if (process.env.POINT_PREVIEW)
      await page.screenshot({ path: join(process.env.POINT_PREVIEW, name + '.png') });
  };
  try {
    const owner = await open();
    await login(owner, 'ana', true);
    await navigate(owner, 'cajas');
    await click(owner, 'Abrir caja');
    await field(owner, 'cash', '50');
    await dialog(owner).locator('.primary').click();
    await saved(owner);
    await navigate(owner, 'inventario');
    await click(owner, 'Nuevo producto');
    for (const [fieldName, value] of Object.entries({
      name: 'Mango',
      price: '20',
      cost: '10',
      stock: '20',
      min: '1',
    }))
      await field(owner, fieldName, value);
    await click(owner, 'Guardar producto');
    await saved(owner);
    await navigate(owner, 'equipo');
    for (const login of ['lucia', 'marcos']) {
      await click(owner, 'Nuevo empleado');
      await field(owner, 'employee', login);
      await field(owner, 'login', login);
      await field(owner, 'secret', password);
      assert.equal(await permission(owner, 'branchSales').count(), 0);
      assert(await permission(owner, 'sell').isChecked());
      assert(!(await permission(owner, 'discounts').isChecked()));
      if (login === 'lucia') {
        await permission(owner, 'discounts').check();
        await permission(owner, 'orders').uncheck();
        await preview(owner, 'permisos-de-caja');
        await owner.setViewportSize({ width: 360, height: 710 });
        assert(await dialog(owner).evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
        await preview(owner, 'permisos-estrecho');
        await owner.setViewportSize({ width: 1320, height: 890 });
      }
      await click(owner, 'Guardar empleado');
      await saved(owner);
      await owner.getByRole('button', { name: 'Editar a ' + login, exact: true }).waitFor();
    }
    const lucia = await open();
    const marcos = await open();
    for (const [user, page, discount] of [
      ['lucia', lucia, true],
      ['marcos', marcos, false],
    ]) {
      await login(page, user);
      assert.equal(await page.locator('nav a[href="#equipo"]').count(), 0);
      assert.equal(await page.locator('nav a[href="#pedidos"]').count(), discount ? 0 : 1);
      await page.goto(origin + '/#ajustes');
      await page.waitForURL('**/#vender');
      await page.locator('.catalog .item').first().click();
      const edit = page.getByRole('button', { name: 'Descuento de Mango', exact: true });
      if (discount) {
        await edit.click();
        await field(page, 'discount', '10');
        await dialog(page).locator('.primary').click();
      } else {
        assert.equal(await edit.count(), 0);
      }
      await page.keyboard.press('F4');
      await field(page, 'tender', '20');
      await click(page, 'Confirmar cobro');
      await click(page, 'Listo');
      await saved(page);
    }
    for (const [page, total, other] of [
      [lucia, '18.00', '20.00'],
      [marcos, '20.00', '18.00'],
    ]) {
      await page.reload();
      await navigate(page, 'ventas');
      await page.locator('tbody tr').filter({ hasText: total }).first().waitFor();
      assert.equal(await page.locator('tbody tr').filter({ hasText: other }).count(), 0);
      assert.equal(await page.locator('tbody tr').count(), 1);
      await preview(page, 'mis-ventas-' + total);
    }
    await owner.reload();
    await navigate(owner, 'ventas');
    await owner.locator('tbody tr').nth(1).waitFor();
    assert.equal(await owner.locator('tbody tr').count(), 2);
    await navigate(owner, 'equipo');
    await click(owner, 'Editar a lucia');
    assert(await permission(owner, 'discounts').isChecked());
    await permission(owner, 'sell').uncheck();
    await click(owner, 'Guardar empleado');
    await saved(owner);
    await lucia.reload();
    await lucia.locator('.pos-entry [name=login]').waitFor();
    await login(lucia, 'lucia');
    assert.equal(await lucia.locator('nav a[href="#vender"]').count(), 0);
    await lucia.locator('tbody tr').filter({ hasText: '18.00' }).first().waitFor();
    assert.deepEqual(errors, []);
    console.log('OK · Dos cajeros en una caja, descuentos, ventas propias, revocación y recarga');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
