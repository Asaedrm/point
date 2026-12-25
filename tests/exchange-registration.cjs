// Regression coverage for upgrading a register that used to have a customer directory.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
(async () => {
  const b = await chromium.launch({ channel: 'chrome' }),
    p = await b.newPage({ viewport: { width: 1280, height: 840 } });
  p.setDefaultTimeout(6500);
  const errors = [];
  p.on('pageerror', (error) => errors.push(error.message));
  const btn = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const getState = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')));
  const assertPrivate = (data) =>
    assert.doesNotMatch(
      JSON.stringify(data),
      /María Privada|5512347200|legacy-id|customerId|printedName|clients|Wallet · ABCD/,
    );
  try {
    await p.goto('http://localhost:4200/#clientes');
    await p.locator('nav').waitFor();
    assert.equal(new URL(p.url()).hash, '#inicio');
    assert.equal(await p.getByText('Clientes', { exact: true }).count(), 0);
    await btn('Nueva venta');
    await p.locator('.pos input').fill('7501000000012');
    await p.keyboard.press('Enter');
    await p.keyboard.press('F4');
    await p.locator('[name=tender]').fill('50');
    await p.getByRole('button', { name: /Asignar por celular/ }).click();
    await p.route('**/mock/resolve', (r) =>
      r.fulfill({
        headers: { 'Access-Control-Allow-Origin': '*' },
        contentType: 'application/json',
        body: 'null',
      }),
    );
    const phone = p.locator('[name=buyerPhone]');
    await phone.fill('5512347200');
    await p.getByText(/Sin Wallet vinculada/).waitFor();
    assert.equal(await phone.getAttribute('type'), 'password');
    assert.equal(await p.locator('[name=buyerName],[name=includeName]').count(), 0);
    await btn('Confirmar cobro');
    await p.getByRole('alert').waitFor();
    assert.equal((await getState()).branches[0].sales.length, 0);
    await btn('Omitir');
    await btn('Confirmar cobro');
    await btn('Listo');
    const before = await getState();
    assertPrivate(before);
    assert.equal(before.branches[0].sales[0].wallet, undefined);
    await p.evaluate(() => {
      const key = 'point.demo.1',
        state = JSON.parse(localStorage.getItem(key));
      state.clients = [{ id: 'legacy-id', phone: '5512347200', name: 'María Privada' }];
      Object.assign(state.branches[0].sales[0], {
        client: 'María Privada',
        customerId: 'legacy-id',
        printedName: 'María Privada',
      });
      localStorage.setItem(key, JSON.stringify(state));
    });
    await p.reload();
    await btn('Ver historial');
    await btn('#9001');
    assertPrivate(await getState());
    assertPrivate(await p.locator('body').innerText());
    await btn('Listo');
    assert.deepEqual((await getState()).branches[0].sales[0], before.branches[0].sales[0]);
    const download = p.waitForEvent('download');
    await btn('Exportar');
    const csv = await fs.readFile(await (await download).path(), 'utf8');
    assertPrivate(csv);
    assert.doesNotMatch(csv, /Cliente|Celular|Teléfono/i);
    await p.locator('input[aria-label=Buscar]').fill('María Privada');
    await p.getByText('Sin ventas para estos filtros.').waitFor();
    const blocked = await p.request.post('http://127.0.0.1:4203/mock/demo', {
      headers: { origin: 'http://localhost:4200' },
      data: {},
    });
    assert.equal(blocked.status(), 403);
    assert.deepEqual(errors, []);
    console.log(
      'Privacidad OK · sin directorio, sin alta local, migración de ventas, historial, CSV y acceso a Wallet.',
    );
  } finally {
    await b.close();
  }
})();
