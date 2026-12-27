const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const readQr = require('jsqr');
const { PNG } = require('pngjs');
const fs = require('node:fs/promises');
const { PDFDocument } = require('pdf-lib');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const till = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    till.setDefaultTimeout(8000);
    const button = (name) => till.getByRole('button', { name, exact: true }).first().click();
    const scan = async (code) => {
      await till.locator('.pos input').fill(code);
      await till.keyboard.press('Enter');
    };
    await till.goto(process.env.POINT_URL || 'http://localhost:4200/');
    await button('Nueva venta');
    assert.equal(await till.locator('.cart select').count(),0);
    const catalog = require('../mobile/assets/catalog.json');
    await scan(catalog[0].code);
    await scan(catalog[1].code);
    await till.keyboard.press('F4');
    await till.locator('dialog input[name=tender]').fill('50');
    await button('Confirmar cobro');
    await button('Mostrar QR del ticket');
    const img = till.locator('pt-ticket-share img');
    await img.waitFor();
    if (process.env.POINT_SAMPLES_DIR)
      await till
        .locator('dialog[open]')
        .screenshot({ path: process.env.POINT_SAMPLES_DIR + '/share.png' });
    const png = PNG.sync.read(Buffer.from((await img.getAttribute('src')).split(',')[1], 'base64'));
    const qr = readQr(new Uint8ClampedArray(png.data), png.width, png.height);
    assert.ok(qr);
    assert.match(qr.data, /^http:\/\/(192\.168|172\.|10\.)/);
    const buyer = await browser.newPage({ viewport: { width: 375, height: 720 } });
    buyer.setDefaultTimeout(8000);
    await buyer.goto(qr.data);
    await buyer.getByText('$48.50 MXN').waitFor();
    assert.equal(await buyer.locator('point-app').count(), 0);
    const waiting = buyer.waitForEvent('download');
    await buyer.getByRole('link', { name: 'Descargar PDF' }).click();
    const file = await waiting;
    assert.equal(file.suggestedFilename(), 'ticket-9001.pdf');
    const pdf = await PDFDocument.load(await fs.readFile(await file.path()));
    assert.equal(pdf.getTitle(), 'Cobrario · Ticket #9001');
    assert.equal(pdf.getPageCount(), 1);
    if (process.env.POINT_SAMPLES_DIR) await file.saveAs(process.env.POINT_SAMPLES_DIR + '/browser.pdf');
    console.log('QR de ticket descargado y validado desde una sesión independiente.');
  } finally {
    await browser.close();
  }
})();
