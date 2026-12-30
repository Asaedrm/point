const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/pos/'))
      console.log('HTTP', r.status(), new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(16000);
  const password = randomBytes(20).toString('hex');
  const btn = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const nav = (id) => page.locator('nav a[href="#' + id + '"]').click();
  const dialog = page.locator('point-app > dialog[open]');
  const field = (k, v) => {
    const index = { packName0: 0, packCode0: 2, packPrice0: 3, returned0: 0, paid0: 1 }[k];
    if (index != null) return dialog.locator('.set input').nth(index).fill(v);
    return page
      .locator('[name="' + k + '"]')
      .last()
      .fill(v);
  };
  const done = () => dialog.waitFor({ state: 'hidden' });
  const idle = () =>
    page.waitForFunction(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      if (!key) return false;
      const db = JSON.parse(localStorage.getItem(key));
      if (db.conflict) throw Error(db.conflict);
      return !db.dirty && !db.queue.length && !db.counterPending;
    });
  const shop = () =>
    page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'))),
        ).state.branches[0],
    );
  const login = async (login, register = false) => {
    if (register) await btn('Crear un negocio');
    const fields = { tenant: 'fase5', login, password };
    if (register) Object.assign(fields, { owner: 'Ana', branchName: 'Centro' });
    for (const [k, v] of Object.entries(fields))
      await page.locator('.pos-entry [name="' + k + '"]').fill(v);
    await page.locator('.pos-entry .primary').click();
    await page.locator('[data-pos-sync]').waitFor();
  };
  const scan = async (code) => {
    const search = page.locator('.pos input').first();
    await search.fill(code);
    await search.press('Enter');
  };
  const narrow = async (name) => {
    if (process.env.PROVIDER_CAPTURE) {
      await page.locator('.toast').waitFor({ state: 'hidden' });
      await page.screenshot({ path: process.env.PROVIDER_CAPTURE + '/' + name + '-escritorio.png' });
    }
    await page.setViewportSize({ width: 320, height: 740 });
    await page.waitForFunction(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        Array.from(document.querySelectorAll('dialog[open]')).every(
          (d) => d.scrollWidth <= d.clientWidth + 1,
        ),
    );
    if (process.env.PROVIDER_CAPTURE) {
      await page.setViewportSize({ width: 410, height: 920 });
      await page.screenshot({ path: process.env.PROVIDER_CAPTURE + '/' + name + '.png' });
    }
    await page.setViewportSize({ width: 1280, height: 840 });
  };
  try {
    await page.goto(origin);
    await login('ana', true);
    await idle();
    await nav('cajas');
    await btn('Abrir caja');
    await field('cash', '100');
    await dialog.locator('.primary').click();
    await done();
    await idle();
    await nav('vender');
    assert.equal((await shop()).providers, true);
    await nav('inventario');
    await btn('Nuevo producto');
    for (const [k, v] of Object.entries({
      name: 'Agua mineral',
      code: '1111',
      price: 10,
      cost: 4,
      stock: 20,
      min: 1,
    }))
      await field(k, String(v));
    await btn('Guardar producto');
    await done();
    await idle();
    await nav('vender');
    await scan('1111');
    await page.keyboard.press('F4');
    await field('tender', '10');
    await btn('Confirmar cobro');
    await page.waitForFunction(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
      return key && !JSON.parse(localStorage.getItem(key)).queue.length;
    });
    await btn('Facturar ticket');
    const panel = page.locator('pt-providers');
    await btn('Generar enlace de autofactura');
    const url = await panel.getByLabel('Enlace privado').inputValue();
    assert.ok(url.startsWith(origin + '/#autofactura/'));
    await narrow('facturar-ticket');
    const guest = await browser.newPage({
      viewport: { width: 320, height: 740 },
      serviceWorkers: 'block',
    });
    const guestHeaders = [];
    guest.on('request', (r) => {
      if (r.url().includes('/self-invoice')) guestHeaders.push(r.headers());
    });
    await guest.goto(url);
    await guest.getByRole('button', { name: 'Generar XML de prueba' }).click({ timeout: 8000 });
    const download = guest.waitForEvent('download', { timeout: 6000 });
    await guest.getByRole('button', { name: 'Descargar XML' }).click();
    const xml = require('node:fs').readFileSync(await (await download).path(), 'utf8');
    assert.match(xml, /valorFiscal="NO"/);
    assert.equal(await guest.evaluate(() => location.hash + localStorage.length), '#autofactura/0');
    assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(guestHeaders.length, 2);
    assert.ok(guestHeaders.every((h) => !h.cookie && !h['x-point-session'] && !h['x-point-binding']));
    await guest.reload();
    await guest.getByText(/No pudimos verificar el enlace/).waitFor();
    assert.equal(await guest.locator('.pos-entry, nav').count(), 0);
    assert.equal(guestHeaders.length, 2);
    await guest.close();
    await panel.getByRole('button', { name: 'Actualizar' }).click();
    await btn('Ver XML');
    await panel
      .getByText(/valorFiscal="NO"/)
      .first()
      .waitFor();
    await btn('Solicitar cancelación');
    await btn('Confirmar cancelación');
    await panel
      .getByText(/Cancelado/)
      .first()
      .waitFor();
    await btn('Generar XML de prueba');
    await panel
      .getByText(/Factura de prueba/)
      .nth(1)
      .waitFor();
    console.log('OK · Ticket, enlace privado sin sesión, XML, cancelación y nueva emisión simulada');
    await nav('servicios');
    const select = (n, v) => panel.locator('[name="' + n + '"]').selectOption(v);
    await select('kind', 'fund');
    await field('serviceTarget', 'FONDEO-001');
    await field('serviceFee', '1');
    await btn('Revisar operación');
    await btn('Confirmar simulación');
    await panel.getByText('Fondeo de prueba', { exact: false }).first().waitFor();
    await select('kind', 'topup');
    await field('serviceTarget', '5500001234');
    await select('scenario', 'pending');
    await btn('Revisar operación');
    await btn('Confirmar simulación');
    await panel.getByRole('button', { name: 'Consultar resultado' }).waitFor();
    await narrow('recarga-pendiente');
    await page.reload();
    await idle();
    await nav('servicios');
    await btn('Consultar resultado');
    await panel.getByRole('button', { name: /Recibí/ }).click();
    await panel
      .getByText(/Servicio|Efectivo registrado/)
      .first()
      .waitFor();
    await panel.getByRole('button', { name: 'Copiar comprobante' }).waitFor();
    await panel.getByRole('button', { name: /Recibí/ }).waitFor({ state: 'hidden' });
    await idle();
    assert.equal((await shop()).boxes[0].cash, 6000);
    await select('kind', 'bill');
    await field('serviceTarget', 'PRUEBA-999');
    await field('serviceAmount', '120');
    await btn('Revisar operación');
    await narrow('revisar-servicio');
    let requests = 0;
    await page.route('**/api/pos/providers', async (route) => {
      if (route.request().postDataJSON().action !== 'bill') return route.continue();
      requests++;
      await route.fetch();
      await route.abort();
    });
    await btn('Confirmar simulación');
    await panel.getByText(/Solicitud recuperada/).waitFor();
    assert.equal(requests, 1);
    await panel.getByRole('button', { name: /Recibí/ }).click();
    await panel.locator('pre').filter({ hasText: 'Agua de prueba' }).waitFor();
    await panel.getByRole('button', { name: /Recibí/ }).waitFor({ state: 'hidden' });
    await idle();
    assert.equal((await shop()).boxes[0].cash, 18500);
    assert.equal((await shop()).sales.length, 1);
    await panel.getByText('$3.50', { exact: true }).waitFor();
    assert.ok(!JSON.stringify(await shop()).includes('PRUEBA-999'));
    console.log(
      'OK · Fondeo, saldo reservado, consulta tras reiniciar y servicio con respuesta perdida sin duplicar movimientos',
    );
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error(errors, (await page.locator('body').innerText()).slice(-1700));
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
