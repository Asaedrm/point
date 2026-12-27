const { chromium } = require('playwright-core');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const products = require('../mobile/assets/catalog.json');

(async () => {
  const folder = fs.mkdtempSync(require('node:os').tmpdir() + '/point-test-');
  const rust = process.env.POINT_RUST_E2E === '1';
  const origin = rust ? 'http://localhost:4301/?demo=1' : 'http://localhost:4200/';
  const number = rust ? String(require('node:crypto').randomInt(10000000, 99999999)) : '67893213';
  const phone = '55 ' + number.slice(0, 4) + ' ' + number.slice(4);
  const port = rust ? '4303' : String(16000 + (process.pid % 15000));
  const url = 'http://127.0.0.1:' + port + '/';
  const server = rust
    ? undefined
    : spawn('bun', ['scripts/wallet-demo.ts'], {
        env: { ...process.env, POINT_WALLET_PORT: port, POINT_WALLET_FILE: folder + '/data.json' },
        stdio: 'inherit',
      });
  const browser = await chromium.launch({ channel: 'chrome' });
  const errors = [];
  const open = async (width = 1280) => {
    const p = await browser.newPage({ viewport: { width, height: 840 } });
    p.setDefaultTimeout(8500);
    p.on('pageerror', (e) => errors.push(e.message));
    return p;
  };
  const shot = async (p, name) => {
    if (process.env.POINT_SAMPLES_DIR)
      await p.screenshot({ path: process.env.POINT_SAMPLES_DIR + '/' + name + '.png' });
  };
  const qr = async (img) => {
    await img.waitFor();
    const png = PNG.sync.read(Buffer.from((await img.getAttribute('src')).split(',')[1], 'base64'));
    return jsQR(new Uint8ClampedArray(png.data), png.width, png.height).data;
  };
  const btn = (p, name) => p.getByRole('button', { name, exact: true }).first().click();
  const scan = async (p, code) => {
    await p.locator('.pos input').fill(code);
    await p.keyboard.press('Enter');
  };
  const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')));
  const sale = async (p, i = 0) => (await state(p)).branches[i].sales[0];
  const pay = async (p) => {
    await p.locator('input[name=tender]').fill('100');
    await btn(p, 'Confirmar cobro');
  };
  const register = async (p, phone) => {
    await p.locator('[name=phone]').fill(phone);
    await btn(p, 'Continuar');
    await p.locator('[name=pin]').fill('463857');
    await btn(p, 'Verificar');
  };
  const pos = await open(),
    buyer = await open(375),
    other = await open(320);
  let offline = false;
  try {
    await pos.route('http://127.0.0.1:' + (rust ? port : '4203') + '/mock/**', async (route) => {
      if (offline && route.request().url().endsWith('deliver')) return route.abort();
      if (rust) return route.continue();
      const response = await route.fetch({
        url: route
          .request()
          .url()
          .replace('4203/', port + '/'),
      });
      return route.fulfill({ response });
    });
    await pos.goto(origin + '#vender');
    await pos.locator('.cart .wallet-action').waitFor();
    await shot(pos, 'wallet-pos');
    await pos.locator('.cart .wallet-action').click();
    await btn(pos, 'Crear Cobrario Wallet');
    const signup = await qr(pos.locator('.signup img'));
    assert.ok(signup.endsWith(':' + port + '/#registro'));
    await buyer.goto(url + '#registro');
    await register(buyer, phone);
    await buyer.locator('[name=name]').fill('Nora Prueba');
    await btn(buyer, 'Crear mi cuenta');
    const personal = await qr(buyer.locator('.pass img'));
    assert.match(personal, /^PW1[A-F0-9]{20}$/);
    await buyer.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await btn(pos, 'Cerrar');
    await scan(pos, products[0].code);
    await scan(pos, personal);
    await pos.getByText('Quitar', { exact: true }).first().waitFor();
    await pos.keyboard.press('F4');
    await shot(pos, 'wallet-pay');
    await pos.locator('[name=tender]').fill('5');
    await btn(pos, 'Completar con tarjeta');
    await btn(pos, 'Confirmar cobro');
    await btn(pos, 'Simular aprobación');
    await pos.getByText('Enviado a Wallet').waitFor();
    await btn(pos, 'Reenviar');
    await pos.getByText('Enviado a Wallet').waitFor();
    await btn(pos, 'Listo');
    const original = await sale(pos);
    assert.ok(original.wallet.token);
    assert.deepEqual(Object.keys(original.wallet), ['token']);
    assert.ok(!('clients' in (await state(pos))));
    assert.doesNotMatch(
      JSON.stringify(await state(pos)),
      new RegExp('Nora Prueba|55' + number + '|PW1[A-F0-9]{20}'),
    );
    await buyer.locator('.ticket-row').first().waitFor();
    await buyer.locator('.ticket-row').first().click();
    assert.equal(await qr(buyer.locator('.return-qr')), original.ref);
    await buyer.getByText('Pago original', { exact: true }).waitFor();
    assert.ok((await buyer.locator('.receipt').innerText()).includes('$15.00'));
    assert.deepEqual(original.payments, { Efectivo: 500, Tarjeta: 1500 });
    await shot(buyer, 'wallet-ticket');
    const pdf = buyer.waitForEvent('download');
    await btn(buyer, 'Descargar PDF');
    const download = await pdf;
    assert.equal(download.suggestedFilename(), 'Cobrario-9001.pdf');
    assert.ok(fs.statSync(await download.path()).size > 2500);
    await btn(buyer, 'Cerrar');
    await scan(pos, original.ref);
    for (const option of ['Cambio', 'Todo', 'Escanear producto nuevo']) await btn(pos, option);
    const entry = pos.locator('pt-return-panel input[type=search]');
    await entry.fill(products[1].code);
    await entry.press('Enter');
    await btn(pos, 'Confirmar cambio');
    await btn(pos, 'Ver ticket del cambio #9002');
    await pos.getByText('Enviado a Wallet').waitFor();
    await btn(pos, 'Listo');
    assert.deepEqual((await sale(pos)).wallet, original.wallet);
    await pos.locator('header .context').first().click();
    await pos.locator('dialog .option').nth(1).click();
    await scan(pos, products[2].code);
    await pos.keyboard.press('F4');
    await btn(pos, 'Leer QR de Cobrario Wallet');
    await pos.locator('pt-return-scan input[type=file]').setInputFiles({
      name: 'wallet.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        (await buyer.locator('.pass img').getAttribute('src')).split(',')[1],
        'base64',
      ),
    });
    await pos.getByText(/Se enviará el ticket/).waitFor();
    await pos.locator('.buyer').getByText('Quitar').click();
    await pos.getByRole('button', { name: /Asignar por celular/ }).click();
    await pos.locator('[name=buyerPhone]').fill('+52 ' + phone);
    await pos.getByText(/Se enviará el ticket/).waitFor();
    offline = true;
    await pay(pos);
    await pos.getByText('Envío pendiente').waitFor();
    await pos.waitForTimeout(200);
    offline = false;
    await btn(pos, 'Reintentar');
    await pos.getByText('Enviado a Wallet').waitFor();
    await btn(pos, 'Listo');
    const second = await sale(pos, 1);
    assert.notEqual(second.wallet.token, original.wallet.token);
    assert.doesNotMatch(JSON.stringify(await state(pos)), new RegExp('Nora Prueba|55' + number));
    await scan(pos, products[2].code);
    await pos.keyboard.press('F4');
    await pay(pos);
    await btn(pos, 'Listo');
    assert.equal((await sale(pos, 1)).wallet, undefined);
    await other.goto(url + '#registro');
    await other.locator('[name=phone]').fill('55' + number);
    await btn(other, 'Continuar');
    await other.locator('[name=pin]').fill('123456');
    await btn(other, 'Verificar');
    await other.locator('[role=alert]').waitFor();
    assert.equal(await other.locator('.ticket-row').count(), 0);
    await other.locator('[name=pin]').fill('463857');
    await btn(other, 'Verificar');
    assert.equal(await qr(other.locator('.pass img')), personal);
    assert.equal(await other.locator('.ticket-row').count(), 3);
    assert.equal(await other.locator('.ticket-row', { hasText: 'Devuelto' }).count(), 1);
    await btn(other, 'Tickets');
    await other.locator('.search input').fill('9002');
    assert.equal(await other.locator('.ticket-row').count(), 1);
    await btn(other, 'Cuenta');
    await btn(other, 'Cerrar sesión');
    await btn(other, 'Crear cuenta o ingresar');
    await register(other, rust ? '56' + number : '5567893277');
    await other.locator('[name=name]').fill('Beto Demo');
    await btn(other, 'Crear mi cuenta');
    await other.locator('.pass img').waitFor();
    assert.notEqual(await qr(other.locator('.pass img')), personal);
    assert.equal(await other.locator('.ticket-row').count(), 0);
    await buyer.locator('.ticket-row').nth(2).waitFor();
    await buyer.context().setOffline(true);
    await buyer.reload();
    assert.equal(await qr(buyer.locator('.pass img')), personal);
    await buyer.locator('.offline').waitFor();
    assert.equal(await buyer.locator('.ticket-row').count(), 3);
    await buyer.context().setOffline(false);
    await pos.goto(origin + '#promociones');
    await btn(pos, 'Nueva promoción');
    await pos.locator('dialog[open] [name=promo]').fill('Par de refrescos');
    await pos.locator('dialog[open] [name=product]').selectOption({ label: products[0].name });
    await pos.locator('dialog[open] [name=percent]').fill('25');
    await pos.locator('dialog[open] [name=min]').fill('2');
    await btn(pos, 'Guardar promoción');
    await pos.goto(origin + '#vender');
    await scan(pos, products[0].code);
    await scan(pos, products[0].code);
    await scan(pos, personal);
    await pos.getByText('Quitar', { exact: true }).first().waitFor();
    await btn(pos, 'Apartar');
    await pos.locator('dialog[open] [name=deposit]').fill('5');
    await btn(pos, 'Confirmar apartado');
    await pos.getByRole('button', { name: /Usar saldo completo/ }).click();
    await btn(pos, 'Liquidar y entregar');
    await pos.getByText('Enviado a Wallet').waitFor();
    await buyer.reload();
    await buyer.locator('.ticket-row').nth(3).waitFor();
    await buyer.locator('.ticket-row').first().click();
    const detail = await buyer.locator('.receipt').innerText();
    assert.match(detail, /Ahorraste en promociones\s+\$10.00/);
    assert.match(detail, /Abonos previos\s+\$5.00/);
    assert.match(detail, /Liquidación\s+\$25.00/);
    assert.equal(await qr(buyer.locator('.return-qr')), (await sale(pos, 1)).ref);
    await shot(buyer, 'wallet-apartado');
    const finalPdf = buyer.waitForEvent('download');
    await btn(buyer, 'Descargar PDF');
    assert.ok(fs.statSync(await (await finalPdf).path()).size > 2500);
    for (const page of [buyer, other])
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    console.log(
      'Cobrario Wallet OK · QR y celular, dos tiendas, cambio, reintento, compra anónima, PDF, aislamiento y PWA sin red.',
    );
  } catch (e) {
    console.error(errors);
    for (const p of [pos, buyer, other])
      console.error((await p.locator('body').innerText()).slice(-390));
    throw e;
  } finally {
    await browser.close();
    server?.kill();
    fs.rmSync(folder, { recursive: true, force: true });
  }
})();
