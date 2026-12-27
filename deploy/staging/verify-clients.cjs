// End-to-end smoke of the deployed web applications. Only login/logout and
// read-only queries are allowed. Never log form values, cookie data or bodies.
const { chromium } = require('playwright-core');
const { lstatSync, realpathSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const api = 'https://api.cobrario.com';
const owner = 'https://admin.cobrario.com';
const caja = 'https://caja.cobrario.com';
const wallet = 'https://wallet.cobrario.com';
let phase = 'verificación de staging';
const btn = (p, name) => p.getByRole('button', { name, exact: true });
const readActions = new Set([
  'support/businesses',
  'support/cases',
  'support/thread',
  'shops/list',
  'shop/stats',
  'coupons/history',
  'identity',
  'login',
  'logout',
  'overview',
  'orders',
  'read',
  'info',
  'balance',
]);
async function exercise(browser, origin, account, inspect) {
  phase = 'apertura de ' + account;
  const p = await browser.newPage({
    serviceWorkers: 'block',
    locale: 'es-MX',
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  const login = api + (origin === wallet ? '/mock/' : '/api/pos/') + 'login';
  let authenticated = false;
  p.on('response', (r) => {
    if (r.url() === login && r.request().method() === 'POST' && r.ok()) authenticated = true;
  });
  p.setDefaultTimeout(12000);
  p.on('pageerror', () => errors.push('error de interfaz'));
  await p.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === origin && req.method() === 'GET') return route.continue();
    if (u.origin === api && /^(\/mock\/|\/api\/pos\/)/.test(u.pathname)) {
      const action = u.pathname.replace(/^\/(mock|api\/pos)\//, '');
      if (['GET', 'OPTIONS'].includes(req.method())) return route.continue();
      if (
        req.method() === 'POST' &&
        readActions.has(action) &&
        (action !== 'identity' || req.postDataJSON().action === 'config')
      )
        return route.continue();
    }
    errors.push('petición ajena al recorrido');
    return route.abort();
  });
  const signOut = async () => {
    const completed = p
      .waitForResponse(
        (r) =>
          r.url() === api + (origin === wallet ? '/mock/' : '/api/pos/') + 'logout' &&
          r.request().method() === 'POST',
      )
      .catch(() => null);
    if (origin === owner) await btn(p, 'Salir').click();
    else {
      if (origin === wallet) await p.goto(wallet + '/#cuenta');
      else await btn(p, 'Cambiar operador').first().click();
      await btn(p, 'Cerrar sesión').first().click();
    }
    assert((await completed)?.ok());
  };
  try {
    const file = resolve('.tools/point-staging/hosted/' + account + '.json');
    const st = lstatSync(file);
    assert(st.isFile() && !(st.mode & 0o077) && realpathSync(file) === file);
    const credentials = JSON.parse(readFileSync(file, 'utf8'));
    assert(
      origin === wallet ||
        credentials.tenant === (account === 'super-admin' ? 'operacion-cobrario' : account),
    );
    const app = await p.goto(origin + (origin === wallet ? '/#login' : '/'));
    assert(app.ok() && (await app.text()).includes('<title>Staging · '));
    assert.equal(new URL(p.url()).origin, origin);
    phase = 'acceso de ' + account;
    for (const [key, value] of Object.entries(credentials)) {
      assert(/^[a-zA-Z]+$/.test(key));
      await p
        .locator('[name="' + key + '"]')
        .first()
        .fill(value);
    }
    if (origin === owner) await btn(p, 'Entrar al panel').click();
    else if (origin === wallet) await p.locator('button[type=submit]').first().click();
    else await p.locator('.pos-entry .primary').first().click();
    try {
      await p
        .locator(
          origin === owner ? 'point-support' : origin === wallet ? '.benefits-link' : '[data-pos-sync]',
        )
        .first()
        .waitFor();
      assert(authenticated);
      await inspect(p);
    } finally {
      if (authenticated) await signOut();
    }
    assert.deepEqual(errors, []);
    console.log('OK · ' + account + ' · lectura, interfaz y cierre confirmado por el servidor.');
  } finally {
    await p.close();
  }
}
(async () => {
  assert(process.argv.length === 3 && process.argv[2] === '--pilot');
  assert(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
  const state = await (
    await fetch(api + '/readyz', { redirect: 'error', signal: AbortSignal.timeout(7000) })
  ).json();
  assert(state.environment === 'staging' && state.ready && state.service === 'point-api');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await exercise(browser, owner, 'super-admin', async (p) => {
      phase = 'casos y comercios';
      await p.locator('.item').first().waitFor();
      await btn(p, 'Negocios').click();
      for (const tenant of ['la-veracruzana', 'papel-y-tinta'])
        await p.locator('.shop').filter({ hasText: tenant }).waitFor();
      phase = 'directorio de tiendas';
      await btn(p, 'Tiendas en línea').click();
      for (const alias of ['laveracruzana', 'papelytinta'])
        await p.getByText(alias + '.cobrario.com', { exact: true }).waitFor();
      await btn(p, 'Nombres reservados').click();
      await btn(p, 'Historial').click();
      phase = 'cupones y canjes';
      await btn(p, 'Cupones').click();
      await btn(p, 'Canjes de VERACRUZ-PLUS').click();
      await p.getByText('la-veracruzana', { exact: true }).first().waitFor();
    });
    for (const account of ['la-veracruzana', 'papel-y-tinta'])
      await exercise(browser, caja, account, async (p) => {
        phase = 'tienda de ' + account;
        const studio = p.locator('point-shop-studio');
        await p.goto(caja + '/#tienda');
        await btn(studio, 'Personalizar tienda').click();
        if (account === 'la-veracruzana') {
          await btn(studio, 'Estadísticas').click();
          await studio.locator('.numbers').waitFor();
          await studio.getByText('La Veracruzana Norte', { exact: true }).first().waitFor();
        } else {
          await btn(studio, 'Ver plan Plus').waitFor();
          assert.equal(await btn(studio, 'Estadísticas').count(), 0);
          assert.equal(await btn(studio, 'Publicar tienda').count(), 0);
        }
        phase = 'pedidos previos de ' + account;
        await btn(studio, 'Ver pedidos').click();
        await p.locator('point-growth .order').first().waitFor();
      });
    await exercise(browser, wallet, 'wallet', async (p) => {
      phase = 'cuenta de Wallet';
      await p.goto(wallet + '/#cuenta');
      await btn(p, 'Cerrar sesión').first().waitFor();
    });
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error('Revisar ' + phase + ' · ' + e.name);
  process.exitCode = 1;
});
