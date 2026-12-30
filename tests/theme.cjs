const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const { deflateSync } = require('node:zlib');

const ticket = deflateSync(
  JSON.stringify({
    number: 12,
    branch: 'Centro',
    box: 'Caja 01',
    date: '20/01/2026',
    method: 'Efectivo',
    received: 5000,
    paid: true,
    items: [['Café', 1, 5000]],
  }),
).toString('base64url');

// Use the production bundles with isolated fixtures, without a running POS server.
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [app, route, selector] of [
      ['point', '/', '.pos-entry .panel'],
      ['point', '/?demo=1#inicio', 'header'],
      ['point', '/?demo=1#vender', 'header'],
      ['admin', '/', '.login'],
      ['wallet', '/', '.paper'],
      ['wallet', '/#tienda/' + 'a'.repeat(32), 'article'],
      ['point', '/alta.html', '.theme-control'],
      ['point', '/codigos.html', 'article'],
      ['point', '/#ticket/' + ticket, 'section'],
    ]) {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      const page = await context.newPage();
      const desktop = route.includes('vender');
      if (desktop)
        await page.addInitScript(() => {
          window.isTauri = true;
          window.__TAURI_INTERNALS__ = {
            metadata: { currentWindow: { label: 'main' } },
            async invoke(command, args) {
              if (command === 'plugin:window|set_theme') window.nativeTheme = args.value;
            },
          };
        });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.setDefaultTimeout(5000);
      await page.context().route('**/*', (r) => {
        const { pathname, origin } = new URL(r.request().url());
        if (origin !== 'http://localhost:4301') return r.abort();
        if (pathname === '/mock/store')
          return r.fulfill({
            json: {
              name: 'Cobrario',
              open: true,
              pickup: 'Centro',
              products: [{ id: 1, name: 'Café', price: 5000, stock: 5, category: 'Bebidas' }],
            },
          });
        if (pathname.startsWith('/mock/'))
          return r.fulfill({
            json: {
              session: 'demo',
              tickets: [],
              profile: {
                name: 'Valeria Cruz',
                phone: '525512345678',
                demo: true,
                code: 'PW10123456789ABCDEF1234',
              },
            },
          });
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        return r.fulfill({ path: path.join(__dirname, '../dist', app, 'browser', file) });
      });
      const url = 'http://localhost:4301' + route;
      await page.goto(url);
      const button = (name) => page.getByRole('button', { name, exact: true });
      const theme = (dark) => button(dark ? 'Usar tema claro' : 'Usar tema oscuro');
      const surface = page.locator(selector).first();
      await surface.waitFor();
      const color = () => surface.evaluate((el) => getComputedStyle(el).backgroundColor);
      const light = await color();
      if (desktop) await page.locator('.item:enabled').first().click();
      if (route.includes('#ticket')) await page.getByText('Descargar PDF').waitFor();
      await theme(false).click();
      await theme(true).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('point.theme')), 'dark');
      assert.notEqual(await color(), light, app + route);
      if (desktop) {
        await page.locator('.cart-line').first().waitFor();
        await page.waitForFunction(() => window.nativeTheme === 'dark');
      }
      if (route.includes('inicio')) {
        const second = await context.newPage();
        await second.goto(url);
        await second.getByRole('button', { name: 'Usar tema claro' }).click();
        await theme(false).waitFor();
        await theme(false).click();
        await second.getByRole('button', { name: 'Usar tema claro' }).waitFor();
        await second.close();
      }
      if (app === 'admin') {
        await page.locator('button.enter').click();
        await page.locator('.workspace header').waitFor();
      }
      await page.reload();
      await theme(true).waitFor();
      for (const width of [1360, 1024, 820, 768, 390, 360, 320]) {
        await page.setViewportSize({ width, height: 880 });
        await page.evaluate(() => document.fonts.ready);
        const usable = await theme(true).evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return (
            el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) &&
            document.documentElement.scrollWidth <= innerWidth
          );
        });
        assert.ok(usable, app + route + ' ' + width);
        if (process.env.POINT_THEME_PREVIEWS && [1360, 360].includes(width)) {
          await page.screenshot({
            path: path.join(
              process.env.POINT_THEME_PREVIEWS,
              app + '-' + route.split('/')[1].replace(/[^a-z]/g, '') + '-' + width + '.png',
            ),
          });
        }
      }
      await theme(true).click();
      await theme(false).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('point.theme')), 'light');
      assert.deepEqual(errors, []);
      await context.close();
      console.log('OK', app, route.split('/').slice(0, 2).join('/'));
    }
  } finally {
    await browser.close();
  }
})();
