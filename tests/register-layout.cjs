const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

// Run against the same Angular checkout as the web and Tauri applications.
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const desktop of [false, true]) {
      const page = await browser.newPage({ hasTouch: !desktop });
      page.setDefaultTimeout(5000);
      if (desktop) await page.addInitScript(() => (window.isTauri = true));
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('http://localhost:4200/#vender');
      const item = page.locator('.item:enabled');
      await item.first().click();
      await page.keyboard.press('F3');
      await page.locator('.paused-list').waitFor();
      if (desktop) await page.getByRole('button', { name: 'Vincular celular' }).waitFor();
      for (const product of (await item.all()).slice(0, 18)) await product.click();
      const lines = page.locator('.cart-lines');
      const catalog = page.locator('.catalog');
      const charge = page.locator('.cart .primary');
      const sizes = desktop
        ? [
            [720, 600],
            [1024, 768],
            [1360, 900],
          ]
        : [
            [600, 960],
            [768, 1024],
            [1024, 768],
            [1280, 720],
            [1366, 768],
            [1920, 1080],
            [960, 540],
          ];
      for (const [width, height] of sizes) {
        const name = (desktop ? 'Tauri ' : 'Web ') + width + 'x' + height;
        await page.setViewportSize({ width, height });
        const before = await charge.boundingBox();
        for (const area of ['.cart', '.pos .search', '.cart .total', '.cart .primary', '.cart-lines']) {
          const box = await page.locator(area).boundingBox();
          assert.ok(
            box && box.y >= 0 && box.y + box.height <= height && box.x + box.width <= width,
            name + ' ' + area,
          );
        }
        assert.ok((await lines.boundingBox()).height > 80, name + ' sin espacio para líneas');
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollHeight <= innerHeight &&
              document.documentElement.scrollWidth <= innerWidth,
          ),
          name,
        );
        for (const list of [lines, catalog]) await list.evaluate((el) => (el.scrollTop = 0));
        await lines.evaluate((el) => (el.scrollTop = el.scrollHeight));
        const bottom = await lines.evaluate((el) => el.scrollTop);
        assert.ok(bottom > 0, name + ' ticket');
        assert.equal(await catalog.evaluate((el) => el.scrollTop), 0);
        await catalog.evaluate((el) => (el.scrollTop = el.scrollHeight));
        assert.equal(await lines.evaluate((el) => el.scrollTop), bottom);
        assert.deepEqual(await charge.boundingBox(), before);
        assert.equal(await page.evaluate(() => scrollY), 0);
      }
      // A new product should be visible without moving the catalog.
      await item.last().click();
      await page.waitForFunction(() => document.querySelector('.cart-lines').scrollTop === 0);
      // Repeated scans must expose the original row even after scrolling away.
      await lines.evaluate((el) => (el.scrollTop = 0));
      const scanner = page.locator('.pos input');
      await scanner.fill('7501000000012');
      await scanner.press('Enter');
      await page.waitForFunction(() => {
        const list = document.querySelector('.cart-lines').getBoundingClientRect();
        const row = document.querySelector('[data-product="1"]').getBoundingClientRect();
        return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
      });
      if (!desktop) {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.locator('.show-cart').click();
        await charge.waitFor();
        await page.locator('.hide-cart').click();
        await page.setViewportSize({ width: 768, height: 1024 });
      }
      await charge.click();
      await page.getByText('Confirmar cobro', { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Caja y ticket visibles en tablet, web y escritorio');
  } finally {
    await browser.close();
  }
})();
