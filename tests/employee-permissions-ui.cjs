// Run after building point. All requests stay inside the isolated browser context.
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { chromium } = require('playwright-core');
const root = resolve(process.argv[2] || 'dist/point/browser');
const origin = 'http://localhost:4301';
const headers = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Headers': 'Content-Type,X-Point-Binding,X-Point-Branch',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
};
const employee = {
  id: 'eva',
  name: 'Eva',
  login: 'eva',
  role: 'cashier',
  branch: 'centro',
  active: true,
  version: 1,
  permissions: ['sell', 'orders'],
};
const boss = { ...employee, id: 'ana', name: 'Ana', login: 'ana', role: 'owner' };
const sample = (id, sellerId) => ({
  id,
  sellerId,
  ref: 'PT1' + String(id).padStart(32, '0'),
  at: Date.now(),
  box: 'Caja 01',
  method: 'Efectivo',
  received: 1500,
  total: 1500,
  lines: [{ id: 5, price: 1500, name: 'Café', qty: 1 }],
});
const snapshot = {
  cursor: 1,
  audit: [],
  requests: [],
  truncated: ['sales'],
  branch: {
    name: 'Centro',
    remoteId: 'centro',
    demo: 0,
    sales: [sample(1, 'ana'), sample(2, 'eva'), sample(3, undefined)],
    paused: [{ id: 14, sellerId: 'ana', box: 'Caja 01', at: Date.now(), lines: sample(1, 'ana').lines }],
    changes: [],
    cuts: [],
    returns: {},
    boxes: [{ name: 'Caja 01', open: true }],
    products: [
      {
        id: 5,
        name: 'Café',
        category: 'Otros',
        code: '1234',
        price: 1500,
        stock: 12,
        min: 1,
        image: '',
      },
    ],
  },
};
async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const errors = [];
  let active, scope;
  const logIn = async (person, route) => {
    active = person;
    scope = {
      tenant: 'demo',
      user: person.id,
      role: person.role,
      branch: 'centro',
      permissions: person.permissions,
    };
    const page = await context.newPage();
    page.setDefaultTimeout(6200);
    page.on('pageerror', (err) => errors.push(err.message));
    await page.addInitScript((scope) => {
      sessionStorage.setItem(
        'point.pos.session.1',
        JSON.stringify({ scope, expires: Date.now() + 3600000, binding: 'a'.repeat(32) }),
      );
    }, scope);
    await page.goto(origin + '/#' + route);
    await page.locator('[data-pos-sync]').waitFor();
    return page;
  };
  try {
    await context.routeWebSocket('**/*', (ws) => ws.close());
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin) {
        const path = resolve(root, url.pathname.slice(1) || 'index.html');
        return path.startsWith(root + '/') && existsSync(path) ? route.fulfill({ path }) : route.abort();
      }
      if (url.origin !== 'http://localhost:4303' || !url.pathname.startsWith('/api/pos/'))
        return route.abort();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const json = (value) => route.fulfill({ headers, json: value });
      const path = url.pathname.slice('/api/pos/'.length);
      if (path === 'me') return json({ scope, name: active.name, branches: [{ id: 'centro' }] });
      if (path === 'snapshot') return json(snapshot);
      // An outdated server returning a foreign receipt must not open a return or add it to history.
      if (path === 'history') return json(snapshot.branch.sales[0]);
      if (path === 'staff' && req.method() === 'GET') return json({ staff: [boss, employee] });
      if (path === 'staff') {
        const data = req.postDataJSON();
        assert.equal(data.id, employee.id);
        employee.permissions = data.permissions;
        return json({ id: employee.id, version: 2 });
      }
      if (path === 'identity') return json({});
      if (path === 'support/cases') return json({ unread: 0 });
      errors.push(path);
      return route.fulfill({ headers, status: 403, json: {} });
    });
    const owner = await logIn(boss, 'equipo');
    await owner.getByRole('button', { name: 'Editar a Eva' }).click();
    const form = owner.locator('dialog[open]');
    const grant = (key) => form.locator('[data-permission=' + key + ']');
    assert.equal(await grant('branchSales').count(), 0);
    assert(await grant('sell').isChecked());
    await grant('orders').uncheck();
    await grant('discounts').check();
    await grant('inventory').check();
    await owner.setViewportSize({ width: 320, height: 620 });
    assert(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await form.getByRole('button', { name: 'Guardar empleado' }).click();
    await form.waitFor({ state: 'detached' });
    assert.deepEqual(employee.permissions.sort(), ['discounts', 'inventory', 'sell']);
    await owner.close();

    const cashier = await logIn(employee, 'equipo');
    await cashier.locator('.pos input').waitFor();
    const nav = (id) => cashier.locator('nav a[href="#' + id + '"]');
    for (const id of [
      'equipo',
      'pedidos',
      'inicio',
      'tienda',
      'ajustes',
      'finanzas',
      'propietario',
      'auditoria',
    ])
      assert.equal(await nav(id).count(), 0);
    assert.equal(await cashier.locator('.paused-list').count(), 0);
    assert(await cashier.locator('.star').first().isDisabled());
    const scanner = cashier.locator('.pos input').first();
    await scanner.fill(snapshot.branch.sales[0].ref);
    await scanner.press('Enter');
    await cashier.getByText(/No se pudo consultar ese ticket/).first().waitFor();
    assert.equal(await cashier.locator('dialog[open]').count(), 0);
    await nav('inventario').click();
    await cashier.getByRole('button', { name: 'Ajustar', exact: true }).waitFor();
    assert.equal(
      await cashier.locator('.export,[aria-label="Editar producto"],[data-label="Costo"],.sold').count(),
      0,
    );
    await nav('ventas').click();
    await cashier.getByRole('button', { name: '#2', exact: true }).waitFor();
    assert.equal(await cashier.locator('tbody tr.click').count(), 1);
    const search = cashier.locator('.filters [type=search]');
    await search.fill('#1');
    await cashier.getByText('Sin ventas para estos filtros.').waitFor();
    await search.clear();
    await cashier.keyboard.press('F2');
    await cashier.locator('.sale-product .item').first().click();
    await cashier.getByRole('button', { name: 'Descuento de Café' }).click();
    await cashier.locator('[name=discount]').fill('15');
    await cashier.locator('dialog[open]').getByRole('button', { name: 'Aplicar descuento' }).click();
    await cashier.locator('.total strong').filter({ hasText: '12.75' }).waitFor();
    await cashier.close();

    // The same role and account now have a different grant list. Reusing its replica would expose the previous menus.
    employee.permissions = [];
    const readOnly = await logIn(employee, 'vender');
    await readOnly.getByRole('button', { name: '#2', exact: true }).waitFor();
    assert.equal(await readOnly.locator('nav a').count(), 1);
    await readOnly.keyboard.press('F2');
    assert.equal(await readOnly.locator('.pos').count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Permisos por empleado, historial y pausas propios, navegación, descuento, caché y vista a 320 px',
    );
  } catch (error) {
    console.error(errors, (await context.pages().at(-1)?.locator('body').innerText())?.slice(-480));
    throw error;
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
