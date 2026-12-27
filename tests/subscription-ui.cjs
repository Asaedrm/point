// Started by tests/subscription-e2e.ts with an isolated database.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

(async () => {
  const { credentials, other } = JSON.parse(readFileSync(0, 'utf8'));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const capture = async (page, name) => {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: '.tools/subscription/' + name + '-' + width + '.png',
        fullPage: true,
        animations: 'disabled',
      });
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + ' overflow ' + width,
      );
    }
    await page.setViewportSize({ width: 1280, height: 850 });
  };
  const signIn = async (isAdmin, account = credentials) => {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      locale: 'es-MX',
      viewport: { width: 1280, height: 850 },
    });
    page.setDefaultTimeout(5500);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.hostname === 'localhost' && ['4301', '4303', '4304'].includes(u.port))
        return route.continue();
      return route.abort();
    });
    await page.goto(isAdmin ? 'http://localhost:4304/' : 'http://localhost:4301/');
    for (const [name, value] of Object.entries(account))
      await page
        .locator('[name="' + name + '"]')
        .first()
        .fill(value);
    await button(page, isAdmin ? 'Entrar al panel' : 'Iniciar sesión').click();
    await page.locator(isAdmin ? '.metrics' : '[data-pos-sync]').waitFor();
    return page;
  };
  try {
    const regular = await signIn(true, other);
    assert.equal(await regular.locator('point-coupons').count(), 0);
    assert.equal(
      await regular.evaluate(async () => {
        const response = await fetch('http://localhost:4303/api/pos/coupons', {
          credentials: 'include',
          headers: { 'X-Point-Binding': sessionStorage.getItem('point.owner.binding') },
        });
        return response.status;
      }),
      403,
    );
    await regular.close();
    const admin = await signIn(true);
    const pos = await signIn(false);
    const identifier = 'BIENVENIDA';
    const coupon = admin.locator('.coupon').filter({ hasText: identifier });
    const editor = admin.locator('point-coupons');
    const dialog = pos.locator('point-subscription');
    const field = (name) => editor.locator('[name="' + name + '"]');
    await admin
      .locator('.metrics article')
      .first()
      .getByText(/48\.00/)
      .waitFor();
    assert.equal(await admin.locator('.comparison').count(), 0);
    await button(admin, 'Crear cupón').click();
    await field('code').fill(identifier);
    await field('plan').selectOption('Plus');
    await field('maxUses').fill('1');
    await field('benefit').fill('2');
    const end = await field('ends').inputValue();
    await field('ends').fill(await field('starts').inputValue());
    await button(admin, 'Guardar cupón').click();
    await editor.getByText('El fin debe ser posterior al inicio.').waitFor();
    await field('ends').fill(end);
    await button(admin, 'Guardar cupón').click();
    await coupon.getByText('0 / 1 usos').waitFor();
    await button(admin, 'Editar BIENVENIDA').click();
    assert(await field('benefit').isDisabled());
    await button(admin, 'Cancelar').click();
    await pos.locator('nav a[href="#inventario"]').click();
    await pos.getByText(/2 unidades netas vendidas/).waitFor();
    assert.equal(await pos.locator('.breakdown').count(), 0);
    await button(pos, 'Ver planes').click();
    await dialog.getByText('Gratis').waitFor();
    await dialog.locator('input[name=coupon]').fill(identifier.toLowerCase());
    await button(pos, 'Revisar suscripción a Pro').click();
    await dialog
      .getByRole('alert')
      .filter({ hasText: /no aplica al plan/ })
      .waitFor();
    await dialog.getByRole('button', { name: /^Plus/ }).click();
    await capture(pos, 'planes');
    await button(pos, 'Revisar suscripción a Plus').click();
    await dialog.getByText('Plus · 2 meses').waitFor();
    await dialog.getByText('$0.00 MXN').waitFor();
    await capture(pos, 'canje');
    await button(admin, 'Actualizar cupones').click();
    await coupon.getByText('0 / 1 usos').waitFor();
    // Simulate losing the response after the API commits the last available slot.
    // Chrome must retry the same operation without consuming another coupon.
    const requests = [];
    const activation = 'http://localhost:4303/api/pos/subscription/activate';
    await pos.route(activation, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      requests.push(route.request().postDataJSON().requestId);
      if (requests.length > 1) return route.continue();
      const res = await route.fetch();
      assert.equal(res.status(), 200);
      await route.abort();
    });
    await button(pos, 'Activar Plus en prueba').click();
    await dialog
      .getByRole('alert')
      .filter({ hasText: /Sin respuesta/ })
      .waitFor();
    await button(pos, 'Activar Plus en prueba').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(requests.length, 2);
    assert.equal(requests[0], requests[1]);
    await pos.unroute(activation);
    await pos.getByRole('heading', { name: 'Ventas por día' }).waitFor();
    await pos.getByLabel('Periodo de ventas').selectOption({ label: 'Últimos 365 días' });
    await pos.getByText(/2 unidades netas vendidas/).waitFor();
    await button(admin, 'Actualizar').click();
    await admin
      .locator('.comparison .result')
      .filter({ hasText: 'Centro' })
      .getByText('+$48.00')
      .waitFor();
    await admin
      .locator('.comparison .result')
      .filter({ hasText: 'Norte' })
      .getByText('0 tickets')
      .waitFor();
    await admin.getByLabel('Periodo de comparación').selectOption({ label: 'Últimos 365 días' });
    await button(admin, 'Actualizar cupones').click();
    await coupon.getByText('1 / 1 usos').waitFor();
    await coupon.getByText('Agotado').waitFor();
    await capture(admin, 'comparacion');
    await pos.locator('nav a[href="#ajustes"]').click();
    await button(pos, 'Planes y suscripción').click();
    await dialog.locator('input[name=coupon]').fill(identifier);
    await button(pos, 'Revisar suscripción a Plus').click();
    await dialog
      .getByRole('alert')
      .filter({ hasText: /cupón ya se usó/ })
      .waitFor();
    await button(pos, 'Volver a Esencial').click();
    await button(pos, 'Confirmar cambio a Esencial').click();
    await dialog.waitFor({ state: 'detached' });
    await button(admin, 'Actualizar').click();
    await admin.locator('.comparison').waitFor({ state: 'detached' });
    await pos.locator('nav a[href="#inventario"]').click();
    await pos.getByText(/2 unidades netas vendidas/).waitFor();
    await button(pos, 'Ver planes').waitFor();
    assert.equal(await pos.locator('.breakdown').count(), 0);
    console.log('OK cupón, vigencia, permiso, canje único, comparación Plus y regreso a Esencial.');
    for (const [kind, code, benefit, total] of [
      ['percent', 'PROMO25', '25', '$59.25'],
      ['amount', 'AHORRO', '10.25', '$68.75'],
    ]) {
      await button(admin, 'Crear cupón').click();
      await field('code').fill(code);
      await field('kind').selectOption(kind);
      await field('benefit').fill(benefit);
      if (kind === 'percent') await capture(admin, 'crear');
      await button(admin, 'Guardar cupón').click();
      const row = admin.locator('.coupon').filter({ hasText: code });
      await row.getByText('0 / 25 usos').waitFor();
      await pos.locator('nav a[href="#ajustes"]').click();
      await button(pos, 'Planes y suscripción').click();
      await dialog.locator('input[name=coupon]').fill(code);
      const review = async () => {
        await button(pos, 'Revisar suscripción a Pro').click();
        await dialog.getByText(total + ' MXN').waitFor();
      };
      await review();
      if (kind === 'percent') {
        // A quote cannot reserve a slot or bypass a subsequent pause.
        for (const active of [false, true]) {
          await button(admin, 'Editar ' + code).click();
          await field('active').setChecked(active);
          await button(admin, 'Guardar cupón').click();
          await row.getByText(active ? 'Disponible' : 'En pausa').waitFor();
          await row.getByText('0 / 25 usos').waitFor();
          if (!active) {
            await button(pos, 'Activar Pro en prueba').click();
            await dialog
              .getByRole('alert')
              .filter({ hasText: /cupón ya se usó/ })
              .waitFor();
          }
        }
        await review();
      }
      await button(pos, 'Activar Pro en prueba').click();
      await dialog.waitFor({ state: 'detached' });
      await button(admin, 'Actualizar cupones').click();
      await row.getByText('1 / 25 usos').waitFor();
      await row.getByText(total + ' simulados').waitFor();
      await pos.locator('nav a[href="#inventario"]').click();
      await pos.getByLabel('Periodo de ventas').selectOption({ label: 'Últimos 90 días' });
      await pos.getByText(/2 unidades netas vendidas/).waitFor();
      assert.equal(await pos.getByLabel('Periodo de ventas').locator('option').count(), 3);
      assert.equal(await admin.locator('.comparison').count(), 0);
    }
    assert.deepEqual(errors, []);
    console.log('OK descuento porcentual, pausa entre cotización y canje, monto fijo y vigencia Pro.');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
