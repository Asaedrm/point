// Only launched with test credentials through stdin by settlement-e2e.ts.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { readFileSync } = require('node:fs');
const { admin, tenant, otp, site, api } = JSON.parse(readFileSync(0, 'utf8'));
for (const origin of [site, api]) assert.equal(new URL(origin).hostname, '127.0.0.1');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 360, height: 720 },
      serviceWorkers: 'block',
      locale: 'es-MX',
    });
    page.setDefaultTimeout(13000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (r) =>
      [site, api].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort(),
    );
    const btn = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(site);
    for (const [name, value] of Object.entries(admin))
      await page.locator('[name="' + name + '"]').fill(value);
    await btn('Entrar al panel').click();
    await page.locator('[name=otp]').fill(otp);
    await btn('Entrar al panel').click();
    const day = new Date().toISOString().slice(0, 10);
    const row = {
      referencia: 'pago-prueba-1',
      negocio: tenant,
      fecha_utc: day,
      plan: 'Plus',
      cobrado_mxn: '149.00',
      reembolsado_mxn: '0.00',
    };
    const dialog = page.getByRole('dialog');
    const upload = async () => {
      await btn('Importar CSV').click();
      const buffer = Buffer.from(Object.keys(row).join(',') + '\n' + Object.values(row).join(','));
      await dialog
        .locator('input[type=file]')
        .setInputFiles({ name: 'prueba.csv', mimeType: 'text/csv', buffer });
      await btn('Confirmar importación').click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const verify = async (expected) => {
      await btn('Conciliar pago').press('Enter');
      for (const [name, value] of Object.entries(row)) {
        const field = dialog.locator('[name="' + name + '"]');
        if (name === 'plan') await field.selectOption(value);
        else await field.fill(value);
      }
      assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
      await btn('Revisar pago').click();
      await dialog.getByText('Tarifa Plus v1 · 1 mes').waitFor();
      const submit = btn('Confirmar conciliación');
      assert(await submit.isDisabled());
      await dialog.getByRole('checkbox').check();
      await submit.click();
      await dialog.getByRole('status').filter({ hasText: expected }).waitFor();
      await btn('Cerrar').click();
    };
    await upload();
    await verify(/Pago conciliado.*Vigente/);
    await verify(/ya estaba conciliado/);
    row.reembolsado_mxn = '1.00';
    await upload();
    await verify(/no concede vigencia/);
    assert.deepEqual(errors, []);
    console.log('OK · Titular, importación, confirmación manual, reenvío y reembolso parcial a 360 px.');
  } finally {
    await browser.close();
  }
})();
