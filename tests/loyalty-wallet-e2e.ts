// cargo build --locked --manifest-path backend/Cargo.toml
// bun --no-env-file tests/loyalty-wallet-e2e.ts
// Exercise the actual Rust POS, private Wallet and hosted session adapter on loopback.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { rustBridge } from '../scripts/rust-bridge';
import { walletCookie } from '../scripts/wallet-session';
import { walletOrigin } from '../src/wallet-origins';

const samplesDir = process.env.POINT_SAMPLES_DIR;
for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
const base = mkdtempSync(join(tmpdir(), 'cobrario-loyalty-wallet-'));
const token = randomBytes(32).toString('hex');
const api = Bun.spawn([resolve(import.meta.dir, '../backend/target/debug/point-api')], {
  env: {
    POINT_API_DB: join(base, 'cuentas.sqlite'),
    POINT_API_TOKEN: token,
    POINT_API_PORT: '0',
    POINT_TRIALS: '1',
    POINT_COUPON_ADMIN: 'synthetic-local',
    POINT_PARENT_PIPE: '1',
    TZ: 'America/Mexico_City',
  },
  stdin: 'pipe',
  stdout: 'pipe',
  stderr: 'inherit',
});
try {
  const first = await api.stdout.getReader().read();
  const port = Number(new TextDecoder().decode(first.value).match(/127\.0\.0\.1:(\d+)/)?.[1]);
  assert(port, 'No se inició la API de prueba.');
  const gateway = rustBridge(port, token, true);
  let staff = '';
  async function call(route: string, data: object) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/' + route, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        ...(staff && route.startsWith('pos/') ? { 'X-Point-Session': staff } : {}),
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    assert.equal(response.status, 200, route + ' HTTP ' + response.status);
    return response.json();
  }
  const pos = (path: string, data: object) => call('pos/' + path, { requestId: randomUUID(), ...data });
  staff = (
    await call('pos/register', {
      tenant: 'el-pino',
      login: 'owner',
      password: randomUUID(),
      branchName: 'El Pino Centro',
      name: 'Ana',
    })
  ).session;
  const sessions = new Map<string, string>();
  async function mock(path: string, input: Record<string, unknown>, cookie = true) {
    const value = sessions.get(String(input.session));
    return gateway(
      new Request('https://local.invalid/mock/' + path, {
        method: 'POST',
        headers: {
          Origin: walletOrigin,
          'Content-Type': 'application/json',
          ...(value && cookie ? { Cookie: value } : {}),
        },
        body: JSON.stringify(input),
      }),
    );
  }
  async function buyer(name: string, phone: string, pin: string) {
    const { session } = await call('login', { name, phone, pin });
    const handle = randomBytes(32).toString('hex');
    sessions.set(handle, walletCookie(handle, session).split(';')[0]);
    const page = await mock('read', { session: handle });
    assert.equal(page.status, 200);
    return page.json();
  }
  const owner = await buyer('Lupita', '5567890123', '470268');
  const shopper = await buyer('Daniel', '5567890124', '470269');
  const guest = await buyer('Julia', '5567890125', '470270');
  assert.equal((await mock('loyalty', { session: owner.session, action: 'list' }, false)).status, 401);
  const quote = await call('pos/subscription/quote', { plan: 'Plus', code: '' });
  await pos('subscription/activate', { plan: 'Plus', code: '', due: quote.due, months: quote.months });
  const box = 'Caja';
  const { shiftId } = await pos('tills', { box, action: 'open', amount: 0 });
  const lines = [];
  for (const [name, price, stock, qty] of [
    ['Pan integral', 2300, 18, 2],
    ['Leche entera', 2400, 1, 1],
    ['Leche deslactosada', 2500, 18, 0],
  ] as const) {
    const { id } = await pos('products', {
      name,
      price,
      stock,
      cost: 500,
      code: 'P' + price,
      category: 'Despensa',
    });
    if (qty) lines.push({ id, qty, price });
  }
  await call('pos/settings', {
    version: 0,
    open: true,
    pickup: 'Mostrador · El Pino Centro',
    hidden: [],
  });
  const { code } = await call('pos/publish', {});
  const { token: walletToken } = await call('pos/resolve', { value: owner.profile.code });
  const ticket = await pos('sales', {
    box,
    shiftId,
    walletToken,
    lines,
    payments: { Efectivo: 7000 },
    received: 7000,
  });
  const read = async (session: string) => (await mock('read', { session })).json();
  const privateCall = async (session: string, action: string, data: object = {}, expected = 200) => {
    const response = await mock('loyalty', { session, action, ...data });
    assert.equal(response.status, expected, action);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    return response.json();
  };
  const b = await privateCall(owner.session, 'repeat', { ticket: ticket.ref });
  assert.equal(b.products.length, 2);
  await privateCall(shopper.session, 'review', { key: b.key }, 404);
  const shared = await mock('share-cart', { code, lines: [lines[0]] });
  assert.equal(shared.status, 200);
  const { key } = await shared.json();
  const publicView = await privateCall(shopper.session, 'review', { key });
  assert.doesNotMatch(JSON.stringify(publicView), /Lupita|phone|cost|PW1|PT1/);
  assert.equal(publicView.items.length, 1);
  assert.equal((await privateCall(owner.session, 'orders')).entries[0].status, null);
  if (process.argv.includes('--browser')) {
    const root = 'dist/wallet-rust/browser/';
    const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true }));
    assert(files.has('index.html'), 'Primero compila Wallet con build:wallet:rust');
    let lost = false;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (
          req.method === 'POST' &&
          req.headers.get('origin') === server.url.origin &&
          [
            '/mock/loyalty',
            '/mock/read',
            '/mock/share-cart',
            '/mock/store',
            '/mock/store-event',
          ].includes(path)
        ) {
          const input = await req.json();
          if (!sessions.has(input.session) && !input.code) return new Response(null, { status: 401 });
          const res = await mock(path.slice(6), input);
          if (input.action === 'checkout' && !lost && res.ok) {
            lost = true;
            return Response.json(null, { status: 503 });
          }
          return res;
        }
        const file = path.slice(1) || 'index.html';
        if (!files.has(file)) return new Response(null, { status: 404 });
        const asset = Bun.file(root + file);
        if (!file.endsWith('.js')) return new Response(asset);
        return new Response((await asset.text()).replaceAll('4303', String(server.port)), {
          headers: { 'Content-Type': 'application/javascript' },
        });
      },
    });
    try {
      const child = Bun.spawn(['node', 'tests/loyalty-wallet.cjs', server.url.origin], {
        env: { ...process.env, POINT_SAMPLES_DIR: samplesDir ?? '' },
        stdin: 'pipe',
        stdout: 'inherit',
        stderr: 'inherit',
      });
      child.stdin.write(JSON.stringify({ owner: await read(owner.session), shopper, code }));
      child.stdin.end();
      assert.equal(await child.exited, 0);
      assert(lost);
      const orders = (await privateCall(shopper.session, 'orders')).entries;
      assert.equal(orders.length, 1);
      assert.equal(orders[0].total, 7100);
      assert.equal(orders[0].repeated, true);
      await privateCall(guest.session, 'review', { key: orders[0].key }, 404);
      const auth = await privateCall(owner.session, 'list');
      assert(auth.grants[0].revoked);
      await privateCall(shopper.session, 'pass', { id: auth.grants[0].id, kind: 'purchase' }, 409);
      assert.equal((await read(shopper.session)).tickets.length, 0);
      console.log(
        'OK · Caja real local, sesión protegida, carrito compartido, respuesta perdida, pedido único, revocación.',
      );
    } finally {
      server.stop(true);
    }
  }
  console.log('OK · Autorización privada y catálogo público sin credenciales cruzadas.');
} finally {
  if (api.exitCode === null) api.kill();
  await api.exited;
  rmSync(base, { recursive: true, force: true });
}
