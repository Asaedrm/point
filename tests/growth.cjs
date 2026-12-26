const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  p.setDefaultTimeout(7000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const btn = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const field = (name) => p.locator('dialog[open] [name="' + name + '"]');
  const state = () => p.evaluate(() => JSON.parse(localStorage.getItem('point.demo.1')));
  const branch = async () => (await state()).branches[0];
  const origin = process.env.POINT_ORIGIN || 'http://localhost:4200/';
  const go = async (page) => {
    await p.goto(origin + '#' + page);
    await p.locator('point-growth').waitFor();
    await p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  };
  const capture = async (name) => {
    if (process.env.POINT_SHOTS)
      await p.screenshot({ path: process.env.POINT_SHOTS + '/' + name + '.png' });
  };
  const selectOrder = (code) => p.locator('point-growth .order').filter({ hasText: code }).click();
  try {
    await go('tienda');
    await btn('Editar catálogo');
    await field('pickup').fill('Mostrador principal');
    await p.locator('dialog[open] .choice').first().click();
    await btn('Guardar catálogo');
    await p.getByText('Mostrador principal').waitFor();
    assert.equal((await branch()).storefront.hidden[0], 1);
    await btn('Agregar Leche entera 1 L');
    await capture('tienda');
    await btn('Revisar compra');
    await btn('Simular compra');
    await p.locator('dialog[open]').getByRole('button', { name: 'Ver pedidos' }).click();
    assert.equal((await branch()).products[1].stock, 4);
    await btn('Simular mensaje');
    await capture('whatsapp');
    await btn('Crear pedido');
    await btn('Empezar preparación');
    await selectOrder('P2');
    await btn('Marcar listo');
    await selectOrder('P2');
    await capture('entrega');
    await p.getByRole('button', { name: /Cobrar y entregar/ }).click();
    const after = await branch();
    assert.equal(after.products[0].stock, 60);
    assert.equal(after.products[1].stock, 3);
    assert.equal(after.sales.length, 1);
    assert.equal(after.sales[0].total, 6850);
    assert.equal(after.customerOrders[0].status, 'Entregado');
    await p.reload();
    await go('pedidos');
    await selectOrder('P1');
    await btn('Cancelar pedido');
    await btn('Sí, cancelar pedido');
    assert.equal((await branch()).customerOrders[1].status, 'Cancelado');
    await capture('pedidos');
    await go('reabastecimiento');
    await p.getByLabel('Cobertura deseada').selectOption({ label: 'Cubrir 14 días' });
    await capture('reabastecimiento');
    await p.locator('point-growth .forecast button.link').first().click();
    await p.getByLabel('Unidades', { exact: true }).fill('11');
    await btn('Crear pedido');
    await p.locator('point-operations .purchase').first().waitFor();
    assert.equal((await branch()).operations.orders[0].lines[0].qty, 11);
    await go('asistente');
    await btn('¿Cuánto gané este mes?');
    await p
      .locator('.answer')
      .getByText(/La utilidad estimada/)
      .waitFor();
    await p.getByLabel('Pregunta al asistente').fill('¿Cuánto vendí hoy?');
    await btn('Consultar');
    await p
      .locator('.answer')
      .getByText(/Ventas netas hoy/)
      .waitFor();
    await capture('asistente');
    await btn('Ver ventas');
    await p.waitForURL(origin + '#ventas');
    await p.setViewportSize({ width: 320, height: 780 });
    for (const view of ['pedidos', 'reabastecimiento', 'asistente', 'tienda']) {
      await go(view);
      await capture(view + '-320');
    }
    await btn('Agregar Leche entera 1 L');
    await p.locator('point-growth button.sticky').click();
    await btn('Simular compra');
    await btn('Volver a la tienda');
    await p.setViewportSize({ width: 1280, height: 830 });
    if (process.env.POINT_MARKET) {
      await btn('Compartir tienda');
      const link = p.locator('.sharing a');
      await link.waitFor();
      const code = (await link.getAttribute('href')).split('/').at(-1);
      const post = async (path, data) => {
        const wallet = process.env.POINT_WALLET_ORIGIN || 'http://localhost:4203';
        const resp = await p.request.post(wallet + '/mock/' + path, {
          headers: { Origin: wallet },
          data: { code, ...data },
        });
        assert(resp.ok());
        return resp.json();
      };
      const snapshot = await post('store', {});
      assert.equal(snapshot.pickup, 'Mostrador principal');
      assert(!snapshot.products.some((product) => product.id === 1));
      assert(!('cost' in snapshot.products[0]));
      const item = snapshot.products[0];
      const id = randomBytes(16).toString('hex');
      const response = await post('place', {
        id,
        channel: 'Tienda en línea',
        lines: [{ id: item.id, qty: 1, price: item.price }],
      });
      assert.equal(response.status, 'Nuevo');
      await btn('Cerrar');
      await btn('Traer pedidos');
      await p.getByText(/1 pedido nuevo/).waitFor();
      await btn('Ver pedidos');
      await btn('Traer pedidos');
      await p.getByText(/bandeja está al día/).waitFor();
      const list = (await branch()).customerOrders.filter((o) => o.externalId === id);
      assert.equal(list.length, 1);
      await selectOrder(id.slice(0, 8).toUpperCase());
      await btn('Empezar preparación');
      await p.getByRole('button', { name: 'Traer pedidos' }).click();
      await p.getByText(/bandeja está al día/).waitFor();
      assert.equal((await post('track', { id })).status, 'En preparación');
    }
    assert.deepEqual(errors, []);
    console.log('OK pedidos, catálogo, reabastecimiento y asistente');
  } catch (e) {
    console.error(e, errors);
    await capture('fallo');
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
