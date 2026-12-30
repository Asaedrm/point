// Receives only disposable test accounts through stdin from superadmin-e2e.ts.
const { chromium } = require('playwright-core');
const { readFileSync } = require('node:fs');
const { createHmac } = require('node:crypto');
const assert = require('node:assert/strict');
const {
  admin,
  agent,
  owner,
  other,
  recoveryCode,
  adminOrigin: origin,
  appOrigin,
  apiOrigin,
} = JSON.parse(readFileSync(0, 'utf8'));
const button = (page, name) => page.getByRole('button', { name, exact: true });
const field = (page, name) => page.locator('[name="' + name + '"]');
const enter = async (page, account) => {
  for (const [name, value] of Object.entries(account)) await field(page, name).fill(value);
  await button(page, 'Entrar al panel').click();
};
const fit = async (page, name, widths = [1920, 1280, 820, 768, 390, 375, 320]) => {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    assert(
      await page.evaluate(() => {
        const modal = document.querySelector('dialog[open]');
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          (!modal || modal.scrollWidth <= modal.clientWidth + 1)
        );
      }),
      name + ' ' + width,
    );
    if (width !== 390) {
      const height = await page.evaluate(() =>
        document.querySelector('dialog[open]') ? innerHeight : document.documentElement.scrollHeight,
      );
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: '.tools/superadmin/' + name + '-' + width + '.png',
        animations: 'disabled',
      });
    }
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
  try {
    const panel = await browser.newPage({
      locale: 'es-MX',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    panel.setDefaultTimeout(8000);
    panel.on('pageerror', (e) => errors.push(e.message));
    await panel.route('**/*', (route) =>
      [origin, apiOrigin].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort(),
    );
    await panel.goto(origin);
    await field(panel, 'tenant').waitFor();
    await fit(panel, 'acceso', [768, 375, 320]);
    for (const account of [owner, agent]) {
      const blocked = panel.waitForResponse(
        (r) => r.url().endsWith('/pos/login') && r.request().method() === 'POST',
      );
      await enter(panel, account);
      assert.equal((await blocked).status(), 403);
      await panel.locator('[role=alert]').waitFor();
      assert.equal(await panel.locator('nav').count(), 0);
    }
    await enter(panel, admin);
    await button(panel, 'Usar un código de recuperación').click();
    await field(panel, 'recovery').fill(recoveryCode);
    await button(panel, 'Entrar al panel').click();
    await button(panel, 'Configurar autenticador').waitFor();
    assert.equal(await panel.locator('nav').count(), 0);
    await field(panel, 'password').fill(admin.password);
    await button(panel, 'Configurar autenticador').click();
    const secret = await panel.locator('point-security code').textContent();
    if (Date.now() % 30000 > 26000) await new Promise((r) => setTimeout(r, 4200));
    await field(panel, 'otp').fill(otp(secret, -1));
    await button(panel, 'Activar verificación').click();
    await button(panel, 'Ya guardé mis códigos').waitFor();
    assert.equal(await panel.locator('point-security li code').count(), 8);
    await button(panel, 'Ya guardé mis códigos').click();
    await enter(panel, admin);
    await field(panel, 'otp').fill(otp(secret, 0));
    await button(panel, 'Entrar al panel').click();
    await panel.getByText('Membresías por plan').waitFor();
    await panel.getByText('Operación de Cobrario').waitFor();
    assert.equal(await panel.locator('point-platform-summary .ring b').innerText(), '2');
    await panel.getByText('Mapa en pausa').waitFor();
    await panel.getByText('Sin cobros registrados').waitFor();
    await panel.getByText('1 activación', { exact: true }).waitFor();
    await panel.getByText('0 de 2', { exact: true }).waitFor();
    await fit(panel, 'resumen');
    const saveLog = console.log;
    console.log = console.error;
    await require('./platform-ui.cjs')(panel, apiOrigin, fit);
    await require('./membership-sales-ui.cjs')(panel, apiOrigin, fit, owner.tenant, other.tenant);
    console.log = saveLog;
    await button(panel, 'Ver directorio').click();
    await button(panel, 'Actualizar directorio').waitFor();
    await panel.getByRole('button', { name: 'Buscar tiendas' }).waitFor();
    await fit(panel, 'directorio', [1280, 768, 375, 320]);
    await button(panel, 'Cupones').click();
    await button(panel, 'Crear cupón').click();
    await panel.locator('input[name=starts]').waitFor();
    await fit(panel, 'cupon-form', [1280, 768, 375, 320]);
    await button(panel, 'Cancelar').click();
    await button(panel, 'Soporte').click();
    await panel.getByLabel('Buscar casos').waitFor();
    await fit(panel, 'soporte', [1280, 768, 375, 320]);
    await button(panel, 'Seguridad').click();
    await panel.getByText(/La cuenta de plataforma requiere/).waitFor();
    assert.equal(await button(panel, 'Desactivar verificación').count(), 0);
    assert.equal(await panel.getByRole('region', { name: 'Clave de recuperación' }).count(), 0);
    await fit(panel, 'seguridad', [768, 375, 320]);
    const cookie = (await panel.context().cookies()).find((c) => c.name.startsWith('point_admin_'));
    assert(cookie?.httpOnly && cookie.secure);
    const binding = cookie.name.slice('point_admin_'.length);
    async function status(Origin, action) {
      return (
        await panel.request.get(apiOrigin + '/api/pos/' + action, {
          headers: { Origin, 'X-Point-Binding': binding },
        })
      ).status();
    }
    assert.equal(await status(appOrigin, 'platform/summary'), 403);
    assert.equal(await status(appOrigin, 'platform/membership-sales'), 403);
    assert.equal(await status(appOrigin, 'me'), 401);
    assert.equal(await status(origin, 'overview'), 403);
    assert.equal(await status(origin, 'platform/summary'), 200);
    assert.equal(await status(origin, 'platform/membership-sales'), 200);
    await Promise.all([
      panel.waitForResponse((r) => r.url().endsWith('/pos/logout') && r.request().method() === 'POST'),
      button(panel, 'Salir').click(),
    ]);
    assert.equal(await status(origin, 'platform/summary'), 401);
    assert.equal(await status(origin, 'platform/membership-sales'), 401);
    assert.deepEqual(errors, []);
    process.stdout.write(JSON.stringify({ secret }));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
