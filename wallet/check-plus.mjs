// Isolated HTTPS origins. Intercept every request, including live updates.
// Build with ng build wallet --define=POINT_RELEASE=true --output-path dist/plus-check/wallet
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { resolve, sep } from 'node:path';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  const root = resolve('dist/plus-check/wallet/browser');
  const code = 'b'.repeat(32);
  const origin = 'https://tiendaprueba.cobrario.com';
  const wallet = 'https://wallet.cobrario.com';
  const fallback = wallet + '/#tienda/' + code;
  const cover = await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'));
  const profile = {
    description: 'Café de especialidad',
    hours: '8 a 16 h',
    location: 'Plaza Central',
    contact: 'Local 12',
    color: '#ffffee',
    logo: cover,
    cover,
  };
  const product = { id: 23, name: 'Café de altura', category: 'Bebidas', price: 2500, stock: 8 };
  const active = {
    name: 'Café de prueba',
    open: true,
    pickup: 'En el mostrador',
    products: [product],
    profile,
    profileVersion: 3,
    status: 'active',
  };
  let reused = false;
  let shop = active,
    domain = { code };
  const orders = new Map();
  const events = [],
    errors = [],
    unexpected = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(4500);
  let socket;
  await page.routeWebSocket('**/*', (ws) => {
    socket = ws;
  });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if ([origin, wallet].includes(url.origin)) {
      const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (file.startsWith(root + sep)) return route.fulfill({ path: file });
    }
    if (url.origin === 'https://api.cobrario.com' && url.pathname.startsWith('/mock/')) {
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type',
      };
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      const body = req.postDataJSON(),
        path = url.pathname.slice(6);
      assert(!req.headers().cookie);
      if (path !== 'store-domain') assert.equal(body.code, code);
      if (path === 'store-domain') return route.fulfill({ headers, json: domain });
      if (path === 'store') {
        if (shop.status === 'active' && body.profileVersion === shop.profileVersion) {
          reused = true;
          return route.fulfill({ headers, json: { ...shop, profile: undefined } });
        }
        return route.fulfill({ headers, json: shop });
      }
      if (path === 'store-event') {
        events.push(body);
        return route.fulfill({ headers, json: { ok: true } });
      }
      if (path === 'place') orders.set(body.id, { ...body, status: 'Nuevo' });
      if (path === 'track' || path === 'place')
        return route.fulfill({ headers, json: orders.get(body.id) });
    }
    unexpected.push(url.origin);
    return route.abort();
  });
  await page.goto(origin);
  await page.getByText(profile.description).waitFor();
  for (const text of [profile.contact, profile.hours, profile.location])
    await page.getByText(text).waitFor();
  await page.evaluate(() =>
    Promise.all([...document.querySelectorAll('.identity img')].map((i) => i.decode())),
  );
  assert.equal(await page.locator('.identity img').count(), 2);
  assert.equal(
    await page.locator('.categories .chosen').evaluate((el) => getComputedStyle(el).color),
    'rgb(0, 0, 0)',
  );
  const details = page.getByRole('button', { name: 'Ver detalles de ' + product.name });
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate((w) => {
      document.documentElement.dataset.theme = w % 3 ? 'dark' : 'light';
    }, width);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await details.click();
    await page.getByRole('dialog').getByText(product.name).waitFor();
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(events, [{ code }, { code, productId: product.id }]);
  const add = async () => {
    await page.getByRole('button', { name: 'Agregar ' + product.name }).click();
    await page.locator('.foot button').click();
  };
  const place = async () => {
    await add();
    await page.getByRole('button', { name: 'Enviar pedido' }).click();
    await page.getByText('Esperando confirmación de la tienda').waitFor();
    await page.getByText('Volver al catálogo').click();
  };
  await place();
  await place();
  assert.equal(orders.size, 2);
  await add();
  assert(reused);
  await page.getByText(profile.description).waitFor();
  shop = { ...active, status: 'grace' }; // Even an inconsistent stale payload is hidden.
  socket.send('changed');
  await page.getByText('La tienda pausó los pedidos', { exact: true }).waitFor();
  assert.equal(await page.locator('dialog[open],.cover,.logo,.shelves,.foot').count(), 0);
  assert.equal(await page.getByText(profile.description).count(), 0);
  assert.deepEqual(events, [{ code }, { code, productId: product.id }]);
  domain = { code, redirect: true };
  shop = { open: false, products: [], status: 'expired' };
  await page.reload();
  await page.getByText('Esperando confirmación de la tienda').waitFor();
  assert.equal(new URL(page.url()).origin, origin);
  await page.locator('summary').click();
  const first = [...orders.keys()][0].slice(0, 8).toUpperCase();
  await page.getByRole('button', { name: 'Pedido ' + first }).click();
  await page.getByRole('heading', { name: 'Pedido ' + first }).waitFor();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForURL(fallback);
  await page.getByText('La tienda pausó los pedidos', { exact: true }).waitFor();
  shop = {
    ...active,
    profile: { color: 'red', logo: 'https://invalid.example/track', cover: 'data:image/svg+xml,x' },
  };
  await page.getByText('Actualizar catálogo').click();
  await details.waitFor();
  assert.equal(await page.locator('.cover,.logo').count(), 0);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log(
    'Wallet Plus OK · 5 anchos, 2 temas, eventos deduplicados, 2 pedidos, gracia, seguimiento, redirección y reactivación.',
  );
} finally {
  await browser.close();
}
