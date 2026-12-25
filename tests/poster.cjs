const { chromium } = require('playwright-core');
const { PNG } = require('pngjs');
const readQr = require('jsqr');
const { PDFDocument } = require('pdf-lib');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const folder = process.env.POINT_SAMPLES_DIR;
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const p = await browser.newPage({ viewport: { width: 1240, height: 850 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(12000);
  const btn = (label) => p.getByRole('button', { name: label, exact: true }).first().click();
  const state = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')));
  async function open() {
    await btn('Imprimir QR');
    const img = p.locator('.poster-preview');
    await img.waitFor();
    await p.waitForFunction(() => document.querySelector('.poster-preview')?.naturalWidth > 0);
    const png = PNG.sync.read(await img.screenshot());
    const qr = readQr(new Uint8ClampedArray(png.data), png.width, png.height);
    assert.ok(qr);
    assert.match(qr.data, /:4203\/#registro$/);
    return qr.data;
  }
  try {
    await p.goto('http://localhost:4200/#ajustes');
    const url = await open();
    if (folder) await p.locator('dialog[open]').screenshot({ path: folder + '/poster-dialog.png' });
    const pdf = await p.pdf({ format: 'Letter', printBackground: true });
    assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
    if (folder) {
      await fs.writeFile(folder + '/poster-web.pdf', pdf);
      await fs.writeFile(folder + '/poster-web.url', url);
    }
    await p.evaluate(() => {
      window.print = () => (window.printed = true);
    });
    await btn('Imprimir cartel');
    assert.equal(await p.evaluate(() => window.printed), true);
    await p.keyboard.press('Escape');
    await p.reload();
    assert.equal(await open(), url);
    await p.keyboard.press('Escape');
    const buyer = await browser.newPage({ viewport: { width: 360, height: 760 } });
    await buyer.goto(url);
    await buyer.locator('[name=phone]').waitFor();
    assert.equal(await buyer.locator('[name=first]').count(), 0);
    assert.equal((await state()).clients, undefined);
    await btn('Mostrar QR de registro');
    const qr = await p.locator('.signup img').getAttribute('src');
    const img = PNG.sync.read(Buffer.from(qr.split(',')[1], 'base64'));
    assert.equal(readQr(new Uint8ClampedArray(img.data), img.width, img.height).data, url);
    assert.deepEqual(errors, []);
    console.log('Cartel de una página y QR en Configuración abren el mismo registro privado en Wallet.');
  } finally {
    await browser.close();
  }
})();
