// Disposable accounts from superadmin-e2e.ts only. The gateway, API and SQLite are real.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');

module.exports = async (page, api, fit, tenant, other) => {
  const url = api + '/api/pos/platform/membership-sales';
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const view = page.locator('point-membership-sales');
  const button = (name) => view.getByRole('button', { name, exact: true });
  const dialog = view.getByRole('dialog');
  const period = view.getByLabel('Periodo de membresías');
  const plan = view.getByLabel('Plan de membresía');
  const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
  const net = (cents) =>
    view
      .locator('[data-net]')
      .filter({ hasText: money.format(cents / 100) })
      .waitFor();
  const headers = 'referencia,negocio,fecha_utc,plan,cobrado_mxn,reembolsado_mxn';
  const preview = async (rows) => {
    await button('Importar CSV').click();
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'ventas.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from([headers, ...rows].join('\r\n')),
    });
  };
  const submit = async (status = 200) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === url && r.request().method() === 'POST'),
      button('Confirmar importación').click(),
    ]);
    assert.equal(response.status(), status);
    if (status === 200) {
      await dialog.waitFor({ state: 'hidden' });
      return response.json();
    }
    await dialog.getByRole('alert').waitFor();
    await button('Cancelar').click();
  };

  await view.getByText('Sin cobros registrados').waitFor();
  assert.equal(await period.inputValue(), '30');
  const now = Date.now();
  const day = (ago) => new Date(now - ago * 86400000).toISOString().slice(0, 10);
  const today = (refund) => `cobro-pro,${tenant},${day(0)},Pro,79.00,${refund}`;
  await button('Importar CSV').press('Enter');
  await dialog.getByText(/Entorno de prueba/).waitFor();
  const [template] = await Promise.all([
    page.waitForEvent('download'),
    button('Descargar plantilla CSV').click(),
  ]);
  const templateHeader = await readFile(await template.path(), 'utf8');
  assert.equal(templateHeader.replaceAll('"', '').trim(), headers);
  await dialog.getByText('Cómo llenar el archivo').click();
  await dialog.getByText(/referencia única/).waitFor();
  await button('Cancelar').click();
  await preview([today('80.00')]);
  await dialog.getByRole('alert').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });

  // One order per day, plus a second plan today. The oldest is outside the default 30 days.
  const rows = [today('0'), `cobro-plus,${other},${day(0)},Plus,149.00,0`];
  let total = 22800;
  for (let ago = 1; ago <= 30; ago++) {
    const plus = ago % 3 === 0;
    const cents = plus ? 14900 : 7900;
    rows.push(
      `pago-${ago},${plus ? other : tenant},${day(ago)},${plus ? 'Plus' : 'Pro'},${cents / 100},0`,
    );
    if (ago < 30) total += cents;
  }
  await preview(rows);
  await dialog
    .getByText(money.format((total + 14900) / 100))
    .first()
    .waitFor();
  await dialog.getByText('Revisar movimientos').click();
  await dialog.getByText(/cobro-plus/).waitFor();
  await dialog.getByText('Revisar movimientos').click();
  await fit(page, 'importacion', [768, 375, 320]);
  assert.deepEqual(await submit(), { inserted: rows.length, updated: 0, unchanged: 0 });
  await net(total);
  await preview(rows);
  assert.deepEqual(await submit(), { inserted: 0, updated: 0, unchanged: rows.length });
  await preview([today('10.25')]);
  assert.deepEqual(await submit(), { inserted: 0, updated: 1, unchanged: 0 });
  await net(total - 1025);
  await preview([today('0')]);
  await submit(409);
  await net(total - 1025);

  await page.mouse.move(2, 2);
  await fit(page, 'cobros');
  await page.locator('point-theme button').click();
  await fit(page, 'cobros-oscuro');
  await page.locator('point-theme button').click();
  const slider = view.getByRole('slider');
  await slider.press('Home');
  assert.equal(await slider.inputValue(), '0');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const first = await slider.getAttribute('aria-valuetext');
  assert.ok(first);
  await slider.press('ArrowRight');
  assert.equal(await slider.inputValue(), '1');
  await page.waitForFunction(
    ([target, before]) => target.getAttribute('aria-valuetext') !== before,
    [await slider.elementHandle(), first],
  );
  await period.selectOption('all');
  await net(total + 14900 - 1025);
  await period.selectOption('today');
  await net(21775);
  await plan.selectOption('Plus');
  await net(14900);
  await plan.selectOption('Pro');
  await net(6875);
  await period.selectOption('7');
  await slider.press('End');
  await page.waitForFunction(
    (target) => target.getAttribute('aria-valuetext')?.endsWith(' Pro'),
    await slider.elementHandle(),
  );
  assert.ok(!(await slider.getAttribute('aria-valuetext')).includes('Plus'));
  await period.selectOption('today');
  await net(6875);
  const [file] = await Promise.all([page.waitForEvent('download'), button('Exportar CSV').click()]);
  const csv = await readFile(await file.path(), 'utf8');
  assert.ok(csv.includes(day(0)) && csv.includes('Pro') && csv.includes('68.75'));
  for (const privateValue of [tenant, other, 'cobro-pro', 'cobro-plus', 'Plus', day(1)])
    assert.ok(!csv.includes(privateValue));
  await plan.selectOption('all');
  await period.selectOption('custom');
  await view.locator('[name=from]').fill(day(2));
  await view.locator('[name=to]').fill(day(1));
  await net(15800);
  await fit(page, 'periodo', [768, 375, 320]);
  await view.locator('[name=from]').fill(day(0));
  await view.getByRole('alert').waitFor();
  assert.equal(await view.locator('[data-net]').count(), 0);
  await period.selectOption('today');
  await net(21775);
  const refresh = page.getByRole('button', { name: 'Actualizar', exact: true });
  const fail = async (route) => route.fulfill({ response: await route.fetch(), status: 503, json: {} });
  await page.route(url, fail);
  await refresh.click();
  await view.getByText(/No se pudieron consultar los cobros/).waitFor();
  assert.equal(await view.locator('[data-net]').count(), 0);
  await page.unroute(url, fail);
  await refresh.click();
  await net(21775);
  assert.equal(await period.inputValue(), 'today');
  console.log('OK · Importación, reintentos, reembolsos, gráfica, filtros y exportación de membresías.');
};
