// Run after compiling the demo build. Only static files from that build are served.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { resolve, sep } from 'node:path';
import sharp from 'sharp';

const screenshots = 'public/capturas';
await mkdir(screenshots, { recursive: true });

async function save(name, png) {
  const info = await sharp(png)
    .webp({ quality: 91, effort: 6 })
    .toFile(screenshots + '/' + name + '.webp');
  console.log(name, info.width + '×' + info.height, Math.round(info.size / 1024) + ' KiB');
  if (name === 'web' || name === 'venta') {
    const width = name === 'web' ? 880 : 420;
    await sharp(png)
      .resize({ width })
      .webp({ quality: 88, effort: 6 })
      .toFile(screenshots + '/' + name + '-' + width + '.webp');
  }
}

async function captureWeb() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const root = resolve('../dist/point/browser');
  try {
    for (const desktop of [true, false]) {
      const page = await browser.newPage({
        viewport: { width: 1320, height: 840 },
        deviceScaleFactor: 1.5,
        locale: 'es-MX',
        colorScheme: 'light',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      const errors = [];
      page.setDefaultTimeout(6500);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
        if (url.origin !== 'http://localhost:4200' || !file.startsWith(root + sep)) return route.abort();
        return route.fulfill({ path: file });
      });
      // Select the real Angular desktop controls, without calling Tauri or creating a pairing code.
      if (desktop)
        await page.addInitScript(() => {
          window.isTauri = true;
        });
      const take = async (name) => {
        await page.mouse.move(0, 0);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(Array.from(document.images, (image) => image.decode()));
        });
        await save(name, await page.screenshot({ animations: 'disabled' }));
        assert.deepEqual(errors, []);
      };
      await page.goto('http://localhost:4200/?demo=1');
      const button = (name) => page.getByRole('button', { name }).first();
      await button('Nueva venta').waitFor();
      if (desktop) {
        await button('Nueva venta').click();
        await button('Vincular celular').waitFor();
        for (const label of [/Refresco Cola/, /Papas clásicas/, /Agua natural/, /Refresco Cola/]) {
          await button(label).click();
        }
        await page.locator('.cart .total').getByText('$74.00').waitFor();
        await take('escritorio');
        await page.keyboard.press('F4');
        await page.locator('input[name=tender]').fill('100');
        await button('Confirmar cobro').click();
        await button('Listo').click();
        const reference = await page.evaluate(
          () => JSON.parse(localStorage.getItem('point.demo.1')).branches[0].sales[0].ref,
        );
        await page.locator('.pos input').fill(reference);
        await page.keyboard.press('Enter');
        await page.locator('.item-return').filter({ hasText: 'Refresco Cola' }).locator('input').check();
        await page.locator('pt-return-panel footer strong').getByText('$20.00').waitFor();
        await take('devolucion');
      } else {
        await take('web');
        await page.locator('nav a[href="#inventario"]').click();
        await page.getByLabel('Orden de productos').selectOption('most');
        await take('inventario');
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (!process.argv.includes('--mobile')) await captureWeb();
if (!process.argv.includes('--web')) {
  for (const name of ['venta', 'catalogo', 'cobro', 'ticket']) {
    await save(name, '../mobile/build/marketing/' + name + '.png');
  }
  await save('inventario-movil', '../mobile/build/marketing/inventario.png');
  await save('tendencias', '../mobile/build/marketing/tendencias.png');
}
