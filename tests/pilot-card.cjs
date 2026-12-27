// By default this only opens checkout and inspects the hosted staging profile.
// The explicit --sandbox-once flag is reserved for a single authorized pilot.
// It leaves a private local attempt marker even if the provider times out.
const { chromium } = require('playwright-core');
const { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');

const execute = process.argv.length === 3 && process.argv[2] === '--sandbox-once';
assert(execute || process.argv.length === 2);
const caja = 'https://caja.cobrario.com';
const api = 'https://api.cobrario.com';
const pos = api + '/api/pos/';
const root = resolve('dist/staging/point/browser');
const dir = resolve('.tools/point-staging/hosted');
const file = join(dir, 'la-veracruzana.json');
const marker = join(dir, 'card-20.attempted');
const tenant = 'la-veracruzana';
const product = 'Refresco de cola 600 ml';
const cents = 2000,
  initial = 9;
const label = 'La Veracruzana',
  box = 'Caja 01';
const money = (text) => /^\$\s?20(?:\.00)?$/.test(text.trim());
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
const now = () => new Date().toISOString();
let stage = 'preparación',
  totalCalls = 0,
  salePosts = 0,
  blocked = 0,
  errors = 0;
let sandbox = false,
  branch = '',
  item,
  attempt,
  order,
  previous,
  authorized = false,
  opened = false;
const sameLine = (lines) =>
  Array.isArray(lines) &&
  lines.length === 1 &&
  lines[0].id === item.id &&
  lines[0].price === cents &&
  lines[0].qty === 1;
async function filter(page, route) {
  const r = route.request(),
    u = new URL(r.url());
  try {
    if (u.origin === caja && r.method() === 'GET') return await route.continue();
    assert(u.origin === api);
    const action = u.pathname.slice('/api/pos/'.length);
    if (r.method() === 'OPTIONS') return await route.continue();
    if (r.url() === api + '/mock/info') return await route.continue();
    assert(u.pathname.startsWith('/api/pos/'));
    if (
      r.method() === 'GET' &&
      ['snapshot', 'me', 'staff', 'subscription', 'live', 'overview', 'push', 'terminal/pending'].includes(action)
    )
      return await route.continue();
    assert(r.method() === 'POST' && !u.search);
    const body = r.postDataJSON();
    if (['login', 'logout'].includes(action) || (action === 'identity' && body.action === 'config'))
      return await route.continue();
    assert(execute && sandbox && authorized && r.headers()['x-point-branch'] === branch);
    const state = previous ? await previous : null;
    assert(sameLine(body.lines));
    if (action === 'terminal') {
      assert(body.amount === cents && !salePosts);
      if (!attempt) {
        assert(!body.order && /^[a-f0-9]{32}$/.test(body.attempt));
        writeFileSync(marker, now() + '\n', { mode: 0o600, flag: 'wx' });
        attempt = body.attempt;
      } else {
        assert(
          body.attempt === attempt &&
            state?.state === 'pending' &&
            state.order === body.order &&
            body.order === order,
        );
      }
      totalCalls++;
      previous = page
        .waitForResponse(
          (reply) => reply.url() === pos + 'terminal' && reply.request().method() === 'POST',
          { timeout: 18500 },
        )
        .then(async (reply) => {
          if (!reply.ok()) return null;
          const data = await reply.json();
          if (!/^ORD[A-Z0-9]{10,48}$/.test(data.order) || (order && order !== data.order)) return null;
          order = data.order;
          return data;
        })
        .catch(() => null);
      return await route.continue();
    }
    assert(
      action === 'sales' && state?.state === 'approved' && order && totalCalls >= 2 && salePosts === 0,
    );
    assert(body.paymentRef === 'MP-' + order && body.box === box && body.received === cents);
    assert(
      !body.orderId &&
        !body.walletToken &&
        !body.pickupScans &&
        Object.keys(body.payments).length === 1 &&
        body.payments.Tarjeta === cents,
    );
    assert(typeof body.requestId === 'string' && body.requestId.length >= 16);
    salePosts++;
    return await route.continue();
  } catch {
    blocked++;
    console.error(
      'Se bloqueó una solicitud fuera del ensayo',
      u.pathname === '/api/pos/terminal'
        ? 'terminal'
        : u.pathname === '/api/pos/sales'
          ? 'venta'
          : 'otra',
    );
    return route.abort().catch(() => {});
  }
}
async function snapshot(page) {
  return page.evaluate(
    async ({ pos, branch }) => {
      const { binding } = JSON.parse(sessionStorage.getItem('point.pos.session.1'));
      const response = await fetch(pos + 'snapshot', {
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'X-Point-Binding': binding, 'X-Point-Branch': branch },
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      return data.branch;
    },
    { pos, branch },
  );
}
function inspect(b) {
  assert(b.name === label && b.remoteId === branch && !b.lanActive);
  assert(b.boxes.some((row) => row.name === box && row.open));
  const matches = b.products.filter((p) => p.name === product);
  assert(
    matches.length === 1 &&
      matches[0].price === cents &&
      matches[0].stock > (matches[0].pickupHeld || 0),
  );
  return matches[0];
}
async function check(page) {
  stage = 'sesión';
  const cred = JSON.parse(readFileSync(file, 'utf8'));
  assert(cred.tenant === tenant && cred.login === 'marina' && typeof cred.password === 'string');
  for (const name of ['tenant', 'login', 'password'])
    await page.locator('point-access [name="' + name + '"]').fill(cred[name]);
  const [login, me] = await Promise.all([
    page.waitForResponse((r) => r.url() === pos + 'login' && r.request().method() === 'POST'),
    page.waitForResponse((r) => r.url() === pos + 'me' && r.request().method() === 'GET'),
    page.locator('point-access button[type=submit]').click(),
  ]);
  opened = login.ok();
  assert(opened && me.ok());
  const profile = await me.json();
  assert(profile.scope.tenant === tenant && profile.scope.role === 'owner');
  branch = profile.scope.branch;
  sandbox = profile.card === 'sandbox';
  await page.locator('[data-pos-sync]').first().waitFor();
  stage = 'estado inicial';
  const before = await snapshot(page);
  item = inspect(before);
  const already = before.sales.some(
    (s) => s.total === cents && s.method === 'Tarjeta' && sameLine(s.lines),
  );
  console.log(
    'Sucursal principal, turno abierto, ventas',
    before.sales.length,
    'tarjeta',
    sandbox ? 'sandbox' : 'no habilitada',
  );
  if (already || before.sales.length !== initial || existsSync(marker)) {
    console.log('Se omite el cobro por venta previa, contador distinto de nueve o intento anterior.');
    if (execute) process.exitCode = 2;
    return;
  }
  stage = 'selección del producto';
  await page.locator('nav a[href="#vender"]').click();
  await page.getByLabel('Código de barras o producto').fill(product);
  const result = page.locator('.sale-product .item').filter({ hasText: product });
  await result.click();
  await page.locator('.cart-line').waitFor();
  assert.equal(await page.locator('.cart-line').count(), 1);
  assert.equal((await page.locator('.cart-line b').textContent()).trim(), product);
  assert.equal((await page.locator('.cart-line .stepper').textContent()).trim(), '1');
  assert(money(await page.locator('.cart .total strong').innerText()));
  stage = 'método de pago';
  await page.locator('.cart-actions button.primary').click();
  await page.locator('pt-payment .methods').waitFor();
  assert(money(await page.locator('dialog .total strong').innerText()));
  const card = page.getByRole('button', { name: 'Tarjeta', exact: true });
  if (!sandbox) {
    assert.equal(await card.count(), 0);
    console.log('La API todavía no habilita el sandbox. La interfaz no ofrece tarjeta.');
    if (execute) process.exitCode = 2;
    return;
  }
  await card.click();
  await page.locator('pt-payment .destination').waitFor();
  assert.equal(await card.getAttribute('aria-pressed'), 'true');
  const text = (await page.locator('pt-payment').innerText()).replace(/\s+/g, ' ');
  assert(
    text.includes('Prueba de Mercado Pago') &&
      text.includes('Sin cargos reales') &&
      text.includes('terminal virtual') &&
      text.includes(box),
  );
  const confirm = page.getByRole('button', { name: 'Confirmar cobro', exact: true });
  assert(await confirm.isEnabled());
  console.log('OK · Tarjeta seleccionada. Una unidad y $20 MXN. Terminal virtual sin cargos reales.');
  if (!execute) {
    assert(!totalCalls && !salePosts);
    return;
  }
  stage = 'revisión final previa';
  const again = await snapshot(page);
  const live = inspect(again);
  assert(live.id === item.id && live.stock === item.stock && again.sales.length === initial);
  assert.deepEqual(
    again.sales.map((s) => s.id),
    before.sales.map((s) => s.id),
  );
  assert(!blocked && !errors && !existsSync(marker));
  stage = 'orden de tarjeta sandbox';
  const saved = page
    .waitForResponse((r) => r.url() === pos + 'sales' && r.request().method() === 'POST', {
      timeout: 155000,
    })
    .catch(() => null);
  authorized = true;
  await confirm.click();
  const response = await saved;
  authorized = false;
  assert(response?.ok() && salePosts === 1 && totalCalls >= 2 && order);
  const sale = await response.json();
  assert(sale.total === cents && sale.paymentRef === 'MP-' + order);
  stage = 'ticket y existencias';
  await page
    .locator('#modal-title')
    .filter({ hasText: /Ticket #/ })
    .waitFor();
  assert((await page.locator('dialog .total').innerText()).includes('Tarjeta'));
  await page.locator('.pos-provisional').waitFor({ state: 'hidden' });
  const after = await snapshot(page);
  const sold = inspect(after);
  const added = after.sales.filter((s) => !before.sales.some((old) => old.id === s.id));
  assert(
    after.sales.length === initial + 1 &&
      added.length === 1 &&
      added[0].id === sale.id &&
      sameLine(added[0].lines),
  );
  assert(
    added[0].paymentRef === 'MP-' + order && added[0].total === cents && added[0].method === 'Tarjeta',
  );
  assert(sold.stock === item.stock - 1);
  assert.deepEqual(after.customerOrders, before.customerOrders);
  console.log(
    'OK · Una orden sandbox, consultas de la misma orden',
    totalCalls - 1,
    'un ticket, ventas 9 → 10, inventario −1, turno abierto y pedidos sin cambios.',
  );
}
(async () => {
  assert(
    realpathSync(dir) === dir &&
      lstatSync(file).isFile() &&
      lstatSync(file).nlink === 1 &&
      !(lstatSync(file).mode & 0o077),
  );
  assert(readFileSync(join(root, 'index.html'), 'utf8').includes('<title>Staging · '));
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--disable-component-update'],
  });
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      locale: 'es-MX',
      viewport: { width: 1360, height: 950 },
    });
    const ready = await context.request.get(api + '/readyz', { maxRedirects: 0, timeout: 10000 });
    assert(ready.ok());
    const gateway = await ready.json();
    assert(gateway.environment === 'staging' && gateway.ready && gateway.service === 'point-api');
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', () => errors++);
    page.on('response', (r) => {
      if (r.status() >= 400) errors++;
    });
    await context.route('**/*', (route) => filter(page, route));
    const [hosted, bundle] = await Promise.all([
      page.goto(caja + '/'),
      page.waitForResponse((r) => r.url() === caja + '/main.js'),
    ]);
    assert.equal(new URL(page.url()).origin, caja);
    assert(hosted.ok() && hosted.headers()['x-robots-tag']?.includes('noindex'));
    assert(hosted.headers()['content-security-policy']?.includes(api));
    assert(bundle.ok() && (await bundle.body()).equals(readFileSync(join(root, 'main.js'))));
    console.log('OK · Aplicación alojada, bundle final de Caja y API de staging.');
    try {
      await check(page);
    } finally {
      authorized = false;
      if (opened) {
        const step = stage;
        stage = 'cierre de sesión';
        if (await page.locator('dialog[open]').count()) {
          await click(page, 'Cerrar');
          await page.locator('dialog[open]').waitFor({ state: 'hidden' });
        }
        if (await page.locator('.cart-line').count()) {
          await click(page, 'Eliminar producto');
          await page.locator('.cart-line').waitFor({ state: 'hidden' });
        }
        await click(page, 'Cambiar operador');
        const [result] = await Promise.all([
          page.waitForResponse((r) => r.url() === pos + 'logout' && r.request().method() === 'POST'),
          click(page, 'Cerrar sesión'),
        ]);
        assert(result.ok() && (await result.headerValue('set-cookie'))?.includes('Max-Age=0'));
        await page.locator('point-access').waitFor();
        console.log(
          'OK · Sesión cerrada. Solicitudes de terminal',
          totalCalls,
          'ventas enviadas',
          salePosts,
        );
        stage = step;
      }
    }
    assert(!errors && !blocked);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(
    'Ensayo detenido en',
    stage,
    e.name,
    e.stack?.match(/pilot-card\.cjs:\d+:\d+/)?.[0],
    'terminal',
    totalCalls,
    'ventas',
    salePosts,
    'bloqueos',
    blocked,
    'errores',
    errors,
  );
  process.exitCode = 1;
});
