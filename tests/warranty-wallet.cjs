// Launched only by warranty-e2e.ts against a fresh loopback instance.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { once } = require('node:events');

(async () => {
  const [, , origin, expiration, date] = process.argv;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  try {
    for (const first of [false, true]) {
      const page = await browser.newPage({
        timezoneId: first ? 'UTC' : 'America/Mexico_City',
        viewport: { width: first ? 320 : 390, height: 750 },
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(10000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      );
      await page.goto(origin + '/#login');
      await page.locator('input[type=tel]').fill(first ? '5500001001' : '5500001002');
      await page.locator('input[name=pin]').fill('460817');
      const login = page.waitForResponse(origin + '/mock/login');
      await page.locator('.access button[type=submit]').click();
      assert.equal((await login).status(), 200);
      const rows = page.locator('.ticket-row');
      await rows.first().waitFor();
      assert.equal(await rows.count(), first ? 2 : 1);
      const close = () => page.getByRole('button', { name: 'Cerrar', exact: true }).click();
      const sheet = page.locator('dialog[open]');
      if (first) await page.clock.setFixedTime(new Date(Number(expiration)));
      await page.getByRole('button', { name: 'Puntos y garantías', exact: true }).click();
      await sheet.getByText('Garantías activas').waitFor();
      const active = sheet.locator('button.option').filter({ hasText: /Hasta el/ });
      assert.equal(await active.count(), 1);
      assert.match(await active.first().innerText(), /Reloj/);
      assert.doesNotMatch(await sheet.innerText(), /Sensor/);
      await close();
      await rows.first().click();
      await sheet.locator('.receipt').waitFor();
      const notes = sheet.locator('.warranty-note');
      assert.equal(await notes.count(), 1);
      const visible = await notes.first().innerText();
      assert.match(visible, /Garantía hasta el/);
      assert.match(
        visible,
        first ? /2\s+unidades\s+·\s+Condiciones originales/ : /1\s+unidad\s+·\s+Condiciones nuevas/,
      );
      if (first) {
        assert.match(await sheet.innerText(), /Devolución parcial/);
        const expected = await page.evaluate(
          (day) =>
            new Date(day + 'T12:00:00')
              .toLocaleString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })
              .replaceAll('.', ''),
          date,
        );
        assert(visible.includes(expected), 'Debe mostrar la fecha de la tienda en un teléfono UTC.');
        await close();
        await page.clock.setFixedTime(new Date(Number(expiration) + 1));
        await rows.first().click();
        await sheet.getByText(/Garantía vencida el/).waitFor();
        await close();
        await page.getByRole('button', { name: 'Puntos y garantías', exact: true }).click();
        await sheet.getByText('No hay garantías registradas.').waitFor();
        await close();
        await rows.last().click();
        await sheet.locator('.warranty-note').waitFor();
        assert.match(await sheet.innerText(), /Garantía vencida el/);
        assert.match(await sheet.innerText(), /Cobertura de un día/);
        await close();
        const confirmed = once(process.stdin, 'data');
        process.stdout.write('partial\n');
        const [phase] = await confirmed;
        process.stdin.pause();
        assert.equal(phase.toString(), 'returned');
        await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
        await rows
          .first()
          .getByText(/Devuelto/)
          .waitFor();
        await rows.first().click();
        await sheet.locator('.receipt').waitFor();
        assert.equal(await notes.count(), 0);
        assert.match(await sheet.innerText(), /Devuelto/);
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
