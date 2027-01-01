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
  catalog,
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
async function reviewCatalog(panel) {
  await button(panel, 'Catálogo global').click();
  const root = panel.locator('point-catalog-admin');
  const dialog = panel.locator('dialog[open]');
  const review = (code) => button(root, 'Revisar ' + code);
  const request = (action) =>
    panel.waitForResponse(
      (r) => r.url() === apiOrigin + '/api/pos/platform/' + action && r.request().method() === 'POST',
    );
  async function confirm(label, expected, action, expectedUpdates = 0) {
    await field(dialog, 'reason').fill('Revisión del envase en el catálogo de pruebas');
    const preview = request('catalog-preview');
    await button(dialog, label).click();
    const estimate = await preview;
    assert.equal(estimate.status(), 200);
    assert.equal((await estimate.json()).updated, expectedUpdates);
    if (expectedUpdates) {
      await dialog.getByText(/Se corregirán 2 nombres/).waitFor();
      await fit(panel,'catalogo-impacto',[1280,375,320]);
    }
    const [write, refresh] = await Promise.all([
      request('catalog-review'),
      request('catalog'),
      button(dialog, 'Confirmar').click(),
    ]);
    assert.equal(write.status(), 200);
    assert.equal(write.request().postDataJSON().action, action);
    assert.deepEqual(write.request().postDataJSON(), estimate.request().postDataJSON());
    const decision = await write.json();
    assert.equal(decision.status, expected);
    assert.equal(decision.updated, expectedUpdates);
    assert.equal(refresh.status(), 200);
    await dialog.waitFor({ state: 'hidden' });
    return (await refresh.json()).items;
  }

  await button(root, 'Pendientes').waitFor();
  if (!(await review(catalog.pending).isVisible())) await button(root, 'Pendientes').click();
  await review(catalog.pending).waitFor();
  await fit(panel, 'catalogo-pendientes', [1280, 375, 320]);
  await review(catalog.pending).click();
  assert.equal(await field(dialog, 'name').inputValue(), 'Néctar de pera');
  assert.equal(await field(dialog, 'presentation').inputValue(), '330 ml');
  const pending = await confirm('Aprobar', 'pending', 'approve');
  assert.equal(pending.find((row) => row.code === catalog.pending)?.businesses, 1);

  await button(root, 'Discrepancias').click();
  await review(catalog.conflict).click();
  const variants = dialog.locator('input[name=variant]');
  assert.equal(await variants.count(), 2);
  const original = await field(dialog, 'presentation').inputValue();
  await variants.nth(1).check();
  await panel.waitForFunction(
    (before) => document.querySelector('dialog[open] [name=presentation]')?.value !== before,
    original,
  );
  assert.equal(await field(dialog, 'name').inputValue(), 'Refresco de limón');
  const selected = await field(dialog, 'presentation').inputValue();
  assert.notEqual(selected, original);
  assert.deepEqual([selected, original].sort(), ['500 ml', '600 ml']);
  await fit(panel, 'catalogo-discrepancia', [1280, 375, 320]);
  await confirm('Aprobar', 'published', 'approve');

  await button(root, 'Publicados').click();
  await review(catalog.conflict).click();
  assert.equal(await field(dialog, 'presentation').inputValue(), selected);
  await field(dialog, 'name').fill('Refresco de lima');
  await field(dialog, 'presentation').fill('600 ml');
  await field(dialog, 'category').fill(catalog.corrected.category);
  const published = await confirm('Corregir y aprobar', 'published', 'correct');
  const corrected = published.find((row) => row.code === catalog.conflict);
  assert.equal(corrected?.name, catalog.corrected.name);
  assert.equal(corrected?.category, catalog.corrected.category);

  await review(catalog.spelling).click();
  assert.equal(await field(dialog, 'name').inputValue(),catalog.longName);
  assert.equal(await field(dialog, 'presentation').inputValue(),'250 g');
  await field(dialog,'name').fill(catalog.longName.replace('tostaddo','tostado'));
  await field(dialog,'category').fill('Abarrotes');
  await fit(panel,'catalogo-largo',[1280,375,320]);
  await confirm('Corregir y aprobar','published','correct',2);

  await review(catalog.published).click();
  assert.equal(await field(dialog, 'name').inputValue(), 'Café tostado');
  assert.equal(await field(dialog, 'presentation').inputValue(), '250 g');
  await confirm('Rechazar', 'rejected', 'reject');
  await button(root, 'Rechazados').click();
  await review(catalog.published).waitFor();
  assert.equal(await review(catalog.conflict).count(), 0);
}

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
      assert.equal(await button(panel, 'Catálogo global').count(), 0);
      assert.equal(await panel.locator('point-catalog-admin').count(), 0);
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
    const publicApi = await require('playwright-core').request.newContext();
    const website = apiOrigin + '/mock/website';
    const webHeaders = { Origin: 'https://cobrario.com', 'Content-Type': 'text/plain;charset=UTF-8' };
    const event = (data, headers = webHeaders) =>
      publicApi.post(website, { headers, data: JSON.stringify(data) });
    const view = { event: 'view', session: '' };
    assert.equal((await event(view, { ...webHeaders, Origin: appOrigin })).status(), 403);
    assert.equal((await event(view, { ...webHeaders, 'X-Point-Session': 'none' })).status(), 403);
    assert.equal((await event({ ...view, email: 'example' })).status(), 400);
    assert.equal((await event({ ...view, event: 'plans' })).status(), 403);
    assert.equal((await event({ ...view, session: 'x'.repeat(200) })).status(), 413);
    assert.equal(
      (await event(view, { ...webHeaders, 'Content-Type': 'application/json' })).status(),
      415,
    );
    assert.equal((await event(view, { ...webHeaders, Cookie: 'private=discard' })).status(), 403);
    const first = await event(view);
    assert.equal(first.status(), 200);
    const { session } = await first.json();
    assert.equal((await event({ session, event: 'view' })).status(), 200);
    assert.equal((await event({ session, event: 'plans' })).status(), 200);
    assert.equal((await event({ session, event: 'invented' })).status(), 400);
    await button(panel, 'Web').click();
    const web = panel.locator('point-website');
    await web.locator('dd').first().waitFor();
    assert.deepEqual(await web.locator('dd').allTextContents(), ['2', '1', '1']);
    await button(web, 'Buen Fin').click();
    const banner = async () => await (await publicApi.get(website, { headers: webHeaders })).json();
    assert.deepEqual(await banner(), { offer: null });
    await fit(panel, 'web', [1280, 375, 320]);
    await button(web, 'Publicar en la web').click();
    await button(web, 'Detener campaña').waitFor();
    assert.equal((await banner()).offer.due, 6320);
    await button(web, 'Detener campaña').click();
    await web.getByText('Campaña detenida.').waitFor();
    assert.deepEqual(await banner(), { offer: null });
    for (let i = 0; i < 40; i++) await event({ session, event: 'plans' });
    assert.equal((await event({ session, event: 'plans' })).status(), 429);
    await publicApi.dispose();
    await reviewCatalog(panel);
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
    const listStatus = async (Origin) =>
      (
        await panel.request.post(apiOrigin + '/api/pos/platform/catalog', {
          headers: { Origin, 'X-Point-Binding': binding },
          data: { status: 'pending', query: '', page: 0 },
        })
      ).status();
    assert.equal(await listStatus(appOrigin), 403);
    assert.equal(await listStatus(origin), 200);
    assert.equal(await status(appOrigin, 'platform/website'), 403);
    assert.equal(await status(origin, 'platform/website'), 200);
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
    assert.equal(await listStatus(origin), 401);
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
