// All requests are fulfilled from local builds. Nothing is sent to cobrario.com.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { resolve, sep } = require('node:path');
const { readFileSync } = require('node:fs');
const { randomUUID, createHash } = require('node:crypto');
const button = (page, name) => page.getByRole('button', { name, exact: true });
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 375, height: 820 },
    });
    page.setDefaultTimeout(6500);
    const actions = [],
      errors = [];
    const id = randomUUID();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.href === 'https://api.cobrario.com/mock/website') {
        assert(!req.headers().cookie);
        assert(!req.headers().referer);
        const headers = { 'Access-Control-Allow-Origin': 'https://cobrario.com' };
        if (req.method() === 'POST') {
          const data = JSON.parse(req.postData());
          assert.deepEqual(Object.keys(data).sort(), ['event', 'session']);
          actions.push(data);
          return route.fulfill({ headers, json: { session: id } });
        }
        return route.fulfill({
          headers,
          json: {
            offer: {
              code: 'BUENFIN-20000',
              title: 'Buen Fin',
              discount: 20,
              due: 6320,
              ends: Date.now() + 86400000,
              sandbox: true,
            },
          },
        });
      }
      assert(['https://app.cobrario.com', 'https://cobrario.com'].includes(url.origin));
      const root = resolve(
        url.hostname === 'app.cobrario.com' ? 'dist/staging/point/browser' : 'marketing/dist',
      );
      const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      assert(path.startsWith(root + sep));
      if (url.hostname === 'cobrario.com' && url.pathname === '/') {
        const html = readFileSync(path, 'utf8');
        const hashes = Array.from(
          html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g),
          ([, code]) => "'sha256-" + createHash('sha256').update(code).digest('base64') + "'",
        ).join(' ');
        const policy =
          "default-src 'self'; script-src 'self' " +
          hashes +
          "; connect-src 'self' https://api.cobrario.com/mock/website; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
        return route.fulfill({ path, headers: { 'Content-Security-Policy': policy } });
      }
      return route.fulfill({ path });
    });
    const privatePage = await browser.newPage({ serviceWorkers: 'block' });
    await privatePage.addInitScript(() => {
      Object.defineProperty(navigator, 'globalPrivacyControl', { value: true });
      localStorage.setItem('cobrario.metrics', 'yes');
    });
    await privatePage.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.href === 'https://api.cobrario.com/mock/website') {
        assert.equal(route.request().method(), 'GET');
        return route.fulfill({
          json: { offer: null },
          headers: { 'Access-Control-Allow-Origin': 'https://cobrario.com' },
        });
      }
      assert.equal(url.origin, 'https://cobrario.com');
      return route.fulfill({
        path: resolve('marketing/dist', '.' + (url.pathname === '/' ? '/index.html' : url.pathname)),
      });
    });
    await privatePage.goto('https://cobrario.com/');
    await privatePage.locator('a[href="#planes"]').first().click();
    assert(await privatePage.locator('#medicion').isHidden());
    await privatePage.evaluate(() => localStorage.clear());
    await privatePage.close();
    await page.goto('https://cobrario.com/');
    await page.locator('#oferta code').waitFor();
    await button(page, 'Rechazar').click();
    await page.locator('a[href="#planes"]').first().click();
    await page.reload();
    assert.equal(actions.length, 0);
    await button(page, 'Medición desactivada').click();
    const waitEvent = () =>
      page.waitForResponse((r) => r.url().endsWith('/mock/website') && r.request().method() === 'POST');
    await Promise.all([waitEvent(), button(page, 'Permitir').click()]);
    await Promise.all([waitEvent(), page.reload()]);
    await Promise.all([waitEvent(), page.locator('a[href="#planes"]').first().click()]);
    assert.deepEqual(actions, [
      { event: 'view', session: '' },
      { event: 'view', session: id },
      { event: 'plans', session: id },
    ]);
    await button(page, 'Medición activada').click();
    await button(page, 'Rechazar').click();
    await page.getByRole('link', { name: 'Abrir Esencial local' }).click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button(page, 'Nuevo producto').click();
    await page.locator('pt-global-catalog summary').click();
    const input = page.locator('pt-global-catalog input');
    const result = page.locator('pt-global-catalog .results button').first();
    const sizes = page.getByRole('group', { name: 'Filtrar por presentación' });
    await input.fill('coca cola');
    await button(sizes, '600 ml').click();
    await result.filter({ hasText: '75007614' }).waitFor();
    assert.equal(await result.locator('strong').textContent(), 'Coca-Cola 600 ml');
    await button(sizes, '500 ml').click();
    await result.filter({ hasText: '75004699' }).waitFor();
    await button(sizes, '500 ml').click();
    await sizes.getByRole('button', { name: 'Todas', pressed: true }).waitFor();
    await button(sizes, '600 ml').click();
    await input.fill('coca cola de 500');
    await result.filter({ hasText: '75004699' }).waitFor();
    assert.equal(
      await page
        .locator('pt-global-catalog .results')
        .getByText(/75009809/)
        .count(),
      0,
    );
    assert.equal(await result.locator('strong').textContent(), 'Coca-Cola 500 ml');
    await result.waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await result.click();
    await page.waitForFunction(() => document.querySelector('[name=code]')?.value.length >= 8);
    const code = await page.locator('[name=code]').inputValue();
    assert.equal(code, '75004699');
    assert.equal(await page.locator('[name=name]').inputValue(), 'Coca-Cola 500 ml');
    await page.locator('[name=price]').fill('19.90');
    await page.locator('[name=cost]').fill('12');
    await page.locator('[name=stock]').fill('4');
    await button(page, 'Guardar en inventario').click();
    await page.locator('button.local-add').click();
    await page.locator('.local-aside').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /Cobrar.*19.90/ }).click();
    await page.getByText(/Venta en efectivo guardada/).waitFor();
    await page.reload();
    await page.getByText(/3 piezas/).waitFor();
    await button(page, 'Historial').click();
    await page.locator('summary').click();
    page.on('dialog', (d) => d.accept());
    await button(page, 'Devolver venta completa').click();
    await page.getByText(/4 piezas/).waitFor();
    await button(page, 'Nuevo producto').click();
    await page.locator('pt-global-catalog summary').click();
    await input.fill(code);
    await result.click();
    await page.waitForFunction(() => document.querySelector('[name=code]')?.value.length >= 8);
    assert.equal(await page.locator('[name=code]').inputValue(), code);
    await page.locator('[name=price]').fill('18.5');
    await button(page, 'Guardar en inventario').click();
    await page.getByText(/Este código ya existe/).waitFor();
    await button(page, 'Cancelar').click();
    await button(page, 'Descargar copia').click();
    const pass = page.getByLabel('Contraseña de la copia');
    const repeat = page.getByLabel('Repetir contraseña');
    const phrase = randomUUID() + 'ñ 🔑';
    await pass.fill(phrase);
    await repeat.fill(phrase + 'x');
    await button(page, 'Cifrar y descargar').click();
    await page.getByText('Las contraseñas no coinciden.').waitFor();
    await repeat.fill(phrase);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button(page, 'Cifrar y descargar').click(),
    ]);
    const backup = readFileSync(await download.path());
    assert(download.suggestedFilename().endsWith('.cobrario'));
    assert.equal(backup.subarray(0, 8).toString(), 'CBRES001');
    assert(!backup.includes(code) && !backup.includes(phrase));
    assert(!(await page.evaluate((p) => JSON.stringify(localStorage).includes(p), phrase)));
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const file = page.locator('input[type=file]');
    const load = (buffer) =>
      file.setInputFiles({ buffer, name: 'copia.cobrario', mimeType: 'application/octet-stream' });
    const tampered = Buffer.from(backup);
    tampered[tampered.length - 1] ^= 1;
    await load(tampered);
    await pass.fill(phrase);
    await button(page, 'Abrir copia').click();
    await page.getByText(/Contraseña incorrecta/).waitFor();
    await button(page, 'Cancelar').click();
    await load(backup);
    await pass.fill(phrase + 'x');
    await button(page, 'Abrir copia').click();
    await page.getByText(/Contraseña incorrecta/).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('cobrario.essential.1')), null);
    await pass.fill(phrase);
    await button(page, 'Abrir copia').click();
    await page.getByText(/4 piezas/).waitFor();
    assert.equal(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem('cobrario.essential.1')).sales[0].returned,
      ),
      true,
    );
    const legacy = await page.evaluate(() => localStorage.getItem('cobrario.essential.1'));
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await file.setInputFiles({
      buffer: Buffer.from(legacy),
      name: 'copia.json',
      mimeType: 'application/json',
    });
    await page.getByText(/4 piezas/).waitFor();
    assert.equal(actions.length, 3);
    assert.deepEqual(errors, []);
    console.log(
      'OK · consentimiento, vistas, catálogo, caja local, devolución, duplicado, copia cifrada y migración JSON',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
