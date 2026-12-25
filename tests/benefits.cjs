const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const { PDFDocument } = require('pdf-lib');

(async () => {
  const tmp = fs.mkdtempSync(os.tmpdir() + '/point-f4-');
  const port = 21000 + (process.pid % 16000);
  const demo = 'http://127.0.0.1:' + port + '/';
  const server = spawn('bun', ['scripts/wallet-demo.ts'], {
    env: { ...process.env, POINT_WALLET_PORT: String(port), POINT_WALLET_FILE: tmp + '/wallet.json' },
    stdio: 'inherit',
  });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const open = async (width) => {
    const p = await browser.newPage({ viewport: { width, height: 830 } });
    p.setDefaultTimeout(6500);
    p.on('pageerror', (e) => errors.push(e.message));
    return p;
  };
  const p = await open(1280),
    buyer = await open(375),
    visitor = await open(375);
  const hit = (name, page = p) => page.getByRole('button', { name, exact: true }).first().click();
  const field = (name) => p.locator('dialog[open] [name="' + name + '"]');
  const branch = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')).branches[0]);
  const go = async (id) => {
    await p.goto('http://localhost:4200/#' + id);
    await p.locator('nav a[aria-current="page"][href="#' + id + '"]').waitFor({ state: 'attached' });
  };
  const take = async (page, name) => {
    if (process.env.POINT_SHOTS)
      await page.screenshot({ path: process.env.POINT_SHOTS + '/' + name + '.png' });
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('dialog[open]')].every(
            (d) => d.scrollWidth <= d.clientWidth + 1,
          ),
      ),
      name,
    );
  };
  let lost = true;
  try {
    await p.route('http://127.0.0.1:4203/mock/**', async (route) => {
      const res = await route.fetch({
        url: route
          .request()
          .url()
          .replace(':4203/', ':' + port + '/'),
      });
      if (lost && route.request().url().endsWith('/redeem')) {
        lost = false;
        return route.abort();
      }
      return route.fulfill({ response: res });
    });
    await go('inicio');
    await hit('Buscar módulo');
    await field('module').fill('cobertura');
    await field('module').press('Enter');
    await p.waitForURL('**/#garantias');
    await hit('Nueva garantía');
    await field('days').fill('60');
    await field('terms').fill('Cubre defectos de fabricación.');
    await hit('Guardar garantía');
    assert.equal((await branch()).policies[0].days, 60);
    await go('vender');
    for (let i = 0; i < 5; i++) {
      await p.locator('.pos input').fill('7501000000012');
      await p.keyboard.press('Enter');
      await p
        .locator('.pos input')
        .evaluate((el) => new Promise((r) => requestAnimationFrame(() => r(el.value))));
    }
    await p.locator('.cart .total strong').filter({ hasText: '$100.00' }).waitFor();
    await p.keyboard.press('F4');
    await p.getByRole('button', { name: /Asignar por celular/ }).click();
    await p.locator('[name=buyerPhone]').fill('5512345678');
    await p.getByText(/Se enviará el ticket/).waitFor();
    await hit('Confirmar cobro');
    await p.getByText('Enviado a Wallet').waitFor();
    await p.getByText('+10 pts').waitFor();
    await hit('Ver garantías');
    await hit('Solicitar garantía');
    await hit('Registrar solicitud');
    await take(p, 'garantias');
    assert.equal((await branch()).claims.length, 1);
    await p.locator('point-benefits button.entry').first().click();
    await hit('Aceptar garantía');
    assert.equal((await branch()).claims[0].status, 'Aceptada');
    await go('recompensas');
    await take(p, 'recompensas');
    await hit('Consultar y canjear');
    await p.locator('pt-return-scan input[type=password]').fill('5512345678');
    await hit('Buscar Wallet');
    await p.getByText('10 pts', { exact: true }).last().waitFor();
    await take(p, 'saldo');
    await hit('Confirmar canje');
    await p.getByRole('button', { name: 'Verificar canje' }).waitFor();
    assert.equal((await branch()).products[0].stock, 56);
    await p.reload();
    await hit('Verificar canje');
    await p.getByText(/Entrega 1 ×/).waitFor();
    const shop = await branch();
    assert.equal(shop.products[0].stock, 56);
    assert.equal(shop.gifts.length, 1);
    assert(!shop.pendingGift);
    assert.doesNotMatch(JSON.stringify(shop), /5512345678|Valeria|PW1[A-F0-9]{20}/);
    for (const w of [320, 375, 768, 1280, 1920]) {
      await p.setViewportSize({ width: w, height: 830 });
      await take(p, 'recompensas-' + w);
      await go('garantias');
      await p.locator('point-benefits button.entry').first().waitFor();
      await take(p, 'garantias-' + w);
      await go('recompensas');
    }
    await buyer.goto(demo);
    await buyer.locator('.pass img').waitFor();
    await hit('Puntos y garantías', buyer);
    await buyer.getByText('−10 pts').waitFor();
    await take(buyer, 'beneficios-wallet');
    await buyer.locator('dialog[open] .option').filter({ hasText: 'Refresco Cola' }).click();
    await buyer.locator('.return-qr').waitFor();
    await buyer.getByText(/Cubre defectos/).waitFor();
    await take(buyer, 'wallet-garantia');
    const qr = await buyer.locator('.return-qr').screenshot();
    await go('garantias');
    await hit('Leer ticket');
    await p
      .locator('pt-return-scan input[type=file]')
      .setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: qr });
    await p.getByText('Garantías del ticket', { exact: true }).waitFor();
    await p
      .locator('dialog[open]')
      .getByText(/Cubre defectos/)
      .waitFor();
    await hit('Cerrar');
    const download = buyer.waitForEvent('download');
    await hit('Descargar PDF', buyer);
    const file = await (await download).path();
    assert.equal((await PDFDocument.load(fs.readFileSync(file))).getPageCount(), 1);
    if (process.env.POINT_SHOTS) fs.copyFileSync(file, process.env.POINT_SHOTS + '/ticket-f4.pdf');
    await go('tienda');
    await hit('Compartir tienda');
    const link = p.locator('.sharing a');
    await link.waitFor();
    const hash = new URL(await link.getAttribute('href')).hash;
    await visitor.goto(demo + hash);
    await hit('Agregar Refresco Cola 600 ml', visitor);
    await hit('Sumar Refresco Cola 600 ml', visitor);
    await take(visitor, 'catalogo');
    for (const selector of ['.categories button.chosen', '.channels button.chosen']) {
      if (selector.startsWith('.channels')) {
        await visitor.getByRole('button', { name: /Ver pedido/ }).click();
        await hit('WhatsApp', visitor);
      }
      assert.ok(
        await visitor
          .locator(selector)
          .evaluate((el) => getComputedStyle(el).color !== getComputedStyle(el).backgroundColor),
      );
    }
    await take(visitor, 'pedido-whatsapp');
    await hit('Simular envío por WhatsApp', visitor);
    await visitor.getByText(/Esperando confirmación/).waitFor();
    await visitor.reload();
    await visitor.getByText(/Esperando confirmación/).waitFor();
    await hit('Cerrar');
    await hit('Traer pedidos');
    await p.getByText(/1 pedido nuevo/).waitFor();
    await hit('Ver pedidos');
    await p.locator('point-growth .order').first().click();
    await hit('Empezar preparación');
    await p.getByRole('button', { name: 'Traer pedidos' }).click();
    await p.getByText(/bandeja está al día/).waitFor();
    await hit('Actualizar estado', visitor);
    await visitor.getByText(/Están preparando/).waitFor();
    await take(visitor, 'estado-pedido');
    assert.equal((await branch()).customerOrders.length, 1);
    assert.deepEqual(errors, []);
    console.log(
      'OK · Garantía por QR, solicitud, saldo, reintento tras corte, Wallet, PDF y tienda anónima con seguimiento.',
    );
  } catch (error) {
    console.error(errors);
    for (const [page, label] of [
      [p, 'pos'],
      [buyer, 'wallet'],
      [visitor, 'store'],
    ]) {
      if (process.env.POINT_SHOTS)
        await page.screenshot({ path: process.env.POINT_SHOTS + '/issue-' + label + '.png' });
      console.error((await page.locator('body').innerText()).slice(-300));
    }
    throw error;
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
