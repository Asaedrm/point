// Validate local output by default. --staging checks the deployed public demo only.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { resolve, sep } from 'node:path';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text());
  });
  const root = resolve('dist');
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (url.href === 'https://api.cobrario.com/mock/website' )
      return route.fulfill({json:{offer:null},headers:{'Access-Control-Allow-Origin':'https://cobrario.com'}});
    if (url.origin !== 'https://cobrario.com' || !file.startsWith(root + sep)) return route.abort();
    if (process.argv.includes('--staging')) return route.continue();
    return route.fulfill({ path: file });
  });
  for (const width of [1440, 375, 320, 428, 768, 805, 970, 1185, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('https://cobrario.com/');
    await page.evaluate(() => document.fonts.ready);
    if (width === 1440) {
      assert.equal(await page.locator('h1').count(), 1);
      assert.equal(
        await page.locator('link[rel=canonical]').getAttribute('href'),
        'https://cobrario.com/',
      );
      assert.equal(await page.locator('a[href*="admin.cobrario.com"]').count(), 0);
      for (const app of ['caja', 'wallet'])
        assert.equal(
          await page.locator('#' + app + ' a').getAttribute('href'),
          'https://' + (app === 'caja' ? 'app' : app) + '.cobrario.com/',
        );
      assert.equal(await page.locator('#instalar a').getAttribute('href'), 'https://app.cobrario.com/');
      const decoded = await page.evaluate(async () => {
        const urls = new Set([...document.querySelectorAll('a[href^="/capturas/"]')].map((a) => a.href));
        for (const url of urls) {
          const img = new Image();
          img.src = url;
          await img.decode();
        }
        return urls.size;
      });
      assert.equal(decoded, 10);
    }
    assert(
      await page.evaluate(() =>
        [...document.querySelectorAll('a[href^="#"]')].every((a) => document.querySelector(a.hash)),
      ),
    );
    if ([320, 375, 805, 1185, 1440].includes(width)) {
      await page.locator('.store').evaluate((img) => img.decode());
      await page.screenshot({ path: '.astro/hero-' + width + '.png' });
      await page.screenshot({ path: '.astro/preview-' + width + '.png', fullPage: true });
      await page.locator('#producto').screenshot({ path: '.astro/product-' + width + '.png' });
      await page.locator('#planes').screenshot({ path: '.astro/plans-' + width + '.png' });
    }
    await page.locator('label[for="vista-movil"]').click();
    const tourLabels = await page
      .locator('.desktop > label')
      .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().top));
    assert.equal(new Set(tourLabels).size, width <= 540 ? 2 : 1, 'pestañas en ' + width);
    if ([320, 1440].includes(width)) {
      await page.locator('#producto').screenshot({ path: '.astro/mobile-tour-' + width + '.png' });
    }
    for (const id of [
      'catalogo',
      'cobro',
      'ticket',
      'venta',
      'vista-web',
      'vista-inventario',
      'vista-escritorio',
    ]) {
      await page.locator('label[for="' + id + '"]').click();
      const image = page.locator('#' + id + ':checked + label + * img').first();
      await image.waitFor();
      await image.evaluate((img) => img.decode());
      assert.equal(await image.getAttribute('src'), '/capturas/' + id.replace('vista-', '') + '.webp');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(overflow, 0, width + 'px / ' + id);
    }
    await page.getByRole('link', { name: 'Probar una venta' }).first().click();
    assert.equal(await page.locator('.total b').textContent(), '$58');
    await page.getByLabel('Añadir una unidad de Papas').click();
    assert.equal(await page.locator('#receipt-total').textContent(), '$76');
    await page.locator('#charge').click();
    assert.match(await page.locator('#result').innerText(), /18 refrescos.*10 bolsas de papas/);
    assert(await page.locator('#cafeteria').isDisabled());
    assert(await page.locator('#next-step a[href="#planes"]').isVisible());
    assert(await page.locator('#next-step a[href="#accesos"]').isVisible());
    await page.locator('#returns button').last().click();
    assert.equal(await page.locator('#receipt-total').textContent(), '$58');
    await page.locator('#charge').click();
    assert(await page.locator('#next-step').isHidden());
    await page.locator('label[for="cafeteria"]').click();
    assert.equal(await page.locator('.total b').textContent(), '$115');
    await page.getByLabel('Añadir una unidad de Concha').click();
    assert.equal(await page.locator('.total b').textContent(), '$140');
    await page.locator('#charge').click();
    assert.match(await page.locator('#result').innerText(), /18 lattes.*10 conchas/);
    const latte = page.locator('#returns button').first();
    const concha = page.locator('#returns button').last();
    await concha.click();
    assert.equal(await page.locator('.total b').textContent(), '$115');
    assert.match(await page.locator('#result').innerText(), /18 lattes.*11 conchas/);
    if ([320, 1440].includes(width))
      await page.locator('#demo').screenshot({ path: '.astro/refund-' + width + '.png' });
    await concha.click();
    assert(await concha.isDisabled());
    await latte.click();
    await latte.click();
    assert.equal(await page.locator('.total b').textContent(), '$0');
    assert.match(await page.locator('#result').innerText(), /20 lattes.*12 conchas/);
    assert(await page.locator('#returns').isHidden());
    await page.locator('#charge').click();
    assert.equal(await page.locator('.total b').textContent(), '$115');
    const search = page.locator('#find');
    const results = page.locator('#topics li:visible');
    await search.fill('devoluciones');
    assert((await results.count()) > 0);
    await search.fill('¿Cómo hacer una devolución?');
    assert(await results.getByText('Devoluciones completas o parciales').isVisible());
    await search.fill('metricas');
    await page.locator('#tier').selectOption('0');
    assert(await page.locator('#empty').isVisible());
    await page.locator('#tier').selectOption('1');
    await page.locator('#app').selectOption({ label: 'Móvil' });
    assert((await results.count()) >= 1);
    await page.locator('#filters button').click();
    assert.equal(await search.inputValue(), '');
    await page.locator('#area').selectOption({ label: 'Conexión y dispositivos' });
    await search.fill('wifi');
    await page.locator('#tier').selectOption('1');
    assert.equal(await results.count(), 1);
    await page.locator('#tier').selectOption('2');
    assert.equal(await results.count(), 2);
    for (const plan of ['Pro', 'Plus']) {
      const button = page.getByRole('button', { name: 'Explorar ' + plan, exact: true });
      const dialog = page.getByRole('dialog');
      await button.click();
      assert(await dialog.isVisible());
      assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
      assert.equal(
        await dialog.locator('a.cta').getAttribute('href'),
        'https://app.cobrario.com/#ajustes',
      );
      if ([320, 1440].includes(width)) {
        await dialog.screenshot({ path: '.astro/' + plan + '-' + width + '.png' });
      }
      if (plan === 'Pro') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Cerrar ejemplo' }).click();
      assert(await dialog.isHidden());
      assert(await button.evaluate((el) => document.activeElement === el));
    }
    await page.locator('.matrix summary').click();
    assert((await page.locator('.matrix tbody tr').count()) >= 13);
    const store = page.locator('.matrix tbody tr').filter({hasText: 'Tienda personalizada'});
    assert.deepEqual(await store.locator('td').evaluateAll((cells) =>
      cells.map(cell => cell.lastChild.textContent.trim())), ['—', '—', 'Solo Plus']);
    assert.equal(await page.locator('.plan.plus strong').innerText().then(text => text.startsWith('$149')), true);
    assert(await page.locator('.store-example').isVisible());
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'tabla ' + width,
    );
    if ([320, 375, 1440].includes(width)) {
      await page.locator('#funciones').screenshot({ path: '.astro/guide-' + width + '.png' });
      await page.locator('#planes').screenshot({ path: '.astro/tiers-' + width + '.png' });
    }
    await page.locator('#preguntas summary').first().click();
    assert.deepEqual(errors, []);
    console.log('OK', width);
  }
  if (process.argv.includes('--cover')) {
    await page.setViewportSize({ width: 1200, height: 630 });
    await page.goto('https://cobrario.com/');
    await page.evaluate(() => document.fonts.ready);
    await page.locator('.store').evaluate((img) => img.decode());
    await page.addStyleTag({
      content: `
      nav, .login, .actions, main > :not(.hero), footer { display: none; }
      header { position: absolute; top: 34px; left: 6%; height: 60px; border: 0; }
      .hero { height: 630px; padding: 0; }
      .pitch { margin-top: 62px; }
      .hero p { margin-bottom: 0; }
    `,
    });
    await page.screenshot({ path: 'public/portada.png' });
  }
} finally {
  await browser.close();
}
