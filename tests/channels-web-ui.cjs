const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/pos/'))
      console.log(r.status(), new URL(r.url()).pathname);
  });
  p.setDefaultTimeout(13000);
  const nav = (id) => p.locator('nav a[href="#' + id + '"]').click();
  const panel = p.locator('pt-channels');
  const button = (name, root = p) => root.getByRole('button', { name, exact: true }).first().click();
  const hit = (name) => button(name, panel);
  const fill = (label, text) => panel.getByLabel(label, { exact: true }).fill(text);
  const capture = async (name) => {
    if (process.env.CHANNELS_CAPTURE)
      await p.screenshot({ path: process.env.CHANNELS_CAPTURE + '/' + name + '.png', fullPage: true });
    await p.setViewportSize({ width: 360, height: 740 });
    await p.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    await p.setViewportSize({ width: 1280, height: 820 });
  };
  try {
    await p.goto(origin);
    await button('Crear un negocio');
    const data = {
      tenant: 'canal-test',
      login: 'laura',
      password: randomBytes(22).toString('hex'),
      owner: 'Laura',
      branchName: 'Centro',
    };
    for (const [key, value] of Object.entries(data))
      await p.locator('.pos-entry [name="' + key + '"]').fill(value);
    await p.locator('.pos-entry .primary').click();
    await p.locator('[data-pos-sync]').waitFor();
    await nav('inventario');
    await button('Nuevo producto');
    const dialog = p.locator('point-app > dialog[open]');
    for (const [key, value] of Object.entries({
      name: 'Bolsa de café',
      code: 'CAF-500',
      price: '120',
      cost: '60',
      stock: '8',
      min: '2',
    })) {
      await dialog.locator('[name="' + key + '"]').fill(value);
    }
    await button('Guardar producto');
    await dialog.waitFor({ state: 'hidden' });
    await nav('canales');
    await hit('Nueva entrega');
    await panel.locator('select').selectOption({ index: 1 });
    await fill('Referencia única', 'CENTRO-23');
    await fill('Horario', '16 a 18 h');
    await fill('Dirección o punto de entrega', 'Portal del centro');
    await fill('Piezas', '2');
    await fill('Costo de envío', '25');
    await fill('Comisión total', '5');
    await hit('Revisar pedido');
    await hit('Confirmar');
    await panel.getByText('Portal del centro', { exact: false }).waitFor();
    await capture('reserva');
    await hit('Confirmar salida');
    await hit('Confirmar');
    await hit('Confirmar entrega');
    await hit('Confirmar');
    await panel.getByText('Resultado del pedido').waitFor();
    assert.match(await panel.innerText(), /90\.00/);
    await capture('entrega');
    await hit('Registrar devolución');
    await fill('Piezas devueltas', '1');
    await fill('Piezas para reponer', '1');
    await panel.getByRole('checkbox').check();
    await hit('Revisar devolución');
    await hit('Confirmar');
    await panel.getByText('Devolución de 1 pieza').waitFor();
    assert.match(await panel.innerText(), /30\.00/);
    await hit('Simular Mercado Libre');
    await hit('Publicaciones y pedidos');
    await hit('Vincular SKU');
    await panel.locator('select').selectOption({ index: 1 });
    await fill('Publicación', 'MLM1234567');
    await fill('SKU de vendedor', 'CAF-500');
    await fill('Piezas para la publicación', '3');
    await hit('Revisar reserva');
    await hit('Confirmar');
    await panel.getByText('3 apartadas').waitFor();
    await capture('canal');
    await hit('Simular pedido');
    await fill('Referencia única', 'ML-44');
    await fill('Precio por pieza', '155');
    await fill('Costo de envío', '30');
    await fill('Comisión total', '15');
    await hit('Revisar pedido');
    await hit('Confirmar');
    await panel.getByText('Confirmar salida').waitFor();
    assert.match(await panel.innerText(), /50\.00/);
    assert.deepEqual(errors, []);
    console.log('OK · Entrega, devoluciones, margen, reserva y pedido simulado en Caja');
  } catch (e) {
    console.error(errors, (await panel.count()) ? await panel.innerText() : 'Revisar acceso');
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
