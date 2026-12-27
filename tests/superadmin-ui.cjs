// Receives only disposable test accounts through stdin from superadmin-e2e.ts.
const { chromium } = require('playwright-core');
const { readFileSync } = require('node:fs');
const { createHmac } = require('node:crypto');
const assert = require('node:assert/strict');
const { admin, owner, other, origin, apiOrigin } = JSON.parse(readFileSync(0, 'utf8'));
const button = (page, name) => page.getByRole('button', { name, exact: true });
const field = (page, name) => page.locator('[name="' + name + '"]');
const enter = async (page, account) => {
  for (const [name, value] of Object.entries(account)) await field(page, name).fill(value);
  await button(page, 'Entrar al panel').click();
};
const fit = async (page, name) => {
  for (const width of [1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      name + ' ' + width,
    );
    if (width !== 390)
      await page.screenshot({
        path: '.tools/superadmin/' + name + '-' + width + '.png',
        fullPage: true,
      });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
};
function otp(secret, offset) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g).map((v) => parseInt(v, 2)));
  const block = Buffer.alloc(8);
  block.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac('sha1', bytes).update(block).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const launch = async (account) => {
    const page = await browser.newPage({ locale: 'es-MX' });
    page.setDefaultTimeout(7000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) =>
      [origin, apiOrigin].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort(),
    );
    await page.goto(origin);
    await enter(page, account);
    await button(page, 'Soporte').waitFor();
    return page;
  };
  try {
    const client = await launch(owner);
    await button(client, 'Soporte').click();
    await button(client, 'Abrir caso').click();
    await field(client, 'category').selectOption('stock');
    await field(client, 'priority').selectOption('blocked');
    await field(client, 'subject').fill('El pan de caja no aparece');
    await field(client, 'message').fill('Actualicé el catálogo y faltan las piezas del día.');
    await fit(client, 'crear');
    await button(client, 'Enviar caso').click();
    await client.locator('.thread li').waitFor();
    const stranger = await launch(other);
    await button(stranger, 'Soporte').click();
    await stranger.locator('.empty').waitFor();
    assert.equal(await stranger.locator('.item').count(), 0);
    assert.equal(await button(stranger, 'Negocios').count(), 0);
    const status = await stranger.evaluate(
      async (url) =>
        (
          await fetch(url + '/api/pos/support/businesses', {
            method: 'POST',
            headers: {
              'X-Point-Binding': sessionStorage.getItem('point.owner.binding'),
              'Content-Type': 'application/json',
            },
            credentials: 'include',
            body: '{}',
          })
        ).status,
      apiOrigin,
    );
    assert.equal(status, 403);
    const panel = await launch(admin);
    await panel.locator('.item').first().click();
    await button(panel, 'Diagnóstico del negocio').click();
    await panel.getByText('Productos activos').waitFor();
    await fit(panel, 'diagnostico');
    await button(panel, 'Volver al caso').click();
    await field(panel, 'visibility').selectOption({ label: 'Nota interna de soporte' });
    await field(panel, 'reply').fill('Nota privada de prueba');
    await button(panel, 'Guardar nota interna').click();
    await panel.locator('.thread li.note').waitFor();
    await field(panel, 'state').selectOption('resolved');
    await field(panel, 'reply').fill('Actualiza las existencias de la sucursal Centro.');
    await button(panel, 'Enviar respuesta').click();
    await panel.locator('.thread li.agent').waitFor();
    await fit(panel, 'respuesta');
    await button(client, 'Actualizar conversación').click();
    await button(client, 'Reabrir y responder').waitFor();
    assert.equal(await client.getByText('Nota privada de prueba').count(), 0);
    await field(client, 'reply').fill('Todavía no encuentro la caja.');
    await button(client, 'Reabrir y responder').click();
    await client.getByText('Todavía no encuentro la caja.').waitFor();
    await button(panel, 'Negocios').click();
    await field(panel, 'business').fill('pan-del');
    await button(panel, 'Buscar').click();
    await panel.locator('.shop').filter({ hasText: owner.tenant }).waitFor();
    await panel.getByLabel('Motivo del diagnóstico').selectOption('contact');
    await button(panel, 'Diagnóstico').first().click();
    await panel.getByText('Productos activos').waitFor();
    await fit(panel, 'directorio');
    await button(panel, 'Cupones').click();
    await button(panel, 'Crear cupón').click();
    await field(panel, 'code').fill('PAN25');
    await field(panel, 'kind').selectOption('percent');
    await field(panel, 'benefit').fill('25');
    await panel.getByText('Pro $59.25').waitFor();
    await button(panel, 'Guardar cupón').click();
    await button(panel, 'Canjes de PAN25').click();
    await panel.getByText('No hay canjes registrados.').waitFor();
    await button(panel, 'Volver a cupones').click();
    await fit(panel, 'cupones');
    await button(panel, 'Duplicar PAN25').click();
    assert.equal(await field(panel, 'code').inputValue(), '');
    assert.equal(await field(panel, 'active').isChecked(), false);
    const registration = await panel.evaluate(
      async () => (await navigator.serviceWorker.ready).active?.state,
    );
    assert.equal(registration, 'activated');
    console.log(
      'OK · PWA, casos, aislamiento, nota privada, diagnóstico, resolución, reapertura, filtros, cupones y anchos 320/390/820/1280.',
    );
    await button(panel, 'Seguridad').click();
    await field(panel, 'password').fill(admin.password);
    await button(panel, 'Configurar autenticador').click();
    await panel.locator('point-security img').waitFor();
    const secret = await panel.locator('point-security code').textContent();
    if (Date.now() % 30000 > 26500) await new Promise((resolve) => setTimeout(resolve, 3600));
    await field(panel, 'otp').fill(otp(secret, -1));
    await button(panel, 'Activar verificación').click();
    await field(panel, 'tenant').waitFor();
    await enter(panel, admin);
    await field(panel, 'otp').waitFor();
    await field(panel, 'otp').fill(otp(secret, 0));
    await button(panel, 'Entrar al panel').click();
    await button(panel, 'Seguridad').click();
    await field(panel, 'password').fill(admin.password);
    await field(panel, 'otp').fill(otp(secret, 1));
    await button(panel, 'Desactivar verificación').click();
    await field(panel, 'tenant').waitFor();
    await enter(panel, admin);
    await button(panel, 'Negocios').waitFor();
    assert.deepEqual(errors, []);
    console.log('OK · alta de TOTP, revocación, acceso con código, baja y nuevo acceso.');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
