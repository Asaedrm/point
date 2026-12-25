const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict');
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await b.newPage({ viewport: { width: 1280, height: 850 } });
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const button = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const state = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')));
  const shop = async () => (await state()).branches[0];
  const field = (name, v) => p.locator('dialog [name="' + name + '"]').fill(v);
  const scan = async () => {
    await p.keyboard.type('7501000000012');
    await p.keyboard.press('Enter');
  };
  try {
    await p.goto('http://localhost:4200/');
    await button('Nueva venta');
    await p.locator('.pos input').focus();
    for (let i = 0; i < 30; i++) await scan();
    await p.locator('.cart .total').getByText('$600.00').waitFor();
    await button('Vaciar ticket');
    await button('Confirmar');
    await p.locator('.pos input').focus();
    await scan();
    await scan();
    await p.keyboard.press('F4');
    await field('tender', '50');
    await button('Confirmar cobro');
    await p.getByText('Cambio $10.00').waitFor();
    await button('Listo');
    assert.equal((await shop()).products[0].stock, 60);
    await p.reload();
    await button('Ver historial');
    await button('#9001');
    await button('Devolver o cambiar');
    await button('Todo');
    await button('Confirmar devolución · 2 uds.');
    await button('Listo');
    assert.equal((await shop()).products[0].stock, 62);
    await p.locator('nav a[href="#inventario"]').click();
    await button('Nuevo producto');
    for (const [n, v] of Object.entries({
      name: 'Pan de prueba',
      code: '01234',
      category: 'Otros',
      price: '9.50',
      stock: '6',
    }))
      await field(n, v);
    await button('Guardar producto');
    await p.getByText('Pan de prueba', { exact: false }).first().waitFor();
    await p
      .locator('tr')
      .filter({ hasText: 'Pan de prueba' })
      .getByRole('button', { name: 'Ajustar' })
      .click();
    await p.locator('dialog select[name=mode]').selectOption({ label: 'Traspaso' });
    await field('qty', '2');
    await button('Guardar movimiento');
    assert.equal((await shop()).products[0].stock, 4);
    assert.equal((await state()).branches[1].products[0].stock, 2);
    await p.locator('nav a[href="#cajas"]').click();
    await button('Cerrar caja');
    await button('Registrar cierre');
    assert.equal((await shop()).boxes[0].open, false);
    await p.locator('.tile').first().getByRole('button', { name: 'Abrir caja' }).click();
    await field('cash', '50');
    await p.locator('dialog .primary').click();
    assert.equal((await shop()).boxes[0].float, 5000);
    await p.setViewportSize({ width: 375, height: 800 });
    await p.keyboard.press('F2');
    await p.getByRole('button', { name: /Refresco Cola/ }).click();
    await p.getByText(/Ver ticket/).click();
    await p.locator('.cart .primary').click();
    await button('Tarjeta');
    await button('Confirmar cobro');
    await p.getByText('Mercado Pago Point').waitFor();
    await button('Simular aprobación');
    await button('Listo');
    assert.equal((await shop()).sales[0].method, 'Tarjeta');
    assert.deepEqual(errors, []);
    console.log('OK web');
  } catch (e) {
    console.error(errors, e);
    process.exitCode = 1;
  } finally {
    await b.close();
  }
})();
