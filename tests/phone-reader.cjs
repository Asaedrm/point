const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

// Exercise the Angular checkout with Tauri's channel boundary simulated.
// The native transport has its own Rust/Dart interoperability test.
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        async invoke(cmd, args) {
          if (cmd === 'reader_addresses') return ['192.168.1.99'];
          if (cmd === 'start_reader') {
            window.reader = args;
            return 'point:1:192.168.1.99:40000:' + 'a'.repeat(64) + ':' + 'b'.repeat(32);
          }
          if (cmd === 'reply_reader') window.reply = args;
          if (cmd === 'show_ticket') {
            window.pdf = args;
            return 'http://192.168.1.99:40000/token/ticket-9001.pdf';
          }
          if (cmd === 'hide_ticket') window.pdfStopped = args.id;
          if (cmd === 'stop_reader') window.stopped = args.id;
        },
      };
    });
    const send = (event) => page.evaluate((e) => window.reader.events.onmessage(e), event);
    let seq = 0;
    const scan = async (code) => {
      await send({ type: 'scan', seq: ++seq, code });
      const reply = await page.evaluate(() => window.reply);
      assert.equal(reply.seq, seq);
      return reply.result;
    };
    await page.goto(process.env.POINT_URL || 'http://localhost:4200/');
    await page.getByRole('button', { name: 'Nueva venta' }).click();
    await page.getByRole('button', { name: 'Vincular celular' }).click();
    await page.waitForFunction(
      () => document.querySelector('pt-phone-reader img')?.naturalWidth === 528,
    );
    await send({ type: 'expired' });
    await page.getByText('El QR caducó.', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Reintentar' }).click();
    await page.locator('pt-phone-reader img').waitFor();
    await send({ type: 'connected' });
    await page.getByRole('button', { name: 'Celular conectado' }).waitFor();
    assert.equal((await scan('999')).ok, false);
    await page.route('http://127.0.0.1:4203/mock/resolve', (route) =>
      route.fulfill({
        headers: { 'Access-Control-Allow-Origin': '*' },
        json: { label: 'Wallet · 8C51', token: 'demo' },
      }),
    );
    assert.match((await scan('PW1' + 'B'.repeat(20))).message, /Wallet vinculada/);
    await page.locator('.wallet-action').getByText('Quitar').click();
    const cola = '7501000000012';
    assert.deepEqual(await scan(cola), {
      ok: true,
      message: 'Refresco Cola 600 ml',
      quantity: 1,
      total: '$20.00',
    });
    assert.equal((await scan(cola)).quantity, 2);
    const milk = require('../mobile/assets/catalog.json')[1].code;
    for (let i = 1; i <= 4; i++) assert.equal((await scan(milk)).quantity, i);
    assert.match((await scan(milk)).message, /stock/);
    await page.locator('.cart .total').getByText('$154.00').waitFor();
    await page.keyboard.press('F4');
    await page.locator('dialog[open] [name=tender]').waitFor();
    assert.match((await scan(cola)).message, /ocupada/);
    await page.keyboard.press('Escape');
    const command = async (action) => {
      await send({ ...action, seq: ++seq });
      return page.evaluate(() => window.reply.result);
    };
    const { version, lines } = await command({ type: 'ticket' });
    assert.equal(lines.length, 2);
    assert.equal(
      (
        await command({
          type: 'remove',
          version,
          items: [
            [1, 1],
            [2, 9],
          ],
        })
      ).ok,
      false,
    );
    const removal = {
      type: 'remove',
      version,
      items: [
        [1, 1],
        [2, 2],
      ],
    };
    assert.equal((await command(removal)).total, '$77.00');
    assert.equal((await command(removal)).ok, false);
    await page.getByRole('button', { name: 'Quitar varios' }).click();
    assert.equal((await scan(cola)).ok, false);
    await page.locator('.pick-line input').first().check();
    await page.locator('.pick-line input').last().check();
    await page.getByRole('button', { name: 'Quitar seleccionados (2)' }).click();
    assert.equal((await command({ type: 'ticket' })).total, '$0.00');
    await scan(cola);
    await page.keyboard.press('F4');
    await page.locator('dialog[open] [name=tender]').fill('20');
    await page.getByRole('button', { name: 'Confirmar cobro' }).click();
    await page.getByRole('button', { name: 'Mostrar QR del ticket' }).click();
    await page.locator('pt-ticket-share img').waitFor();
    assert.equal(await page.evaluate(() => String.fromCharCode(...window.pdf.pdf.slice(0, 5))), '%PDF-');
    await page.getByRole('button', { name: 'Listo' }).click();
    await page.waitForFunction(() => window.pdf.id === window.pdfStopped);
    const ref = await page.evaluate(
      () => JSON.parse(localStorage.getItem('point.demo.1')).branches[0].sales[0].ref,
    );
    await page.getByRole('button', { name: 'Devolución o cambio', exact: true }).click();
    assert.equal((await scan(ref)).ok, true);
    await page.getByText('¿Qué quiere devolver?').waitFor();
    assert.equal((await scan(cola)).ok, false);
    for (const label of ['Cambio', 'Todo', 'Escanear producto nuevo'])
      await page.getByRole('button', { name: label, exact: true }).click();
    const result = await scan(milk);
    assert.equal(result.exchange, true);
    assert.equal(result.total, 'A cobrar $8.50');
    await page.getByRole('button', { name: 'Confirmar cambio' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal((await scan(ref)).ok, true);
    await page.getByRole('button', { name: 'Todo', exact: true }).click();
    await page.getByRole('button', { name: 'Confirmar devolución · 1 ud.' }).click();
    await page.getByRole('button', { name: 'Listo' }).click();
    assert.match((await scan(ref)).message, /ya se devolvió/);
    await page.getByRole('button', { name: 'Listo' }).click();
    await page.locator('nav a[href="#inventario"]').click();
    await page.waitForFunction(() => window.stopped === window.reader.id);
    await page.getByRole('button', { name: 'Nuevo producto' }).click();
    await page.getByRole('button', { name: 'Escanear con celular' }).click();
    await page.locator('pt-phone-reader img').waitFor();
    await send({ type: 'connected' });
    assert.equal((await scan(cola)).ok, false);
    assert.equal((await scan('0000123456789')).inventory, true);
    assert.equal(await page.locator('[name=code]').inputValue(), '0000123456789');
    await page.keyboard.press('Escape');
    await page.locator('nav a[href="#conteo"]').click();
    await page.getByRole('button', { name: 'Escanear con celular' }).click();
    await page.locator('pt-phone-reader img').waitFor();
    await send({ type: 'connected' });
    const firstCount = await scan(cola);
    assert.equal(firstCount.counted, true);
    assert.equal((await scan(cola)).quantity, 2);
    await page.getByRole('button', { name: 'Revisar conteo' }).click();
    assert.equal((await scan(cola)).ok, false);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    console.log(
      'Lector de caja: QR, renovación, confirmación, stock, bloqueo de cobro y desconexión OK.',
    );
  } finally {
    await browser.close();
  }
})();
