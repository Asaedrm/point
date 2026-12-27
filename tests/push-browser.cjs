// Real Firebase web SDK, local browser permission and mocked Firebase APIs.
// The browser's DNS cannot reach any public host in this test.
const assert = require('node:assert/strict');
const caja = 'https://caja.cobrario.com';
module.exports = async function testPush(page) {
  await page.context().grantPermissions([], { origin: caja });
  await page.addInitScript(() => {
    PushManager.prototype.getSubscription = async () => ({
      endpoint: 'https://push.example.invalid/device',
      getKey: (name) => new Uint8Array(name === 'auth' ? 16 : 65).buffer,
    });
  });
  let fid = '';
  let registered = 0;
  let removed = 0;
  const json = { 'Access-Control-Allow-Origin': caja, 'Content-Type': 'application/json' };
  await page.route('https://firebaseinstallations.googleapis.com/**', async (route) => {
    fid = route.request().postDataJSON().fid;
    await route.fulfill({
      headers: json,
      json: { fid, refreshToken: 'offline', authToken: { token: 'mock', expiresIn: '86400s' } },
    });
  });
  await page.route('https://fcmregistrations.googleapis.com/**', async (route) => {
    if (route.request().method() === 'DELETE') {
      removed++;
      return route.fulfill({ headers: json, json: {} });
    }
    registered++;
    await route.fulfill({ headers: json, json: { name: 'projects/local-test/registrations/' + fid } });
  });
  return async function toggle(active) {
    await page.goto(caja + '/#ajustes');
    await page.getByRole('button', { name: 'Planes y suscripción', exact: true }).first().click();
    const panel = page.locator('point-push');
    await panel.getByText(active ? '0 de 12000 este mes' : '1 de 12000 este mes').waitFor();
    assert.equal(registered, active ? 0 : 1);
    if (active) {
      await panel.getByRole('button', { name: /^Activar avisos/ }).click();
      await panel.getByText(/permite las notificaciones/).waitFor();
      assert.equal(fid, '');
      assert.equal(registered, 0);
      await page.context().grantPermissions(['notifications'], { origin: caja });
    }
    const path = active ? 'enable' : 'disable';
    const sent = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url() === 'https://api.cobrario.com/api/pos/push/' + path,
    );
    await panel.getByRole('button', { name: active ? /^Activar avisos/ : /^Desactivar avisos/ }).click();
    assert.deepEqual((await sent).postDataJSON(), active ? { fid, platform: 'web' } : {});
    await panel.getByText(active ? /Avisos activos durante/ : /Avisos desactivados/).waitFor();
    assert.equal(registered, 1);
    assert.equal(removed, active ? 0 : 1);
    assert.equal(fid.length, 22);
    await page.keyboard.press('Escape');
  };
};
