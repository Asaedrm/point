// Called by tests/superadmin-e2e.ts. Only synthetic users and loopback builds.
// Credentials, the TOTP secret, bindings and case messages never go to logs.
const { chromium } = require('playwright-core');
const { readFileSync } = require('node:fs');
const { createHmac, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');

assert(process.argv[2] === '--local', 'Usa bun run test:support:connected en un entorno aislado.');
const { appOrigin, adminOrigin, walletOrigin, apiOrigin, owner, other, admin, wallet, secret } =
  JSON.parse(readFileSync(0, 'utf8'));
for (const origin of [appOrigin, adminOrigin, walletOrigin, apiOrigin]) {
  assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin);
}
assert.equal(new Set([appOrigin, adminOrigin, walletOrigin]).size, 3);
const button = (host, name) => host.getByRole('button', { name, exact: true });
const field = (host, name) => host.locator('[name="' + name + '"]');
const desk = (page) => page.locator('point-support');
const entries = (page) => desk(page).locator('.case-item');
let phase = 'inicio';
let unexpected = false;
function otp() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g).map((v) => parseInt(v, 2)));
  const counter = Buffer.alloc(8);
  // The login in superadmin-ui.cjs consumed the current TOTP.
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + 1));
  const h = createHmac('sha1', bytes).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
async function start(browser, origin, account) {
  const p = await browser.newPage({
    locale: 'es-MX',
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 900 },
  });
  p.setDefaultTimeout(10000);
  p.on('pageerror', () => {
    unexpected = true;
  });
  await p.route('**/*', (route) =>
    [origin, apiOrigin].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  await p.routeWebSocket('**/*', (socket) => socket.onMessage(() => {}));
  await p.goto(origin + (account === admin ? '/#soporte' : account === wallet ? '/#login' : '/'));
  if (account === wallet) {
    await p.locator('[name=phone],[name=loginPhone]').fill(wallet.phone);
    await field(p, 'pin').fill(wallet.pin);
    await button(p, 'Iniciar sesión').click();
    await p.locator('button.support-inbox').click();
  } else {
    for (const name of ['tenant', 'login', 'password']) await field(p, name).fill(account[name]);
    if (account === admin) {
      await button(p, 'Entrar al panel').click();
      await field(p, 'otp').fill(otp());
      await button(p, 'Entrar al panel').click();
    } else {
      await button(p, 'Iniciar sesión').click();
      await p.locator('[data-pos-sync]').waitFor();
      await p.keyboard.press('F1');
      const dialog = p.locator('dialog[open]');
      if (account === owner) await field(dialog, 'helpTopic').selectOption('bulk');
      await button(dialog, account === owner ? 'Pedir ayuda' : 'Mis casos').click();
    }
  }
  await idle(p);
  return p;
}
async function idle(p) {
  // Let Angular render the loading state before inspecting aria-busy.
  await p.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await desk(p).locator('.desk[aria-busy=false]').waitFor();
  assert.equal(await desk(p).locator('[role=alert]').count(), 0, phase);
}
async function fit(p) {
  for (const width of [320, 820, 1280]) {
    await p.setViewportSize({ width, height: 900 });
    assert(
      await desk(p).evaluate(async (host) => {
        await document.fonts.ready;
        const r = host.getBoundingClientRect();
        return r.left >= -1 && r.right <= innerWidth + 1 && host.scrollWidth <= host.clientWidth + 1;
      }),
      phase + ' ' + width,
    );
  }
}
async function act(p, name) {
  await button(desk(p), name).click();
  await idle(p);
}
async function post(p, path, trigger) {
  const [res] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/support/' + path) && r.request().method() === 'POST'),
    button(desk(p), trigger).click(),
  ]);
  assert.equal(res.status(), 200, phase);
  await idle(p);
  return res.json();
}
async function create(p, subject, buyer) {
  if (buyer) await act(p, 'Abrir caso');
  const host = desk(p);
  assert.equal(await field(host, 'branch').count(), buyer ? 0 : 1);
  assert.equal(await field(host, 'category').inputValue(), buyer ? 'wallet' : 'bulk');
  await field(host, 'subject').fill(subject);
  await field(host, 'message').fill('Consulta de prueba desde una cuenta temporal.');
  await fit(p);
  const { id } = await post(p, 'create', 'Enviar caso');
  assert.match(id, buyer ? /^w[0-9a-f]{32}$/ : /^[0-9a-f]{32}$/);
  await host.getByRole('heading', { name: subject, exact: true }).waitFor();
  assert.equal(await entries(p).count(), 1);
  return { p, subject, id, buyer };
}
async function isolated(p, id) {
  const cookie = (await p.context().cookies()).find((c) => c.name.startsWith('point_pos_'));
  assert(cookie && cookie.httpOnly);
  const headers = { Origin: appOrigin, 'X-Point-Binding': cookie.name.slice('point_pos_'.length) };
  for (const action of ['thread', 'reply']) {
    const data =
      action === 'thread'
        ? { id }
        : { id, version: 1, state: 'open', requestId: randomUUID(), message: 'No autorizado' };
    const r = await p.request.post(apiOrigin + '/api/pos/support/' + action, { headers, data });
    assert.equal(r.status(), 404, action);
  }
}
async function resolve(panel, { p, subject, buyer }) {
  const host = desk(panel);
  phase = buyer ? 'respuesta de Wallet' : 'respuesta de App';
  const filtered = await post(panel, 'cases', buyer ? 'Wallet' : 'Comercios');
  assert.equal(filtered.rows.length, 1);
  assert.equal(filtered.rows[0].channel, buyer ? 'wallet' : 'merchant');
  assert.equal(await entries(panel).count(), 1);
  await entries(panel).filter({ hasText: subject }).click();
  await idle(panel);
  assert.equal(await button(host, 'Diagnóstico del negocio').count(), buyer ? 0 : 1);
  await fit(panel);
  await post(panel, 'triage', 'Tomar caso');
  await post(panel, 'triage', 'Escalar caso');
  await post(panel, 'triage', 'Tomar caso');
  const note = 'Información interna de la prueba.';
  await field(host, 'visibility').selectOption({ label: 'Nota interna de soporte' });
  await field(host, 'reply').fill(note);
  await post(panel, 'reply', 'Guardar nota interna');
  await host.locator('li.note').getByText(note).waitFor();
  const answer = buyer ? 'Revisa la lista de comprobantes.' : 'Confirma la cantidad antes de cobrar.';
  await field(host, 'state').selectOption('resolved');
  await field(host, 'reply').fill(answer);
  await post(panel, 'reply', 'Enviar respuesta');
  phase = buyer ? 'aviso y lectura en Wallet' : 'aviso y lectura en App';
  await act(p, 'Volver a la lista');
  await act(p, 'Actualizar lista');
  await entries(p).locator('.new-message').waitFor();
  const badge = p.locator(buyer ? 'button.support-inbox b' : 'button.cases-alert');
  await badge.waitFor({ state: 'attached' });
  assert.match(await badge.textContent(), /1/);
  const [res] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/support/thread') && r.request().method() === 'POST'),
    entries(p).click(),
  ]);
  await idle(p);
  const result = await res.json();
  assert.equal(result.unread, 0);
  assert.equal(result.case.state, 'resolved');
  assert.equal(result.case.routing, undefined);
  assert.equal(result.messages.length, 2);
  assert(!JSON.stringify(result).includes(note));
  await desk(p).locator('li.agent').getByText(answer).waitFor();
  await badge.waitFor({ state: 'detached' });
  await fit(p);
  if (buyer) {
    phase = 'reapertura desde Wallet';
    const followup = 'Todavía necesito ayuda con esta consulta.';
    await field(desk(p), 'reply').fill(followup);
    await post(p, 'reply', 'Reabrir y responder');
    const reopened = await post(panel, 'thread', 'Actualizar conversación');
    assert.equal(reopened.case.state, 'open');
    assert.equal(reopened.messages.at(-1).message, followup);
  }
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
  try {
    phase = 'ayuda contextual en App';
    const shop = await create(await start(browser, appOrigin, owner), 'Venta a granel', false);
    phase = 'consulta privada de Wallet';
    const buyer = await create(
      await start(browser, walletOrigin, wallet),
      'Comprobante de compra',
      true,
    );
    phase = 'aislamiento entre comercios y Wallet';
    const stranger = await start(browser, appOrigin, other);
    assert.equal(await entries(stranger).count(), 0);
    await isolated(stranger, shop.id);
    await isolated(shop.p, buyer.id);
    phase = 'bandeja unificada';
    const panel = await start(browser, adminOrigin, admin);
    assert.equal(await entries(panel).count(), 2);
    await fit(panel);
    await resolve(panel, shop);
    await resolve(panel, buyer);
    assert(!unexpected, 'Error de ejecución en el navegador');
    console.log(
      'OK · Ayuda contextual, casos de App y Wallet, aislamiento, filtros, notas, respuestas, avisos y reapertura.',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(
    'Fallo en ' +
      phase +
      ' · ' +
      e.name +
      ' · ' +
      e.stack
        .split('\n')
        .filter((line) => line.includes('verify-support.cjs:'))
        .join(' '),
  );
  process.exitCode = 1;
});
