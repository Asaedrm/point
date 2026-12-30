// Run against the isolated demo. Reduced viewport models the available CSS
// area of a 1280 x 800 display at 200 percent zoom.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 800 },
    });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://localhost:4200/#inicio');
    const skip = page.locator('.skip-content');
    await skip.waitFor({ state: 'attached' });
    await page.keyboard.press('Tab');
    assert(await skip.evaluate((n) => document.activeElement === n));
    await page.keyboard.press('Enter');
    const main = page.locator('#main-content');
    await page.waitForFunction(() => document.activeElement?.id === 'main-content');
    assert.equal(new URL(page.url()).hash, '#inicio');
    const open = page.getByRole('button', { name: 'Abrir menú' });
    for (const width of [640, 375, 320]) {
      await page.setViewportSize({ width, height: width === 640 ? 400 : 720 });
      await open.press('Enter');
      await page.waitForFunction(() =>
        document.activeElement?.matches('#main-menu [aria-current=page]'),
      );
      assert(await main.evaluate((n) => !!n.closest('[inert]')));
      await page.keyboard.press('Tab');
      assert(await page.evaluate(() => !document.activeElement?.closest('.workspace')));
      await page.keyboard.press('F2');
      assert.equal(new URL(page.url()).hash, '#inicio');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.id === 'menu-trigger');
      assert.equal(await open.getAttribute('aria-expanded'), 'false');
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Ancho ' + width,
      );
    }
    await open.press('Enter');
    await page.locator('nav a[href="#ventas"]').press('Enter');
    await page.waitForFunction(
      () => document.activeElement?.id === 'main-content' && location.hash === '#ventas',
    );
    await open.press('Enter');
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForFunction(() => !document.querySelector('.workspace')?.inert);
    await page.keyboard.press('F2');
    await page.locator('.item:enabled').first().press('Enter');
    const add = page.getByRole('button', { name: 'Agregar unidad', exact: true }).first();
    assert(
      await add.evaluate(
        (n) => !!document.getElementById(n.getAttribute('aria-describedby'))?.textContent,
      ),
    );
    await add.press('Enter');
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    console.log('OK · Salto al contenido, foco, teclado, menú cerrado, ticket y 320/375/640/1280 px.');
  } finally {
    await browser.close();
  }
})();
