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
  // Angular forwards template exceptions to the console through ErrorHandler.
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
    const fields = { tenant: 'fase4', login, password };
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
    if (process.env.RETAIL_CAPTURE) {
      await page.locator('.toast').waitFor({ state: 'hidden' });
      await page.screenshot({ path: process.env.RETAIL_CAPTURE + '/' + name + '-escritorio.png' });
    }
    await page.setViewportSize({ width: 320, height: 740 });
    await page.waitForFunction(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        Array.from(document.querySelectorAll('dialog[open]')).every(
          (d) => d.scrollWidth <= d.clientWidth + 1,
        ),
    );
    if (process.env.RETAIL_CAPTURE) {
      await page.setViewportSize({ width: 410, height: 920 });
      await page.screenshot({ path: process.env.RETAIL_CAPTURE + '/' + name + '.png' });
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
    const retry = async () => {
      const name = 'Consultar y completar el mismo intento';
      await page.getByRole('button', { name }).waitFor();
      await page.reload();
      await btn(name);
      await idle();
    };
    assert.equal((await shop()).retail, true);
    await nav('inventario');
    const create = async (name, code, price, cost, stock, min, unit) => {
      await btn('Nuevo producto');
      if (unit) await dialog.locator('[name=unit]').selectOption(unit);
      for (const [k, v] of Object.entries({ name, code, price, cost, stock, min }))
        await field(k, String(v));
      await btn('Guardar producto');
      await done();
      await idle();
      await btn('Reglas de venta');
      await field('retailQuery', code);
      await dialog.locator('[name=retailQuery]').press('Enter');
    };
    await create('Agua mineral', '1111', 10, 3, 24, 36);
    await btn('Agregar paquete');
    for (const [name, v] of Object.entries({
      packName0: 'Caja',
      packCode0: '555555',
      packPrice0: '50',
      wholesaleQty: '8',
      wholesalePrice: '9',
      minMargin: '10',
      depositUnit: '2',
    }))
      await field(name, v);
    await narrow('paquetes');
    await btn('Guardar reglas de venta');
    await done();
    await idle();
    await create('Queso fresco', '2222', 80, 22, 5, 4, 'kg');
    await field('plu', '00123');
    await btn('Guardar reglas de venta');
    await done();
    await idle();
    await nav('vender');
    await scan('555555');
    await scan('1111');
    await scan('1111');
    await page
      .getByText(/1 × Caja de 6/)
      .first()
      .waitFor();
    await page.keyboard.press('F4');
    await field('returned0', '3');
    await field('paid0', '2');
    await narrow('envases');
    await btn('Aceptar pendientes y cobrar');
    await field('tender', '100');
    const saleDrop = await drop('sales', (r) => !!r.containers);
    await btn('Confirmar cobro');
    await retry();
    await saleDrop();
    await dialog.getByText('Depósito adicional').waitFor();
    const stock = async (code) => (await shop()).products.find((p) => p.code === code).stock;
    assert.equal(await stock('1111'), 16);
    const sale = (await shop()).sales[0];
    assert.equal(sale.total, 6800);
    assert.equal(sale.depositTotal, 400);
    assert.equal(sale.containers[0].pending, 3);
    assert.equal((await shop()).boxes[0].cash, 7200);
    await btn('Recibir envases del ticket');
    await dialog.locator('pt-container-ledger button.record').first().click();
    await field('refundPaid', '1');
    await field('refundPending', '3');
    await btn('Revisar recepción');
    await btn('Confirmar recepción de envases');
    await dialog
      .getByText(/Recepción de envases #/)
      .first()
      .waitFor();
    await page.keyboard.press('Escape');
    await done();
    await idle();
    assert.equal((await shop()).boxes[0].cash, 7000);
    console.log('OK · recuperar venta con paquete, sueltas y mayoreo, devolver depósito');
    await nav('vender');
    await scan('2222');
    await btn('Por importe');
    await field('targetAmount', '20.01');
    await dialog.getByText(/Se redondeó/).waitFor();
    await btn('Agregar al ticket');
    await done();
    // Supply a virtual serial port inside this disposable Chrome page. A real
    // port is never enumerated, requested or opened, even on a checkout PC.
    await page.evaluate(() => {
      let stream;
      const scale = Object.assign(new EventTarget(), {
        readable: new ReadableStream({
          start(controller) {
            stream = controller;
          },
        }),
        async open({ baudRate }) {
          window.testBaudRate = baudRate;
        },
        async close() {
          window.testScaleClosed = true;
        },
      });
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: { requestPort: async () => scale },
      });
      window.testSendWeight = (frame) => stream.enqueue(new TextEncoder().encode(frame));
      window.testLoseScale = () => scale.dispatchEvent(new Event('disconnect'));
    });
    await page.locator('.edit-measure').click();
    await btn('Báscula');
    await btn('Conectar por USB serie');
    await dialog.getByText('Báscula conectada', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.testBaudRate), 9600);
    await page.evaluate(() => window.testSendWeight('ST,GS, +0,'));
    assert(await dialog.locator('.primary').isDisabled());
    await page.evaluate(() => window.testSendWeight('375kg\r\n'));
    await dialog.getByText('Peso neto 375 g').waitFor();
    await page.evaluate(() => window.testSendWeight('OL,GS, +0.375kg\r\n'));
    await dialog.getByText(/Espera un peso estable/).waitFor();
    assert(await dialog.locator('.primary').isDisabled());
    await page.evaluate(() => window.testSendWeight('ST,NT, 250g\n'));
    await dialog.getByText('Peso neto 250 g').waitFor();
    await page.evaluate(() => window.testLoseScale());
    await dialog.getByText(/Se desconectó la báscula/).waitFor();
    await page.waitForFunction(() => window.testScaleClosed === true);
    assert(await dialog.locator('.primary').isDisabled());
    console.log('OK · Web Serial simulado a 9600 baudios, tramas partidas, sobrecarga y desconexión');
    await btn('Conectar por teclado');
    const frame = dialog.locator('[name=scaleFrame]');
    await frame.fill('US,GS, 0.375kg');
    await frame.press('Enter');
    assert(await dialog.locator('.primary').isDisabled());
    await frame.fill('ST,GS, 0.375kg');
    await frame.press('Enter');
    await field('tare', '125');
    await dialog.getByText('Peso neto 250 g').waitFor();
    await narrow('bascula');
    await btn('Desconectar');
    await dialog.getByText('Sin conexión a báscula').waitFor();
    assert(await dialog.locator('.primary').isDisabled());
    await btn('Conectar por teclado');
    await frame.fill('ST,NT, 0.250kg');
    await frame.press('Enter');
    await btn('Actualizar cantidad');
    await done();
    const ean = (head) =>
      head + ((10 - ([...head].reduce((n, v, i) => n + (i % 2 ? 3 : 1) * Number(v), 0) % 10)) % 10);
    await scan(ean('200012300250'));
    await scan(ean('210012302000'));
    await page.keyboard.press('F4');
    await btn('Confirmar cobro');
    await btn('Devolver o cambiar');
    await btn('Por producto');
    await dialog.locator('.item-return input[type=checkbox]').first().check();
    await dialog.locator('.item-return input[type=number]').fill('0.001');
    await page.getByRole('button', { name: /Confirmar devolución/ }).click();
    await btn('Listo');
    await done();
    await idle();
    assert.equal(await stock('2222'), 4251);
    console.log(
      'OK · importe, tara, lectura estable, desconexión, EAN-13 de peso e importe, devolución de un gramo',
    );
    const panel = page.locator('pt-supply');
    await nav('reabastecimiento');
    await field('budget', '18');
    await btn('Calcular resurtido');
    await panel.getByText(/Comprar 6 ·/).waitFor();
    await btn('Revisar pedido');
    await field('supplierName', 'Distribuidora Norte');
    await btn('Guardar proveedor');
    await panel.getByText(/Máximo para este pedido \$18\.00/).waitFor();
    assert.equal(await panel.locator('.supply-qty').inputValue(), '6');
    assert.equal(await panel.locator('select [value]:checked').innerText(), 'Distribuidora Norte');
    await btn('‹ Volver');
    await nav('compras');
    await btn('Nueva orden');
    const search = panel.locator('[name=supplyProduct]');
    await search.fill('00123');
    await search.press('Enter');
    await panel.getByText('Queso fresco', { exact: true }).waitFor();
    await btn('Quitar');
    await search.fill('555555');
    await search.press('Enter');
    assert.equal(await panel.locator('.supply-qty').inputValue(), '6');
    console.log('OK · primer proveedor conserva la propuesta, escaneo de PLU y código de paquete');
    await page.locator('.supply-qty').fill('10');
    await btn('Crear orden');
    await btn('Recibir mercancía');
    await field('invoice', 'C-808');
    // A scanner terminates the folio with Enter. Keep the receipt open for review.
    await panel.locator('[name=invoice]').press('Enter');
    await panel.locator('.supply-qty:focus').waitFor();
    assert.equal(await stock('1111'), 16);
    await page.locator('.supply-qty').fill('8');
    await page.locator('.supply-cost').fill('4');
    await field('supplyPaid', '12');
    await page.locator('[name=supplySource]').selectOption('Caja');
    await page.getByText(/Revisa el margen de venta/).waitFor();
    await narrow('recepcion');
    const receiptDrop = await drop('supply', (r) => r.action === 'receive');
    await btn('Confirmar recepción');
    await retry();
    await receiptDrop();
    await panel.getByText('Pendiente 2', { exact: true }).waitFor();
    assert.equal(await stock('1111'), 24);
    assert.equal((await shop()).products.find((p) => p.code === '1111').cost, 400);
    assert.equal((await shop()).boxes[0].cash, 11792);
    await panel.getByText('$20.00', { exact: true }).first().waitFor();
    await narrow('pedido');
    await nav('inicio');
    await panel
      .locator('.highlights')
      .getByText(/Ver pedido/)
      .first()
      .waitFor();
    await narrow('prioridades');
    await panel
      .locator('.highlights')
      .getByText(/Ver pedido/)
      .first()
      .click();
    await btn('Registrar pago');
    await page.locator('[name=supplySource]').selectOption('Externo');
    await btn('Confirmar pago');
    await panel.getByText(/Pagado .*Externo/).waitFor();
    await btn('Cancelar faltante');
    await field('cancelNote', 'El proveedor ya no tiene existencias.');
    await btn('Confirmar cancelación');
    await panel.getByText('Cancelado 2').waitFor();
    await panel.getByText('2 × Agua mineral', { exact: true }).waitFor();
    assert.equal(await stock('1111'), 24);
    assert.equal((await shop()).boxes[0].cash, 11792);
    await nav('reabastecimiento');
    await panel.locator('.forecast .identity small').filter({ hasText: '8 vendidas' }).waitFor();
    await panel.getByLabel('Cobertura deseada').selectOption({ label: 'Cubrir 14 días' });
    await panel
      .locator('.forecast')
      .filter({ hasText: 'Agua mineral' })
      .getByText('Sin faltante')
      .waitFor();
    await field('budget', '25');
    await btn('Calcular resurtido');
    await panel.getByText(/Comprar 6 ·/).waitFor();
    await narrow('resurtido');
    await btn('Revisar pedido');
    await page.locator('.supply-qty').fill('7');
    await btn('Crear orden');
    await panel.getByText(/excede el presupuesto/).waitFor();
    await page.locator('.supply-qty').fill('6');
    await btn('Crear orden');
    await panel.getByText('Pendiente 6', { exact: true }).waitFor();
    await panel.getByText('Presupuesto restante $1.00').waitFor();
    await panel.getByText('Continuar resurtido ›').click();
    await panel.getByText('Fuera de presupuesto').waitFor();
    assert.equal(await panel.locator('[name=budget]').inputValue(), '1');
    console.log(
      'OK · proveedor, pedido, recepción parcial con cambio de costo, recuperación, caja, pago, cancelación y presupuesto',
    );
    await nav('ventas');
    await btn('#' + sale.id);
    await btn('Devolver productos');
    await btn('Por producto');
    await dialog.locator('.item-return input[type=checkbox]').first().check();
    await btn('Sumar unidad');
    await btn('Sumar unidad');
    await dialog.getByText('$26.33', { exact: true }).first().waitFor();
    const refundDrop = await drop('refunds', (r) => r.ref === sale.ref);
    await page.getByRole('button', { name: /Confirmar devolución/ }).click();
    await retry();
    await refundDrop();
    await dialog.getByText('Depósito adicional').waitFor();
    assert.equal((await shop()).sales.find((s) => s.id === sale.id).refunds[0].total, 2633);
    assert.equal((await shop()).boxes[0].cash, 9159);
    assert.equal(await stock('1111'), 27);
    console.log(
      'OK · devolución parcial de las dos sueltas y una pieza del paquete, sin duplicar ni devolver depósitos',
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
