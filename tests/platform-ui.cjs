// Synthetic visual fixtures for the isolated Admin test only. The API and
// the consent barrier are exercised separately, without these overrides.
const assert = require('node:assert/strict');

module.exports = async (page, api, fit) => {
  const url = api + '/api/pos/platform/summary';
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const asOf = Date.UTC(2026, 11, 29, 18, 42);
  const daily = Array.from({ length: 180 }, (_, i) => {
    const visits = Math.round(
      120 + 4 * i + 170 * Math.sin(i / 1.75) + ((i * 293) % 380) + 100 * Math.cos(i / 3),
    );
    return {
      day: new Date(asOf - (179 - i) * 86400000).toISOString().slice(0, 10),
      visits,
      orders: Math.round(visits * (0.05 + ((i * 7) % 8) / 100)),
    };
  });
  const fixture = {
    asOf,
    sandbox: true,
    businesses: 1284,
    branches: 1627,
    plans: { Esencial: 684, Pro: 368, Plus: 232 },
    shops: {
      total: 425,
      active: 271,
      inactive: 61,
      unpublished: 35,
      grace: 21,
      expired: 26,
      suspended: 11,
    },
    daily,
    mapEnabled: true,
    regions: [
      '5–9',
      '10–24',
      '5–9',
      '5–9',
      '10–24',
      null,
      '10–24',
      '10–24',
      '50+',
      '5–9',
      '25–49',
      '5–9',
      '10–24',
      '50+',
      '50+',
      '10–24',
      '5–9',
      null,
      '50+',
      '5–9',
      '25–49',
      '25–49',
      '10–24',
      '10–24',
      '5–9',
      '10–24',
      null,
      '5–9',
      '5–9',
      '25–49',
      '25–49',
      null,
    ]
      .map((band, i) => ({ code: String(i + 1).padStart(2, '0'), band }))
      .filter((r) => r.band),
  };
  const refresh = () => page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  const mock = async (route) => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).mapEnabled, false);
    return route.fulfill({ response, json: fixture });
  };
  await page.route(url, mock);
  await refresh();
  const view = page.locator('point-platform-summary');
  await view.locator('.ring b').getByText('1,284').waitFor();
  const map = view.locator('point-platform-map');
  assert.equal(await map.locator('path').count(), 32);
  assert.equal(await map.locator('path[data-band]').count(), fixture.regions.length);
  await page.mouse.move(2, 2);
  await fit(page, 'plataforma');
  await map.getByLabel('Consultar estado').selectOption('14');
  await map.locator('.readout').getByText('50+ negocios').waitFor();
  await map.getByLabel('Consultar estado').selectOption('06');
  await map.locator('.readout').getByText('Sin datos visibles').waitFor();
  for (const n of [30, 90, 180]) {
    await view.getByLabel('Periodo de actividad').selectOption(String(n));
    for (const [i, key] of ['visits', 'orders'].entries()) {
      const btn = view.locator('.metrics button').nth(i);
      const sum = daily.slice(-n).reduce((acc, row) => acc + row[key], 0);
      await btn.click();
      await view
        .locator('.metrics button[aria-pressed="true"]')
        .filter({ hasText: i ? 'Pedidos' : 'Visitas' })
        .waitFor();
      assert.equal(await btn.locator('b').innerText(), sum.toLocaleString('es-MX'));
      const slider = view.locator('.activity').getByRole('slider');
      await slider.press('Home');
      await view
        .locator('.guide')
        .filter({ hasText: daily.at(-n)[key].toLocaleString('es-MX') })
        .waitFor();
      assert.equal(await slider.inputValue(), '0');
      assert.match(
        await slider.getAttribute('aria-valuetext'),
        new RegExp(daily.at(-n)[key].toLocaleString('es-MX') + '$'),
      );
    }
  }
  await map.getByLabel('Consultar estado').selectOption('19');
  await page.locator('point-theme button').click();
  await page.mouse.move(2, 2);
  await fit(page, 'plataforma-oscuro');
  await page.locator('point-theme button').click();
  await page.unroute(url, mock);
  await refresh();
  await view.getByText('Mapa en pausa').waitFor();
  assert.equal(await map.locator('path[data-band]').count(), 0);
  console.log('OK · Resumen, mapa, gráficas, periodos, modo oscuro y acceso exclusivo del superadmin.');
};
