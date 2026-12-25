const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const fs = require('node:fs/promises');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1280, height: 850 } });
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
    await p.locator('point-management').waitFor();
    await p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  };
  const capture = async (name) => {
    if (process.env.POINT_SHOTS)
      await p.screenshot({ path: process.env.POINT_SHOTS + '/' + name + '.png' });
  };
  try {
    await go('equipo');
    await btn('Nuevo empleado');
    await field('employee').fill('Teresita Demo');
    await btn('Guardar empleado');
    await btn('Editar a Teresita Demo');
    await field('role').selectOption({ label: 'Encargado' });
    await field('active').selectOption({ label: 'Desactivado' });
    await btn('Guardar empleado');
    assert.equal((await state()).team.at(-1).active, false);
    assert.equal((await state()).team.at(-1).role, 'Encargado');
    await capture('equipo');
    await go('promociones');
    await btn('Nueva promoción');
    await field('promo').fill('Ahorro por volumen');
    await field('min').fill('3');
    await field('percent').fill('20');
    await btn('Guardar promoción');
    await p.getByText('Ahorro por volumen').waitFor();
    await btn('Pausar');
    assert.equal((await branch()).promotions[0].active, false);
    await btn('Activar');
    await btn('Editar Ahorro por volumen');
    await field('percent').fill('25');
    await btn('Guardar promoción');
    assert.equal((await branch()).promotions[0].percent, 25);
    await capture('promociones');
    await p.setViewportSize({ width: 375, height: 840 });
    await go('lotes');
    await btn('Registrar lote');
    await field('code').fill('L-PRUEBA');
    await field('qty').fill('4');
    await field('expiry').fill('2022-05-11');
    await btn('Guardar lote');
    await btn('Registrar merma de L-PRUEBA');
    await field('qty').fill('2');
    await btn('Confirmar merma');
    const b = await branch();
    assert.equal(b.waste[0].qty, 2);
    assert.equal(b.lots[0].qty, 2);
    await capture('lotes');
    await go('facturas');
    await btn('Facturar');
    await field('demoName').fill('Prueba privacidad');
    await capture('formulario');
    const download = p.waitForEvent('download');
    await btn('Generar y descargar PDF');
    const doc = await PDFDocument.load(await fs.readFile(await (await download).path()));
    assert.match(doc.getTitle(), /Sin validez fiscal/);
    const data = await state();
    assert(!JSON.stringify(data).includes('Prueba privacidad'));
    assert.equal(data.branches[0].invoices.length, 1);
    await btn('Cerrar');
    await p.reload();
    await btn('Ver factura');
    await btn('Cerrar');
    assert.equal((await branch()).invoices.length, 1);
    await go('auditoria');
    await p.getByLabel('Buscar actividad').fill('Teresita');
    await p
      .getByText(/Teresita/)
      .first()
      .waitFor();
    await capture('auditoria');
    await p.setViewportSize({ width: 1280, height: 830 });
    await go('equipo');
    await btn('Usar cuenta de Sofía Cruz');
    await btn('Ver historial');
    await btn('#9000');
    await btn('Facturar ticket');
    await p.getByText(/Las copias se generan/).waitFor();
    await btn('Cerrar');
    await p.goto(origin + '#ventas');
    await btn('#9000');
    await btn('Devolver o cambiar');
    await btn('Solicitar autorización');
    await p.locator('dialog[open]').getByRole('button', { name: 'Cambiar operador' }).click();
    await p.locator('dialog[open] .staff-option').filter({ hasText: 'Ana Martínez' }).click();
    await btn('Revisar');
    await capture('revisar');
    await btn('Aprobar');
    assert.equal((await state()).requests[0].status, 'Aprobada');
    await go('propietario');
    await p.locator('.owner').getByText('Sucursal Norte').waitFor();
    await capture('propietario');
    await p.setViewportSize({ width: 320, height: 800 });
    for (const view of ['propietario', 'promociones', 'equipo', 'facturas', 'lotes', 'auditoria']) {
      await go(view);
      await capture(view + '-320');
    }
    assert.deepEqual(errors, []);
    console.log('OK gestión');
  } catch (e) {
    console.error(e, errors);
    await capture('fallo');
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
