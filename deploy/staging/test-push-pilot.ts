// Single live staging order. Before invoking, the operator must confirm a
// read-only count of zero devices and zero pending messages for this tenant.
// Only the new order can be cancelled. Never log secrets or response bodies.
import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, type BrowserContext, type Page } from 'playwright-core';

const tenant = 'la-veracruzana';
const storeName = 'La Veracruzana';
const shop = 'https://laveracruzana.cobrario.com';
const caja = 'https://caja.cobrario.com';
const api = 'https://api.cobrario.com';
const project = 'cobrario-staging';
const fis = 'https://firebaseinstallations.googleapis.com/v1/projects/' + project + '/installations';
const reg = 'https://fcmregistrations.googleapis.com/v1/projects/' + project + '/registrations';
const unique = /^[a-f0-9]{32}$/;
const check = (condition: unknown) => {
  if (!condition) throw Error();
};
let phase = 'confirmación previa';

function credentials() {
  const path = resolve(import.meta.dir, '../../.tools/point-staging/hosted/la-veracruzana.json');
  check(realpathSync(path) === path);
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    check(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o077) && stat.size < 4096);
    const account = JSON.parse(readFileSync(file, 'utf8'));
    check(account.tenant === tenant && account.login && account.password);
    return { tenant, login: account.login, password: account.password };
  } finally {
    closeSync(file);
  }
}

async function get(url: string, headers: Record<string, string> = {}, data?: object) {
  const res = await fetch(url, {
    method: data ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
    headers: data ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!res.ok) console.log('HTTP', res.status);
  check(res.status === 200);
  return res;
}

async function staging() {
  const status = await (await get(api + '/readyz')).json();
  check(status?.service === 'point-api' && status.environment === 'staging' && status.ready === true);
}

type Item = {
  id: number;
  name: string;
  stock: number;
  min: number;
  pickupHeld: number;
  price: number;
  offers?: unknown[];
};
const publicApi = async (route: 'store-domain' | 'store' | 'track', data: object) => {
  const res = await get(api + '/mock/' + route, { Origin: shop }, data);
  check(
    res.headers.get('access-control-allow-origin') === shop &&
      !res.headers.has('access-control-allow-credentials'),
  );
  return res.json();
};

async function run() {
  check(Bun.argv.length === 3 && Bun.argv[2] === '--empty-recipients-verified');
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
  process.umask(0o077);
  phase = 'HTTPS y staging';
  await staging();
  for (const url of [shop, caja]) {
    const html = await (await get(url + '/')).text();
    check(html.includes('<title>Staging · '));
  }
  const { code } = await publicApi('store-domain', {});
  check(unique.test(code));
  const catalog = async () => {
    const data = await publicApi('store', { code });
    check(data.open && data.name === storeName && Array.isArray(data.products));
    return data.products as Item[];
  };
  const headers: Record<string, string> = { Origin: caja };
  const pos = async (
    path: 'me' | 'subscription' | 'snapshot' | 'push' | 'push/disable' | 'order-status' | 'logout',
    data?: object,
  ) => {
    check(headers.Cookie);
    const result = await get(api + '/api/pos/' + path, headers, data);
    if (path === 'logout') check(/Max-Age=0\b/.test(result.headers.get('set-cookie') ?? ''));
    return result.json();
  };
  const dir = mkdtempSync(join(tmpdir(), 'cobrario-push-pilot-'));
  let browser: BrowserContext | undefined, page: Page | undefined;
  let candidate: Item | undefined;
  let initialStock = 0;
  let before: any;
  let orderId = '';
  let canOrder = false;
  let sentAt = 0;
  let active = false;
  let fid = '',
    registered = '',
    removed = false;
  let cleanupOk = true;
  const isOurs = (order: any) =>
    order &&
    order.id === orderId &&
    order.channel === 'Tienda en línea' &&
    order.lines?.length === 1 &&
    order.lines[0].id === candidate?.id &&
    order.lines[0].qty === 1 &&
    order.lines[0].price === candidate?.price;
  const tracked = () => publicApi('track', { code, id: orderId });
  const inventory = async () => (await pos('snapshot')).branch;
  const stock = async () => (await catalog()).find((p) => p.id === candidate?.id)?.stock;
  const readSession = async () => {
    const cookies = (await browser!.cookies([api + '/api/pos/me'])).filter((c) =>
      /^point_pos_[a-f0-9]{32}$/.test(c.name),
    );
    check(cookies.length === 1);
    const c = cookies[0];
    check(
      c.secure &&
        c.httpOnly &&
        c.domain === 'api.cobrario.com' &&
        c.path === '/api/pos/' &&
        /^[0-9a-f]{64}$/.test(c.value),
    );
    headers.Cookie = c.name + '=' + c.value;
    headers['X-Point-Binding'] = c.name.slice('point_pos_'.length);
  };
  try {
    phase = 'perfil temporal';
    const dns = [
      'caja.cobrario.com',
      'laveracruzana.cobrario.com',
      'api.cobrario.com',
      'firebaseinstallations.googleapis.com',
      'fcmregistrations.googleapis.com',
      'fcm.googleapis.com',
      'android.clients.google.com',
      'mtalk.google.com',
      '*.mtalk.google.com',
    ];
    browser = await chromium.launchPersistentContext(join(dir, 'profile'), {
      channel: 'chrome',
      headless: true,
      ignoreDefaultArgs: ['--disable-background-networking'],
      env: { HOME: dir, TMPDIR: dir, LANG: 'en_US.UTF-8', PATH: process.env.PATH ?? '' },
      args: [
        '--no-proxy-server',
        '--disable-quic',
        '--disable-component-update',
        '--host-resolver-rules=' + dns.map((name) => 'EXCLUDE ' + name).join(',') + ',MAP * ~NOTFOUND',
      ],
    });
    browser.setDefaultTimeout(20000);
    await browser.grantPermissions(['notifications'], { origin: caja });
    await browser.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin === shop || origin === caja)
        return req.method() === 'GET' ? route.continue() : route.abort();
      if (origin === api) {
        if (req.method() === 'GET' || req.method() === 'OPTIONS') return route.continue();
        if (req.method() !== 'POST') return route.abort();
        if (
          [
            '/api/pos/login',
            '/api/pos/identity',
            '/api/pos/logout',
            '/api/pos/push/enable',
            '/api/pos/push/disable',
            '/mock/store-domain',
            '/mock/store',
            '/mock/store-event',
            '/mock/track',
          ].includes(pathname)
        )
          return route.continue();
        if (
          pathname === '/mock/place' &&
          canOrder &&
          !orderId &&
          req
            .frame()
            .url()
            .startsWith(shop + '/')
        ) {
          canOrder = false;
          const data = req.postDataJSON();
          if (
            !unique.test(data?.id) ||
            data.code !== code ||
            data.channel !== 'Tienda en línea' ||
            data.lines?.length !== 1 ||
            data.lines[0].id !== candidate?.id ||
            data.lines[0].price !== candidate?.price ||
            data.lines[0].qty !== 1
          )
            return route.abort();
          const existing = await publicApi('track', { code, id: data.id }).catch(() => undefined);
          if (existing !== null) return route.abort();
          orderId = data.id;
          sentAt = Date.now();
          return route.continue();
        }
        return route.abort();
      }
      if (req.method() === 'POST' && (req.url() === fis || req.url() === reg)) return route.continue();
      if (req.method() === 'DELETE' && fid && req.url() === reg + '/' + fid) return route.continue();
      return route.abort();
    });
    page = browser.pages()[0];
    page.on('response', async (res) => {
      if (!res.ok()) return;
      if (res.url() === fis) fid = (await res.json().catch(() => null))?.fid;
      if (res.url() === reg) registered = (await res.json().catch(() => null))?.name?.split('/').at(-1);
      if (fid && res.url() === reg + '/' + fid && res.request().method() === 'DELETE') removed = true;
    });
    phase = 'acceso del propietario';
    await page.goto(caja + '/');
    check(new URL(page.url()).origin === caja);
    for (const [name, value] of Object.entries(credentials()))
      await page
        .locator('.pos-entry [name="' + name + '"]')
        .first()
        .fill(value);
    await page.locator('.pos-entry .primary').first().click();
    await page.locator('[data-pos-sync]').waitFor();
    await readSession();
    phase = 'comercio, inventario y estado inicial de avisos';
    const me = await pos('me'),
      plan = await pos('subscription'),
      push = await pos('push');
    check(
      me.scope.tenant === tenant &&
        me.scope.role === 'owner' &&
        plan.sandbox === true &&
        !plan.superAdmin,
    );
    const baseline = push.used;
    check(
      !push.enabled &&
        Number.isSafeInteger(baseline) &&
        baseline >= 0 &&
        baseline < push.limit &&
        push.plan === 'Plus' &&
        push.clients?.web?.projectId === project,
    );
    before = await inventory();
    check(
      before.name === storeName &&
        before.remoteId === me.scope.branch &&
        before.storefront.code === code &&
        before.storefront.open,
    );
    candidate = (await catalog())
      .filter((p) => {
        const physical = before.products.find((v: Item) => v.id === p.id);
        return (
          physical &&
          p.stock >= 20 &&
          p.stock > physical.min + 5 &&
          physical.stock === p.stock &&
          physical.pickupHeld === 0 &&
          physical.price === p.price &&
          !p.offers?.length
        );
      })
      .sort((a, b) => b.stock - a.stock)[0];
    check(candidate);
    initialStock = candidate.stock;
    const buyer = await browser.newPage();
    await buyer.goto(shop + '/');
    await buyer.getByRole('heading', { name: storeName, exact: true }).waitFor();
    await buyer.getByRole('button', { name: 'Agregar ' + candidate.name, exact: true }).click();
    await buyer.locator('.foot button').click();
    const confirm = buyer.getByRole('button', { name: 'Enviar pedido', exact: true });
    await confirm.waitFor();
    console.log(
      'OK · Staging, comercio, alias y catálogo. Sin receptores previos. Stock disponible',
      initialStock,
    );
    phase = 'alta de la instalación temporal';
    await page.goto(caja + '/#ajustes');
    await page.getByRole('button', { name: 'Planes y suscripción', exact: true }).first().click();
    const panel = page.locator('point-push');
    const enroll = page.waitForResponse(
      (res) => res.url() === api + '/api/pos/push/enable' && res.request().method() === 'POST',
      { timeout: 26000 },
    );
    await panel.getByRole('button', { name: /^Activar avisos/ }).click();
    active = true;
    const result = await enroll;
    await panel.getByText(/Avisos activos durante/).waitFor();
    check(
      result.ok() &&
        /^[A-Za-z0-9_-]{22}$/.test(fid) &&
        fid === registered &&
        result.request().postDataJSON().fid === fid,
    );
    const status = await pos('push');
    check(status.enabled && status.used === baseline);
    const worker = browser.serviceWorkers().find((w) => w.url() === caja + '/firebase-messaging-sw.js');
    check(worker);
    await worker!.evaluate(() => {
      const scope = globalThis as any;
      scope.receipts = [];
      scope.addEventListener('push', (e: any) => {
        const data = e.data?.json()?.data;
        if (data?.kind === 'order' && /^\d{1,20}$/.test(data.delivery))
          scope.receipts.push(data.delivery);
      });
    });
    console.log('OK · Alta de un receptor temporal mediante Firebase y Caja.');
    phase = 'pedido de una unidad';
    await staging();
    check((await stock()) === initialStock);
    // Allow the new registration to propagate before publishing, and keep
    // the worker running for the first automatic 60 s provider retry.
    await Bun.sleep(8000);
    canOrder = true;
    await confirm.click();
    await buyer.getByText('Esperando confirmación de la tienda').waitFor();
    check(orderId && unique.test(orderId));
    const order = await tracked();
    check(isOurs(order) && order.status === 'Nuevo' && (await stock()) === initialStock - 1);
    phase = 'recepción del aviso emitido por staging';
    let visible = false;
    let received = 0;
    while (Date.now() - sentAt < 100000) {
      const receipts: string[] = await worker!.evaluate(() => (globalThis as any).receipts);
      received = receipts.length;
      if (received === 1) {
        visible = await page.evaluate(async (id) => {
          const sw = (await navigator.serviceWorker.getRegistrations()).find((r) =>
            r.active?.scriptURL.endsWith('/firebase-messaging-sw.js'),
          );
          const entries = await sw?.getNotifications({ tag: 'cobrario-' + id });
          if (
            entries?.length !== 1 ||
            entries[0].title !== 'Cobrario' ||
            !entries[0].body.includes('Nuevo pedido')
          )
            return false;
          entries[0].close();
          return true;
        }, receipts[0]);
        if (visible) break;
      }
      await Bun.sleep(250);
    }
    const after = await pos('push');
    console.log(
      'Avisos observados',
      received,
      'visible',
      visible,
      'diferencia de cupo',
      after.used - baseline,
      'alta vigente',
      after.enabled,
    );
    check(visible && received === 1 && after.used === baseline + 1);
    console.log(
      'OK · Un aviso del VPS confirmado por evento push y por Chrome en',
      Date.now() - sentAt,
      'ms. Cupo usado 1.',
    );
  } finally {
    canOrder = false;
    const cleanup = async (name: string, operation: () => Promise<void>) => {
      for (let trial = 0; trial < 3; trial++) {
        try {
          await operation();
          console.log('OK · ' + name);
          return;
        } catch {
          await Bun.sleep(600);
        }
      }
      cleanupOk = false;
      console.error('Sin confirmar · ' + name);
    };
    if (!headers.Cookie && browser) await readSession().catch(() => {});
    if (orderId)
      await cleanup(
        'Pedido propio cancelado. Existencias originales y pedidos anteriores intactos.',
        async () => {
          const order = await tracked();
          check(isOurs(order) && ['Nuevo', 'Cancelado'].includes(order.status));
          if (order.status === 'Nuevo') await pos('order-status', { id: orderId, status: 'Cancelado' });
          check((await tracked()).status === 'Cancelado' && (await stock()) === initialStock);
          const after = await inventory();
          check(after.products.find((p: Item) => p.id === candidate?.id)?.stock === initialStock);
          check(
            before.customerOrders.every((old: any) =>
              after.customerOrders.some(
                (o: any) => o.externalId === old.externalId && o.status === old.status,
              ),
            ),
          );
        },
      );
    if (active && page) {
      const off = page.locator('point-push').getByRole('button', { name: /^Desactivar avisos/ });
      if (await off.isVisible().catch(() => false)) {
        await off.click({ timeout: 3500 }).catch(() => {});
        await page
          .locator('point-push')
          .getByText(/Avisos desactivados/)
          .waitFor({ timeout: 10000 })
          .catch(() => {});
      }
      await cleanup('Receptor desactivado en staging.', async () => {
        if ((await pos('push')).enabled) await pos('push/disable', {});
        check(!(await pos('push')).enabled);
      });
      if (registered) await cleanup('Inscripción eliminada en Firebase.', async () => check(removed));
    }
    if (headers.Cookie)
      await cleanup('Sesión temporal cerrada.', async () => {
        await pos('logout', {});
      });
    await browser?.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
  phase = 'cierre de la prueba';
  check(cleanupOk);
  console.log('OK · Prueba terminada y perfil temporal eliminado.');
}

run().catch(() => {
  console.error('Prueba detenida en la fase de ' + phase + '.');
  process.exitCode = 1;
});
