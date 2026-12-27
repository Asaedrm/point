// Explicit live test. Only the FID created in this fresh Chrome profile may
// receive one message. The POS API, database, hostname and TLS all stay local.
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { startApi } from './point-api';
import { rustBridge } from './rust-bridge';
import { liveBridge } from './live';
import { firebase } from './fcm';

const project = 'cobrario-staging';
const caja = 'https://caja.cobrario.com';
const apiOrigin = 'https://api.cobrario.com';
const fis = 'https://firebaseinstallations.googleapis.com';
const reg = 'https://fcmregistrations.googleapis.com';
const send = 'https://fcm.googleapis.com/v1/projects/' + project + '/messages:send';
const oauth = 'https://oauth2.googleapis.com/token';
const uid = () => crypto.randomUUID().replaceAll('-', '');
const check = (condition: unknown) => {
  if (!condition) throw Error();
};
let phase = 'inicio';
async function test() {
  if (Bun.argv.length !== 3 || Bun.argv[2] !== '--one-ephemeral-recipient') throw Error();
  for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
  process.umask(0o077);
  phase = 'configuración privada del proyecto';
  const root = 'dist/staging/point/browser';
  check((await Bun.file(join(root, 'index.html')).text()).includes('<title>Staging · '));
  const web = '.tools/point-staging/firebase-web.env';
  const sender = '.tools/point-staging/fcm-sender.json';
  for (const path of [web, sender]) {
    const stat = lstatSync(path);
    check(stat.isFile() && !(stat.mode & 0o077) && stat.size < 32768);
  }
  const cfg = parseEnv(readFileSync(web, 'utf8')).POINT_FCM_WEB;
  check(cfg && JSON.parse(cfg).projectId === project);
  process.env.POINT_FCM_WEB = cfg;
  process.env.POINT_FCM_SERVICE_FILE = sender;
  check(firebase(process.env)?.clients.web?.projectId === project);
  process.env.POINT_RELEASE = '1';
  const dir = mkdtempSync(join(tmpdir(), 'cobrario-fcm-'));
  let child: Awaited<ReturnType<typeof startApi>> | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let browser: BrowserContext | undefined;
  let page: Page | undefined;
  const shutdown = new AbortController();
  const originalFetch = globalThis.fetch;
  let authorized = '';
  let clicked = false;
  let removed = false;
  let disabled = false;
  try {
    phase = 'TLS de prueba y API temporal';
    const key = join(dir, 'private.pem');
    const cert = join(dir, 'certificate.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-new',
        '-x509',
        '-nodes',
        '-newkey',
        'rsa:2048',
        '-days',
        '1',
        '-subj',
        '/CN=*.cobrario.com',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    const spki = createHash('sha256')
      .update(new X509Certificate(readFileSync(cert)).publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64');
    child = await startApi({ database: join(dir, 'local.sqlite'), trialAdmin: 'isolated' });
    const port = Number(child.env.POINT_API_PORT);
    const loopback = 'http://127.0.0.1:' + port;
    const secret = child.env.POINT_API_TOKEN;
    let session = '';
    let attempts = 0;
    let accepted = false;
    let delivery = '';
    // This guard also prevents retries after ambiguous network failures.
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.startsWith(loopback + '/')) return originalFetch(url, init);
      check(authorized && init?.method === 'POST' && init.redirect === 'error');
      if (url === oauth) {
        const result = await originalFetch(url, init);
        console.log('OAuth', result.status);
        return result;
      }
      check(url === send && attempts === 0);
      const { message } = JSON.parse(String(init?.body));
      check(message?.fid === authorized && message?.data?.kind === 'order');
      check(!message.topic && !message.condition && !message.token && message.webpush);
      delivery = message.data.delivery;
      check(/^\d+$/.test(delivery));
      attempts++;
      const result = await originalFetch(url, init);
      const receipt = await result
        .clone()
        .json()
        .catch(() => null);
      accepted = result.ok && !!receipt?.name;
      console.log('FCM HTTP v1', result.status, accepted ? 'aceptado' : 'rechazado');
      return result;
    }) as typeof fetch;
    const bridge = rustBridge(port, secret, true, shutdown.signal);
    const live = liveBridge(port, secret, true);
    const post = async (action: string, data: object) => {
      const result = await originalFetch(loopback + '/v1/' + action, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + secret,
          'Content-Type': 'application/json',
          ...(session ? { 'X-Point-Session': session } : {}),
        },
        body: JSON.stringify(data),
      });
      if (!result.ok) console.log(action, result.status);
      check(result.ok);
      return result.json();
    };
    const creds = { tenant: 'aviso-' + uid().slice(0, 8), login: 'prueba', password: uid() };
    session = (await post('pos/register', { ...creds, name: 'Pruebas', branchName: 'Café Centro' }))
      .session;
    const offer = await post('pos/subscription/quote', { plan: 'Plus', code: '' });
    await post('pos/subscription/activate', {
      requestId: uid(),
      plan: 'Plus',
      code: '',
      months: offer.months,
      due: offer.due,
    });
    const product = await post('pos/products', {
      requestId: uid(),
      name: 'Café',
      code: 'CAF001',
      category: 'Café',
      price: 7500,
      cost: 4000,
      stock: 4,
    });
    await post('pos/settings', { version: 0, pickup: 'Mostrador', open: true, hidden: [] });
    const pub = await post('pos/publish', {});
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls: { key: Bun.file(key), cert: Bun.file(cert) },
      websocket: live.websocket,
      async fetch(req, s) {
        const { origin, pathname } = new URL(req.url);
        if (origin === apiOrigin) {
          if (pathname === '/api/pos/live') return live.upgrade(req, s);
          return bridge(req);
        }
        if (origin !== caja || !/^\/[a-zA-Z0-9_./-]*$/.test(pathname) || pathname.includes('..'))
          return new Response(null, { status: 404 });
        const file = Bun.file(root + (pathname === '/' ? '/index.html' : pathname));
        return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
      },
    });
    phase = 'Chrome efímero';
    const dns = [
      'MAP *.cobrario.com 127.0.0.1:' + server.port,
      'EXCLUDE firebaseinstallations.googleapis.com',
      'EXCLUDE fcmregistrations.googleapis.com',
      'EXCLUDE fcm.googleapis.com',
      'EXCLUDE android.clients.google.com',
      'EXCLUDE mtalk.google.com',
      'EXCLUDE *.mtalk.google.com',
      'MAP * ~NOTFOUND',
    ];
    browser = await chromium.launchPersistentContext(join(dir, 'chrome'), {
      channel: 'chrome',
      headless: true,
      env: { PATH: process.env.PATH ?? '', HOME: dir, TMPDIR: dir, LANG: 'en_US.UTF-8' },
      ignoreDefaultArgs: ['--disable-background-networking'],
      args: [
        '--no-proxy-server',
        '--disable-quic',
        '--disable-component-update',
        '--ignore-certificate-errors-spki-list=' + spki,
        '--host-resolver-rules=' + dns.join(','),
      ],
    });
    await browser.grantPermissions(['notifications'], { origin: caja });
    const installations = '/v1/projects/' + project + '/installations';
    const registrations = '/v1/projects/' + project + '/registrations';
    let created = '';
    let registered = '';
    let confirmed = '';
    await browser.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin === caja || origin === apiOrigin) return route.continue();
      const isInstall = origin === fis && pathname === installations && req.method() === 'POST';
      const isRegister = origin === reg && pathname === registrations && req.method() === 'POST';
      const isDelete =
        origin === reg && pathname === registrations + '/' + created && req.method() === 'DELETE';
      if (!isInstall && !isRegister && !isDelete) return route.abort();
      return route.continue();
    });
    page = browser.pages()[0];
    page.setDefaultTimeout(25000);
    page.on('response', async (res) => {
      const { origin, pathname } = new URL(res.url());
      if (origin !== fis && origin !== reg && pathname !== '/api/pos/push/enable') return;
      const method = res.request().method();
      console.log(
        origin === fis ? 'Instalación' : origin === reg ? 'Registro FCM' : 'Inscripción en Caja',
        method,
        res.status(),
      );
      if (!res.ok()) return;
      const data = await res.json().catch(() => null);
      if (origin === fis && method === 'POST') created = data?.fid;
      if (origin === reg && method === 'POST') registered = data?.name?.split('/').at(-1);
      if (origin === reg && method === 'DELETE') removed = true;
      if (origin === apiOrigin && method === 'POST' && data?.enabled)
        confirmed = res.request().postDataJSON().fid;
    });
    page.on('requestfailed', (req) => {
      const { origin } = new URL(req.url());
      if (origin === fis || origin === reg) {
        const why = req.failure()?.errorText ?? '';
        console.log('Registro interrumpido', /^net::ERR_[A-Z_]+$/.test(why) ? why : 'sin respuesta');
      }
    });
    phase = 'inicio de sesión local';
    await page.goto(caja);
    for (const [name, value] of Object.entries(creds))
      await page
        .locator('.pos-entry [name="' + name + '"]')
        .first()
        .fill(value);
    await page.locator('.pos-entry .primary').first().click();
    await page.locator('[data-pos-sync]').waitFor();
    await page.goto(caja + '/#ajustes');
    await page.getByRole('button', { name: 'Planes y suscripción', exact: true }).first().click();
    const panel = page.locator('point-push');
    phase = 'permiso e inscripción con Firebase';
    await panel.getByText('0 de 12000 este mes').waitFor();
    await panel.getByRole('button', { name: /^Activar avisos/ }).click();
    clicked = true;
    await panel
      .getByText(/Avisos activos durante|No se pudo guardar|permite las notificaciones/)
      .waitFor();
    if (!(await panel.getByText(/Avisos activos durante/).isVisible())) throw Error();
    check(/^[a-zA-Z0-9_-]{22}$/.test(created) && created === registered && registered === confirmed);
    console.log('Identificador verificado en instalación, registro y sesión temporal.');
    const worker = browser.serviceWorkers().find((w) => w.url() === caja + '/firebase-messaging-sw.js');
    check(worker);
    await worker!.evaluate(() => {
      const scope = globalThis as any;
      scope.addEventListener('push', (ev: any) => {
        const data = ev.data?.json()?.data;
        if (data?.kind === 'order') scope.observedDelivery = data.delivery;
      });
    });
    phase = 'pedido local';
    authorized = created;
    const order = await post('place', {
      code: pub.code,
      id: uid(),
      channel: 'Tienda en línea',
      lines: [{ id: product.id, qty: 1, price: 7500 }],
    });
    check(order.status === 'Nuevo');
    const start = Date.now();
    phase = 'entrega del aviso en Chrome';
    let received = false;
    let visible = false;
    while (Date.now() - start < 48000) {
      await Bun.sleep(400);
      if (!delivery) continue;
      received ||= await worker!
        .evaluate((id) => (globalThis as any).observedDelivery === id, delivery)
        .catch(() => false);
      visible ||= await page.evaluate(async (id) => {
        const sw = (await navigator.serviceWorker.getRegistrations()).find((item) =>
          item.active?.scriptURL.endsWith('/firebase-messaging-sw.js'),
        );
        const notifications = await sw?.getNotifications({ tag: 'cobrario-' + id });
        if (notifications?.length !== 1 || notifications[0].title !== 'Cobrario') return false;
        notifications[0].close();
        return true;
      }, delivery);
      if (accepted && received && visible) break;
    }
    console.log('Notificación en Chrome', { received, visible, milliseconds: Date.now() - start });
    check(attempts === 1 && accepted && received && visible);
    phase = 'baja del dispositivo';
  } finally {
    shutdown.abort();
    authorized = '';
    if (clicked && page) {
      const panel = page.locator('point-push');
      const off = panel.getByRole('button', { name: /^Desactivar avisos/ });
      if (await off.isVisible().catch(() => false)) {
        await off.click({ timeout: 3000 }).catch(() => {});
        disabled = await panel
          .getByText(/Avisos desactivados/)
          .waitFor({ timeout: 9000 })
          .then(
            () => true,
            () => false,
          );
      }
      console.log('Baja verificada', { api: disabled, firebase: removed });
    }
    await browser?.close().catch(() => {});
    server?.stop(true);
    child?.api.kill();
    if (child) await child.api.exited;
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
  check(disabled && removed);
  console.log('OK · Perfil y base de prueba eliminados.');
}

test().catch(() => {
  // Never log an exception containing a request, credential or installation.
  console.error('No se completó la comprobación en la fase de ' + phase + '.');
  process.exitCode = 1;
});
