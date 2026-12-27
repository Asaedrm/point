const { chromium } = require('playwright-core');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const url = 'http://localhost:4301/';
  const tenant = 'store-' + randomBytes(8).toString('hex');
  const password = randomBytes(20).toString('hex');
  const p = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const field = (name, value) => p.locator('dialog[open] [name="' + name + '"]').fill(value);
  const go = (name) => p.locator('nav a[href="#' + name + '"]').click();
  const state = (page) =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      return key && JSON.parse(localStorage.getItem(key));
    });
  const idle = async (page) =>
    page.waitForFunction(
      () => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
        if (!key) return false;
        const db = JSON.parse(localStorage.getItem(key));
        if (db.conflict) throw Error(db.conflict + ' ' + db.queue[0]?.path);
        return !db.dirty && !db.queue.length;
      },
      undefined,
      { timeout: 18000 },
    );
  const access = async (page, create) => {
    await page.goto(url);
    if (create) await page.getByRole('button', { name: 'Crear un negocio' }).click();
    for (const [field, value] of Object.entries({
      tenant,
      login: 'ana',
      password,
      ...(create ? { branchName: 'Centro', owner: 'Ana' } : {}),
    }))
      await page.locator('.pos-entry [name="' + field + '"]').fill(value);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
    await idle(page);
  };
  const sell = async () => {
    await go('vender');
    await p.locator('.pos input').first().fill('7501000000012');
    await p.keyboard.press('Enter');
    await p.keyboard.press('F4');
    await field('tender', '20');
    await button('Confirmar cobro');
    await button('Listo');
  };
  try {
    await access(p, true);
    assert.equal((await state(p)).state.branches[0].products.length, 0);
    await p.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await go('cajas');
    await p.locator('.tile').first().getByRole('button', { name: 'Abrir caja' }).click();
    await field('cash', '50');
    await p.locator('dialog[open] .primary').click();
    await idle(p);
    await p.context().setOffline(true);
    await go('inventario');
    await button('Nuevo producto');
    for (const [n, v] of Object.entries({
      name: 'Pan de prueba',
      code: '7501000000012',
      category: 'Otros',
      cost: '2',
      price: '10',
      stock: '6',
    }))
      await field(n, v);
    await button('Guardar producto');
    await p
      .locator('tr')
      .filter({ hasText: 'Pan de prueba' })
      .getByRole('button', { name: 'Ajustar' })
      .click();
    await field('qty', '2');
    await button('Guardar movimiento');
    await sell();
    const before = await state(p);
    assert.deepEqual(
      before.queue.map((o) => o.path),
      ['products', 'stock', 'sales'],
    );
    assert.equal(before.state.branches[0].products[0].stock, 7);
    const ref = before.state.branches[0].sales[0].ref;
    await p.reload();
    await p.locator('[data-pos-sync]').waitFor();
    assert.deepEqual((await state(p)).queue, before.queue);
    assert.equal(await p.evaluate(() => localStorage.getItem('point.demo.1')), null);
    assert.equal(await p.evaluate(() => document.cookie.includes('point_pos_')), false);
    let lost = false;
    await p.route('**/api/pos/sales', async (route) => {
      if (route.request().method() !== 'POST' || lost) return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      lost = true;
      await route.abort();
    });
    // The previous offline label is still present while queued products and
    // adjustments upload. Wait for the sale to fail before checking its state.
    const aborted = p.waitForEvent('requestfailed', (request) =>
      request.method() === 'POST' && request.url().endsWith('/api/pos/sales'),
    );
    await p.context().setOffline(false);
    await button('Actualizar');
    await aborted;
    await p.waitForFunction(() =>
      document.querySelector('[data-pos-sync]').innerText.includes('Sin conexión'),
    );
    assert.equal(lost, true);
    await button('Actualizar');
    await idle(p);
    const peer = await browser.newPage();
    await access(peer, false);
    const branch = (await state(peer)).state.branches[0];
    assert.equal(branch.products[0].stock, 7);
    assert.equal(branch.sales.length, 1);
    assert.equal(branch.sales[0].ref, ref);
    assert.equal(branch.boxes[0].cash, 1000);
    await go('ventas');
    await button('#' + branch.sales[0].id);
    await button('Devolver o cambiar');
    await button('Todo');
    await p.getByRole('button', { name: /Confirmar devolución/ }).click();
    await button('Listo');
    await idle(p);
    await peer.getByRole('button', { name: 'Actualizar', exact: true }).first().click();
    await peer.waitForFunction(() => {
      const k = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      return JSON.parse(localStorage.getItem(k)).state.branches[0].products[0].stock === 8;
    });
    // A different device takes the last units while the first till is offline.
    // Rust must reject the pending sale without losing it or duplicating it.
    const peerStock = async (action, qty) =>
      peer.evaluate(
        async ({ action, qty }) => {
          const { binding } = JSON.parse(sessionStorage.getItem('point.pos.session.1'));
          const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
          const id = JSON.parse(localStorage.getItem(key)).state.branches[0].products[0].id;
          return (
            await fetch('http://localhost:4303/api/pos/stock', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json', 'X-Point-Binding': binding },
              body: JSON.stringify({
                id,
                action,
                qty,
                reason: 'Ajuste de otra caja',
                requestId: crypto.randomUUID(),
              }),
            })
          ).status;
        },
        { action, qty },
      );
    await p.context().setOffline(true);
    await sell();
    assert.equal(await peerStock('out', 8), 200);
    await p.context().setOffline(false);
    await button('Actualizar');
    await p.getByText('Revisar cambios', { exact: true }).waitFor();
    const refused = await state(p);
    assert.equal(refused.queue.length, 1);
    await p.reload();
    await p.locator('[data-pos-sync]').waitFor();
    assert.equal((await state(p)).queue[0].key, refused.queue[0].key);
    assert.equal(await peerStock('in', 1), 200);
    await button('Actualizar');
    await p.waitForFunction(() =>
      document.querySelector('[data-pos-sync]').innerText.includes('Al día'),
    );
    await idle(p);
    assert.equal((await state(p)).state.branches[0].products[0].stock, 0);
    assert.equal((await state(p)).state.branches[0].sales.length, 2);
    await button('Cambiar operador');
    await button('Cerrar sesión');
    await p.locator('.pos-entry').waitFor();
    assert.equal(await state(p), undefined);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Alta, caja, inventario y venta sin red, recarga offline, respuesta perdida, segundo dispositivo, devolución y salida',
    );
  } catch (e) {
    const replica = await state(p).catch(() => null);
    console.error(
      e.message,
      errors,
      replica?.conflict,
      replica?.queue?.map((o) => o.path),
    );
    console.error(
      (
        await p
          .locator('body')
          .innerText({ timeout: 1500 })
          .catch(() => '')
      ).slice(-480),
    );
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
