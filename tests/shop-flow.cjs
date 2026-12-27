// Run via bun scripts/test-shops.ts. All names resolve to the temporary server.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { port, creds, push, spki } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
assert.match(spki, /^[A-Za-z0-9+/]{43}=$/);
(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--no-proxy-server',
      '--disable-quic',
      '--disable-background-networking',
      '--ignore-certificate-errors-spki-list=' + spki,
      '--host-resolver-rules=MAP *.cobrario.com 127.0.0.1:' + port + ',MAP * ~NOTFOUND',
    ],
  });
  const errors = [],
    frames = [];
  const page = async (width, height, worker = false) => {
    const p = await browser.newPage({
      serviceWorkers: worker ? 'allow' : 'block',
      viewport: { width, height },
    });
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => frames.push([p, payload])));
    p.on('response', (r) => {
      if (r.status() >= 400 && !r.url().endsWith('favicon.ico')) console.log(r.url(), r.status());
    });
    return p;
  };
  const btn = (page, name) => page.getByRole('button', { name, exact: true }).first().click();
  const narrow = async (p) => {
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'Desborde horizontal en ' + p.url(),
    );
  };
  const shop = await page(320, 740),
    till = await page(820, 1024, push);
  try {
    const toggle = push ? await require('./push-browser.cjs')(till) : null;
    await till.goto('https://caja.cobrario.com/');
    for (const [key, value] of Object.entries(creds))
      await till
        .locator('.pos-entry [name="' + key + '"]')
        .first()
        .fill(value);
    await till.locator('.pos-entry .primary').first().click();
    await till.locator('[data-pos-sync]').waitFor();
    if (toggle) await toggle(true);
    await till.goto('https://caja.cobrario.com/#pedidos');
    await till.locator('point-growth').waitFor();
    const cdp = await shop.context().newCDPSession(shop);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const start = Date.now();
    await shop.goto('https://laveracruzana.cobrario.com/#tienda/' + '1'.repeat(32));
    await shop.getByText('Café de altura', { exact: true }).waitFor();
    console.log(
      'Catálogo de prueba, CPU 4× más lenta, 320 px, tiempo hasta el primer producto',
      Date.now() - start,
      'ms',
    );
    assert.equal(await shop.getByText('Bolsa de uso interno').count(), 0);
    assert.equal(await shop.getByText('Chocolate de mesa').count(), 0);
    await narrow(shop);
    await btn(shop, 'Agregar Café de altura');
    await btn(shop, 'Sumar Café de altura');
    await shop.locator('.foot button').click();
    await btn(shop, 'Enviar pedido');
    await shop.getByText('Esperando confirmación de la tienda').waitFor();
    await narrow(shop);
    const row = till.locator('point-growth .order').first();
    await row.click();
    await btn(till, 'Empezar preparación');
    await shop.getByText('Están preparando tu pedido').waitFor();
    await row.click();
    await btn(till, 'Marcar listo');
    await shop.getByText('Ya puedes recoger tu pedido').waitFor();
    await row.click();
    const pay = till.getByRole('button', { name: /Cobrar y entregar/ });
    const input = till.locator('#pickup-code');
    const scan = async (code) => {
      await input.fill(code);
      await input.press('Enter');
    };
    await narrow(till);
    assert.ok(await pay.isDisabled());
    await scan('P001');
    await till.getByText('Este producto no pertenece al pedido.').waitFor();
    await scan('123456789012');
    assert.ok(await pay.isDisabled());
    await scan('0123456789012');
    await till.getByText('Pedido verificado. Ya puedes cobrar.').waitFor();
    await pay.click();
    await shop.getByText('Pedido entregado', { exact: true }).waitFor();
    await btn(shop, 'Volver al catálogo');
    await shop.getByText('1 disponible', { exact: true }).waitFor();
    for (const width of [768, 1024, 1440]) {
      await shop.setViewportSize({ width, height: 950 });
      await narrow(shop);
    }
    for (const p of [till, shop])
      assert.ok(
        frames.some(([client, data]) => client === p && data === 'changed'),
        'Faltó actualización en vivo',
      );
    if (toggle) {
      // Allow the independent delivery worker to run even on fast machines.
      await till.waitForTimeout(4200);
      await toggle(false);
    }
    await till.goto('https://caja.cobrario.com/#tienda');
    await btn(till, 'Editar catálogo');
    const pending = till.locator('dialog[open] .choice').filter({ hasText: 'Chocolate de mesa' });
    assert.ok(!(await pending.locator('input').isChecked()));
    await pending.click();
    await btn(till, 'Guardar catálogo');
    await shop.getByText('Chocolate de mesa', { exact: true }).waitFor();
    assert.equal(await shop.getByText('Bolsa de uso interno').count(), 0);
    await narrow(till);
    assert.deepEqual(errors, []);
    console.log('OK · HTTPS/WSS locales, subdominio, catálogo, pedido, lector UPC/EAN y recogida.');
  } catch (e) {
    console.error(errors);
    for (const p of [shop, till]) console.error((await p.locator('body').innerText()).slice(-700));
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
