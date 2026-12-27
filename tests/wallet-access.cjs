// Run against POINT_IDENTITY_LOCAL=1 bun run start:rust and a disposable DB.
// This creates a fictional customer. The full reset test honors the 60 s resend limit.
const { chromium } = require('playwright-core');
const { randomInt, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');

const phone = '55' + randomInt(10000000, 99999999);
const email = randomUUID() + '@example.com';
const initial = '586391';
const replacement = '782539';

async function exercise(page) {
  page.setDefaultTimeout(9000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const link = (name) => page.getByRole('link', { name, exact: true }).click();
  const fill = (name, data) => page.locator('[name=' + name + ']').fill(data);
  const qr = () => page.locator('.pass img').waitFor();
  async function sendCodes(purpose, pin) {
    await fill('email', email);
    await fill('phone', phone);
    const sending = page.waitForResponse(
      (r) => r.url().endsWith('/mock/identity') && r.request().postDataJSON().action === 'send',
    );
    await click('Enviar códigos');
    const info = await (await sending).json();
    assert.equal(info.local, true, 'Se necesita un servidor de prueba con POINT_IDENTITY_LOCAL=1');
    const codes = readFileSync('.tools/identity-codes.jsonl', 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find(
        (entry) =>
          entry.app === 'wallet' && entry.purpose === purpose && entry.challenge === info.challenge,
      );
    if (!codes) throw Error('Faltan los códigos de esta prueba local.');
    await fill('smsCode', codes.smsCode);
    await fill('emailCode', codes.emailCode);
    await fill('pin', pin);
    await fill('confirm', pin);
  }

  await page.goto('http://localhost:4303/');
  await page.getByRole('heading', { name: 'Inicia sesión' }).waitFor();
  await link('Crear cuenta');
  await fill('name', 'Prueba Wallet');
  await sendCodes('signup', initial);
  const nextRequest = Date.now() + 61000;
  await click('Crear mi cuenta');
  await qr();
  await click('Cuenta');
  await click('Llaves de acceso');
  await click('Crear llave de acceso');
  await page.getByText('Llave de acceso creada').waitFor();
  await click('Cerrar sesión');
  const key = page.getByRole('button', { name: 'Usar llave de acceso', exact: true });
  await key.waitFor();
  assert.equal(await page.locator('[name=phone]').inputValue(), '');
  assert.equal(await page.locator('[name=pin]').inputValue(), '');
  assert.ok(await key.evaluate((el) => el === el.form.querySelector('button, input')));
  await key.press('Enter');
  await qr();
  await click('Cuenta');
  await click('Llaves de acceso');
  await click('Eliminar todas las llaves');
  await click('Confirmar eliminación');
  await page.getByText('Llaves de acceso eliminadas').waitFor();
  await click('Cerrar sesión');
  console.log('OK · Registro verificado de Wallet, alta de llave virtual, acceso y revocación');
  if (process.env.POINT_WALLET_SKIP_RESET !== '1') {
    await link('Olvidé mi PIN');
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, nextRequest - Date.now())));
    await sendCodes('reset', replacement);
    await click('Actualizar PIN');
    await page.getByText('PIN actualizado').waitFor();
    await link('Iniciar sesión');
    await page.getByRole('heading', { name: 'Inicia sesión' }).waitFor();
    await fill('phone', phone);
    await fill('pin', initial);
    await click('Iniciar sesión');
    await page.locator('[role="alert"]').waitFor();
    await fill('pin', replacement);
    await click('Iniciar sesión');
    await qr();
    await click('Cuenta');
    await click('Cerrar sesión');
    console.log('OK · PIN anterior rechazado y acceso con el nuevo PIN');
  }
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await exercise(await browser.newPage({ viewport: { width: 390, height: 844 } }));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  // Browser errors may contain filled fields, keep local codes out of CI logs.
  console.error(
    'Prueba de Wallet interrumpida.',
    e.name,
    e.stack?.split('\n').find((line) => line.includes('wallet-access.cjs')),
  );
  process.exitCode = 1;
});
