// Launched by tests/map-consent.ts against isolated loopback services only.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { chromium } = require('playwright-core');
const { origin, api, notice } = JSON.parse(readFileSync(0, 'utf8'));
for (const url of [origin, api]) assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  try {
    const page = await browser.newPage({ locale: 'es-MX', serviceWorkers: 'block' });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) =>
      [origin, api].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
    );
    await page.addInitScript(() => {
      for (const method of ['getCurrentPosition', 'watchPosition'])
        navigator.geolocation[method] = () => {
          throw Error('El mapa no debe pedir el GPS.');
        };
    });
    const profile = page.locator('point-business-profile');
    const map = profile.getByRole('region', { name: 'Mapa de negocios de México' });
    const states = map.getByRole('combobox');
    const consent = map.getByRole('checkbox');
    const confirm = map.getByRole('button', { name: 'Confirmar participación' });
    const writes = [];
    page.on('request', (req) => {
      if (req.url() === api + '/api/pos/business' && req.method() === 'POST')
        writes.push(req.postDataJSON());
    });
    const openProfile = async () => {
      if (new URL(page.url()).hash === '#ajustes') await page.locator('nav a[href="#inicio"]').click();
      const [res] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === api + '/api/pos/business' && r.request().method() === 'GET',
        ),
        page.locator('nav a[href="#ajustes"]').click(),
      ]);
      assert.equal(res.status(), 200);
      await map.waitFor();
      return res.json();
    };
    await page.goto(origin);
    await page.getByRole('button', { name: 'Crear un negocio' }).click();
    for (const [name, value] of Object.entries({
      tenant: 'prueba-mapa',
      login: 'ana',
      password: randomUUID(),
      owner: 'Ana Prueba',
      branchName: 'Centro',
    }))
      await page.locator('.pos-entry [name="' + name + '"]').fill(value);
    await page.getByRole('button', { name: 'Crear y entrar' }).click();
    await page.locator('[data-pos-sync]').waitFor();
    const initial = await openProfile();
    assert.deepEqual(initial.map, { notice, current: false, stateCode: null });
    assert.equal(await map.getByRole('link').getAttribute('href'), notice.url);
    await map.getByText(notice.controller, { exact: false }).waitFor();
    const businessName = 'Tienda de prueba';
    const address = 'Calle de prueba 23';
    await profile.locator('[name=businessName]').fill(businessName);
    await profile.locator('[name=address]').fill(address);
    await profile.getByRole('button', { name: 'Guardar datos de la sucursal' }).click();
    await profile.getByText('Datos guardados.').waitFor();
    assert.deepEqual(writes, [{ businessName, address, version: 0, consent: false }]);
    assert.equal(await states.inputValue(), '');
    assert.equal(await states.locator('option').count(), 33);
    assert.equal(await consent.isChecked(), false);
    assert(await consent.isDisabled());
    await page.setViewportSize({ width: 320, height: 800 });
    await page.evaluate(() => document.fonts.ready);
    assert(await map.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({ width: 1280, height: 850 });
    await states.selectOption({ label: 'Jalisco' });
    assert(await confirm.isDisabled());
    await consent.check();
    await map.locator('button:enabled').waitFor();
    await states.selectOption({ label: 'Ciudad de México' });
    await map.locator('input[type=checkbox]:not(:checked)').waitFor();
    assert.equal(await consent.isChecked(), false);
    assert(await confirm.isDisabled());
    assert.equal(writes.length, 1);
    await consent.check();
    await confirm.click();
    await profile.getByText('Participación confirmada.').waitFor();
    assert.deepEqual(writes[1], { version: 1, mapConsent: true, stateCode: '09', notice });
    const shared = await openProfile();
    assert.deepEqual(shared.map, { notice, current: true, stateCode: '09' });
    await map.getByText(/Ciudad de México.*Participación activa/).waitFor();
    await map.getByRole('button', { name: 'Retirar autorización' }).click();
    await profile.getByText('Autorización retirada.').waitFor();
    assert.deepEqual(writes[2], { version: 2, mapConsent: false });
    const revoked = await openProfile();
    assert.deepEqual(revoked, {
      businessName,
      address,
      version: 3,
      latitude: null,
      longitude: null,
      map: initial.map,
    });
    assert.equal(await states.inputValue(), '');
    assert.equal(await consent.isChecked(), false);
    assert.equal(writes.length, 3);
    assert.deepEqual(errors, []);
    console.log('OK · Estado opcional, consentimiento explícito, persistencia y revocación sin GPS.');
  } finally {
    await browser.close();
  }
})();
