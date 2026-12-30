// After bun run build:point. All browser requests use local files or are blocked.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.resolve(process.argv[2] || 'dist/point/browser');
const origin = 'http://localhost:4301';
const preview = async (page, name) => {
  if (process.env.POINT_UPDATE_PREVIEWS)
    await page.screenshot({ path: path.join(process.env.POINT_UPDATE_PREVIEWS, name + '.png') });
};

function nativeMock({ desktop, version }) {
  window.isTauri = desktop;
  window.available = version;
  window.checks = window.installs = window.listeners = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback(callback) {
      window.progress = (downloaded, total, state = {}) =>
        callback({ payload: { downloaded, total, ...state } });
      return 1;
    },
    async invoke(command, args) {
      if (command === 'check_desktop_update') {
        window.checks++;
        return window.available ? { version: window.available } : null;
      }
      if (
        command === 'plugin:event|listen' &&
        args.event === 'desktop-update-progress' &&
        args.target.label === 'main'
      )
        return ++window.listeners;
      if (command === 'plugin:event|unlisten') window.listeners--;
      if (command === 'install_desktop_update') {
        window.installs++;
        return new Promise((resolve, reject) => {
          window.fail = reject;
        });
      }
    },
  };
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  try {
    async function open(desktop, version, route = '/?demo=1#vender') {
      const page = await browser.newPage({ serviceWorkers: 'block' });
      page.setDefaultTimeout(6_000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (request) => {
        const url = new URL(request.request().url());
        if (url.origin !== origin) return request.abort();
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        return request.fulfill({ path: path.join(root, file) });
      });
      await page.addInitScript(nativeMock, { desktop, version });
      await page.goto(origin + route);
      await page.locator(route.includes('demo') ? 'header' : '.pos-entry').waitFor();
      return page;
    }

    const web = await open(false, '1.0.0');
    assert.equal(await web.evaluate(() => window.checks), 0);
    assert.equal(await web.locator('pt-desktop-update').count(), 0);
    await web.close();

    const login = await open(true, '1.0.0', '/#login');
    await login.getByRole('button', { name: /Descargar Cobrario 1.0.0/ }).waitFor();
    await preview(login, 'login');
    await login.close();

    const page = await open(true, null);
    const button = page.getByRole('button', { name: /Descargar Cobrario/ });
    const dialog = page.locator('pt-desktop-update dialog[open]');
    await page.waitForFunction(() => window.checks === 1);
    assert.equal(await button.count(), 0);
    await page.evaluate(() => {
      window.available = '1.1.0';
      window.dispatchEvent(new Event('online'));
    });
    await button.waitFor();
    for (const width of [1360, 1024, 720]) {
      await page.setViewportSize({ width, height: 760 });
      if (width === 1024) await page.getByRole('button', { name: 'Usar tema oscuro' }).click();
      await button.hover();
      await preview(page, 'hover-' + width);
      assert.ok(
        await button.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.left >= 0 &&
            box.right <= innerWidth &&
            document.documentElement.scrollWidth <= innerWidth
          );
        }),
      );
    }

    await page.context().setOffline(true);
    await button.click();
    await dialog.getByText(/Conéctate a internet/).waitFor();
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await page.context().setOffline(false);
    await page.waitForFunction(() => window.checks === 3);
    await page.evaluate(() => (location.hash = 'inventario'));
    await page.locator('point-inventory').waitFor();
    await button.click();
    await dialog.getByText(/Guarda los cambios/).waitFor();
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await page.keyboard.press('F2');

    await page.locator('.item:enabled').first().click();
    await button.click();
    await dialog.getByText(/pausa las ventas/).waitFor();
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await page.keyboard.press('F3');
    await page.locator('.paused-list').waitFor();
    await page.evaluate(() =>
      localStorage.setItem(
        'point.pos.release.v1/other',
        JSON.stringify({ queue: [{}], state: { branches: [] } }),
      ),
    );
    await button.click();
    await dialog.getByText(/operaciones sin confirmar/).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.installs), 0);
    await page.evaluate(() => localStorage.removeItem('point.pos.release.v1/other'));

    await button.press('Enter');
    await page.waitForFunction(() => window.installs === 1);
    await page.evaluate(() => window.progress(40, 100));
    await dialog.getByText('40 %').waitFor();
    await preview(page, 'downloading');
    const status = dialog.getByRole('status');
    const progress = dialog.getByRole('progressbar');
    await page.evaluate(() => window.progress(40, 100, { retrying: true }));
    await status.filter({ hasText: /Reintentando automáticamente/ }).waitFor();
    assert.equal(await progress.getAttribute('value'), '40');
    await preview(page, 'retrying');
    await page.evaluate(() => window.progress(40, 100, { resumed: true }));
    await status.filter({ hasText: /Reanudando desde el 40 %/ }).waitFor();
    await page.evaluate(() => window.progress(55, 100));
    await dialog.getByText('55 %').waitFor();
    assert.equal(await progress.getAttribute('value'), '55');
    assert.equal(await page.evaluate(() => window.installs), 1);
    await preview(page, 'resuming');
    await page.keyboard.press('Escape');
    await page.keyboard.press('F1');
    assert.ok(await dialog.isVisible());
    assert.equal(await page.locator('dialog[open]').count(), 1);
    await page.evaluate(() => window.fail('offline'));
    await dialog.getByRole('button', { name: 'Reintentar' }).click();
    await page.waitForFunction(() => window.installs === 2 && window.listeners === 1);
    await page.evaluate(() => {
      window.available = '1.2.0';
      window.fail('update_changed');
    });
    await dialog.getByText(/versión disponible cambió/).waitFor();
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await page.getByRole('button', { name: /Descargar Cobrario 1.2.0/ }).click();
    await page.waitForFunction(() => window.installs === 3 && window.listeners === 1);
    await page.evaluate(() => window.fail('verification_failed'));
    await dialog.getByText(/verificar la firma/).waitFor();
    await dialog.getByRole('button', { name: 'Reintentar' }).click();
    await page.waitForFunction(() => window.installs === 4 && window.listeners === 1);
    await page.evaluate(() => window.fail('install_failed'));
    await dialog.getByText(/espacio libre/).waitFor();
    await dialog.getByRole('button', { name: 'Reintentar' }).click();
    await page.waitForFunction(() => window.installs === 5 && window.listeners === 1);
    await page.evaluate(() => window.progress(72, 100, { resumed: true }));
    await status.filter({ hasText: /Reanudando desde el 72 %/ }).waitFor();
    await page.evaluate(() => window.fail('download_interrupted'));
    await dialog
      .getByRole('alert')
      .filter({ hasText: /Se conservó el avance/ })
      .waitFor();
    await status.filter({ hasText: /Descarga en pausa/ }).waitFor();
    assert.equal(await progress.getAttribute('value'), '72');
    await preview(page, 'interrupted');
    const resume = dialog.getByRole('button', { name: 'Reanudar' });
    await page.context().setOffline(true);
    await resume.click();
    await dialog.getByText(/Conéctate a internet/).waitFor();
    assert.equal(await page.evaluate(() => window.installs), 5);
    await page.context().setOffline(false);
    await resume.click();
    await page.waitForFunction(() => window.installs === 6 && window.listeners === 1);
    assert.equal(await progress.getAttribute('value'), '72');
    await page.evaluate(() => window.progress(72, 100, { resumed: true }));
    await page.evaluate(() => window.progress(100, 100));
    await dialog.getByText(/Verificando e instalando/).waitFor();
    assert.deepEqual(errors, []);
    console.log('Tauri simulado · acceso, ventas, sincronización, progreso, reintentos y reanudación');
  } finally {
    await browser.close();
  }
})();
