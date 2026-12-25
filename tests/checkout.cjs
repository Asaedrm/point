const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await b.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(5300);
  const snapshot = async (name) => {
    if (process.env.POINT_SAMPLES_DIR)
      await p.screenshot({ path: process.env.POINT_SAMPLES_DIR + '/' + name + '.png' });
    assert.equal(
      await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          Array.from(document.querySelectorAll('dialog[open]')).every(
            (d) => d.scrollWidth <= d.clientWidth + 1,
          ),
      ),
      true,
      name,
    );
  };
  const shop = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')).branches[0]);
  const hit = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const scan = async (code = '7501000000012') => {
    await p.locator('.pos input').fill(code);
    await p.keyboard.press('Enter');
  };
  try {
    await p.goto('http://localhost:4200/#vender');
    await scan();
    const cash = (await shop()).boxes[0].cash;
    await p.keyboard.press('F3');
    await p.getByText('Ventas pausadas (1)').waitFor();
    assert.equal((await shop()).products[0].stock, 62);
    await p.reload();
    await scan();
    await scan();
    await snapshot('desk');
    await hit('Ventas pausadas (1)');
    await snapshot('paused');
    await hit('Reanudar');
    assert.equal((await shop()).paused[0].lines[0].qty, 2);
    await p.keyboard.press('F4');
    await snapshot('cash');
    await p.locator('[name=tender]').fill('5');
    await hit('Completar con tarjeta');
    assert.equal(await p.locator('#part1').inputValue(), '15');
    assert.equal(await p.locator('#part0').inputValue(), '5');
    await p.locator('#part1').fill('5');
    await p.locator('#part2').fill('4');
    await hit('Resto en NFC');
    await snapshot('mix');
    await hit('Confirmar cobro');
    await snapshot('point');
    await hit('Simular rechazo');
    await hit('Reintentar');
    await hit('Simular aprobación');
    await p.getByText('Transferencia SPEI').waitFor();
    await hit('Sin depósito');
    await hit('Reintentar');
    await hit('Simular depósito');
    await p.getByText('Cobro sin contacto').waitFor();
    assert.equal((await shop()).sales.length, 0);
    await hit('Simular aprobación');
    await snapshot('ticket');
    let s = await shop();
    assert.deepEqual(s.sales[0].payments, { Efectivo: 500, Tarjeta: 500, Transferencia: 400, NFC: 600 });
    assert.equal(s.boxes[0].cash, cash + 500);
    assert.equal(s.products[0].stock, 61);
    await hit('Devolver o cambiar');
    await hit('Todo');
    await snapshot('refund');
    await hit('Confirmar devolución · 1 ud.');
    await hit('Listo');
    assert.equal((await shop()).boxes[0].cash, cash);
    await p.keyboard.press('F3');
    await hit('Reanudar');
    await p.keyboard.press('F4');
    await hit('Transferencia');
    await hit('Confirmar cobro');
    await hit('Cancelar cobro');
    await hit('Cerrar');
    assert.equal((await shop()).sales.length, 1);
    assert.equal((await shop()).products[0].stock, 62);
    for (const width of [320, 375, 768, 1024, 1920]) {
      await p.setViewportSize({ width, height: width < 400 ? 710 : 850 });
      await snapshot('cart-' + width);
      await p.locator('.cart .primary').click();
      await snapshot('cash-' + width);
      await hit('Dividir pago');
      await snapshot('mix-' + width);
      await hit('Cerrar');
    }
    await p.keyboard.press('F4');
    await hit('Confirmar cobro');
    await hit('Listo');
    assert.equal((await shop()).sales.length, 2);
    await scan();
    await hit('Pausar');
    await hit('Ventas pausadas (1)');
    await hit('Descartar P3');
    await hit('Descartar venta');
    assert.deepEqual((await shop()).paused, []);
    assert.deepEqual(errors, []);
    console.log(
      'OK · pausa persistente, intercambio de carrito, cobro dividido, rechazo, SPEI, NFC, arqueo, devolución y tamaños de pantalla.',
    );
  } catch (e) {
    console.error(e, errors);
    if (process.env.POINT_SAMPLES_DIR)
      await p.screenshot({ path: process.env.POINT_SAMPLES_DIR + '/error.png' });
    process.exitCode = 1;
  } finally {
    await b.close();
  }
})();
