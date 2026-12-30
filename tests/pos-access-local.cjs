// Run only with the disposable local "start:rust" environment and local delivery.
// It creates a test owner and cashier. The gateway enforces a 60 s resend interval.
const { chromium } = require('playwright-core');
const { randomUUID, randomInt } = require('node:crypto');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const origin = 'http://localhost:4301/';
const password = randomUUID();
const replacement = randomUUID();
const tenant = 'test-' + randomUUID();
function user(login) {
  return {
    tenant,
    login,
    email: randomUUID() + '@example.invalid',
    phone: '55' + randomInt(10000000, 99999999),
  };
}
const owner = user('ana');
const staff = user('cajero');
(async () => {
  if (process.env.POINT_IDENTITY_LOCAL !== '1')
    throw Error('Requiere POINT_IDENTITY_LOCAL=1 y un servidor de pruebas con verificación local.');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const errors = [];
    async function open(hash) {
      const p = await browser.newPage({ serviceWorkers: 'block' });
      p.setDefaultTimeout(6000);
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(origin + '#' + hash);
      return p;
    }
    const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
    const fill = async (p, data) => {
      for (const [k, v] of Object.entries(data))
        await p.locator('point-access [name="' + k + '"]').fill(v);
    };
    const submit = (p) => p.locator('point-access .primary').click();
    async function verify(p, purpose, secret) {
      const reply = p.waitForResponse(
        (r) =>
          r.url().endsWith('/api/pos/identity') &&
          r.request().method() === 'POST' &&
          r.request().postDataJSON().action === 'send',
      );
      await click(p, 'Enviar códigos');
      const result = await reply;
      assert.equal(result.status(), 200);
      const { challenge, local } = await result.json();
      assert.ok(challenge && local);
      const entry = readFileSync('.tools/identity-codes.jsonl', 'utf8')
        .trim()
        .split('\n')
        .find((line) => line.includes(challenge));
      assert.ok(entry);
      const code = JSON.parse(entry);
      assert.ok(code.app === 'pos' && code.purpose === purpose && code.challenge === challenge);
      await fill(p, { emailCode: code.emailCode, smsCode: code.smsCode, password: secret });
      if (purpose === 'reset') await fill(p, { confirmPassword: secret });
      await submit(p);
    }
    const p = await open('registro');
    await fill(p, { tenant, branchName: 'Centro' });
    await click(p, 'Continuar');
    await fill(p, { owner: 'Ana', login: owner.login, email: owner.email, phone: owner.phone });
    const canReset = Date.now() + 62000;
    await verify(p, 'signup', password);
    await p.locator('[data-pos-sync]').waitFor();
    assert.equal(new URL(p.url()).hash, '#inicio');
    console.log('OK · Registro con códigos de prueba y sesión de propietario');
    const status = await p.evaluate(
      async ({ login, password }) => {
        const { binding, scope } = JSON.parse(sessionStorage.getItem('point.pos.session.1'));
        const r = await fetch('http://localhost:4303/api/pos/staff', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-Point-Binding': binding },
          body: JSON.stringify({
            login,
            password,
            name: 'Cajero',
            active: true,
            branch: scope.branch,
            role: 'cashier',
          }),
        });
        return r.status;
      },
      { login: staff.login, password },
    );
    assert.equal(status, 200);
    const peer = await open('vincular');
    await fill(peer, staff);
    await verify(peer, 'link', password);
    await peer.locator('.success').waitFor();
    await fill(peer, { password });
    await submit(peer);
    await peer.locator('[data-pos-sync]').waitFor();
    await click(peer, 'Cambiar operador');
    await click(peer, 'Cerrar sesión');
    await peer.locator('point-access').waitFor();
    assert.equal(new URL(peer.url()).hash, '#login');
    console.log('OK · Vinculación del empleado, ingreso y salida');
    await click(peer, '¿Olvidaste tu contraseña?');
    await fill(peer, owner);
    await new Promise((done) => setTimeout(done, Math.max(0, canReset - Date.now())));
    await verify(peer, 'reset', replacement);
    await peer.locator('.success').waitFor();
    await p.locator('point-access').waitFor();
    await fill(peer, { password });
    await submit(peer);
    await peer.getByRole('alert').waitFor();
    await fill(peer, { password: replacement });
    await submit(peer);
    await peer.locator('[data-pos-sync]').waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'OK · Se revocó la sesión anterior, la contraseña anterior se rechazó y la nueva permitió entrar',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
