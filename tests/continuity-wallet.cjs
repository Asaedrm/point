// Execute from tests/credit-wallet-e2e.ts --browser. Never use a real session.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const fixture = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 360, height: 800 },
    });
    const errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    await page.addInitScript(
      (data) => localStorage.setItem('point.wallet.v1', JSON.stringify(data)),
      fixture,
    );
    await page.goto(origin + '/#fiado');
    const button = (name) => page.getByRole('button', { name, exact: true }).first();
    await button('Autorizar recordatorios').click();
    await button('Desactivar recordatorios').waitFor();
    await button('Pedir aclaración').click();
    await page.locator('#question').fill('¿Pueden revisar el saldo anterior?');
    await button('Enviar aclaración').click();
    await page.getByText('En revisión', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(
      await page.evaluate(() => JSON.stringify(localStorage).includes('revisar el saldo anterior')),
      false,
    );
    if (process.env.POINT_SAMPLES_DIR) {
      await page
        .locator('wallet-credit .cases')
        .evaluate((section) => section.scrollIntoView({ block: 'center' }));
      await page.screenshot({
        path: process.env.POINT_SAMPLES_DIR + '/wallet-aclaracion.png',
      });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await page.getByText('En revisión', { exact: true }).waitFor();
    assert.equal(await button('Pedir aclaración').count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Wallet privada en móvil y escritorio, consentimiento y consulta del folio al recargar.',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
