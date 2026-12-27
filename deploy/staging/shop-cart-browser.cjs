// Only synthetic browsing with public pilot data. No order can be submitted.
// Run separately from emulators and builds to limit host resource contention.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const base = '.tools/plus/cart';
const storefront = 'https://laveracruzana.cobrario.com/';
const median = (rows, k) => rows.map((x) => x[k]).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
(async () => {
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [width, height, cpu, mbps, latency] of [
      [360, 740, 4, 4, 120],
      [820, 1180, 2, 10, 55],
      [1366, 900, 1, 30, 25],
    ]) {
      const runs = [];
      for (let n = 0; n < 3; n++) {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme: width === 820 ? 'dark' : 'light',
          serviceWorkers: 'block',
          hasTouch: width < 1000,
        });
        page.setDefaultTimeout(25000);
        let placed = false;
        await page.route('**/mock/place*', (route) => {
          placed = true;
          return route.abort();
        });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.name));
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency,
          downloadThroughput: mbps * 125000,
          uploadThroughput: mbps * 62500,
        });
        await page.addInitScript(() => {
          window.trial = { lcp: 0, cls: 0, longest: 0 };
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) window.trial.lcp = Math.round(e.startTime);
          }).observe({ type: 'largest-contentful-paint', buffered: true });
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) if (!e.hadRecentInput) window.trial.cls += e.value;
          }).observe({ type: 'layout-shift', buffered: true });
          new PerformanceObserver((list) => {
            for (const e of list.getEntries())
              if (e.interactionId) window.trial.longest = Math.max(window.trial.longest, e.duration);
          }).observe({ type: 'event', durationThreshold: 16, buffered: true });
        });
        const click = async (name) => {
          const button = page.getByRole('button', { name });
          if (width < 1000) await button.tap();
          else await button.click();
        };
        await page.goto(storefront);
        const search = page.getByRole('searchbox', { name: 'Buscar producto' });
        await search.waitFor();
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all([...document.querySelectorAll('.logo,.cover')].map((el) => el.decode()));
        });
        await page.waitForTimeout(500);
        await search.fill('Café');
        await click(/Ver detalles de Café de Coatepec/);
        await click(/Agregar una unidad/);
        await click(/Sumar Café de Coatepec/);
        await click(/Ver pedido \(2\)/);
        const modal = page.getByRole('dialog', { name: 'Revisar pedido' });
        await modal.getByText(/2 × Café de Coatepec/).waitFor();
        assert(await modal.getByText(/Paga en efectivo al recoger/).isVisible());
        assert(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        if (n === 0) await page.screenshot({ path: base + '/pedido-' + width + '.png' });
        await click('Cerrar');
        await click(/Quitar Café de Coatepec/);
        await click(/Quitar Café de Coatepec/);
        await page.getByRole('button', { name: /Agregar Café de Coatepec/ }).waitFor();
        await page.waitForTimeout(400);
        assert.equal(await page.locator('.foot').count(), 0);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        assert(!placed);
        assert.deepEqual(errors, []);
        runs.push(await page.evaluate(() => window.trial));
        await page.close();
      }
      console.log(
        JSON.stringify({
          width,
          cpu,
          mbps,
          latency,
          runs,
          medianLcp: median(runs, 'lcp'),
          medianLongest: median(runs, 'longest'),
          maxCls: Math.max(...runs.map((x) => x.cls)),
        }),
      );
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message.slice(0, 440));
  process.exitCode = 1;
});
