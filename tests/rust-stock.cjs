const { chromium } = require('playwright-core');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const origin = process.env.POINT_BULK_LOCAL || 'http://localhost:4301/';
  assert.match(origin, /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/);
  const tenant = 'stock-' + randomBytes(8).toString('hex');
  const password = randomBytes(20).toString('hex');
  const code = '7501000000012';
  const name = 'Pan de avena';
  const errors = [];
  const writes = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(6500);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (!r.url().includes('/api/pos/')) return;
    const path = r.url().split('/api/pos/')[1];
    if (!r.ok()) errors.push(path + ' HTTP ' + r.status());
    if (r.request().method() === 'POST' && !['cash-list','counter-list'].includes(path)) writes.push(path);
  });
  const go = (route) => page.locator('nav a[href="#' + route + '"]').click();
  const button = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const field = (n) => page.locator('dialog[open] [name="' + n + '"]');
  const fields = async (obj) => {
    for (const [k, v] of Object.entries(obj)) await field(k).fill(v);
  };
  const row = (name) => page.locator('tr').filter({ hasText: name });
  const tile = (name) => page.locator('.tile').filter({ hasText: name });
  const read = async (p) =>
    p.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      return key && JSON.parse(localStorage.getItem(key));
    });
  const idle = async (p = page) =>
    p.waitForFunction(
      () => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
        if (!key) return false;
        const db = JSON.parse(localStorage.getItem(key));
        if (db.conflict) throw Error(db.conflict + ' ' + db.queue[0]?.path);
        return !db.dirty && !db.queue.length;
      },
      undefined,
      { timeout: 13000 },
    );
  const branch = async (name = 'Centro', p = page) =>
    (await read(p)).state.branches.find((b) => b.name === name);
  const access = async (p, create = false) => {
    await p.goto(origin);
    if (create) await p.getByRole('button', { name: 'Crear un negocio' }).click();
    for (const [k, v] of Object.entries({
      tenant,
      login: 'ana',
      password,
      ...(create ? { branchName: 'Centro', owner: 'Ana' } : {}),
    }))
      await p.locator('.pos-entry [name="' + k + '"]').fill(v);
    await p.locator('.pos-entry .primary').click();
    await p.locator('[data-pos-sync]').waitFor();
    await idle(p);
  };
  const submit = async (label, path) => {
    const index = writes.length;
    await page.locator('dialog[open]').getByRole('button', { name: label, exact: true }).click();
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    await idle();
    assert.deepEqual(writes.slice(index), [path], label);
  };
  const stock = async (name = 'Centro', p = page) =>
    (await branch(name, p)).products.find((x) => x.code === code);
  const count = async (value) => {
    const input = page.getByLabel('Conteo de ' + name, { exact: true });
    await input.fill(String(value));
    await input.press('Enter');
    await idle();
    assert.equal((await branch()).stocktake[0].qty, value);
  };
  try {
    await access(page, true);
    await go('cajas');
    await tile('Caja 01').getByRole('button', { name: 'Abrir caja' }).click();
    await fields({ cash: '50' });
    await submit('Abrir caja', 'tills');
    assert.equal((await branch()).boxes[0].float, 5000);

    await go('inventario');
    await button('Nuevo producto');
    await fields({ name, code, category: 'Alimentos', price: '15', cost: '7', stock: '12' });
    await submit('Guardar producto', 'products');
    assert.equal((await stock()).stock, 12);
    await row(name).getByRole('button', { name: 'Editar producto' }).click();
    await fields({ price: '20' });
    await submit('Guardar producto', 'products');
    assert.equal((await stock()).price, 2000);

    await go('sucursales');
    await button('Nueva sucursal');
    await fields({ name: 'Norte' });
    await button('Guardar');
    await tile('Norte').waitFor();
    await idle();
    assert.equal((await branch('Norte')).products.length, 0);
    await go('inventario');
    await row(name).getByRole('button', { name: 'Ajustar' }).click();
    await field('mode').selectOption({ label: 'Traspaso' });
    await field('destination').selectOption({ label: 'Norte' });
    await fields({ qty: '3' });
    await submit('Guardar movimiento', 'transfers');
    assert.equal((await stock()).stock, 9);
    assert.equal((await stock('Norte')).stock, 3);
    assert.notEqual((await stock('Norte')).id, (await stock()).id);

    const afterTransfer = writes.length;
    for (const [location, qty] of [
      ['Norte', 3],
      ['Centro', 9],
    ]) {
      await go('sucursales');
      await tile(location).getByRole('button', { name: 'Seleccionar sucursal' }).click();
      await go('inventario');
      await row(name)
        .getByText(qty + ' uds.', { exact: true })
        .waitFor();
      await idle();
    }
    assert.deepEqual(writes.slice(afterTransfer), []);

    await go('conteo');
    await count(8);
    const previous = (await branch()).stocktake[0].version;
    await go('lotes');
    await button('Registrar lote');
    await field('product').selectOption({ label: name });
    await fields({ code: 'L-085', qty: '3' });
    await submit('Guardar lote', 'lots');
    assert.equal((await stock()).stock, 9);
    assert.equal((await stock()).version, previous + 1);
    assert.equal((await branch()).lots[0].qty, 3);
    assert.equal((await branch()).stocktake[0].stale, true);
    // Assigning a lot leaves the physical total unchanged, but invalidates the draft.
    await go('conteo');
    await page.getByText('Recontar', { exact: true }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Revisar conteo' }).isDisabled());
    await count(8);
    assert.equal((await branch()).stocktake[0].version, previous + 1);
    await go('lotes');
    await button('Registrar merma de L-085');
    await fields({ qty: '1' });
    await submit('Confirmar merma', 'stock');
    assert.equal((await branch()).lots[0].qty, 2);
    assert.equal((await stock()).stock, 8);

    await go('conteo');
    await page.getByText('Recontar', { exact: true }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Revisar conteo' }).isDisabled());
    await count(7);
    await button('Revisar conteo');
    await submit('Confirmar conteo', 'counts');
    assert.equal((await stock()).stock, 7);
    assert.equal((await branch()).stocktake.length, 0);

    await go('promociones');
    await button('Nueva promoción');
    await field('product').selectOption({ label: name });
    await fields({ promo: 'Dúo de pan', min: '2', percent: '25' });
    await submit('Guardar promoción', 'promotions');
    assert.equal((await branch()).promotions[0].percent, 25);

    await go('vender');
    const scan = page.locator('.pos input').first();
    for (let i = 0; i < 2; i++) {
      await scan.fill(code);
      await scan.press('Enter');
    }
    await page.locator('.cart .total strong').filter({ hasText: '$30.00' }).waitFor();
    await page.keyboard.press('F4');
    await fields({ tender: '30' });
    await button('Confirmar cobro');
    await button('Listo');
    await idle();
    assert.equal((await branch()).sales[0].total, 3000);
    assert.equal((await branch()).lots[0].qty, 0);
    assert.equal((await stock()).stock, 5);

    await go('cajas');
    await tile('Caja 01').getByRole('button', { name: 'Cerrar caja' }).click();
    await fields({ pieces5000: '1', pieces2000: '1', pieces1000: '1' });
    assert.doesNotMatch(await page.locator('dialog[open]').innerText(), /Esperado/);
    const beforeClose = writes.length;
    await button('Registrar cierre');
    await page.locator('dialog[open] .credit-proof').filter({ hasText: 'Esperado $80.00' }).waitFor();
    await button('Listo');
    await idle();
    assert.deepEqual(writes.slice(beforeClose), ['cash']);
    assert.equal((await branch()).cuts[0].expected, 8000);

    await go('inventario');
    await button('Nuevo producto');
    await fields({
      name: 'Producto temporal',
      code: '7501000000029',
      category: 'Otros',
      price: '10',
      cost: '5',
      stock: '0',
    });
    await submit('Guardar producto', 'products');
    await row('Producto temporal').getByRole('button', { name: 'Editar producto' }).click();
    await button('Archivar producto');
    await submit('Confirmar', 'products');
    assert.equal((await branch()).products.find((p) => p.name === 'Producto temporal').archived, true);
    await go('ajustes');
    await button('Restaurar');
    await idle();

    // A fresh browser context reads the persisted Rust data, independent of the local queue.
    const peer = await browser.newPage();
    peer.setDefaultTimeout(6500);
    await access(peer);
    const home = await branch('Centro', peer);
    assert.equal(home.products.find((p) => p.name === 'Producto temporal').archived, false);
    assert.equal(home.boxes[0].open, false);
    assert.equal(home.cuts[0].count, 8000);
    assert.equal(home.sales.length, 1);
    assert.equal(home.sales[0].total, 3000);
    assert.equal((await stock('Centro', peer)).stock, 5);
    assert.equal((await stock('Norte', peer)).stock, 3);
    assert.equal(home.lots[0].qty, 0);
    assert.equal(home.waste.length, 1);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Caja, inventario, traspaso, recuento por versión, lote, merma, promoción, venta, cierre y restauración en Rust.',
    );
  } catch (err) {
    const replica = await read(page).catch(() => null);
    console.error(
      err.stack,
      errors,
      writes,
      replica?.conflict,
      replica?.queue?.map((o) => o.path),
    );
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1200 })
          .catch(() => '')
      ).slice(-520),
    );
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
