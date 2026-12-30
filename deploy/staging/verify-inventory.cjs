// node deploy/staging/verify-inventory.cjs < private-owner.json
// Input is {tenant,login,password} for a new, dedicated staging business.
// Keeps the sample catalog, cash drawer, sales, returns and adjustments in that business.
// Each session starts in a separate ephemeral browser context. Never print Playwright
// exceptions, response bodies, storage, credentials, screenshots or generated files.
delete process.env.DEBUG;
delete process.env.PWDEBUG;
const { chromium } = require('playwright-core');
const { PDFDocument } = require('pdf-lib');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const caja = process.env.POINT_APP_PENDING === '1' ? 'https://caja.cobrario.com' : 'https://app.cobrario.com';
const api = 'https://api.cobrario.com';
const pos = api + '/api/pos/';
const rice = 'Arroz a granel',
  bag = 'Bolsa sin código',
  oil = 'Aceite a granel';
const examples = [
  { name: bag, stock: '2', price: '4.00', cost: '1.50' },
  { name: rice, stock: '1.250', price: '79.90', cost: '30', unit: 'kg' },
  { name: oil, stock: '2', price: '48', cost: '25', unit: 'L' },
];
let phase = 'entrada privada';
const step = (label) => {
  phase = label;
  console.log('Validando ' + label);
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true }).first().click();
const field = (p, name) => p.locator('dialog[open] [name="' + name + '"]');
const go = (p, name) =>
  p
    .locator('nav a[href="#' + name + '"]')
    .first()
    .click();
const closed = (p) => p.locator('dialog[open]').waitFor({ state: 'hidden' });
const item = (b, name) => b.products.find((x) => x.name === name);
const receipt = (b, name) => b.sales.find((s) => s.lines[0].name === name);

async function branch(page) {
  // Wait for the server snapshot, including the mapping of local to remote IDs.
  await page.waitForFunction(
    () => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.release.v1/'));
      if (!key) return false;
      const data = JSON.parse(localStorage.getItem(key));
      if (data.conflict) throw Error('Conflicto de sincronización');
      return !data.dirty && !data.queue.length;
    },
    undefined,
    { timeout: 30000 },
  );
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.release.v1/'));
    const { state } = JSON.parse(localStorage.getItem(key));
    if (state.branches.length !== 1 || state.active !== 0) throw Error('Se requiere una sucursal');
    const b = state.branches[0];
    return {
      boxes: b.boxes,
      products: b.products,
      stocktake: b.stocktake ?? [],
      sales: b.sales.map(({ total, lines, ref, refunds = [] }) => ({ total, lines, ref, refunds })),
    };
  });
}

async function session(browser, credentials, run, writable) {
  const page = await browser.newPage({
    locale: 'es-MX',
    viewport: { width: 1360, height: 900 },
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(18000);
  let failed = false;
  let authorized = false;
  page.on('pageerror', () => {
    failed = true;
  });
  const writes = new Set(['products', 'tills', 'sales', 'refunds', 'stock', 'counts']);
  await page.route('**/*', (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin === caja && req.method() === 'GET') return route.continue();
    if (url.origin === api && url.pathname.startsWith('/api/pos/')) {
      const name = url.pathname.slice('/api/pos/'.length);
      if (['GET', 'OPTIONS'].includes(req.method())) return route.continue();
      if (
        req.method() === 'POST' &&
        (['login', 'logout', 'support/cases', 'summary', 'orders', 'shops/list', 'overview', 'read', 'info'].includes(
          name,
        ) ||
          (name === 'identity' && req.postDataJSON().action === 'config') ||
          (authorized && writable && writes.has(name)))
      )
        return route.continue();
    }
    return route.abort();
  });
  try {
    const app = await page.goto(caja + '/');
    assert(app.ok() && (await app.text()).includes('<title>Staging · '));
    assert.equal(new URL(page.url()).origin, caja);
    for (const k of ['tenant', 'login', 'password'])
      await page
        .locator('.pos-entry [name="' + k + '"]')
        .first()
        .fill(credentials[k]);
    const [login] = await Promise.all([
      page.waitForResponse((r) => r.url() === pos + 'login' && r.request().method() === 'POST'),
      page.locator('.pos-entry .primary').first().click(),
    ]);
    assert(login.ok());
    const { scope } = await login.json();
    assert(scope.role === 'owner' && scope.tenant === credentials.tenant);
    await page.locator('[data-pos-sync]').first().waitFor();
    const b = await branch(page);
    // Allow a clean fixture or an interrupted run of this exact walkthrough.
    assert(b.boxes.length === 1 && b.products.length <= examples.length && b.sales.length <= 2);
    assert(
      b.products.every((p) =>
        examples.some(
          (e) =>
            e.name === p.name &&
            e.unit === p.unit &&
            p.price === Math.round(Number(e.price) * 100) &&
            !p.archived,
        ),
      ),
    );
    assert.equal(new Set(b.products.map((p) => p.name)).size, b.products.length);
    assert(b.sales.every((s) => s.lines.length === 1 && [rice, oil].includes(s.lines[0].name)));
    assert.equal(new Set(b.sales.map((s) => s.lines[0].name)).size, b.sales.length);
    assert(
      b.stocktake.length === 0 ||
        (b.stocktake.length === 1 &&
          b.stocktake[0].id === item(b, rice)?.id &&
          b.stocktake[0].qty === 1450),
    );
    if (!b.products.length) assert(!b.boxes[0].open && !b.sales.length);
    authorized = true;
    await run(page, b);
    authorized = false;
    await button(page, 'Cambiar operador');
    const [logout] = await Promise.all([
      page.waitForResponse((r) => r.url() === pos + 'logout' && r.request().method() === 'POST'),
      button(page, 'Cerrar sesión'),
    ]);
    assert(logout.ok() && !failed);
  } finally {
    await page.context().close();
  }
}

async function scan(page, value, selector = '.pos input') {
  const input = page.locator(selector).first();
  await input.fill(value);
  await input.press('Enter');
}
async function save(page, label) {
  await button(page.locator('dialog[open]'), label);
  await closed(page);
  return branch(page);
}
async function sell(page, name, unit, qty, total, tender) {
  await go(page, 'vender');
  await scan(page, name);
  await button(page, unit);
  await field(page, 'measure').fill(qty);
  await page.locator('.measured-total').getByText(total, { exact: true }).waitFor();
  await button(page, 'Agregar al ticket');
  await page.locator('.cart .total').getByText(total, { exact: true }).waitFor();
  await page.keyboard.press('F4');
  await field(page, 'tender').fill(tender);
  await button(page, 'Confirmar cobro');
  return save(page, 'Listo');
}

async function labels(page, code) {
  await go(page, 'etiquetas');
  await scan(page, code, 'point-stocktake .tools input');
  const dlg = page.locator('dialog[open]');
  for (const [format, w, h] of [
    ['sheet', 210, 297],
    ['thermal', 58, 40],
  ]) {
    step(format === 'sheet' ? 'etiqueta en hoja A4' : 'etiqueta térmica de 58 × 40 mm');
    await button(page, 'Vista previa');
    await dlg.getByLabel('Formato').selectOption(format);
    await dlg.getByLabel('Encabezado opcional').fill('Mercado de prueba');
    const paper = dlg.locator('.paper');
    await paper.getByText('Mercado de prueba', { exact: true }).waitFor();
    await paper.getByText(code, { exact: true }).waitFor();
    if (format === 'sheet') await paper.getByText('$79.90 / kg').waitFor();
    else {
      await dlg.locator('.paper.thermal').waitFor();
      await dlg.getByLabel('Precio de venta').uncheck();
      await paper.getByText('$79.90 / kg').waitFor({ state: 'detached' });
    }
    const [download] = await Promise.all([page.waitForEvent('download'), button(dlg, 'Descargar PDF')]);
    const doc = await PDFDocument.load(readFileSync(await download.path()));
    assert.equal(doc.getPageCount(), 1);
    const sheet = doc.getPage(0);
    assert.equal(Math.round((sheet.getWidth() * 25.4) / 72), w);
    assert.equal(Math.round((sheet.getHeight() * 25.4) / 72), h);
    await closed(page);
  }
}

function checkFinal(b, code) {
  assert(b.boxes[0].open && b.boxes[0].float === 5000);
  assert.equal(b.products.length, 3);
  assert.equal(item(b, bag).code, '');
  assert.equal(item(b, rice).code, code);
  assert.equal(item(b, rice).stock, 1450);
  assert.equal(item(b, oil).stock, 1750);
  assert.equal(b.stocktake.length, 0);
  const sale = receipt(b, rice),
    liter = receipt(b, oil);
  assert.equal(sale.total, 2996);
  assert.equal(sale.lines[0].qty, 375);
  assert.equal(sale.lines[0].unit, 'kg');
  assert.deepEqual(
    sale.refunds.map((x) => x.lines[0].qty).sort((a, b) => a - b),
    [125, 250],
  );
  assert.equal(
    sale.refunds.reduce((sum, r) => sum + r.total, 0),
    2996,
  );
  assert.equal(liter.lines[0].unit, 'L');
  assert.equal(liter.lines[0].qty, 250);
  assert.equal(liter.total, 1200);
}

async function walkthrough(page, b) {
  step('guía de granel y enlace a Admin');
  await go(page, 'inventario');
  await page.keyboard.press('F1');
  await field(page, 'helpTopic').selectOption('bulk');
  await page
    .locator('.quick-guide')
    .getByText(/375 gramos/)
    .waitFor();
  await page.locator('dialog[open]').getByRole('button', { name: 'Pedir ayuda', exact: true }).waitFor();
  assert.equal(new URL(page.url()).origin, caja);
  await page.keyboard.press('Escape');
  await closed(page);

  step('productos sin código por pieza, kg y L');
  for (const example of examples) {
    if (item(b, example.name)) continue;
    await button(page, 'Nuevo producto');
    await field(page, 'name').fill(example.name);
    if (example.unit) await field(page, 'unit').selectOption(example.unit);
    for (const key of ['cost', 'price', 'stock']) await field(page, key).fill(example[key]);
    await field(page, 'min').fill('1');
    b = await save(page, 'Guardar producto');
    assert.equal(item(b, example.name).code, '');
    assert.equal(item(b, example.name).unit, example.unit);
  }
  if (!item(b, rice).code) {
    await page.getByLabel('Existencias', { exact: true }).selectOption('uncoded');
    await page.waitForFunction(() => document.querySelectorAll('point-inventory tbody tr').length === 3);
    await page.getByLabel('Existencias', { exact: true }).selectOption('');
  }
  step('apertura de caja');
  if (!b.boxes[0].open) {
    assert(!b.sales.length);
    await go(page, 'cajas');
    await button(page, 'Abrir caja');
    await field(page, 'cash').fill('50');
    b = await save(page, 'Abrir caja');
  }
  assert.equal(b.boxes[0].float, 5000);
  step('venta de 375 g por $29.96');
  if (!receipt(b, rice)) {
    assert.equal(item(b, rice).stock, 1250);
    b = await sell(page, rice, 'g', '375', '$29.96', '30');
    assert.equal(item(b, rice).stock, 875);
  }
  assert.equal(receipt(b, rice).total, 2996);
  await go(page, 'vender');
  for (const [i, part] of ['0.125', '0.25'].entries()) {
    if (receipt(b, rice).refunds.length > i) continue;
    step('devolución de ' + part + ' kg');
    await scan(page, receipt(b, rice).ref);
    await button(page, i ? 'Lo pendiente' : 'Todo');
    if (!i) await page.locator('pt-return-panel [type=number]').fill(part);
    await button(page, 'Confirmar devolución · ' + part + ' kg');
    b = await save(page, 'Listo');
    assert.equal(item(b, rice).stock, i ? 1250 : 1000);
  }
  assert.equal(
    receipt(b, rice).refunds.reduce((n, r) => n + r.total, 0),
    2996,
  );
  step('venta de 250 ml por $12.00');
  if (!receipt(b, oil)) b = await sell(page, oil, 'ml', '250', '$12.00', '12');
  assert.equal(item(b, oil).stock, 1750);

  step('generación y lectura de código interno');
  let code = item(b, rice).code;
  if (!code) {
    await go(page, 'etiquetas');
    const row = page.locator('point-stocktake article').filter({ hasText: rice });
    await row.getByRole('button', { name: 'Asignar código' }).click();
    await button(page, 'Generar');
    await page.waitForFunction(() => document.querySelector('dialog[open] [name=code]')?.value);
    code = await field(page, 'code').inputValue();
    assert.match(code, /^2\d{12}$/);
    b = await save(page, 'Guardar producto');
    assert.equal(item(b, rice).code, code);
  }
  assert.match(code, /^2\d{12}$/);
  await labels(page, code);

  step('entrada de 250 g y conteo físico de 1.450 kg');
  if (item(b, rice).stock === 1250) {
    await go(page, 'inventario');
    await page.locator('tr').filter({ hasText: rice }).getByRole('button', { name: 'Ajustar' }).click();
    await field(page, 'mode').selectOption({ label: 'Entrada' });
    await field(page, 'qty').fill('0.250');
    b = await save(page, 'Guardar movimiento');
    assert.equal(item(b, rice).stock, 1500);
  }
  if (item(b, rice).stock === 1500) {
    await go(page, 'conteo');
    await scan(page, code, 'point-stocktake .tools input');
    await page.getByText(/Indica la cantidad en kg/).waitFor();
    if (!b.stocktake.length) {
      const input = page.getByLabel('Conteo de ' + rice, { exact: true });
      await input.fill('1.45');
      await input.press('Enter');
      b = await branch(page);
      assert.equal(b.stocktake[0].qty, 1450);
    }
    await button(page, 'Revisar conteo');
    b = await save(page, 'Confirmar conteo');
  }
  checkFinal(b, code);
  return code;
}

(async () => {
  assert(
    process.argv.length === 2 &&
      !process.stdin.isTTY &&
      process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
  );
  const credentials = JSON.parse(readFileSync(0, 'utf8'));
  for (const k of ['tenant', 'login', 'password'])
    assert(typeof credentials[k] === 'string' && credentials[k].length > 0);
  assert(
    !['la-veracruzana', 'papel-y-tinta', 'operacion-cobrario'].includes(
      credentials.tenant.toLowerCase().trim(),
    ),
  );
  step('entorno de staging');
  const ready = await fetch(api + '/readyz', { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert(ready.ok);
  const info = await ready.json();
  assert(info.environment === 'staging' && info.service === 'point-api' && info.ready);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    let code;
    step('acceso inicial del propietario');
    await session(
      browser,
      credentials,
      async (page, b) => {
        code = await walkthrough(page, b);
      },
      true,
    );
    step('persistencia en una nueva sesión');
    await session(
      browser,
      credentials,
      async (page, b) => {
        checkFinal(b, code);
        await go(page, 'vender');
        await scan(page, code);
        await field(page, 'measure').fill('0.5');
        await page.locator('.measured-total').getByText('$39.95').waitFor();
        await page.keyboard.press('Escape');
        await closed(page);
      },
      false,
    );
    console.log('OK · Inventario, granel, devoluciones, etiquetas, conteo y segunda sesión.');
  } finally {
    await browser.close();
  }
})().catch(() => {
  console.error('Falló la verificación durante ' + phase + '.');
  process.exitCode = 1;
});
