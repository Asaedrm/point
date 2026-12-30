// Test the already running synthetic candidate. Only loopback requests are permitted.
const { chromium } = require('playwright-core');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const data = (name) =>
  JSON.parse(readFileSync('.tools/point-staging/candidate/' + name + '.json', 'utf8'));
const origin = (port) => 'http://127.0.0.1:' + port;
(async () => {
  const api = origin(4602);
  const ready = await fetch(api + '/readyz', { redirect: 'error' });
  assert.deepEqual(await ready.json(), { environment: 'local-staging', ready: true });
  const cases = data('escenarios');
  assert.equal(cases.environment, 'local-staging');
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
  const page = async (url) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:460[134]\//);
    const p = await browser.newPage({
      locale: 'es-MX',
      viewport: { width: 1100, height: 880 },
      serviceWorkers: 'block',
    });
    await p.route('**/*', (r) =>
      /^http:\/\/127\.0\.0\.1:460[1234]\//.test(r.request().url()) ? r.continue() : r.abort(),
    );
    p.setDefaultTimeout(8500);
    p.on('pageerror', () => errors.push('page error'));
    p.on('response', (r) => {
      if (r.status() >= 400) console.log(new URL(r.url()).pathname, r.status());
    });
    await p.goto(url);
    return p;
  };
  const fill = async (p, account) => {
    for (const [k, v] of Object.entries(account))
      await p
        .locator('[name="' + k + '"]')
        .first()
        .fill(v);
  };
  const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click();
  try {
    const admin = await page(origin(4604) + '/');
    await fill(admin, data('super-admin'));
    await click(admin, 'Entrar al panel');
    // Never take over an authenticator on a persistent candidate. The full
    // Admin and recovery journeys use a disposable account in superadmin-e2e.ts.
    await admin
      .getByRole('button', { name: /^(Configurar autenticador|Usar un código de recuperación)$/ })
      .waitFor();
    assert.equal(await admin.locator('nav, point-platform-summary, point-support').count(), 0);
    if (await admin.locator('point-security').count()) {
      const [response] = await Promise.all([
        admin.waitForResponse(
          (r) => r.url() === api + '/api/pos/logout' && r.request().method() === 'POST',
        ),
        click(admin, 'Volver al acceso'),
      ]);
      assert.equal(response.status(), 200);
    } else {
      await click(admin, 'Volver al acceso');
    }
    await admin.locator('[name="tenant"]').waitFor();
    console.log('OK · Admin exige el segundo factor antes de mostrar el panel.');
    for (const b of cases.businesses) {
      const shop = await page(b.store);
      if (b.plan === 'Plus') await shop.getByText(b.order[0].name, { exact: true }).waitFor();
      else {
        await shop.getByRole('heading', { name: 'La tienda pausó los pedidos' }).waitFor();
        assert.equal(await shop.getByText(b.order[0].name, { exact: true }).count(), 0);
      }
      const pos = await page(origin(4601) + '/');
      await fill(pos, data(b.tenant));
      await pos.locator('.pos-entry .primary').first().click();
      await pos.locator('[data-pos-sync]').waitFor();
      await pos.goto(origin(4601) + '/#propietario');
      await pos.locator('point-business-overview .overview').waitFor();
      assert.equal(
        await pos.locator('point-business-overview .comparison').count(),
        b.plan === 'Plus' ? 1 : 0,
      );
      await pos.goto(origin(4601) + '/#soporte');
      await pos.locator('point-support .case-item').first().waitFor();
      await click(pos, 'Cerrar');
      await pos.goto(origin(4601) + '/#pedidos');
      await pos.locator('point-growth .order').first().waitFor();
      await click(pos, 'Cambiar operador');
      await click(pos, 'Cerrar sesión');
      await pos.locator('point-access').waitFor();
      console.log('OK · Caja, pedido y tienda de ' + b.name);
    }
    const wallet = await page(origin(4603) + '/#login');
    await fill(wallet, data('wallet'));
    await wallet.locator('button[type=submit]').first().click();
    await wallet.locator('.benefits-link').first().waitFor();
    await wallet.goto(origin(4603) + '/#soporte');
    await wallet.getByRole('heading', { name: 'Ayuda y mis casos' }).waitFor();
    await wallet.locator('point-support').getByRole('button', { name: 'Abrir caso' }).waitFor();
    await wallet.goto(origin(4603) + '/#cuenta');
    await click(wallet, 'Cerrar sesión');
    assert.deepEqual(errors, []);
    console.log('OK · Acceso Wallet.');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
