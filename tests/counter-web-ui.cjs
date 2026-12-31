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
  // Angular reports template exceptions through its ErrorHandler, outside pageerror.
  page.on('console', (entry) => {
    if (entry.type() === 'error' && /^ERROR\b/.test(entry.text())) errors.push(entry.text());
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/pos/'))
      console.log('HTTP', r.status(), new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(8500);
  const password = randomBytes(20).toString('hex');
  const btn = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const nav = (id) => page.locator('nav a[href="#' + id + '"]').click();
  const dialog = page.locator('point-app > dialog[open]');
  const field = (k, v) =>
    page
      .locator('dialog[open] [name="' + k + '"]')
      .last()
      .fill(v);
  const done = () => dialog.waitFor({ state: 'hidden' });
  const idle = () =>
    page.waitForFunction(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      if (!key) return false;
      const db = JSON.parse(localStorage.getItem(key));
      if (db.conflict) throw Error(db.conflict);
      return !db.dirty && !db.queue.length && !db.counterPending;
    });
  const shop = () =>
    page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'))),
        ).state.branches[0],
    );
  const login = async (login, register = false) => {
    if (register) await btn('Crear un negocio');
    const fields = { tenant: 'fase2', login, password };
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
    await page.setViewportSize({ width: 320, height: 740 });
    await page.waitForFunction(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        Array.from(document.querySelectorAll('dialog[open]')).every(
          (d) => d.scrollWidth <= d.clientWidth + 1,
        ),
    );
    if (process.env.COUNTER_CAPTURE)
      await page.screenshot({ path: process.env.COUNTER_CAPTURE + '/' + name + '.png' });
    await page.setViewportSize({ width: 1280, height: 840 });
  };
  const check = async (label = 'Autorizar una vez') => {
    await page.locator('[name="confirmPassword"]').fill(password);
    await btn(label);
    await page.locator('pt-operator-guard dialog[open]').waitFor({ state: 'hidden' });
  };
  const cash = async (kind, amount, concept) => {
    await btn('Mover efectivo');
    await dialog.locator('select[name=kind]').selectOption(kind);
    await field('amount', amount);
    await field('concept', concept);
    await dialog.locator('pt-cash-form button.primary').click();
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
    for (const [i, name] of ['Café', 'Leche', 'Pan'].entries()) {
      await scan('000' + i);
      await dialog.getByText('000' + i, { exact: true }).waitFor();
      await field('name', name);
      await field('price', '10');
      await field('stock', '12');
      if (!i) await narrow('alta-caja');
      await btn('Guardar y agregar al ticket');
      await done();
    }
    await page.locator('.cart .total strong').filter({ hasText: '$30.00' }).waitFor();
    await page.setViewportSize({ width: 320, height: 650 });
    const direct = page.locator('.phone-actions .primary');
    const bounds = await direct.boundingBox();
    assert(bounds && bounds.height >= 44 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 650);
    await direct.click();
    await dialog.getByRole('button', { name: '$50', exact: true }).click();
    await dialog.locator('.cash-change b').filter({ hasText: '$20.00' }).waitFor();
    await btn('Confirmar cobro');
    await dialog.getByRole('button', { name: 'Imprimir ticket', exact: true }).waitFor();
    await btn('Listo');
    await done();
    await page.setViewportSize({ width: 1280, height: 840 });
    await idle();
    assert.deepEqual(
      (await shop()).products.map((p) => p.stock),
      [11, 11, 11],
    );
    console.log('OK · alta y ticket de 3 productos');
    await nav('inventario');
    await btn('Importar CSV');
    const head = 'codigo,nombre,categoria,precio,costo,stock,minimo,unidad\r\n';
    const upload = (rows) =>
      dialog
        .locator('input[type=file]')
        .setInputFiles({ name: 'catalogo.csv', mimeType: 'text/csv', buffer: Buffer.from(head + rows) });
    await upload('0000,Café,Otros,12,3,10,0,pieza');
    await dialog.getByText('Fila 2').waitFor();
    await upload(
      Array.from(
        { length: 500 },
        (_, i) => String(1000 + i).padStart(9, '0') + ',Producto ' + i + ',Otros,12.50,2,4,1,pieza',
      ).join('\r\n'),
    );
    const apply = page.getByRole('button', { name: 'Importar 500 productos' });
    await apply.waitFor();
    await narrow('importar-caja');
    await apply.click();
    await done();
    await idle();
    assert.equal((await shop()).products.filter((p) => !p.archived).length, 503);
    assert((await shop()).products.some((p) => p.code === '000001000'));
    await btn('Importar CSV');
    await btn('Revertir lote');
    await btn('Confirmar reversión');
    await done();
    await idle();
    assert.equal((await shop()).products.filter((p) => !p.archived).length, 3);
    console.log('OK · 500 filas, duplicado, ceros y reversión');
    await nav('equipo');
    await btn('Nuevo empleado');
    await field('employee', 'Lucía');
    await field('login', 'lucia');
    await field('secret', password);
    await page.locator('[data-permission="discounts"]').check();
    await btn('Guardar empleado');
    await page.getByRole('button', { name: 'Editar a Lucía' }).waitFor();
    await nav('ajustes');
    await btn('Activar equipo compartido');
    await page.getByRole('button', { name: 'Desactivar equipo compartido' }).waitFor();
    await nav('cajas');
    await cash('in', '15', 'Cambio');
    await dialog.locator('.credit-proof').waitFor();
    await btn('Listo');
    let calls = 0;
    await page.route('**/api/pos/cash', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const result = await route.fetch();
      calls++;
      if (!result.ok()) throw Error('No registró movimiento ' + result.status());
      await route.abort();
    });
    await cash('expense', '80', 'Proveedor');
    await check();
    await page.getByText('Operación pendiente de confirmar', { exact: true }).waitFor();
    await page.reload();
    await check('Desbloquear caja');
    await btn('Consultar y completar el mismo intento');
    await dialog.locator('.credit-proof').filter({ hasText: 'Proveedor' }).waitFor();
    assert.equal(calls, 1);
    await page.unroute('**/api/pos/cash');
    assert.equal((await shop()).boxes[0].cash, -3500);
    assert.equal((await shop()).operations.expenses.length, 1);
    await btn('Listo');
    await cash('out', '5', 'Retiro personal');
    await check();
    await dialog.locator('.credit-proof').waitFor();
    await btn('Listo');
    assert.equal((await shop()).boxes[0].cash, -4000);
    assert.equal((await shop()).operations.expenses.length, 1);
    console.log('OK · gasto, respuesta perdida, recuperación, retiro y revalidación');
    await nav('vender');
    await scan('0000');
    await btn('Cambiar operador');
    await btn('Cambiar de operador');
    await login('lucia');
    await page.locator('.pos input').first().waitFor();
    assert.equal(await page.locator('.cart [data-product]').count(), 0);
    assert.equal(await page.locator('nav a[href="#ajustes"]').count(), 0);
    if (process.env.COUNTER_CAPTURE)
      await page.screenshot({ path: process.env.COUNTER_CAPTURE + '/rapida-caja.png' });
    await scan('0009');
    await btn('Avisar al encargado');
    await done();
    await scan('0001');
    await btn('Descuento de Leche');
    await field('discount', '10');
    await btn('Aplicar descuento');
    await page.keyboard.press('F4');
    await field('tender', '10');
    await btn('Confirmar cobro');
    await check();
    await dialog.getByRole('button', { name: 'Imprimir ticket', exact: true }).waitFor();
    await btn('Listo');
    await done();
    assert(
      !(
        await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))
      ).includes(password),
    );
    await btn('Bloquear caja');
    await btn('Cambiar de operador');
    await login('ana');
    await nav('vender');
    await page.locator('.cart [data-product]').first().waitFor();
    await btn('Vaciar ticket');
    await dialog.locator('.primary').click();
    await done();
    await idle();
    await nav('inventario');
    await btn('Revisar códigos');
    await btn('Dar de alta');
    await field('name', 'Arroz');
    await field('price', '16');
    await btn('Guardar producto');
    await done();
    await idle();
    console.log('OK · cambio de operador, permisos, descuento, aviso y recuperación del carrito');
    await nav('cajas');
    await btn('Cerrar caja');
    await dialog.getByLabel('Cantidad de $50.00', { exact: true }).fill('1');
    await narrow('corte-caja');
    assert(!/Esperado|69\.00/.test(await dialog.innerText()));
    await btn('Registrar cierre');
    await dialog.getByText(/El primer conteo tuvo una diferencia/).waitFor();
    assert(!/Esperado|69\.00/.test(await dialog.innerText()));
    await dialog.getByLabel('Cantidad de $20.00', { exact: true }).fill('3');
    await btn('Confirmar segundo conteo y cerrar');
    await dialog.locator('.credit-proof').filter({ hasText: 'Diferencia' }).waitFor();
    await btn('Listo');
    assert.equal((await shop()).cuts[0].expected, 6900);
    assert.equal((await shop()).cuts[0].count, 6000);
    const report = page.locator('pt-cash-history');
    await report.getByText('Diferencia -$9.00', { exact: true }).waitFor();
    await report.locator('[name=age]').selectOption('week');
    await report.locator('dl').waitFor();
    await report.locator('[name=actor]').selectOption({ label: 'Lucía' });
    await report.locator('dl').waitFor();
    await narrow('cierre-caja');
    await nav('ajustes');
    await page.clock.setFixedTime(Date.now() + 301000);
    await page.getByText('Caja bloqueada', { exact: true }).waitFor();
    await check('Desbloquear caja');
    await btn('Desactivar equipo compartido');
    await check();
    await page.getByRole('button', { name: 'Activar equipo compartido' }).waitFor();
    assert.deepEqual(errors, []);
    console.log('OK · corte ciego, segundo conteo, diferencia e historial a 320 px');
  } catch (e) {
    console.error(
      errors,
      (await page.locator('body').innerText()).replace(/[A-Za-z0-9]{24,}/g, '[oculto]').slice(-1000),
    );
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
