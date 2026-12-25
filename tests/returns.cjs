const { chromium } = require('playwright-core');
const QR = require('qrcode');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const p = await browser.newPage({ viewport: { width: 1160, height: 840 } });
    p.setDefaultTimeout(6500);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const state = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')).branches[0]);
    const btn = (name) => p.getByRole('button', { name, exact: true }).first().click();
    const scan = async (value) => {
      await p.locator('.pos input').fill(value);
      await p.keyboard.press('Enter');
    };
    await p.goto(process.env.POINT_URL || 'http://localhost:4200/');
    await btn('Nueva venta');
    for (const i of [0, 0, 1]) await scan(require('../mobile/assets/catalog.json')[i].code);
    await p.keyboard.press('F4');
    await p.locator('input[name=tender]').fill('100');
    await btn('Confirmar cobro');
    await btn('Listo');
    const saved = await state();
    const ref = saved.sales[0].ref;
    assert.match(ref, /^PT1[A-F0-9]{32}$/);
    await scan(require('../mobile/assets/catalog.json')[2].code);
    await scan(ref);
    await p.locator('.item-return').filter({ hasText: 'Refresco Cola' }).locator('input').check();
    await p.locator('pt-return-panel footer strong').getByText('$20.00').waitFor();
    if (process.env.POINT_SAMPLES_DIR)
      await p
        .locator('dialog.returns')
        .screenshot({ path: process.env.POINT_SAMPLES_DIR + '/return-detail.png' });
    await btn('Confirmar devolución · 1 ud.');
    await btn('Listo');
    assert.equal((await state()).products[0].stock, 61);
    assert.equal((await state()).boxes[0].cash, saved.boxes[0].cash - 2000);
    await p.locator('.cart .total').getByText('$18.00').waitFor();
    await p.reload();
    await btn('Ver historial');
    await p.getByText('Devolución parcial').first().waitFor();
    await btn('Devolución o cambio');
    const upload = async (code) =>
      p
        .locator('pt-return-scan input[type=file]')
        .setInputFiles({
          name: 'QR.png',
          mimeType: 'image/png',
          buffer: await QR.toBuffer(code, { width: 480 }),
        });
    await upload('PT1' + '0'.repeat(32));
    await p.getByText(/Ticket no encontrado/).waitFor();
    await upload(ref);
    await btn('Lo pendiente');
    await p.locator('pt-return-panel footer strong').getByText('$48.50').waitFor();
    await btn('Confirmar devolución · 2 uds.');
    await btn('Listo');
    await btn('Devolución o cambio');
    await upload(ref);
    await p.getByText('Ticket ya devuelto').waitFor();
    await btn('Listo');
    const after = await state();
    assert.equal(after.products[0].stock, 62);
    assert.equal(after.products[1].stock, 4);
    assert.equal(after.sales[0].refunds.length, 2);
    assert.equal(after.boxes[0].cash, saved.boxes[0].cash - 6850);
    assert.deepEqual(errors, []);
    console.log('Devoluciones por lector e imagen, selección, saldo, rechazo y persistencia OK.');
  } finally {
    await browser.close();
  }
})();
