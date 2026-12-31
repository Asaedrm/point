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
  // Angular reports template exceptions through its ErrorHandler, outside pageerror.
  page.on('console', (entry) => {
    if (entry.type() === 'error' && /^ERROR\b/.test(entry.text())) errors.push(entry.text());
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/pos/'))
      console.log('HTTP', r.status(), new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(16000);
  const password = randomBytes(20).toString('hex');
  const btn = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const nav = (id) => page.locator('nav a[href="#' + id + '"]').click();
  const dialog = page.locator('point-app > dialog[open]');
  const field = (k, v) =>
    page
      .locator('[name="' + k + '"]')
      .last()
      .fill(v);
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
    const fields = { tenant: 'fase3', login, password };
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
    if (process.env.CONTINUITY_CAPTURE && ['transferencia', 'cupo', 'extracto'].includes(name)) {
      await page.locator('.toast').waitFor({ state: 'hidden' });
      await page.screenshot({ path: process.env.CONTINUITY_CAPTURE + '/' + name + '-escritorio.png' });
    }
    await page.setViewportSize({ width: 320, height: 740 });
    await page.waitForFunction(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        Array.from(document.querySelectorAll('dialog[open]')).every(
          (d) => d.scrollWidth <= d.clientWidth + 1,
        ),
    );
    if (process.env.CONTINUITY_CAPTURE) {
      await page.setViewportSize({ width: 410, height: 920 });
      if (name === 'aclaracion') {
        await page.locator('.toast').waitFor({ state: 'hidden' });
        await page
          .locator('pt-credit-followup details[open]')
          .first()
          .evaluate((d) => d.scrollIntoView({ block: 'center' }));
      }
      await page.screenshot({ path: process.env.CONTINUITY_CAPTURE + '/' + name + '.png' });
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
    const replica = () =>
      page.evaluate(() =>
        JSON.parse(
          localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'))),
        ),
      );
    const drop = async (name, condition) => {
      let calls = 0;
      await page.route('**/api/pos/' + name, async (route) => {
        if (route.request().method() !== 'POST' || !condition(route.request().postDataJSON()))
          return route.continue();
        calls++;
        if (calls !== 1) return route.continue();
        const result = await route.fetch();
        if (!result.ok()) throw Error('No se registró ' + name + ' ' + result.status());
        await route.abort();
      });
      return async () => {
        await page.unroute('**/api/pos/' + name);
        assert.equal(calls, 1);
      };
    };
    const summary = (label) =>
      page.locator('pt-credit-followup summary').filter({ hasText: label }).click();
    const retry = async () => {
      const name = 'Consultar y completar el mismo intento';
      await page.getByRole('button', { name }).waitFor();
      await page.reload();
      await btn(name);
      await idle();
    };
    await scan('0000');
    await field('name', 'Café');
    await field('price', '10');
    await field('stock', '12');
    await btn('Guardar y agregar al ticket');
    await done();
    assert.equal((await shop()).continuity, true);
    const external = async (method, reference) => {
      await page.keyboard.press('F4');
      await btn('Transferencia o terminal externa');
      if (method === 'Tarjeta') await btn('Terminal externa');
      await field('externalReference', reference);
      const submit = dialog.locator('pt-external-payment button[type=submit]');
      assert(await submit.isDisabled());
      await page.locator('[name=verifiedExternal]').check();
      if (method === 'Transferencia') await narrow('transferencia');
      await submit.click();
    };
    const recovered = await drop('sales', (req) => req.external);
    await external('Transferencia', '00A/12');
    await retry();
    await dialog.getByText(/Verificación manual ·/).waitFor();
    await recovered();
    await btn('Listo');
    await done();
    await nav('vender');
    await scan('0000');
    await external('Tarjeta', 'TPV-1');
    await dialog.getByText(/Verificación manual ·/).waitFor();
    assert.equal((await shop()).sales.length, 2);
    assert.equal((await shop()).boxes[0].cash, 0);
    await btn('Devolver productos');
    await btn('Todo');
    await dialog.getByText(/Devuelve el importe desde el banco/).waitFor();
    await page.getByRole('button', { name: /Confirmar devolución/ }).click();
    await dialog.getByText(/Reembolsa desde tu banco/).waitFor();
    await btn('Listo');
    await done();
    await page.locator('.pos-sync').getByRole('button', { name: 'Actualizar', exact: true }).click();
    await idle();
    assert.equal((await shop()).products[0].stock, 11);
    assert.equal((await shop()).boxes[0].cash, 0);
    await nav('conciliacion');
    await btn('Conciliar extracto');
    const extract = (sum) =>
      dialog.locator('pt-statement input[type=file]').setInputFiles({
        name: 'extracto.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'medio,referencia,importe\nTransferencia,00A/12,' + sum + '\nTarjeta,TPV-1,10.00',
        ),
      });
    await extract('11');
    await dialog.getByText(/El importe no coincide/).waitFor();
    await extract('10');
    await dialog.getByText(/2 coincidencias/).waitFor();
    await narrow('extracto');
    await dialog.getByRole('button', { name: /Confirmar conciliación/ }).click();
    await done();
    await idle();
    await btn('Conciliar extracto');
    await dialog.locator('select[name=comparison]').selectOption('matched');
    await dialog
      .getByText(/Conciliado con extracto/)
      .nth(1)
      .waitFor();
    await page.keyboard.press('Escape');
    await done();
    console.log(
      'OK · verificación bancaria, recuperación, terminal, devolución externa y extracto con errores',
    );
    await nav('fiado');
    await btn('Activar fiado en esta sucursal');
    await btn('Nueva cuenta');
    await field('accountName', 'Prueba privada');
    await field('creditLimit', '200');
    await page.getByText('Traer saldo anterior', { exact: true }).click();
    await field('openingAmount', '20');
    await field('openingNote', 'Saldo de inicio');
    await page.locator('input[name=confirmOpening]').check();
    await btn('Crear cuenta');
    await summary('Recordar pago');
    await field('startHour', '0');
    await field('endHour', '24');
    await page.locator('input[name=consent]').check();
    await btn('Guardar autorización');
    await page.getByText('Cuenta actualizada', { exact: true }).waitFor();
    await idle();
    await summary('Aclaraciones');
    await field('question', 'Consulta privada');
    await btn('Abrir aclaración');
    await page.getByText(/Hay una aclaración abierta/).waitFor();
    await summary('Recordar pago');
    await page.getByText('Hay una aclaración pendiente.').waitFor();
    await summary('Aclaraciones');
    await btn('Responder aclaración');
    await page.getByText(/sin acceso desde Wallet/).waitFor();
    await field('answer', 'Respuesta privada');
    await narrow('aclaracion');
    await btn('Responder y cerrar');
    await page.getByText(/Hay una aclaración abierta/).waitFor({ state: 'hidden' });
    await idle();
    await summary('Recordar pago');
    await field('reminder', 'Mensaje individual');
    await btn('Preparar para compartir');
    await dialog.getByText('Mensaje individual').waitFor();
    assert.match(
      await dialog.locator('a').getAttribute('href'),
      /^https:\/\/wa\.me\/\?text=Mensaje%20individual$/,
    );
    await btn('Listo');
    await done();
    await idle();
    await summary('Recordar pago');
    await page.getByText('Ya se preparó un aviso hoy.').waitFor();
    await btn('Retirar autorización');
    await page.getByText('Ya se preparó un aviso hoy.').waitFor({ state: 'hidden' });
    await idle();
    console.log('OK · autorización revocable, aclaración, aviso manual y límite diario');
    await summary('Reservar cupo sin conexión');
    await field('reserveAmount', '25');
    const reserved = await drop('continuity', (r) => r.action === 'reserve');
    await btn('Confirmar reserva');
    await retry();
    await reserved();
    await page.getByText(/Este equipo tiene cupos reservados/).waitFor();
    await nav('vender');
    await idle();
    const reconnect = await drop('sales', (req) => req.credit?.seq === 1);
    // Inject a single rejected second folio. It must stay pinned until the
    // operator resolves the conflict, even if the first response was lost.
    let rejected = false;
    await page.route('**/api/pos/sales', async (route) => {
      if (
        !rejected &&
        route.request().method() === 'POST' &&
        route.request().postDataJSON().credit?.seq === 2
      ) {
        rejected = true;
        return route.fulfill({
          status: 409,
          headers: {
            'access-control-allow-origin': origin,
            'access-control-allow-credentials': 'true',
          },
          json: {},
        });
      }
      return route.fallback();
    });
    await page.context().setOffline(true);
    for (const seq of [1, 2]) {
      await scan('0000');
      await page.keyboard.press('F4');
      await btn('Usar cupo sin conexión');
      await dialog.getByRole('button', { name: /Cuenta #1/ }).click();
      if (seq === 1) await narrow('cupo');
      await btn('Confirmar fiado provisional');
      await dialog.getByText(new RegExp('Fiado provisional · R1-' + seq)).waitFor();
      await btn('Listo');
      await done();
      const db = await replica();
      assert.equal(db.queue.length, seq);
      assert.equal(db.reserves[0].remaining, 2500 - 1000 * seq);
      assert.equal(db.queue[seq - 1].body.credit.device, undefined);
      assert.equal(db.state.branches[0].products[0].stock, 11 - seq);
      assert.equal(db.state.branches[0].sales.length, 2);
      assert.equal(db.state.branches[0].boxes[0].cash, 0);
    }
    const data = await page.evaluate(() => JSON.stringify(localStorage));
    assert.doesNotMatch(data, /Prueba privada|Consulta privada|Respuesta privada|Mensaje individual/);
    assert.doesNotMatch(JSON.stringify(await replica()), /"device":/);
    const wasSent = page.waitForEvent(
      'requestfailed',
      (req) => req.url().endsWith('/api/pos/sales') && req.method() === 'POST',
    );
    await page.context().setOffline(false);
    await wasSent;
    await page.reload();
    await page.locator('[data-pos-sync]').waitFor();
    await page.getByText(/Revisa precios y existencias en el servidor/).waitFor();
    assert.equal((await replica()).queue[0].body.credit.seq, 2);
    assert.equal((await replica()).reserves[0].remaining, 500);
    await page.getByRole('button', { name: 'Sincronizar folios' }).click();
    await page.getByText(/Revisa precios y existencias en el servidor/).waitFor({ state: 'hidden' });
    await idle();
    await reconnect();
    const result = await shop();
    assert.equal(result.products[0].stock, 9);
    assert.equal(result.sales.length, 4);
    assert.deepEqual(
      result.sales
        .map((s) => s.credit?.provisional)
        .filter(Boolean)
        .sort(),
      ['R1-1', 'R1-2'],
    );
    assert.equal(result.boxes[0].cash, 0);
    await nav('cajas');
    await btn('Cerrar caja');
    await page.getByText('Sincroniza y libera los cupos en Fiado antes del corte.').waitFor();
    await nav('fiado');
    await btn('Prueba privada · Cuenta 1');
    await summary('Cupo reservado en este equipo');
    await btn('Liberar cupo');
    await btn('Confirmar liberación');
    await page.getByText(/Este equipo tiene cupos reservados/).waitFor({ state: 'hidden' });
    await idle();
    assert.equal((await replica()).reserves.length, 0);
    assert.deepEqual(errors, []);
    console.log(
      'OK · reserva, dos folios sin conexión, recuperación FIFO, conflicto, saldos y liberación previa al corte',
    );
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
