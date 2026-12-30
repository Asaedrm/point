// Run only against an isolated local start:rust database.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { randomBytes, randomInt } = require('node:crypto');
const key = () => randomBytes(16).toString('hex');
const base = 'http://localhost:4303';
const credentials = { tenant: 'ws-' + key(), login: 'owner', password: key() };
let session;
async function pos(path, data) {
  const res = await fetch(base + '/api/pos/' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Point-Client': 'flutter',
      ...(session ? { 'X-Point-Session': session } : {}),
    },
    body: JSON.stringify({ ...data }),
  });
  assert.equal(res.status, 200, path);
  return res.json();
}
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const login = await pos('register', { ...credentials, name: 'Owner', branchName: 'Centro' });
    session = login.session;
    await pos('subscription/activate', {
      requestId: key(),
      plan: 'Plus',
      code: '',
      months: 1,
      due: 14900,
    });
    const product = await pos('products', {
      requestId: key(),
      name: 'Pan de prueba',
      category: 'Pan',
      price: 2400,
      cost: 700,
      stock: 1,
      code: '10000',
    });
    const { shiftId } = await pos('tills', {
      requestId: key(),
      box: 'Caja 01',
      action: 'open',
      amount: 0,
    });
    await pos('settings', {
      version: 0,
      open: true,
      pickup: 'Entrada',
      visible: [product.id],
      hidden: [],
      receiptNote: '',
    });
    const { code } = await pos('publish', {});
    const res = await fetch(base + '/mock/login', {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '55' + randomInt(10000000, 99999999),
        pin: '516284',
        name: 'Prueba',
      }),
    });
    const customer = await res.json();
    const { token } = await pos('resolve', { value: customer.profile.code });
    const frames = new Map();
    async function page(url, account) {
      const p = await browser.newPage();
      p.setDefaultTimeout(6000);
      const messages = [];
      frames.set(p, messages);
      p.on('websocket', (ws) => {
        if (ws.url().endsWith('/api/pos/live'))
          ws.on('framereceived', ({ payload }) => messages.push(payload));
      });
      if (account)
        await p.addInitScript(
          (data) => localStorage.setItem('point.wallet.v1', JSON.stringify(data)),
          account,
        );
      await p.goto(url);
      return p;
    }
    const shop = await page(base + '/#tienda/' + code);
    const buyer = await page(base, customer);
    const register = await page('http://localhost:4301/');
    const owner = await page('http://localhost:4301/');
    for (const p of [register, owner]) {
      for (const [k, v] of Object.entries(credentials))
        await p
          .locator('[name="' + k + '"]')
          .first()
          .fill(v);
      await p
        .getByRole('button', {
          name: 'Iniciar sesión',
          exact: true,
        })
        .click();
    }
    await owner.locator('nav a[href="#propietario"]').click();
    await owner
      .locator('point-business-overview')
      .getByText(/Ventas netas sincronizadas/)
      .waitFor();
    await register.locator('[data-pos-sync]').waitFor();
    await shop.getByText('Pan de prueba').waitFor();
    for (let i = 0; i < 60 && [...frames.values()].some((ms) => !ms.includes('ready')); i++)
      await new Promise((r) => setTimeout(r, 50));
    for (const [p, ms] of frames) {
      assert.ok(ms.includes('ready'), 'sin socket ' + p.url().split('#')[0]);
      ms.length = 0;
    }
    const start = Date.now();
    const sale = await pos('sales', {
      requestId: key(),
      walletToken: token,
      box: 'Caja 01',
      shiftId,
      lines: [{ id: product.id, price: 2400, qty: 1 }],
      payments: { Efectivo: 2400 },
      received: 2400,
    });
    await Promise.all([
      owner
        .locator('point-business-overview .overview strong')
        .first()
        .filter({ hasText: '24.00' })
        .waitFor({ timeout: 4500 }),
      shop.getByText('Pan de prueba').waitFor({ state: 'detached', timeout: 4500 }),
      buyer.waitForFunction(
        (ref) => JSON.parse(localStorage.getItem('point.wallet.v1')).tickets.some((t) => t.ref === ref),
        sale.ref,
        { timeout: 4500 },
      ),
      register.waitForFunction(
        (ref) => {
          const k = Object.keys(localStorage).find((k) => k.startsWith('point.pos.v1/'));
          return JSON.parse(localStorage.getItem(k)).state.branches[0].sales.some((s) => s.ref === ref);
        },
        sale.ref,
        { timeout: 4500 },
      ),
    ]);
    for (const [p, ms] of frames) {
      assert.ok(ms.includes('changed'), 'sin aviso ' + p.url().split('#')[0]);
      assert.ok(ms.every((m) => ['ready', 'changed'].includes(m)));
    }
    console.log(
      'OK · Caja, Mi negocio, Wallet y tienda actualizaron la misma venta por WebSocket en ' +
        (Date.now() - start) +
        ' ms.',
    );
    // A cart must survive an incoming order. A /me request alone cannot
    // confirm that a fresh inbox has been installed on this register.
    const next = await pos('products', {
      requestId: key(), name: 'Leche de prueba', category: 'Otros',
      price: 1000, cost: 600, stock: 3, code: '10001',
    });
    const go = (route) => register.evaluate((name) => (location.hash = name), route);
    await go('vender');
    await register.locator('.item').filter({ hasText: 'Leche de prueba' }).first().click();
    await register.locator('.cart-line').filter({ hasText: 'Leche de prueba' }).waitFor();
    await go('pedidos');
    const refresh = register.getByRole('button', { name: 'Traer pedidos' });
    await refresh.waitFor();
    await pos('orders', {
      id: key(), channel: 'Tienda en línea', lines: [{ id: next.id, qty: 1, price: 1000 }],
    });
    await refresh.click();
    await register.getByText(/Actualización pendiente/).waitFor();
    assert.equal(await register.getByText('Bandeja actualizada.').count(), 0);
    await go('vender');
    await register.locator('.cart-line').filter({ hasText: 'Leche de prueba' }).waitFor();
    await register.getByRole('button', { name: 'Eliminar producto' }).first().click();
    await go('pedidos');
    await refresh.click();
    await register.locator('.entry.order').filter({ hasText: 'Leche de prueba' }).waitFor();
    console.log('La bandeja informa el aplazamiento, conserva el ticket y recibe el pedido después.');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
