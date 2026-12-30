// Spawned via candidate-access.ts. Never use the persistent candidate's accounts.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { readFileSync } = require('node:fs');
const { createHmac, randomUUID } = require('node:crypto');
const { origin, panel, apiOrigin, inbox, email } = JSON.parse(readFileSync(0, 'utf8'));
for (const url of [origin, panel, apiOrigin]) assert.equal(new URL(url).hostname, '127.0.0.1');
const tenant = 'prueba-' + randomUUID();
const login = 'marisol';
const password = randomUUID();
const businessName = 'Papelería Acuarela';
const address = 'Avenida de Prueba 71, Colonia Centro, Xalapa';
const location = { latitude: 19.543235, longitude: -96.918442, accuracy: 10 };
const approx = { latitude: 19.5432, longitude: -96.9184 };
const manual = address + ', Local B';
const api = apiOrigin + '/api/pos/';
const session = 'point.pos.session.1';
function otp(secret, offset) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac('sha1', key).update(step).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  const issues = [];
  try {
    const context = await browser.newContext({
      locale: 'es-MX',
      serviceWorkers: 'block',
      geolocation: location,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    const field = (host, name) => page.locator(host + ' [name="' + name + '"]');
    const fill = async (data, host = 'point-access') => {
      for (const [name, value] of Object.entries(data)) await field(host, name).fill(value);
    };
    const fit = async (label) => {
      for (const width of [320, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => document.fonts.ready);
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          label + ' a ' + width + ' px',
        );
      }
    };
    const request = async (path, action, method = 'POST') => {
      const [reply] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === method && r.url() === api + path),
        action(),
      ]);
      assert.equal(reply.status(), 200, path);
      return reply;
    };
    const profile = page.locator('point-business-profile');
    const security = page.locator('point-security');
    const signedIn = page.locator('[data-pos-sync]').first();
    const writes = [];
    await context.route('**/*', (r) =>
      [origin, panel, apiOrigin].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort(),
    );
    page.on('pageerror', (e) => issues.push('Excepción en la página ' + e.name));
    page.on('console', (msg) => {
      if (msg.type() === 'error')
        issues.push(
          'Consola ' +
            msg
              .text()
              .slice(0, 90)
              .replace(/\d{6,}/g, '…'),
        );
    });
    page.on('response', (r) => {
      if (r.status() >= 400) issues.push(r.status() + ' ' + new URL(r.url()).pathname);
    });
    page.on('requestfailed', (r) =>
      issues.push('Red ' + new URL(r.url()).pathname + ' ' + r.failure().errorText),
    );
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url() === api + 'business') writes.push(r.postDataJSON());
    });
    const currentPermission = () =>
      page.evaluate(async () => (await navigator.permissions.query({ name: 'geolocation' })).state);
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    const setPermission = async (setting) => {
      await cdp.send('Browser.setPermission', {
        browserContextId: targetInfo.browserContextId,
        origin,
        permission: { name: 'geolocation' },
        setting,
      });
      assert.equal(await currentPermission(), setting);
    };
    const readProfile = async () => {
      if (new URL(page.url()).hash === '#ajustes') await page.locator('nav a[href="#inicio"]').click();
      const response = await request(
        'business',
        () => page.locator('nav a[href="#ajustes"]').click(),
        'GET',
      );
      await profile.locator('form').waitFor();
      return response.json();
    };
    const save = async () => {
      await request('business', () => click('Guardar datos de la sucursal'));
      await profile.getByText('Datos guardados.').waitFor();
    };
    const noSession = async () =>
      assert(await page.evaluate((k) => sessionStorage.getItem(k) === null, session));
    await page.goto(origin + '/#registro');
    await fill({ tenant, businessName, address, branchName: 'Centro' });
    await fit('Alta de negocio');
    await click('Continuar');
    await fill({ owner: 'Marisol Pruebas', login });
    assert.equal(await field('point-access', 'phone').count(), 0);
    assert(await field('point-access', 'email').evaluate((i) => i.required && i.validity.valueMissing));
    await fill({ email: 'dato-incompleto' });
    await click('Enviar código');
    assert(await field('point-access', 'email').evaluate((i) => i.validity.typeMismatch));
    assert.equal(await field('point-access', 'emailCode').count(), 0);
    await fill({ email });
    const send = await request('identity', () => click('Enviar código'));
    const proof = await send.json();
    assert.ok(proof.challenge && !proof.emailCode && !proof.smsCode && !proof.local);
    assert(!('phone' in send.request().postDataJSON()));
    await field('point-access', 'emailCode').waitFor();
    assert.equal(await field('point-access', 'smsCode').count(), 0);
    await noSession();
    await fill({ emailCode: readFileSync(inbox, 'utf8'), password });
    const registration = await request('register', () => click('Crear y entrar'));
    const registered = await registration.json();
    assert(
      registered.scope.tenant === tenant && registered.scope.role === 'owner' && !registered.session,
    );
    const submitted = registration.request().postDataJSON();
    assert(!('phone' in submitted || 'smsCode' in submitted));
    assert.deepEqual(submitted.business, { businessName, address });
    await signedIn.waitFor();
    assert.equal(await currentPermission(), 'prompt');
    console.log(
      'OK · Chrome completó el registro con correo obligatorio y un único código SMTP simulado, sin SMS.',
    );
    assert.deepEqual(await readProfile(), {
      businessName,
      address,
      version: 1,
      latitude: null,
      longitude: null,
    });
    assert.equal(await currentPermission(), 'prompt');
    assert.equal(await field('point-business-profile', 'address').inputValue(), address);
    await setPermission('denied');
    await click('Usar ubicación actual');
    await profile.getByText(/No se obtuvo la ubicación/).waitFor();
    assert.equal(writes.length, 0);
    await fill({ address: manual }, 'point-business-profile');
    await save();
    assert.deepEqual(writes[0], { businessName, address: manual, version: 1, consent: false });
    assert.deepEqual(await readProfile(), {
      businessName,
      address: manual,
      version: 2,
      latitude: null,
      longitude: null,
    });
    await setPermission('granted');
    await click('Usar ubicación actual');
    await profile.getByText('Revisa las coordenadas antes de guardar.').waitFor();
    assert.equal(await profile.locator('output').innerText(), approx.latitude + ', ' + approx.longitude);
    assert.equal(writes.length, 1);
    await save();
    assert.deepEqual(writes[1], { businessName, address: manual, version: 2, consent: true, ...approx });
    assert.deepEqual(await readProfile(), { businessName, address: manual, version: 3, ...approx });
    await click('Quitar ubicación');
    assert.equal(writes.length, 2);
    await save();
    assert.deepEqual(writes[2], { businessName, address: manual, version: 3, consent: false });
    assert.deepEqual(await readProfile(), {
      businessName,
      address: manual,
      version: 4,
      latitude: null,
      longitude: null,
    });
    console.log(
      'OK · Chrome rechazó y luego autorizó la ubicación. Guardado manual, redondeo, consentimiento explícito y borrado confirmados en Rust.',
    );
    await fill({ password }, 'point-security');
    const begin = await request('two-factor', () => click('Configurar autenticador'));
    assert(!(await begin.headerValue('set-cookie')));
    const hasSessionCookie = async () =>
      (await context.cookies(api)).some(
        (c) => c.name.startsWith('point_pos_') && c.httpOnly && c.secure,
      );
    assert(await hasSessionCookie());
    await security.locator('summary').click();
    const secret = await security.locator('code').textContent();
    assert(
      await security.locator('img').evaluate(async (image) => {
        await image.decode();
        return image.naturalWidth > 0;
      }),
    );
    await fit('Perfil y activación TOTP');
    if (Date.now() % 30000 > 26000) await new Promise((done) => setTimeout(done, 4100));
    await fill({ otp: otp(secret, -1) }, 'point-security');
    const enabled = await request('two-factor', () => click('Activar verificación'));
    assert((await enabled.headerValue('set-cookie'))?.includes('Max-Age=0'));
    await field('point-access', 'tenant').waitFor();
    await noSession();
    assert(!(await hasSessionCookie()));
    await fill({ tenant, login, password });
    const challenge = await request('login', () => click('Iniciar sesión'));
    assert.deepEqual(await challenge.json(), { twoFactorRequired: true });
    assert(!(await challenge.headerValue('set-cookie')));
    await field('point-access', 'otp').waitFor();
    await noSession();
    assert(!(await hasSessionCookie()));
    assert.equal(await signedIn.count(), 0);
    await fit('Segundo paso de Caja');
    await fill({ otp: otp(secret, 0) });
    const authorized = await request('login', () => click('Iniciar sesión'));
    assert((await authorized.json()).scope.tenant === tenant);
    await signedIn.waitFor();
    assert(await hasSessionCookie());
    await readProfile();
    await security.getByText(/Activa\. Al iniciar sesión/).waitFor();
    await click('Generar clave de recuperación');
    await security.getByText(/Usa un código nuevo de tu autenticador/).waitFor();
    assert(await field('point-security', 'otp').evaluate((input) => input.required));
    await security.getByRole('button', { name: 'Cancelar' }).click();
    console.log(
      'OK · Alta TOTP con QR, cierre de sesión, desafío sin sesión y acceso completo con autenticador.',
    );
    await fill({ password, otp: otp(secret, 1) }, 'point-security');
    const disabled = await request('two-factor', () => click('Desactivar verificación'));
    assert((await disabled.headerValue('set-cookie'))?.includes('Max-Age=0'));
    await field('point-access', 'tenant').waitFor();
    await noSession();
    assert(!(await hasSessionCookie()));
    await fill({ tenant, login, password });
    const single = await request('login', () => click('Iniciar sesión'));
    assert((await single.json()).scope.tenant === tenant);
    await signedIn.waitFor();
    await readProfile();
    const generate = async () => {
      await click('Generar clave de recuperación');
      await fill({ password }, 'point-security');
      const generated = await request('recovery-key', () => click('Generar nueva clave'));
      assert(!(await generated.headerValue('set-cookie')));
      const key = await security.locator('code.key').textContent();
      assert(/^[a-f\d]{8}(?:-[a-f\d]{8}){3}$/i.test(key));
      assert(
        !(await page.evaluate((k) => JSON.stringify([localStorage, sessionStorage]).includes(k), key)),
      );
      await fit('Clave de recuperación');
      await click('Ya guardé mi clave');
      await security.locator('code.key').waitFor({ state: 'detached' });
      return key;
    };
    const firstKey = await generate();
    await click('Renovar clave');
    await security.getByText(/La clave anterior dejará/).waitFor();
    await security.getByRole('button', { name: 'Cancelar' }).click();
    await click('Revocar clave');
    await fill({ password }, 'point-security');
    await request('recovery-key', () => click('Confirmar revocación'));
    await security.getByText('Clave revocada.').waitFor();
    const recoveryKey = await generate();
    assert(recoveryKey !== firstKey && (await hasSessionCookie()));
    await click('Cambiar operador');
    const [finished] = await Promise.all([
      page.waitForEvent('requestfinished', (r) => r.url() === api + 'logout' && r.method() === 'POST'),
      request('logout', () => click('Cerrar sesión')),
    ]);
    assert.equal(finished.failure(), null);
    await field('point-access', 'tenant').waitFor();
    await noSession();
    assert(!(await hasSessionCookie()));
    console.log('OK · Baja TOTP, nuevo acceso con contraseña y cierre manual con borrado de cookie.');
    // A merchant manages the business inside App. The same credentials must
    // fail before Admin grants a session, including through the support link.
    const restricted = await context.newPage();
    restricted.on('pageerror', (e) => issues.push('Excepción en Admin ' + e.name));
    restricted.setDefaultTimeout(8000);
    await restricted.goto(panel + '/#soporte');
    for (const [name, value] of Object.entries({ tenant, login, password })) {
      await restricted.locator('point-admin [name="' + name + '"]').fill(value);
    }
    const [denied] = await Promise.all([
      restricted.waitForResponse((r) => r.request().method() === 'POST' && r.url() === api + 'login'),
      restricted.getByRole('button', { name: 'Entrar al panel' }).click(),
    ]);
    assert.equal(denied.status(), 403);
    await restricted.getByText('Acceso exclusivo del titular de Cobrario.').waitFor();
    assert.equal(await restricted.locator('nav, point-security, point-support').count(), 0);
    assert(!(await context.cookies(api)).some((c) => c.name.startsWith('point_admin_')));
    assert(await restricted.evaluate(() => sessionStorage.getItem('point.platform.binding') === null));
    console.log('OK · Admin rechaza al propietario sin emitir sesión ni abrir Soporte.');
    await click('¿Olvidaste tu contraseña?');
    await click('Usar mi clave de recuperación');
    const replacement = randomUUID();
    await fill({ tenant, login, recoveryKey, password: replacement, confirmPassword: password });
    await click('Guardar contraseña');
    await page.getByText(/Las contraseñas no coinciden/).waitFor();
    await fill({ confirmPassword: replacement });
    const reset = await request('identity', () => click('Guardar contraseña'));
    assert.deepEqual(await reset.json(), { ok: true });
    await page.getByText(/genera otra clave de recuperación/).waitFor();
    await noSession();
    assert(!(await hasSessionCookie()));
    await fill({ tenant, login, password: replacement });
    await request('login', () => click('Iniciar sesión'));
    await signedIn.waitFor();
    await readProfile();
    await security.getByRole('button', { name: 'Generar clave de recuperación' }).waitFor();
    assert.equal(await security.locator('code.key').count(), 0);
    console.log('OK · Generación, revocación y recuperación sin solicitar un código al correo.');
    assert.deepEqual(issues, []);
    console.log('OK · Sin excepciones ni errores inesperados en el recorrido.');
  } finally {
    if (issues.length) console.warn(issues);
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
