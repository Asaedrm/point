// Build the optimized, local Angular client first (without POINT_RELEASE).
// No real accounts, service workers or external HTTP requests are involved.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { readFileSync, existsSync, mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve, extname } = require('node:path');
const { createServer } = require('node:http');
const { gzipSync } = require('node:zlib');

const root = resolve(process.argv[2] || 'dist/point/browser');
const runs = Number(process.env.POINT_PERF_RUNS || 3);
const trace = process.argv.includes('--trace');
const baseline = process.argv.includes('--baseline');
assert.ok(Number.isInteger(runs) && runs > 0 && runs % 2 === 1, 'Usa un número impar de repeticiones.');
const out = '.tools/perf-pos';
const profiles = [
  { name: 'phone', width: 360, height: 740, rate: 6 },
  { name: 'tablet', width: 768, height: 1024, rate: 4 },
  { name: 'desktop', width: 1366, height: 768, rate: 1 },
];
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const files = new Map();
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = join(root, path === '/' ? 'index.html' : path);
  const content = mime[extname(file)];
  if (!file.startsWith(root + '/') || !content || !existsSync(file)) return res.writeHead(404).end();
  if (!files.has(file)) files.set(file, gzipSync(readFileSync(file)));
  res.writeHead(200, {
    'Content-Type': content,
    'Content-Encoding': 'gzip',
    'Cache-Control': 'no-store',
  });
  res.end(files.get(file));
});

function metrics() {
  const m = (window.sample = { lcp: 0, cls: 0, longest: 0, events: [] });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      m.lcp = Math.round(e.startTime);
      m.lcpElement = e.element?.tagName;
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  let start = 0,
    last = 0,
    score = 0;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      if (e.startTime - start > 5000 || e.startTime - last > 1000) {
        score = 0;
        start = e.startTime;
      }
      score += e.value;
      m.cls = Math.max(m.cls, score);
      last = e.startTime;
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) m.longest = Math.max(m.longest, Math.round(e.duration));
  }).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (!e.interactionId) continue;
      m.events.push({
        name: e.name,
        duration: e.duration,
        delay: Math.round(e.processingStart - e.startTime),
        handler: Math.round(e.processingEnd - e.processingStart),
        paint: Math.round(Math.max(0, e.duration - (e.processingEnd - e.startTime))),
      });
    }
  }).observe({ type: 'event', durationThreshold: 16, buffered: true });
}

async function pageOf(browser, origin, profile, count, run) {
  const { width, height, rate, name } = profile;
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: name !== 'desktop',
    serviceWorkers: 'block',
    locale: 'es-MX',
  });
  const errors = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  if (count > 20) {
    await page.goto(origin + '/?demo=1#vender');
    await page.locator('.item').first().waitFor();
    await page.evaluate((n) => {
      const state = JSON.parse(localStorage.getItem('point.demo.1'));
      const shop = state.branches[0];
      shop.demo = 0;
      shop.lots = [];
      const sample = shop.products;
      shop.products = Array.from({ length: n }, (_, i) => {
        const p = sample[i % sample.length];
        const id = i + 1;
        const code = i === 0 ? p.code : String(7400000000000 + id);
        const stock = 20 + (i % 25);
        shop.lots.push({
          id,
          productId: id,
          qty: 3,
          code: 'L' + id,
          expiry: '2050-08-31',
          cost: p.cost,
        });
        return { ...p, id, name: p.name + ' ' + id, code, stock, min: i % 4 === 0 ? 23 : 2 };
      });
      localStorage.setItem('point.demo.1', JSON.stringify(state));
    }, count);
  }
  const tracing = trace && name === 'phone' && count > 20 && run === 0;
  if (tracing)
    await cdp.send('Tracing.start', {
      categories: 'devtools.timeline,blink.user_timing,v8.execute,loading',
      transferMode: 'ReturnAsStream',
    });
  await page.addInitScript(metrics);
  await page.goto(origin + '/?demo=1&test=' + run + '#vender');
  const catalog = page.locator('.catalog');
  const item = page.locator('.item:enabled').first();
  await item.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(550);
  const nodes = await catalog.locator('.item').count();
  assert.ok(nodes >= 20);
  if (run === 0)
    await page.screenshot({ path: out + '/' + name + '-' + count + '.png', animations: 'disabled' });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'overflow ' + name,
  );
  await item.click();
  const search = page.locator('.pos input');
  await search.fill('refresco');
  await page.locator('.item').first().waitFor();
  await search.fill('7501000000012');
  await search.press('Enter');
  await page.locator('.show-cart').filter({ hasText: '(2)' }).waitFor({ state: 'attached' });
  if (name === 'phone') await page.locator('.show-cart').click();
  const button = page.locator('.cart .primary');
  const box = await button.boundingBox();
  assert.ok(box && box.y + box.height <= height + 1 && box.x + box.width <= width + 1, 'Cobrar ' + name);
  await button.click();
  await page.getByText('Confirmar cobro', { exact: true }).waitFor();
  await page.waitForTimeout(350);
  const result = await page.evaluate(() => {
    const { lcp, lcpElement, cls, longest, events } = window.sample;
    const slow = events.sort((a, b) => b.duration - a.duration)[0];
    const js = performance
      .getEntriesByType('resource')
      .filter((r) => r.name.endsWith('.js'))
      .reduce((n, r) => n + r.encodedBodySize, 0);
    return {
      lcp,
      lcpElement,
      cls: +cls.toFixed(4),
      longest,
      interaction: slow?.duration ?? 0,
      slow,
      js,
    };
  });
  if (tracing) {
    const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    const { stream } = await done;
    let trace = '';
    while (true) {
      const { data, eof } = await cdp.send('IO.read', { handle: stream });
      trace += data;
      if (eof) break;
    }
    await cdp.send('IO.close', { handle: stream });
    writeFileSync(out + '/trace.json', trace);
  }
  if (!baseline && count === 500 && run === 0) {
    assert.equal(nodes, 36, 'La caja limita las tarjetas iniciales del catálogo.');
    await page.keyboard.press('Escape');
    if (name === 'phone' && (await page.locator('.hide-cart').isVisible()))
      await page.locator('.hide-cart').click();
    await search.fill('');
    await page.locator('.catalog-more').click();
    await catalog.locator('.item').nth(71).waitFor({ state: 'attached' });
    assert.equal(await catalog.locator('.item').count(), 72);
    await search.fill('7400000000500');
    await search.press('Enter');
    await page.locator('.show-cart').filter({ hasText: '(3)' }).waitFor({ state: 'attached' });
  }
  assert.deepEqual(errors, []);
  await page.close();
  return { name, count, run, nodes, ...result };
}

(async () => {
  assert.ok(existsSync(join(root, 'index.html')));
  mkdirSync(out, { recursive: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const records = [];
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    console.log('Chrome', browser.version());
    for (const p of profiles)
      for (const count of [20, 500])
        for (let i = 0; i < runs; i++) {
          const row = await pageOf(browser, origin, p, count, i);
          records.push(row);
          console.log(JSON.stringify(row));
          writeFileSync(out + '/records.json', JSON.stringify(records, null, 2));
        }
    const groups = Object.groupBy(records, (row) => row.name + '-' + row.count);
    console.table(
      Object.fromEntries(
        Object.entries(groups).map(([key, rows]) => [
          key,
          Object.fromEntries(
            ['nodes', 'lcp', 'interaction', 'longest', 'js', 'cls'].map((metric) => [
              metric,
              rows.map((row) => row[metric]).sort((a, b) => a - b)[Math.floor(runs / 2)],
            ]),
          ),
        ]),
      ),
    );
  } finally {
    await browser?.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
