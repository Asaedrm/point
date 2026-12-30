// Run via bun --no-env-file tests/subscription-e2e.ts --studio
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { chromium } = require('playwright-core');
const jsQR = require('jsqr');

(async () => {
  const {
    credentials,
    admin: operator,
    otp,
    point,
    panel,
    api,
    productId,
  } = JSON.parse(readFileSync(0, 'utf8'));
  for (const origin of [point, panel, api]) assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--no-proxy-server',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  const errors = [];
  const button = (p, name) => p.getByRole('button', { name, exact: true });
  const field = (p, name) => p.locator('[name="' + name + '"]');
  const step = (name) => console.log('· ' + name);
  const status = async (p, endpoint, action) => {
    const wait = p.waitForResponse(
      (r) => r.url().endsWith('/' + endpoint) && r.request().method() !== 'OPTIONS',
    );
    await action();
    const r = await wait;
    assert.equal(r.status(), 200, endpoint);
    return r.json();
  };
  const capture = async (page, view, widths = [1280, 820, 390, 320]) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 860 });
      const dark = width === 820 || width === 390;
      const control = page.locator('point-theme button').first();
      const mode = await page.evaluate(() => document.documentElement.dataset.theme);
      if ((mode === 'dark') !== dark) await control.evaluate((b) => b.click());
      await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo(0, 0);
      });
      await page.screenshot({
        path: '.tools/shop-review/' + view + '-' + width + '.png',
        animations: 'disabled',
        fullPage: true,
      });
      const issues = await page.evaluate(() => {
        const all = document.querySelectorAll(
          'point-shop-studio button,point-shop-studio section,point-shop-studio form,point-shop-studio .preview,point-shop-directory article,point-shop-directory section,point-shop-directory button,point-shop-directory dialog[open]',
        );
        return [document.documentElement, ...all]
          .filter((el) => el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0)
          .map((el) => el.tagName + ' ' + el.className + ' ' + el.scrollWidth + '>' + el.clientWidth);
      });
      assert.deepEqual(issues, [], view + ' overflow ' + width + ' ' + issues.join(', '));
    }
    await page.setViewportSize({ width: 1280, height: 860 });
  };
  const signIn = async (admin, account) => {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      locale: 'es-MX',
      viewport: { width: 1280, height: 860 },
    });
    page.setDefaultTimeout(8500);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname);
    });
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (![point, panel, api].includes(url.origin)) return route.abort();
      if (!admin && url.pathname === '/api/pos/me' && req.method() === 'GET') {
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...(await response.json()), card: 'sandbox' } });
      }
      if (url.pathname === '/api/pos/terminal' || url.pathname === '/api/pos/sales') {
        errors.push('Unexpected charge');
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(admin ? panel : point);
    for (const [name, value] of Object.entries(account)) await field(page, name).first().fill(value);
    await button(page, admin ? 'Entrar al panel' : 'Iniciar sesión').click();
    if (admin) {
      await field(page, 'otp').fill(otp);
      await button(page, 'Entrar al panel').click();
    }
    await page
      .locator(admin ? 'point-platform-summary .snapshot' : '[data-pos-sync]')
      .first()
      .waitFor();
    return page;
  };
  const buyer = async (path, body) => {
    const res = await fetch(api + '/mock/' + path, {
      method: 'POST',
      headers: { Origin: api, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, 'public ' + path);
    return res.json();
  };
  try {
    const a = await signIn(true, operator);
    const p = await signIn(false, credentials);
    const studio = p.locator('point-shop-studio');
    const nav = (route) => p.locator('nav a[href="#' + route + '"]').click();
    await nav('tienda');
    await button(studio, 'Personalizar tienda').click();
    await button(studio, 'Color #14624b').click();
    assert.equal(await studio.locator('input').count(), 0);
    assert.equal(await button(studio, 'Publicar tienda').count(), 0);
    await capture(p, 'preview');
    await button(studio, 'Ver plan Plus').click();
    await button(p, 'Revisar suscripción a Plus').click();
    await button(p, 'Activar Plus en prueba').click();
    await p.locator('point-subscription').waitFor({ state: 'detached' });
    await button(studio, 'Editar catálogo').click();
    await field(p, 'open').selectOption({ label: 'Abierta' });
    await p.locator('.choice input').first().check();
    await status(p, 'shop', () => button(p, 'Guardar catálogo').click());
    await studio.getByText(/Consultando la tienda/).waitFor({ state: 'detached' });
    await button(studio, 'Personalizar tienda').click();
    await field(studio, 'slug').fill('admin');
    await studio.getByText(/ocupado o reservado/).waitFor();
    await field(studio, 'slug').fill('Café Nube 2026');
    await studio.getByText(/cafenube2026.cobrario.com está disponible/).waitFor();
    await field(studio, 'description').fill('Horneamos pan de masa madre cada mañana.');
    await field(studio, 'hours').fill('Lunes a sábado de 8 a 18 h');
    await field(studio, 'contact').fill('pedidos@example.invalid');
    assert.equal(await field(studio, 'location').count(), 0);
    assert(!(await studio.innerText()).includes('Dirección privada'));
    await field(studio, 'publishLocation').check();
    await field(studio, 'location').fill('Frente al kiosco de prueba');
    await button(studio, 'Color #14624b').click();
    const files = studio.locator('input[type=file]');
    const picture = {
      name: 'producto.png',
      mimeType: 'image/png',
      buffer: await (await p.request.get(point + '/products/1.png')).body(),
    };
    await files.nth(0).setInputFiles({ ...picture, buffer: Buffer.from('Not a picture') });
    await studio
      .getByRole('alert')
      .filter({ hasText: /Elige un archivo JPG/ })
      .waitFor();
    await files.nth(0).setInputFiles(picture);
    await studio.locator('img.logo').waitFor();
    await files.nth(1).setInputFiles(picture);
    await studio.locator('img.cover').waitFor();
    await capture(p, 'editor');
    await p.setViewportSize({ width: 390, height: 860 });
    await button(studio, 'Ver vista previa').first().click();
    assert(await studio.locator('#store-preview').evaluate((el) => document.activeElement === el));
    await button(studio, 'Volver a editar').click();
    await p.setViewportSize({ width: 1280, height: 860 });
    const saved = await status(p, 'shop/save', () => button(studio, 'Guardar personalización').click());
    assert.equal(saved.status, 'unpublished');
    assert.equal(saved.slug, 'cafenube2026');
    assert.equal(saved.profile.color, '#14624b');
    for (const [key, limit] of [
      ['logo', 24 * 1024],
      ['cover', 90 * 1024],
    ]) {
      assert(saved.profile[key].startsWith('data:image/jpeg;base64,'));
      assert(Buffer.from(saved.profile[key].split(',')[1], 'base64').length <= limit);
    }
    await capture(p, 'draft', [1280, 390]);
    step('Esencial, activación Plus, nombre reservado, vista previa, fotos optimizadas y borrador');
    await button(studio, 'Publicar tienda').click();
    const share = studio.locator('point-shop-share');
    const image = share.locator('img');
    await image.waitFor();
    const href = await share.locator('a.address').getAttribute('href');
    assert(href.startsWith(api + '/#tienda/'));
    const code = href.split('/').pop();
    const qrData = () =>
      image.evaluate(async (img) => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 400;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 400, 400);
        return Array.from(ctx.getImageData(0, 0, 400, 400).data);
      });
    assert.equal(jsQR(Uint8ClampedArray.from(await qrData()), 400, 400).data, href);
    assert.equal(await share.locator('a[download]').getAttribute('download'), 'QR-cafenube2026.png');
    await capture(p, 'qr');
    const visible = await buyer('store', { code });
    assert.equal(visible.products.length, 1);
    assert.equal(visible.profile.location, 'Frente al kiosco de prueba');
    assert(!JSON.stringify(visible).includes('Dirección privada'));
    await buyer('store-event', { code });
    await buyer('store-event', { code, productId });
    const statsData = await status(p, 'shop/stats', () => button(studio, 'Estadísticas').click());
    assert.equal(statsData.current.visits, 1);
    const stats = p.locator('point-shop-stats');
    await stats.getByText('Comparar sucursales').waitFor();
    await stats.locator('.product').filter({ hasText: 'Pan de prueba' }).waitFor();
    await status(p, 'shop/stats', () => stats.locator('.top select').selectOption('7'));
    await stats.getByLabel('Indicador por sucursal').selectOption('rate');
    await capture(p, 'stats');
    await status(p, 'shop/stats', () => stats.locator('.top select').selectOption('90'));
    step('Publicación, QR decodificado, perfil público, eventos y comparación de sucursales');
    await button(studio, 'Personalizar tienda').click();
    await field(studio, 'slug').fill('Café Plaza');
    await field(studio, 'confirmRename').check();
    await field(studio, 'publishLocation').uncheck();
    const renamed = await status(p, 'shop/save', () =>
      button(studio, 'Guardar personalización').click(),
    );
    assert.equal(renamed.code, code);
    const updated = await buyer('store', { code });
    assert(!updated.profile.location);
    await button(studio, 'Personalizar tienda').click();
    assert(await field(studio, 'slug').evaluate((el) => el.readOnly));
    await button(studio, 'Mi tienda').click();
    await button(studio, 'Compartir tienda').click();
    await image.waitFor();
    assert.equal(await share.locator('a.address').getAttribute('href'), href);
    assert.equal(jsQR(Uint8ClampedArray.from(await qrData()), 400, 400).data, href);
    await button(studio, 'Mi tienda').click();
    const catalog = async (open) => {
      await button(studio, 'Editar catálogo').click();
      await field(p, 'open').selectOption({ label: open ? 'Abierta' : 'Pausada' });
      await status(p, 'settings', () => button(p, 'Guardar catálogo').click());
      await studio.getByText(open ? 'Activa' : 'Pausada', { exact: true }).waitFor();
      await button(studio, 'Compartir tienda').waitFor({ state: open ? 'visible' : 'detached' });
    };
    await catalog(false);
    assert.equal((await buyer('store', { code })).products.length, 0);
    await catalog(true);
    assert.equal((await buyer('store', { code })).products.length, 1);
    step('Cambio de nombre y bloqueo, privacidad, QR anterior, pausa y reapertura');
    assert.equal(await button(p, 'Tiendas en línea').count(), 0);
    await button(a, 'Tiendas en línea').click();
    const directory = a.locator('point-shop-directory');
    await directory.getByText('cafeplaza.cobrario.com').waitFor();
    await field(directory, 'search').fill('cafeplaza');
    await status(a, 'shops/list', () => button(directory, 'Buscar tiendas').click());
    await capture(a, 'directory');
    const manage = async (action, reason) => {
      await button(directory, action).click();
      const reasonField = field(directory, 'reason');
      await reasonField.fill('corto');
      assert(await button(directory, 'Confirmar cambio').isDisabled());
      await reasonField.fill(reason);
      if (action === 'Suspender tienda') await capture(a, 'confirm', [390]);
      await status(a, 'shops/manage', () => button(directory, 'Confirmar cambio').click());
      await directory.locator('dialog').waitFor({ state: 'hidden' });
    };
    await manage('Suspender tienda', 'Incidencia ficticia de prueba');
    assert.equal((await buyer('store', { code })).products.length, 0);
    await button(studio, 'Actualizar estado').click();
    await studio.getByText('Esta tienda está suspendida').waitFor();
    await manage('Reactivar tienda', 'Incidencia ficticia resuelta');
    await button(studio, 'Actualizar estado').click();
    await button(studio, 'Compartir tienda').waitFor();
    await button(directory, 'Nombres reservados').click();
    await field(directory, 'reserved').fill('admin');
    assert(await button(directory, 'Reservar nombre').isDisabled());
    await field(directory, 'reserved').fill('Atención local');
    await manage('Reservar nombre', 'Uso interno de prueba');
    await directory.locator('.entry').filter({ hasText: 'atencionlocal.cobrario.com' }).waitFor();
    await manage('Liberar nombre', 'Cierre de prueba interna');
    await button(directory, 'Historial').click();
    await directory.getByText('Cierre de prueba interna').waitFor();
    assert.equal(await directory.locator('.log').count(), 4);
    await capture(a, 'history', [1280, 390]);
    await a.close();
    step('Acceso del operador, suspensión, restauración, reservas y auditoría');
    // The Rust suite tests elapsed periods. Exercise the hints and links on both dates in Chrome.
    for (const state of ['grace', 'expired']) {
      await p.route(api + '/api/pos/shop', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        return route.fulfill({
          response,
          json: { ...(await response.json()), plan: 'Pro', status: state },
        });
      });
      await nav('pedidos');
      await nav('tienda');
      await studio.getByText(/Tu tienda está en pausa/).waitFor();
      assert.equal(await studio.getByText(/gracia de 30 días/).count(), state === 'grace' ? 1 : 0);
      assert.equal(await button(studio, 'Compartir tienda').count(), 0);
      await button(studio, 'Ver plan Plus').waitFor();
      await button(studio, 'Ver pedidos').click();
      await p.getByText('Sin pedidos por recoger').waitFor();
      await p.unroute(api + '/api/pos/shop');
    }
    step('Vista simulada de Pro en gracia y al vencer, con acceso a pedidos');
    let qty = 2;
    await p.route(api + '/api/pos/terminal/pending', (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({
        status: 200,
        headers: { 'Access-Control-Allow-Origin': point, 'Access-Control-Allow-Credentials': 'true' },
        json: {
          state: 'approved',
          amount: 2400 * qty,
          attempt: 'a'.repeat(32),
          order: 'ORD1234567890FIXTURE',
          created: Date.now(),
          lines: [{ id: productId, price: 2400, qty }],
        },
      });
    });
    await nav('vender');
    await p.locator('.sale-product .item').filter({ hasText: 'Pan de prueba' }).click();
    const recover = button(p, 'Consultar orden pendiente');
    await p.locator('.cart-actions button.primary').click();
    await p
      .locator('pt-payment .recover')
      .getByText(/2 × Pan de prueba/)
      .waitFor();
    assert(await recover.isDisabled());
    await p.keyboard.press('Escape');
    qty = 1;
    await p.locator('.cart-actions button.primary').click();
    await p
      .locator('pt-payment .recover')
      .getByText(/El ticket coincide/)
      .waitFor();
    assert(await recover.isEnabled());
    assert.equal(await button(p, 'Tarjeta').getAttribute('aria-pressed'), 'true');
    await p.keyboard.press('Escape');
    step('Recuperación de terminal simulada con ticket coincidente y distinto, sin cargos');
    assert.deepEqual(errors, []);
    console.log('OK · Caja y Admin, temas claro y oscuro en 1280, 820, 390 y 320 px.');
  } catch (e) {
    console.error(errors);
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
