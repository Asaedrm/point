// After bun run build:point. All HTTP, sockets and Tauri calls are mocked.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(process.argv[2] || 'dist/point/browser');
const origin = 'http://localhost:4301';
const scope = { tenant: 'tienda', user: 'luz', role: 'owner', branch: 'centro' };
const branch = {
  name: 'Centro',
  remoteId: scope.branch,
  lanActive: true,
  demo: 0,
  cuts: [],
  products: [],
  sales: [],
  changes: [],
  returns: {},
  boxes: [{ name: 'Caja 01', open: true, float: 0, cash: 0 }],
};
const api = {
  identity: {},
  login: { scope, expires: Date.now() + 3600000 },
  me: { scope, branches: [{ id: scope.branch }] },
  staff: { staff: [{ id: scope.user, name: 'Luz', active: true, role: scope.role }] },
  snapshot: { branch, cursor: 0, requests: [], audit: [] },
  'support/cases': { unread: 0 },
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6500);
  try {
    await page.routeWebSocket('**/*', (ws) => ws.close());
    await page.route('**/*', (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin) {
        const file = path.resolve(root, url.pathname.slice(1) || 'index.html');
        return file.startsWith(root + path.sep) ? route.fulfill({ path: file }) : route.abort();
      }
      const action = url.pathname.replace(/^\/api\/pos\//, '');
      if (!Object.hasOwn(api, action)) return route.abort();
      const headers = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'Content-Type,X-Point-Environment, X-Point-Binding, X-Point-Branch',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      };
      return req.method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers })
        : route.fulfill({ json: api[action], headers });
    });
    const view = {
      shift: {
        phase: 'active',
        session: 'session-private',
        secret: 'secret-private',
        box: 'Caja 01',
        opened: Date.now(),
        deadline: Date.now() + 3600000,
        offset: 0,
      },
      products: [{ id: 17, name: 'Pan', stock: 5, price: 1500, tiers: [], code: '001' }],
      recent: [],
      version: 0,
      total: 0,
      pending: 0,
    };
    const calls = [];
    let unavailable = true;
    let fail = 'hang';
    await page.exposeFunction('localCommand', ({ op, data }) => {
      if (op === 'inspect' && unavailable) throw Error('Lectura interrumpida');
      if (op === 'inspect') return view;
      if (op === 'next') return null;
      assert.equal(op, 'sale');
      calls.push(data);
      if (fail === 'hang') return { hang: true };
      if (fail === 'invalid') return { ...view, sale: { ...data, requestId: 'other' } };
      if (fail === 'stock')
        return { rejection: 'Existencias insuficientes de Pan. Actualiza el ticket.' };
      const sale = {
        ...data,
        seq: ++view.version,
        at: Date.now(),
        source: 'pc',
        ref: 'PT1' + String(view.version).padStart(32, '0'),
        total: 1500,
        lines: [{ ...data.lines[0], name: 'Pan' }],
      };
      view.total += sale.total;
      view.products[0].stock--;
      view.recent.unshift(sale);
      if (fail === 'after') throw Error('Confirmación perdida');
      return { ...view, sale };
    });
    await page.addInitScript(() => {
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' } },
        async invoke(cmd, payload) {
          if (cmd !== 'lan_command') return;
          const response = await window.localCommand(payload);
          if (response?.hang) return new Promise(() => {});
          if (response?.rejection) throw response.rejection;
          return response;
        },
      };
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const enter = () => button('Recuperar caja local').click();
    const tile = page.locator('point-lan .tile');
    const cash = page.getByLabel('Efectivo recibido');
    const submit = page.locator('.pay .primary');
    const backup = () =>
      page.evaluate(() =>
        Object.entries(localStorage).filter(([k]) => k.startsWith('point.lan.ticket.v1/')),
      );
    await page.goto(origin + '/#login');
    for (const [name, value] of Object.entries({
      tenant: scope.tenant,
      login: scope.user,
      password: 'prueba-local-en-caja',
    }))
      await page
        .locator('[name="' + name + '"]')
        .first()
        .fill(value);
    await button('Iniciar sesión').click();
    await enter();
    await button('Volver a revisar el turno').waitFor();
    unavailable = false;
    await button('Volver a revisar el turno').click();
    await tile.click();
    await page.reload();
    await enter();
    await page.getByText(/Recuperamos tu ticket/).waitFor();
    await cash.fill('20');
    await submit.click();
    await button('Verificar el mismo ticket').waitFor({ timeout: 18000 });
    assert.equal(await cash.isDisabled(), true);
    assert.equal(await button('Quitar Pan').isDisabled(), true);
    assert.equal(await button('Cerrar turno').isDisabled(), true);
    const saved = await backup();
    assert.equal(saved.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /session-private|secret-private|Pan/);
    assert.equal(JSON.parse(saved[0][1]).requestId, calls[0].requestId);

    // Survive loss of the WebView without automatically submitting a second sale.
    await page.reload();
    await enter();
    await button('Verificar el mismo ticket').waitFor();
    assert.equal(calls.length, 1);
    fail = 'invalid';
    await button('Verificar el mismo ticket').click();
    await button('Verificar el mismo ticket').waitFor();
    assert.equal(await cash.isDisabled(), true);
    fail = 'after';
    await button('Verificar el mismo ticket').click();
    await page.locator('.pay .success').waitFor();
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0], calls[1]);
    assert.deepEqual(calls[0], calls[2]);
    assert.equal(view.version, 1);
    assert.deepEqual(await backup(), []);

    // Simulate a crash after SQLite committed, before the WebView cleared its backup.
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), saved[0]);
    await page.reload();
    await enter();
    await page.locator('.pay .success').waitFor();
    assert.equal(calls.length, 3);
    assert.deepEqual(await backup(), []);
    await tile.click();
    await cash.fill('20');
    fail = 'stock';
    await submit.click();
    await page.getByText(/Existencias insuficientes/).waitFor();
    assert.equal(await cash.isEnabled(), true);
    assert.equal(JSON.parse((await backup())[0][1]).requestId, undefined);
    await cash.fill('20');
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('point.lan.ticket.v1/')) throw new DOMException('full', 'QuotaExceededError');
        return save.call(this, key, value);
      };
    });
    await submit.click();
    await page.getByText(/espacio disponible/).waitFor();
    assert.equal(calls.length, 4);
    await page.reload();
    await page.evaluate((key) => localStorage.setItem(key, '{'), saved[0][0]);
    await enter();
    await page.getByText(/No se pudo leer el respaldo/).waitFor();
    assert.equal(await tile.isDisabled(), true);
    assert.equal((await backup())[0][1], '{');
    assert.deepEqual(errors, []);
    console.log('LAN OK · respaldo, intento único, respuesta perdida, reinicio, rechazo y cuota');
  } catch (error) {
    console.error(errors, (await page.locator('body').innerText()).slice(-800));
    throw error;
  } finally {
    await browser.close();
  }
})();
