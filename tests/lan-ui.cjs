// cargo test --manifest-path src-tauri/Cargo.toml staging_ui -- --ignored --nocapture
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createInterface } = require('node:readline');
const { randomBytes, randomUUID } = require('node:crypto');
const { chromium } = require('playwright-core');
const key = () => randomBytes(16).toString('hex');
const token = key() + key();
const build = resolve(process.env.POINT_BUILD || 'dist/staging/point/browser');
const binary = resolve(process.env.POINT_BINARY || 'backend/target/release/point-api');
assert.ok(
  existsSync(join(build, 'index.html')) && existsSync(binary),
  'Faltan el cliente o la API local.',
);
const dir = mkdtempSync(join(tmpdir(), 'point-lan-test-'));
const child = spawn(binary, [], {
  env: {
    POINT_API_TOKEN: token,
    POINT_TRIALS: '1',
    POINT_API_DB: join(dir, 'test.sqlite'),
    POINT_API_PORT: '0',
    TZ: 'America/Mexico_City',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const input = createInterface({ input: process.stdin });
const waiters = [];
input.on('line', (line) => waiters.shift()(JSON.parse(line)));
async function test() {
  const [ready] = await require('node:events').once(child.stdout, 'data');
  const base = ready.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/v1/pos/';
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
  const api = async (path, body) => {
    const res = await fetch(base + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, path);
    return res.json();
  };
  const account = { tenant: 'prueba-lan', login: 'owner', password: key() };
  const owner = await api('register', { ...account, name: 'Luz', branchName: 'Centro' });
  headers['X-Point-Session'] = owner.session;
  const open = () =>
    api('tills', {
      box: 'Caja 01',
      amount: 0,
      action: 'open',
      requestId: key(),
    });
  const { shiftId: previous } = await open();
  await api('tills', {
    box: 'Caja 01',
    amount: 0,
    action: 'close',
    requestId: key(),
    shiftId: previous,
  });
  const { shiftId } = await open();
  assert.ok(shiftId);
  assert.notEqual(shiftId, previous);
  await api('products', {
    name: 'Café de olla',
    code: '1234',
    category: 'Bebidas',
    price: 1500,
    cost: 750,
    stock: 1,
    requestId: key(),
  });
  await api('subscription/activate', {
    plan: 'Plus',
    code: '',
    due: 14900,
    months: 1,
    requestId: randomUUID(),
  });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    serviceWorkers: 'block',
    locale: 'es-MX',
    viewport: { width: 1280, height: 830 },
  });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.setDefaultTimeout(15000);
  let offline = false,
    loseAck = true,
    recovered = false,
    requests = 0;
  await page.routeWebSocket('**/*', (ws) => ws.close());
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin === 'https://tauri.localhost') {
      const file = resolve(build, url.pathname.slice(1) || 'index.html');
      return file.startsWith(build + '/') && existsSync(file)
        ? route.fulfill({ path: file })
        : route.abort();
    }
    if (offline || url.origin !== 'https://api.cobrario.com' || !url.pathname.startsWith('/api/pos/'))
      return route.abort();
    const cors = {
      'Access-Control-Allow-Origin': 'https://tauri.localhost',
      'Access-Control-Allow-Headers':
        'Content-Type, X-Point-Environment, X-Point-Session, X-Point-Branch',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const action = url.pathname.slice('/api/pos/'.length);
    if (action === 'lan/open') {
      assert.equal(req.headers()['x-point-environment'], 'staging');
      assert.equal(req.postDataJSON().shiftId, recovered ? shiftId : previous);
    }
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    for (const name of ['x-point-session', 'x-point-branch'])
      if (req.headers()[name]) auth[name] = req.headers()[name];
    const res = await fetch(base + action + url.search, {
      headers: auth,
      method: req.method(),
      body: req.postData() || undefined,
    });
    const body = await res.text();
    if (action === 'lan/sale') {
      requests++;
      if (loseAck && res.ok) {
        loseAck = false;
        return route.abort();
      }
    }
    return route.fulfill({ status: res.status, headers: cors, contentType: 'application/json', body });
  });
  await page.exposeFunction('invokeLocal', async (data) => {
    const response = await new Promise((resolve) => {
      waiters.push(resolve);
      process.stdout.write(JSON.stringify(data) + '\n');
    });
    if ('Err' in response) throw Error(response.Err);
    return response.Ok;
  });
  await page.addInitScript(() => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      invoke: async (cmd, data) => (cmd === 'lan_command' ? window.invokeLocal(data) : undefined),
    };
  });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  try {
    await page.goto('https://tauri.localhost/');
    for (const [name, value] of Object.entries(account))
      await page
        .locator('[name="' + name + '"]')
        .first()
        .fill(value);
    await click('Iniciar sesión');
    // The computer lost power after saving its preparation. Another till
    // closed and reopened the same register while this host was offline.
    await page.evaluate(
      (shiftId) =>
        window.invokeLocal({
          context: { box: 'Caja 01', branchName: 'Centro', shiftId },
          op: 'prepare',
          data: {},
        }),
      previous,
    );
    await click('Caja local · Plus');
    await click('Recuperar apertura');
    await page.getByText(/Cambió la apertura de caja/).waitFor();
    assert.ok(!(await api('snapshot')).branch.lanActive);
    recovered = true;
    await click('Volver a la caja');
    await click('Caja local · Plus');
    await click('Abrir turno compartido');
    await page.getByText('Café de olla').first().click();
    offline = true;
    await page.getByLabel('Efectivo recibido').fill('20');
    await page.locator('.pay .primary').click();
    await page.locator('.success').waitFor();
    await page.getByText('1 por enviar', { exact: false }).waitFor();
    assert.equal((await api('summary', {})).count, 0);
    if (!process.env.POINT_BUILD) await page.screenshot({ path: '.tools/lan-ui.png', fullPage: true });

    offline = false;
    await page.getByRole('button', { name: /por enviar/ }).click();
    await page.getByRole('button', { name: /por enviar/ }).waitFor();
    await click('Cerrar turno');
    await click('Sincronizar y cerrar');
    await page.locator('[data-pos-sync]').waitFor();
    const summary = await api('summary', {});
    assert.deepEqual([requests, summary.count, summary.units, summary.total], [2, 1, 0, 1500]);
    const snapshot = await api('snapshot');
    assert.equal(snapshot.branch.boxes[0].shiftId, shiftId);
    assert.equal(snapshot.branch.boxes[0].cash, 1500);
    assert.ok(!snapshot.branch.lanActive);
    const ticket = snapshot.branch.sales[0];
    assert.match(ticket.ref, /^PT1[0-9A-F]{32}$/);
    assert.equal((await api('history', { ref: ticket.ref })).id, ticket.id);
    const cut = await api('tills', {
      requestId: key(),
      action: 'close',
      box: 'Caja 01',
      shiftId,
      amount: 1500,
    });
    assert.equal(cut.difference, 0);
    assert.deepEqual(errors, []);
    console.error('LAN_UI_OK', requests, 'intentos, una venta de $15.00 y stock cero');
  } catch (e) {
    console.error(errors, (await page.locator('body').innerText()).slice(-620));
    throw e;
  } finally {
    await browser.close();
  }
}
test()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    input.close();
    process.stdin.unref();
    child.kill();
    child.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  });
