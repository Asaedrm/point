// Isolated data only. Run via tests/loyalty-wallet-e2e.ts --browser.
const { chromium } = require('playwright-core');
const { readFileSync, mkdirSync } = require('node:fs');
const assert = require('node:assert/strict');
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const { owner, shopper, code } = JSON.parse(readFileSync(0, 'utf8'));
const folder = process.env.POINT_SAMPLES_DIR;
if (folder) mkdirSync(folder, { recursive: true });
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const page = async (data, width) => {
    const p = await browser.newPage({ serviceWorkers: 'block', viewport: { width, height: 820 } });
    p.setDefaultTimeout(5500);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    await p.addInitScript(
      (account) => localStorage.setItem('point.wallet.v1', JSON.stringify(account)),
      data,
    );
    return p;
  };
  const btn = (p, name) => p.getByRole('button', { name, exact: true }).first();
  const fit = async (p) =>
    assert(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'Overflow de Wallet',
    );
  const sample = async (p, name) => {
    await fit(p);
    if (folder) {
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.screenshot({ path: folder + '/' + name + '.png' });
    }
  };
  try {
    const issuer = await page(owner, 1240),
      delegate = await page(shopper, 320);
    await issuer.goto(origin + '/#delegados');
    await btn(issuer, 'Autorizar a alguien').click();
    await issuer.locator('[name=buyer]').fill(shopper.profile.code);
    await issuer.locator('[name=alias]').fill('Compras de casa');
    await issuer.locator('[name=limit]').fill('250');
    await issuer.locator('[name=points]').fill('12');
    await issuer.locator('[name=consent]').check();
    await btn(issuer, 'Crear autorización').click();
    await issuer.getByText('Por aceptar', { exact: true }).waitFor();
    await delegate.goto(origin + '/#delegados');
    await btn(delegate, 'Aceptar invitación').click();
    await btn(delegate, 'Confirmar autorización').click();
    await btn(delegate, 'QR para comprar').waitFor();
    assert.equal(await delegate.getByText('Compras de casa').count(), 0);
    assert.equal(await delegate.getByText('Lupita').count(), 0);
    await delegate.setViewportSize({ width: 390, height: 844 });
    await sample(delegate, 'wallet-autorizada');
    await btn(delegate, 'QR para comprar').click();
    await delegate.locator('img[alt="Código temporal de un solo uso"]').waitFor();
    assert(
      !(await delegate.evaluate(() =>
        localStorage.getItem('point.wallet.v1').includes('Compras de casa'),
      )),
    );
    await btn(issuer, 'Actualizar').click();
    await issuer.getByText('Activa', { exact: true }).waitFor();
    await btn(issuer, 'Revocar autorización').click();
    await btn(issuer, 'Confirmar cancelación').click();
    await issuer.getByText('Cancelada', { exact: true }).waitFor();
    await delegate.reload();
    await delegate.getByText('Cancelada', { exact: true }).waitFor();
    assert.equal(await btn(delegate, 'QR para comprar').count(), 0);
    await issuer.goto(origin + '/#pedidos');
    await issuer.getByRole('button', { name: /Retomar/ }).click();
    const pick = issuer.locator('wallet-reorder select').nth(1);
    await pick.selectOption({ index: 3 });
    const permission = issuer.getByRole('checkbox', { name: /Acepto sustituir/ });
    await permission.waitFor();
    assert(await btn(issuer, 'Compartir carrito').isDisabled());
    await permission.check();
    const quantity = issuer.getByRole('spinbutton', { name: 'Cantidad de Pan integral' });
    await quantity.fill('3');
    const acceptQty = issuer.getByRole('checkbox', { name: /Acepto cambiar la cantidad/ });
    await acceptQty.check();
    const substitute = await pick.inputValue();
    await btn(issuer, 'Actualizar carrito').click();
    await issuer.getByRole('checkbox', { name: /Acepto sustituir/, checked: false }).waitFor();
    assert.equal(await pick.inputValue(), substitute);
    assert.equal(await quantity.inputValue(), '3');
    assert.equal(await permission.isChecked(), false);
    assert.equal(await acceptQty.isChecked(), false);
    await btn(issuer, 'Restar una unidad de Pan integral').click();
    await acceptQty.waitFor({ state: 'detached' });
    assert.equal(await quantity.inputValue(), '2');
    assert.equal(await acceptQty.count(), 0);
    await permission.check();
    await btn(issuer, 'Compartir carrito').click();
    await btn(issuer, 'Crear enlace de un uso').click();
    const url = await issuer.locator('wallet-reorder input[readonly]').inputValue();
    assert.match(url, /#carrito-[a-f0-9]{32}$/);
    await delegate.setViewportSize({ width: 320, height: 720 });
    await delegate.goto(url);
    await delegate.getByText('Recoger en tienda', { exact: true }).waitFor();
    await fit(delegate);
    // The first pickup slot may expire while exercising the quantity field.
    const slot = delegate.locator('wallet-reorder select').last();
    await slot.selectOption({ index: 2 });
    const pickup = await slot.locator('option:checked').innerText();
    const confirm = delegate.getByRole('checkbox', { name: /Confirmo los productos/ });
    const units = delegate.getByRole('spinbutton', { name: 'Cantidad de Pan integral' });
    for (const value of ['', '0', '1.5', '300']) {
      await units.fill(value);
      await delegate.getByText(/Escribe un número entero/).waitFor();
      assert(await confirm.isDisabled());
      assert.equal(await delegate.getByText('Total actualizado').count(), 0);
      await fit(delegate);
    }
    await units.fill('1');
    await btn(delegate, 'Sumar una unidad de Pan integral').click();
    await delegate
      .getByRole('checkbox', { name: /Acepto cambiar la cantidad/ })
      .waitFor({ state: 'detached' });
    assert.equal(await units.inputValue(), '2');
    await confirm.check();
    await btn(delegate, 'Actualizar carrito').click();
    await delegate.getByRole('checkbox', { name: /Confirmo los productos/, checked: false }).waitFor();
    assert.equal(await confirm.isChecked(), false);
    assert.equal(await slot.locator('option:checked').innerText(), pickup);
    await confirm.check();
    await sample(delegate, 'wallet-recompra-320');
    await delegate.setViewportSize({ width: 390, height: 844 });
    await sample(delegate, 'wallet-recompra');
    await delegate.getByRole('button', { name: /Enviar pedido/ }).click();
    await delegate.getByText('Folio para recoger', { exact: true }).waitFor();
    await delegate.reload();
    await delegate.getByText('Folio para recoger', { exact: true }).waitFor();
    await sample(delegate, 'wallet-pedido');
    await delegate.goto(origin + '/#pedidos');
    await delegate.getByRole('button', { name: /El Pino Centro.*Nuevo/ }).waitFor();
    const store = await page(owner, 320);
    await store.goto(origin + '/#tienda/' + code);
    await store.getByRole('heading', { name: /El Pino Centro/ }).waitFor();
    await store
      .getByRole('button', { name: /^Agregar / })
      .first()
      .click();
    await store.getByRole('button', { name: /Ver pedido/ }).click();
    await store.getByText('Compartir carrito', { exact: true }).click();
    await btn(store, 'Crear enlace de Wallet').click();
    const transfer = await store.getByLabel('Enlace del carrito').inputValue();
    assert.match(transfer, /#carrito-[a-f0-9]{32}$/);
    await fit(store);
    await delegate.goto(origin + '/' + new URL(transfer).hash);
    await delegate.getByText('Recoger en tienda', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'OK · Wallet a 320 y 390 px, autorización y revocación en escritorio, sustitución explícita y folio sobreviviente a la recarga.',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
