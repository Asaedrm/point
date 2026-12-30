// Requires the isolated local start:rust stack. Never uses a hosted domain.
const { chromium } = require('playwright-core');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const key = () => randomBytes(16).toString('hex');
const credentials = { tenant: 'period-' + key(), login: 'owner', password: key() };
const api = 'http://localhost:4303/api/pos/';
let session;
async function pos(path, data) {
  const reply = await fetch(api + path, {
    method: data ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Point-Client': 'flutter',
      ...(session ? { 'X-Point-Session': session } : {}),
    },
    body: data && JSON.stringify(path === 'register' ? data : { requestId: key(), ...data }),
  });
  assert.equal(reply.status, 200, path);
  return reply.json();
}
async function batch(count, write) {
  for (let start = 0; start < count; start += 6)
    await Promise.all(Array.from({ length: Math.min(6, count - start) }, write));
}
(async () => {
  session = (await pos('register', { ...credentials, name: 'Owner', branchName: 'Centro' })).session;
  const product = await pos('products', {
    name: 'Pan de prueba',
    category: 'Pan',
    price: 100,
    cost: 0,
    stock: 503,
    code: '10000',
  });
  const box = 'Caja 01';
  const { shiftId } = await pos('tills', { box, action: 'open', amount: 0 });
  assert.ok(shiftId);
  const sell = () =>
    pos('sales', {
      box,
      shiftId,
      lines: [{ id: product.id, price: 100, qty: 1 }],
      payments: { Efectivo: 100 },
      received: 100,
    });
  await batch(499, sell);
  for (const n of [499, 500, 501]) {
    if (n !== 499) await sell();
    const snapshot = await pos('snapshot');
    assert.equal(snapshot.branch.sales.length, Math.min(500, n));
    assert.equal(snapshot.truncated.includes('sales'), n > 500);
    assert.equal((await pos('reconcile')).expected.Efectivo, 100 * n);
    assert.equal((await pos('finance')).revenue, 100 * n);
    assert.equal((await pos('insights?kind=dashboard')).total, 100 * n);
  }
  await batch(101, () => pos('expenses', { concept: 'Luz', category: 'Servicios', amount: 100 }));
  assert.equal((await pos('snapshot')).branch.operations.expenses.length, 100);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Pacific/Kiritimati' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(10000);
    await page.goto('http://localhost:4301/');
    for (const [field, value] of Object.entries(credentials))
      await page.locator('.pos-entry [name="' + field + '"]').fill(value);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
    const go = async (route) => page.evaluate((name) => (location.hash = name), route);
    await go('inicio');
    await page.locator('.metric strong').first().filter({ hasText: '501.00' }).waitFor();
    await go('reabastecimiento');
    const order = page.getByRole('button', { name: 'Revisar pedido' });
    await page
      .locator('.forecast .identity small')
      .filter({ hasText: /501 vendidas/ })
      .waitFor();
    assert.ok(await order.isEnabled());
    await page.getByLabel('Cobertura deseada').selectOption({ label: 'Cubrir 14 días' });
    await page.getByRole('button', { name: /Pedir 499 de/ }).waitFor();
    await go('finanzas');
    await page.locator('point-operations .summary > strong').filter({ hasText: '400.00' }).waitFor();
    await page.getByLabel('Periodo de rentabilidad').selectOption({ label: 'Este mes' });
    await page.locator('point-operations .summary .row').filter({ hasText: '101.00' }).first().waitFor();
    const reject = (route) => route.abort();
    await page.route('**/api/pos/reconcile*', reject);
    await go('conciliacion');
    const copy = page.getByRole('button', { name: 'Copiar esperados' });
    const save = page.getByRole('button', { name: 'Guardar conciliación' });
    await page.getByText(/No se pudo verificar el periodo completo/).waitFor();
    assert.ok(await copy.isDisabled());
    assert.ok(await save.isDisabled());
    await page.unroute('**/api/pos/reconcile*', reject);
    await page
      .locator('point-operations')
      .getByRole('button', { name: 'Actualizar', exact: true })
      .click();
    const copyCash = async (amount) => {
      await copy.click();
      // ngModel applies the copied values on the next rendering pass.
      const input = page.getByLabel('Efectivo recibido');
      await page.waitForFunction(({ field, value }) => field.valueAsNumber === value, {
        field: await input.elementHandle(),
        value: amount,
      });
      assert.equal(Number(await input.inputValue()), amount);
    };
    await copyCash(501);
    const review = page.waitForResponse(
      (r) => r.url() === api + 'reviews' && r.request().method() === 'POST',
    );
    await save.click();
    const result = await review;
    assert.equal(result.status(), 200);
    assert.equal((await result.json()).difference.Efectivo, 0);
    await page.waitForFunction(() => {
      const k = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      const state = JSON.parse(localStorage.getItem(k));
      return !state.dirty && !state.queue.length;
    });
    await go('ventas');
    const ledgerDate = (await pos('reconcile')).date;
    await page.getByLabel('Fecha', { exact: true }).fill(ledgerDate);
    const download = page.waitForEvent('download');
    await page.locator('button.export').click();
    const stream = await (await download).createReadStream();
    let csv = '';
    for await (const chunk of stream) csv += chunk;
    const rows = csv.trim().split(/\r?\n/);
    assert.equal(rows.length, 502);
    assert.ok(rows.slice(1).every((row) => row.includes(ledgerDate)));
    assert.equal(new Set(rows.slice(1).map((row) => row.split(',')[0])).size, 501);
    // A second till writes after the operator copies the ledger. An
    // unconfirmed comparison must not overwrite the confirmed one.
    await go('conciliacion');
    await copyCash(501);
    await page.route(
      '**/api/pos/reviews',
      async (route) => {
        if (route.request().method() === 'POST') await sell();
        await route.continue();
      },
      { times: 1 },
    );
    const conflict = page.waitForResponse(
      (r) => r.url() === api + 'reviews' && r.request().method() === 'POST',
    );
    await save.click();
    assert.equal((await conflict).status(), 409);
    await page.locator('[data-pos-sync]').click();
    page.once('dialog', (dialog) => dialog.accept());
    const backup = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Retirar solo la conciliación rechazada' }).click();
    assert.equal((await backup).suggestedFilename(), 'point-pendientes.json');
    await page.locator('point-operations .total').filter({ hasText: '502.00' }).waitFor();
    assert.equal((await pos('reviews')).items.length, 1);
    // A live update must invalidate copied expectations while retaining the
    // operator's independent count.
    await copyCash(502);
    await page.getByLabel('Tarjeta recibido').fill('23');
    await sell();
    await page.locator('point-operations .total').filter({ hasText: '503.00' }).waitFor();
    assert.equal(await page.getByLabel('Efectivo recibido').inputValue(), '');
    assert.equal(await page.getByLabel('Tarjeta recibido').inputValue(), '23');
    await page.getByText(/Hubo movimientos durante el conteo/).waitFor();
    assert.deepEqual(errors, []);
    console.log('499/500/501 ventas, 101 gastos, conciliación protegida, CSV completo sin duplicados.');
  } finally {
    await browser.close();
  }
})();
