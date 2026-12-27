// Production Angular bundle only. Every network request is answered locally.
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { chromium } = require('playwright-core');
const root = join(process.cwd(), process.env.POINT_POS_ACCESS_BUILD || 'dist/release/point/browser');
const origin = 'https://caja.cobrario.com';
const gateway = 'https://api.cobrario.com';
const login = { tenant: 'bazar', login: 'ana' };
const contacts = { email: 'ana@example.invalid', phone: '+525512345678' };
const signup = { ...login, ...contacts };
const codes = { emailCode: '123456', smsCode: '345678' };
const password = 'Una clave temporal de pruebas';
const providers = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  apple: 'https://appleid.apple.com/auth/authorize',
};
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    const calls = [];
    let config = { verification: true, google: true, apple: true, legacy: false };
    let invalid = false;
    page.setDefaultTimeout(4500);
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin === origin && req.method() === 'GET')
        return route.fulfill({ path: join(root, u.pathname === '/' ? 'index.html' : u.pathname) });
      if (Object.values(providers).includes(req.url())) return route.fulfill({ body: 'Prueba local.' });
      if (u.origin !== gateway || !u.pathname.startsWith('/api/pos/')) {
        errors.push('Destino inesperado ' + u.origin + u.pathname);
        return route.abort();
      }
      const headers = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Content-Type, X-Point-Binding',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Credentials': 'true',
      };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const data = req.postDataJSON();
      const path = u.pathname.slice('/api/pos/'.length);
      calls.push({ path, data, binding: req.headers()['x-point-binding'] });
      const json = (value, status = 200) => route.fulfill({ json: value, status, headers });
      if (path === 'identity') {
        if (data.action === 'config') return json(config);
        if (data.action === 'send') return json({ challenge: 'test-' + data.purpose });
        if (data.action === 'social')
          return json({ request: 'provider-' + data.provider, url: providers[data.provider] });
        if (data.action === 'reset' || data.action === 'link')
          return invalid ? json({}, 401) : json({ ok: true });
      }
      return json({}, 401);
    });
    const field = (key) => page.locator('point-access [name="' + key + '"]');
    const fill = async (inputs) => {
      for (const [k, v] of Object.entries(inputs)) await field(k).fill(v);
    };
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    const submit = () => page.locator('.pos-entry .primary').click();
    const check = async (name) => {
      assert.equal(new URL(page.url()).hash, '#' + name);
      const title = await page.locator('point-access h1').textContent();
      assert.ok(title.trim());
      for (const width of [1360, 760, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          name + ' ' + width,
        );
        if (process.env.POINT_POS_ACCESS_PREVIEWS && (width === 1360 || width === 320)) {
          await page.screenshot({
            path: join(process.env.POINT_POS_ACCESS_PREVIEWS, name + '-' + width + '.png'),
            fullPage: true,
          });
        }
      }
    };
    await page.goto(origin);
    await page.getByRole('button', { name: 'Continuar con Google' }).waitFor();
    await check('login');
    await click('Crear un negocio');
    await check('registro');
    await page.goBack();
    await field('password').waitFor();
    await page.goForward();
    await field('branchName').waitFor();
    await fill({ tenant: login.tenant, branchName: 'Centro' });
    await submit();
    await fill({ owner: 'Ana', login: login.login, email: contacts.email, phone: '55 1234 5678' });
    await submit();
    await field('smsCode').waitFor();
    assert.deepEqual(calls.at(-1).data, { action: 'send', purpose: 'signup', ...signup });
    await fill({ ...codes, password });
    await click('Mostrar');
    await page.getByRole('button', { name: 'Ocultar', exact: true }).waitFor();
    assert.equal(await field('password').getAttribute('type'), 'text');
    await submit();
    await page.getByRole('alert').waitFor();
    assert.equal(calls.at(-1).path, 'register');
    assert.match(calls.at(-1).binding, /^[a-f0-9]{32}$/);
    assert.deepEqual(calls.at(-1).data, {
      ...signup,
      ...codes,
      challenge: 'test-signup',
      name: 'Ana',
      branchName: 'Centro',
      password,
    });
    assert.equal(await field('password').inputValue(), '');
    await click('Modificar datos');
    assert.equal(await field('email').inputValue(), contacts.email);
    await click('Volver al inicio de sesión');
    for (const action of ['reset', 'link']) {
      const hash = action === 'reset' ? 'recuperar' : 'vincular';
      await page.goto(origin + '/#' + hash);
      await field('email').waitFor();
      await check(hash);
      await fill(signup);
      await submit();
      await fill({ ...codes, password });
      assert.deepEqual(calls.at(-1).data, { action: 'send', purpose: action, ...signup });
      if (action === 'reset') {
        invalid = true;
        await submit();
        await page.getByRole('alert').waitFor();
        assert.equal(new URL(page.url()).hash, '#recuperar');
        assert.equal(await field('password').inputValue(), '');
        invalid = false;
        await fill({ password });
      }
      await submit();
      await page.locator('.success').waitFor();
      assert.deepEqual(calls.at(-1).data, {
        action,
        ...signup,
        ...codes,
        password,
        challenge: 'test-' + action,
      });
      assert.equal(new URL(page.url()).hash, '#login');
    }
    await fill({ ...login, password });
    for (const name of ['Google', 'Apple']) {
      const provider = name.toLowerCase();
      await click('Continuar con ' + name);
      await fill({ socialCode: '12345678' });
      assert.deepEqual(calls.at(-1).data, { ...login, action: 'social', provider });
      await submit();
      await page.getByRole('alert').waitFor();
      assert.equal(calls.at(-1).path, 'login');
      assert.deepEqual(calls.at(-1).data, { request: 'provider-' + provider, code: '12345678' });
      await click('Volver a la contraseña');
      assert.equal(await field('password').inputValue(), '');
    }
    assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), '[{},{}]');
    config = { verification: false, legacy: true };
    await page.reload();
    await click('Crear un negocio');
    await page.getByRole('button', { name: 'Volver a intentar' }).waitFor();
    assert.equal(await field('branchName').count(), 0);
    await click('Volver al inicio de sesión');
    assert.equal(await page.getByRole('button', { name: 'Continuar con Google' }).count(), 0);
    await fill({ ...login, password });
    await submit();
    await page.getByRole('alert').waitFor();
    assert.deepEqual(calls.at(-1).data, { ...login, password });
    assert.deepEqual(errors, []);
    console.log(
      'OK · Cobrario · páginas de acceso, registro guiado, verificación, recuperación y flujos sociales con respuestas locales',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
