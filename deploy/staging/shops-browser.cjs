// Browser smoke and synthetic paint measurements on two authorized staging aliases.
// Only normal page views are generated. No orders, logins or device registration.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const out = path.resolve('.tools/plus/browser');
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [width, height, cpu] of [
      [320, 740, 4],
      [390, 844, 2],
      [820, 1180, 2],
      [1180, 820, 2],
      [1366, 900, 1],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height },
        colorScheme: width === 820 ? 'dark' : 'light',
        serviceWorkers: 'block',
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.name));
      page.setDefaultTimeout(20000);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
      await page.addInitScript(() => {
        window.paint = { lcp: 0, cls: 0 };
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) window.paint.lcp = Math.round(e.startTime);
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) if (!e.hadRecentInput) window.paint.cls += e.value;
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await page.goto('https://laveracruzana.cobrario.com/');
      await page.locator('.shop .logo').waitFor();
      await page.getByRole('button', { name: /Agregar Café de Coatepec/ }).waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.querySelectorAll('.cover,.logo')].map((el) => el.decode()));
      });
      await page.screenshot({ path: path.join(out, 'tienda-' + width + '.png') });
      const metrics = await page.evaluate(() => ({
        width: innerWidth,
        overflow: document.documentElement.scrollWidth > innerWidth,
        lcp: window.paint.lcp,
        cls: +window.paint.cls.toFixed(3),
        bytes: performance.getEntriesByType('resource').reduce((s, e) => s + e.transferSize, 0),
      }));
      assert(!metrics.overflow);
      console.log(JSON.stringify({ ...metrics, cpu }));
      if (width === 320 || width === 820) {
        await page.goto('https://papelytinta.cobrario.com/');
        await page.getByRole('heading', { name: 'La tienda pausó los pedidos' }).waitFor();
        assert.equal(await page.getByRole('button', { name: /Agregar / }).count(), 0);
        assert.equal(await page.locator('.cover,.logo').count(), 0);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await page.screenshot({ path: path.join(out, 'pausa-' + width + '.png') });
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 220));
  process.exitCode = 1;
});
