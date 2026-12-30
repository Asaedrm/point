// End-to-end smoke of the deployed web applications. Only login/logout and
// read-only queries are allowed. Never log form values, cookie data or bodies.
const { chromium } = require('playwright-core');
const { lstatSync, realpathSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const api = 'https://api.cobrario.com';
const owner = 'https://admin.cobrario.com';
const legacy = 'https://caja.cobrario.com';
const appOrigin = 'https://app.cobrario.com';
const caja = process.env.POINT_APP_PENDING === '1' ? legacy : appOrigin;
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
async function caseList(p, buyer) {
  phase = buyer ? 'ayuda de Wallet' : 'ayuda contextual del negocio';
  const loaded = p.waitForResponse((r) => {
    const req = r.request();
    return (
      r.url().endsWith('/support/cases') && req.method() === 'POST' && !req.postDataJSON().countOnly
    );
  });
  const open = async () => {
    if (buyer) return p.locator('button.support-inbox').click();
    await p.keyboard.press('F1');
    await p
      .locator('dialog[open]')
      .getByRole('button', { name: /^Mis casos/ })
      .click();
  };
  const [response] = await Promise.all([loaded, open()]);
  assert.equal(response.status(), 200);
  const desk = p.locator('point-support .desk[aria-busy=false]');
  await desk.waitFor();
  assert.equal(await desk.locator('[role=alert]').count(), 0);
  if (!buyer) await btn(p.locator('dialog[open]'), 'Cerrar').click();
  console.log('OK · ' + phase + ' · bandeja disponible sin abrir ni modificar hilos.');
}
async function exercise(browser, origin, account, inspect, transfer = false) {
  if (transfer) assert(origin === legacy && caja === appOrigin);
  phase = 'apertura de ' + account;
  const p = await browser.newPage({
    serviceWorkers: 'block',
    locale: 'es-MX',
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  const login = api + (origin === wallet ? '/mock/' : '/api/pos/') + 'login';
  p.setDefaultTimeout(12000);
  p.on('pageerror', () => errors.push('error de interfaz'));
  await p.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if ((u.origin === origin || (transfer && u.origin === appOrigin)) && req.method() === 'GET')
      return route.continue();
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
  const signOut = async (move = false) => {
    const completed = p
      .waitForResponse(
        (r) =>
          r.url() === api + (origin === wallet ? '/mock/' : '/api/pos/') + 'logout' &&
          r.request().method() === 'POST',
      )
      .catch(() => null);
    if (move) {
      phase = 'cambio voluntario de Caja a App en perfil desechable';
      await btn(p, 'Cambiar a App').click();
      const confirm = btn(p, 'Sincronizar, cerrar sesión y abrir App');
      assert(await confirm.isDisabled());
      await p.locator('dialog .confirmation input').check();
      await confirm.click();
      await p.waitForURL(appOrigin + '/#bienvenida');
      await p.locator('.pos-entry .primary').first().waitFor();
      assert.equal(await p.locator('[data-pos-sync]').count(), 0);
      await p.goto(legacy);
      await p.getByText('Este equipo ya usa Cobrario App').waitFor();
      assert.equal(await p.locator('[data-pos-sync]').count(), 0);
      console.log('OK · Cambio Caja → App, nuevo acceso y recuperación en el origen anterior.');
    } else if (origin === owner) await btn(p, 'Salir').click();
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
    const submit =
      origin === owner
        ? btn(p, 'Entrar al panel')
        : p.locator(origin === wallet ? 'button[type=submit]' : '.pos-entry .primary').first();
    // A rejected login never renders the dashboard. Report its HTTP status
    // without exposing the response or automatically retrying credentials.
    const [response] = await Promise.all([
      p.waitForResponse((r) => r.url() === login && r.request().method() === 'POST'),
      submit.click(),
    ]);
    if (!response.ok()) {
      phase += ' · HTTP ' + response.status();
      if (response.status() === 429) phase += ' · espera un minuto entre lotes de accesos';
      throw Error();
    }
    if (origin === owner) {
      const data = await response.json();
      if (data.twoFactorRequired && process.env.POINT_VERIFY_OTP === 'stdin') {
        const code = readFileSync(0, 'utf8').trim();
        assert(/^[0-9]{6}$/.test(code));
        await p.locator('input[name="otp"]').fill(code);
        await submit.click();
      } else {
        if (data.twoFactorRequired || data.enrollmentRequired) {
          if (data.enrollmentRequired) {
            await btn(p, 'Configurar autenticador').waitFor();
            await signOut();
          } else await p.locator('input[name="otp"]').waitFor();
          assert.equal(await p.locator('nav,point-platform-summary').count(), 0);
          console.log(
            'OK · Admin bloqueado hasta completar el segundo factor. Sin consulta del resumen remoto.',
          );
          return;
        }
        throw Error('Una contraseña sola nunca debe abrir el panel');
      }
    }
    let ready = false;
    try {
      phase = 'carga de la interfaz de ' + account;
      await p
        .locator(
          origin === owner
            ? 'point-platform-summary .snapshot'
            : origin === wallet
              ? '.benefits-link'
              : '[data-pos-sync]',
        )
        .first()
        .waitFor();
      await inspect(p, response);
      ready = true;
    } finally {
      if (!ready && await p.locator('dialog[open] .employee-form').isVisible()) {
        await p.keyboard.press('Escape');
      }
      await signOut(ready && transfer);
    }
    assert.deepEqual(errors, []);
    console.log('OK · ' + account + ' · lectura, interfaz y cierre confirmado por el servidor.');
  } finally {
    await p.close();
  }
}
(async () => {
  const summaryOnly = process.argv[3] === '--summary';
  const permissionsOnly = process.argv[3] === '--permissions';
  assert(process.argv.length === (summaryOnly || permissionsOnly ? 4 : 3) && process.argv[2] === '--pilot');
  assert(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
  const state = await (
    await fetch(api + '/readyz', { redirect: 'error', signal: AbortSignal.timeout(7000) })
  ).json();
  assert(state.environment === 'staging' && state.ready && state.service === 'point-api');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    if (permissionsOnly) {
      for (const origin of [appOrigin, legacy]) {
        await exercise(browser, origin, 'la-veracruzana', async (p, response) => {
          phase = 'permisos del propietario en ' + origin;
          const { scope } = await response.json();
          assert(scope.role === 'owner' && scope.permissions.includes('branchSales'));
          phase = 'menú Equipo en ' + origin;
          await p.locator('nav a[href="#equipo"]').click();
          phase = 'apertura del formulario en ' + origin;
          await btn(p, 'Nuevo empleado').click();
          const form = p.locator('dialog[open]');
          phase = 'permisos predeterminados de cajero en ' + origin;
          await form.locator('fieldset.access').waitFor();
          const grant = (key) => form.locator('[data-permission="' + key + '"]');
          assert.equal(await form.locator('[data-permission]').count(), 12);
          assert.equal(await grant('branchSales').count(), 0);
          assert(await grant('sell').isChecked());
          assert(await grant('orders').isChecked());
          assert(!(await grant('discounts').isChecked()));
          await grant('discounts').check();
          phase = 'restablecer permisos en ' + origin;
          await btn(form, 'Restablecer permisos del rol').click();
          await form.locator('[data-permission=discounts]:not(:checked)').waitFor();
          phase = 'permisos de encargado en ' + origin;
          await form.locator('select[name=role]').selectOption({ label: 'Encargado' });
          await grant('branchSales').waitFor();
          assert(await grant('branchSales').isChecked());
          await grant('branchSales').uncheck();
          phase = 'aviso de historial limitado en ' + origin;
          await form.getByText(/Solo verá sus propias ventas/).waitFor();
          // No staff writes are permitted by the network allow-list.
          phase = 'cierre del formulario en ' + origin;
          await btn(form, 'Cerrar').click();
          await form.waitFor({ state: 'hidden' });
          console.log('OK · ' + origin + ' · permisos de cajero y encargado sin guardar cambios.');
        });
      }
      return;
    }
    await exercise(browser, owner, 'super-admin', async (p) => {
      phase = 'resumen de plataforma';
      const view = p.locator('point-platform-summary');
      await view.getByText('Membresías por plan').waitFor();
      const [response] = await Promise.all([
        p.waitForResponse(
          (r) => r.url() === api + '/api/pos/platform/summary' && r.request().method() === 'GET',
        ),
        btn(view, 'Actualizar').click(),
      ]);
      assert(response.ok() && response.headers()['cache-control']?.includes('no-store'));
      const { businesses, branches, plans, shops, mapEnabled, regions, daily } = await response.json();
      assert.equal(businesses, plans.Esencial + plans.Pro + plans.Plus);
      assert.equal(
        shops.total,
        shops.active +
          shops.inactive +
          shops.unpublished +
          shops.grace +
          shops.expired +
          shops.suspended,
      );
      assert.equal(daily.length, 180);
      assert.equal(await view.locator('.ring b').innerText(), businesses.toLocaleString('es-MX'));
      assert.equal(await view.locator('.highlight b').innerText(), shops.total.toLocaleString('es-MX'));
      if (!mapEnabled) {
        assert.deepEqual(regions, []);
        await view.getByText('Mapa en pausa').waitFor();
      }
      assert.equal(await view.locator('point-platform-map path[data-band]').count(), regions.length);
      console.log('OK · Resumen', { businesses, branches, plans, shops, mapEnabled });
      await view.getByLabel('Periodo de actividad').selectOption('180');
      await view.locator('.metrics button').filter({ hasText: 'Pedidos' }).click();
      await view.getByRole('slider', { name: 'Pedidos por día' }).waitFor();
      if (summaryOnly) {
        await btn(view, 'Ver directorio').click();
        await btn(p, 'Actualizar directorio').waitFor();
        return;
      }
      await btn(p, 'Soporte').click();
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
    if (summaryOnly) return;
    if (caja === appOrigin) {
      // A fresh context contains no real carts, queued sales or previous sessions.
      await exercise(browser, legacy, 'la-veracruzana', () => {}, true);
    }
    for (const account of ['la-veracruzana', 'papel-y-tinta'])
      await exercise(browser, caja, account, async (p) => {
        await caseList(p, false);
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
      await caseList(p, true);
      phase = 'cuenta de Wallet';
      await p.goto(wallet + '/#cuenta');
      await btn(p, 'Cerrar sesión').first().waitFor();
    });
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error('Revisar ' + phase + ' · ' + e.name);
  if (process.argv.includes('--permissions')) {
    const line = e.stack?.match(/verify-clients\.cjs:\d+:\d+/);
    if (line) console.error(line[0]);
  }
  process.exitCode = 1;
});
