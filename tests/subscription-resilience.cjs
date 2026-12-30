// Production bundle, synthetic account. No HTTP or WebSocket request leaves Chrome.
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright-core');

const build = resolve(process.env.POINT_BUILD || 'dist/release/point/browser');
const app = 'https://app.cobrario.com';
const api = 'https://api.cobrario.com';
const branch = {
  remoteId: 'centro',
  name: 'Centro',
  boxes: [{ name: 'Caja 01', open: true, cash: 1000, float: 1000 }],
  products: [],
  sales: [],
  changes: [],
  cuts: [],
  returns: {},
};
const scope = { tenant: 'pruebas', branch: branch.remoteId, role: 'owner', user: 'test' };
const key = 'point.trial.v1/point.pos.production.v1/pruebas/test/owner/centro';
const plans = [
  { name: 'Esencial', price: 0, days: 30 },
  { name: 'Pro', price: 7900, days: 90 },
  { name: 'Plus', price: 14900, days: 365 },
];
const coupon = 'PRUEBA-26';
const trialEnd = Date.now() + 30 * 86400000;
const attempts = [];
const errors = [];
let reads = 0;
let commercial = false;
let refunded = 0;
const cancellations = [];
const receipt = () => ({
  plan: refunded ? 'Esencial' : 'Pro',
  sandbox: false,
  commercial: true,
  plans,
  nextPlan: cancellations.length && !refunded ? 'Esencial' : null,
  cancelAtEnd: !!cancellations.length && !refunded,
  ...(refunded ? {} : { until: trialEnd, paidThrough: trialEnd, throughId: 7 }),
  lastPayment: {
    plan: 'Pro',
    day: '2026-12-01',
    rateVersion: 1,
    gross: 7900,
    refunded,
    starts: trialEnd - 30 * 86400000,
    until: trialEnd,
  },
});

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', locale: 'es-MX' });
    page.setDefaultTimeout(9000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.routeWebSocket('**/*', () => {});
    await page.route('**/*', (route) => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (origin === app && request.method() === 'GET')
        return route.fulfill({ path: join(build, pathname === '/' ? 'index.html' : pathname) });
      if (origin !== api || !pathname.startsWith('/api/pos/')) {
        errors.push(origin + pathname);
        return route.abort();
      }
      const headers = {
        'Access-Control-Allow-Origin': app,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers':
          'Content-Type,X-Point-Environment,X-Point-Binding,X-Point-Branch',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      const send = (value, status = 200) => route.fulfill({ headers, json: value, status });
      const active = { plan: 'Pro', until: trialEnd, sandbox: true, plans };
      switch (pathname.slice('/api/pos/'.length)) {
        case 'identity':
          return send({ verification: true });
        case 'login':
          return send({ scope, expires: Date.now() + 3600000 });
        case 'me':
          return send({ scope, name: 'Ana', branches: [{ id: branch.remoteId, name: branch.name }] });
        case 'business':
          return send({ businessName: 'Tienda de prueba', version: 1 });
        case 'staff':
          return send({ staff: [{ id: scope.user, role: 'owner', name: 'Ana', active: true }] });
        case 'insights':
          return send(require('./dashboard-fixture.cjs')(request));
        case 'snapshot':
          return send({ cursor: 1, branch, requests: [], audit: [], truncated: [] });
        case 'support/cases':
          return send({ unread: 0, rows: [] });
        case 'push':
          return send({ available: false });
        case 'subscription':
          reads++;
          if (commercial) return send(receipt());
          return send(
            attempts.length ? active : { plan: 'Esencial', until: null, plans, sandbox: true },
          );
        case 'subscription/quote':
          return send({
            plan: 'Pro',
            code: coupon,
            due: 0,
            months: 1,
            price: 7900,
            rateVersion: 2,
            starts: Date.now(),
            until: trialEnd,
          });
        case 'subscription/cancel':
          cancellations.push(request.postDataJSON());
          if (cancellations.length === 1) return route.abort();
          return send(receipt());
        case 'subscription/activate':
          attempts.push(request.postDataJSON());
          if (attempts.length === 1) return route.abort();
          return attempts.length === 2 ? send(active) : send({}, 409);
        default:
          errors.push(pathname);
          return send({}, 400);
      }
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const dialog = page.locator('point-subscription');
    const input = dialog.locator('[name=coupon]');
    const stored = () => page.evaluate((k) => localStorage.getItem(k), key);
    const quote = async () => {
      await input.fill(coupon);
      await button('Revisar suscripción a Pro').click();
      await button('Activar Pro en prueba').waitFor();
    };
    await page.goto(app);
    for (const [name, value] of Object.entries({
      tenant: scope.tenant,
      login: 'test',
      password: 'Prueba local 2026',
    }))
      await page.locator('point-access [name=' + name + ']').fill(value);
    await button('Iniciar sesión').click();
    await page.locator('nav a[href="#ajustes"]').click();
    await button('Planes y suscripción').click();
    await quote();
    await button('Activar Pro en prueba').evaluate((b) => {
      b.click();
      b.click();
    });
    await dialog.getByRole('alert').filter({ hasText: 'Sin respuesta' }).waitFor();
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].rateVersion, 2);
    assert.equal(await input.inputValue(), coupon);
    assert.equal(JSON.parse(await stored()).requestId, attempts[0].requestId);
    assert(!(await stored()).includes(coupon));
    await page.reload();
    await button('Planes y suscripción').click();
    await button('Consultar plan vigente').waitFor();
    assert.equal(await input.inputValue(), '');
    const previous = reads;
    await button('Consultar plan vigente').click();
    await dialog.getByText(/Tu negocio usa Pro/).waitFor();
    assert(reads > previous);
    assert.equal(attempts.length, 1);
    await input.fill('OTRO');
    await button('Activar Pro en prueba').click();
    await dialog.getByRole('alert').filter({ hasText: 'mismo cupón' }).waitFor();
    assert.equal(attempts.length, 1);
    await input.fill(coupon.toLowerCase());
    await button('Activar Pro en prueba').click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(await stored(), null);

    await button('Planes y suscripción').click();
    await quote();
    await button('Activar Pro en prueba').click();
    await dialog.getByRole('alert').filter({ hasText: 'ya se usó' }).waitFor();
    assert.equal(await stored(), null);
    await quote();
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('point.trial.')) throw new DOMException('Storage full', 'QuotaExceededError');
        set.call(this, key, value);
      };
    });
    await button('Activar Pro en prueba').click();
    await dialog.getByRole('alert').filter({ hasText: 'No se envió' }).waitFor();
    assert.equal(attempts.length, 3);
    commercial = true;
    await page.reload();
    await button('Planes y suscripción').click();
    await dialog.getByText(/Tarifa v1/).waitFor();
    assert.equal(await input.count(), 0);
    await button('Volver a Esencial').click();
    await button('Confirmar cambio a Esencial').click();
    await dialog.getByRole('alert').filter({ hasText: 'Sin respuesta' }).waitFor();
    await button('Confirmar cambio a Esencial').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(cancellations.length, 2);
    assert.deepEqual(cancellations[0], cancellations[1]);
    assert.equal(cancellations[0].throughId, 7);
    assert.equal(cancellations[0].untilMs, trialEnd);
    await button('Planes y suscripción').click();
    await dialog.getByText(/Cambio a Esencial registrado/).waitFor();
    await page.setViewportSize({ width: 360, height: 740 });
    assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    refunded = 100;
    await button('Consultar plan vigente').click();
    await dialog.getByText(/Reembolso acumulado/).waitFor();
    await dialog.getByText(/Tu negocio usa Esencial/).waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Volver a Esencial' }).count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Activación de prueba, respuesta perdida, recuperación, mismo cupón y folio, rechazo, cuota, cancelación y reembolso.',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
