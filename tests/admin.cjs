const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const desktop = { width: 1440, height: 900 };
  const p = await browser.newPage({ viewport: desktop });
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const origin = 'http://localhost:4204/';
  const button = (name, scope = p) => scope.getByRole('button', { name, exact: true }).click();
  const login = p.getByRole('heading', { name: 'Iniciar sesión' });
  const overview = p.getByRole('heading', { name: 'Resumen general' });
  const detail = p.getByRole('dialog', { name: 'Detalle' });
  const firstRow = p.locator('main tbody button').first();
  const readId = async (locator, pattern) => {
    const text = await locator.innerText();
    assert.match(text, pattern);
    return text.match(pattern)[0];
  };
  const go = async (page) => {
    const title = await p.locator('h1').innerText();
    await p.goto(origin + '#' + page);
    await p.waitForFunction((old) => {
      const next = document.querySelector('h1')?.innerText;
      return next && next !== old && next !== 'Iniciar sesión';
    }, title);
    await p.evaluate(() => document.fonts.ready);
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'Desbordamiento en ' + page + ' a ' + p.viewportSize().width + ' px',
    );
  };
  const changeStatus = async (action, confirmation) => {
    await p
      .locator('main')
      .getByRole('button', { name: /Mercado Oliva/ })
      .first()
      .click();
    await button(action, detail);
    await button(confirmation, detail);
    await p.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
  };
  try {
    await p.goto(origin);
    await login.waitFor();
    await p.locator('#password').fill('incorrecta');
    await button('Entrar al panel');
    await p.getByRole('alert').waitFor();
    await button('Usar credenciales de prueba');
    await p.getByRole('checkbox', { name: 'Mantener sesión iniciada' }).check();
    await button('Entrar al panel');
    await overview.waitFor();
    await p.reload();
    await overview.waitFor();

    const period = p.locator('select[aria-label="Periodo"]');
    const merchant = p.locator('select[aria-label="Comercio"]');
    assert.equal(await period.inputValue(), '30');
    await period.selectOption('90');
    assert.equal(await p.locator('.probe').count(), 90);
    await p.getByLabel('Métrica de la gráfica').selectOption('wallets');
    await p.getByRole('heading', { name: 'Usuarios activos por día' }).waitFor();
    await p.locator('.probe').first().focus();
    await p.keyboard.press('ArrowRight');
    await p.locator('.tooltip').waitFor();
    assert.ok(
      await p
        .locator('.probe')
        .nth(1)
        .evaluate((e) => document.activeElement === e),
    );
    await p.getByLabel('Métrica de la gráfica').selectOption('volume');
    await period.selectOption('7');
    assert.equal(await period.inputValue(), '7');
    await merchant.selectOption('COM-1013');
    await p.getByText('Sin actividad durante este periodo.').waitFor();
    await period.selectOption('30');
    await merchant.selectOption('COM-1001');
    const pending = p.waitForEvent('download');
    await button('Exportar');
    const download = await pending;
    assert.match(download.suggestedFilename(), /\.csv$/i);
    const csv = fs.readFileSync(await download.path(), 'utf8').trim();
    assert.equal(csv.split(/\r?\n/).length, 31);
    assert.match(csv, /Mercado Oliva/);
    assert.doesNotMatch(csv, /Café Bruma/);

    await p.getByRole('navigation').getByRole('link', { name: 'Comercios', exact: true }).click();
    await p.getByRole('heading', { name: 'Directorio de comercios' }).waitFor();
    await changeStatus('Suspender comercio', 'Confirmar suspensión');
    await changeStatus('Reactivar comercio', 'Confirmar reactivación');
    await go('auditoria');
    await p.getByText('Comercio reactivado', { exact: true }).first().waitFor();
    await go('resumen');
    await button('Buscar');
    const search = p.getByRole('dialog', { name: 'Buscar en Cobrario' });
    await search.getByRole('searchbox').fill('cafe bruma');
    await search.getByRole('button', { name: /Café Bruma/ }).click();
    await detail.getByRole('heading', { name: 'Café Bruma' }).waitFor();
    await detail.locator('summary').first().click();
    await detail
      .getByText(/Caja 01 ·/)
      .first()
      .waitFor();
    await button('Ver ventas', detail);
    await p.getByRole('heading', { name: 'Historial de ventas' }).waitFor();
    assert.equal(await merchant.inputValue(), 'COM-1002');
    const folio = await readId(firstRow, /VT-\d+/);
    await firstRow.click();
    await detail.getByRole('heading', { name: 'Ticket ' + folio }).waitFor();
    await detail.getByText('Café Bruma', { exact: true }).waitFor();
    await button('Cerrar', detail);

    const firstSale = p.locator('main tbody').getByRole('button', { name: new RegExp(folio) });
    await button('Página siguiente');
    await firstSale.waitFor({ state: 'hidden' });
    assert.notEqual(await readId(firstRow, /VT-\d+/), folio);
    await button('Página anterior');
    await firstSale.waitFor();
    assert.equal(await readId(firstRow, /VT-\d+/), folio);
    const lookup = p.getByRole('searchbox', { name: 'Buscar folio o comercio' });
    await lookup.fill('folio-inexistente');
    await p.getByText('No hay registros para estos filtros.').waitFor();
    assert.equal(await p.locator('main tbody tr').count(), 0);
    await lookup.fill(folio);
    await firstRow.waitFor();
    assert.equal(await p.locator('main tbody tr').count(), 1);

    await go('wallet');
    const wallet = await readId(firstRow, /W-\d+/);
    await firstRow.click();
    await detail.getByRole('heading', { name: 'Wallet ' + wallet }).waitFor();
    const ticket = detail.getByRole('button', { name: /VT-\d+/ }).first();
    const ticketId = await readId(ticket, /VT-\d+/);
    await ticket.click();
    await detail.getByRole('heading', { name: 'Ticket ' + ticketId }).waitFor();
    await detail.getByText(wallet, { exact: true }).waitFor();
    await button('Cerrar', detail);
    await merchant.selectOption('');

    await p.getByRole('link', { name: '3 alertas pendientes' }).click();
    await p.getByRole('button', { name: 'Marcar como revisada', exact: true }).first().click();
    await p.getByRole('heading', { name: 'Revisadas (1)' }).waitFor();
    await p.reload();
    await p.getByRole('link', { name: '2 alertas pendientes' }).waitFor();
    await button('Marcar todas como revisadas');
    await p.getByText('Todas las alertas están revisadas.').waitFor();
    await p.reload();
    await p.getByRole('heading', { name: 'Revisadas (3)' }).waitFor();
    await go('auditoria');
    await p.getByRole('heading', { name: 'Alertas revisadas' }).waitFor();
    await go('resumen');
    const pages = [
      'crecimiento',
      'comercios',
      'ventas',
      'pedidos',
      'wallet',
      'inventario',
      'suscripciones',
      'sistema',
      'alertas',
      'auditoria',
      'resumen',
    ];
    for (const viewport of [
      desktop,
      { width: 1024, height: 768 },
      { width: 320, height: 650 },
      { width: 375, height: 812 },
    ]) {
      await p.setViewportSize(viewport);
      for (const page of pages) await go(page);
      await overview.waitFor();
    }
    await button('Abrir menú');
    await p.getByRole('navigation').getByRole('link', { name: 'Inventario' }).click();
    await p.getByRole('heading', { name: 'Existencias por sucursal' }).waitFor();
    await p.getByRole('button', { name: 'Cerrar navegación' }).waitFor({ state: 'hidden' });
    await go('comercios');
    await changeStatus('Suspender comercio', 'Confirmar suspensión');
    await changeStatus('Reactivar comercio', 'Confirmar reactivación');
    await p.setViewportSize(desktop);
    await button('Cerrar sesión');
    await login.waitFor();
    await p.goto(origin + '#ventas');
    await p.reload();
    await login.waitFor();
    assert.deepEqual(errors, []);
    console.log('OK Cobrario Admin');
  } catch (e) {
    console.error(errors, e);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
