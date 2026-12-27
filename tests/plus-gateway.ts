// Disposable Rust + Bun gateways. No staging accounts, real DNS or external services.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { startApi } from '../scripts/point-api';
import { rustBridge } from '../scripts/rust-bridge';
import { liveBridge } from '../scripts/live';
import { PNG } from 'pngjs';
process.umask(0o077);
for (const key of Object.keys(process.env)) if (key.startsWith('POINT_')) delete process.env[key];
process.env.POINT_STOREFRONT_DNS = '1';
const dir = mkdtempSync(join(tmpdir(), 'plus-gateway-'));
const database = join(dir, 'test.sqlite');
const { api, env } = await startApi({ database, trialAdmin: 'synthetic' });
const id = () => crypto.randomUUID().replaceAll('-', '');
const port = Number(env.POINT_API_PORT);
const token = env.POINT_API_TOKEN;
const gateway = rustBridge(port, token, true);
const live = liveBridge(port, token, true);
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  websocket: live.websocket,
  fetch(req, s) {
    return live.upgrade(req, s);
  },
});
const owner = async (tenant: string) => {
  const result = await fetch('http://127.0.0.1:' + port + '/v1/pos/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({
      tenant,
      login: 'ana',
      password: id(),
      name: 'Ana',
      branchName: 'Café del Centro',
    }),
  });
  assert.equal(result.status, 200);
  const { session } = await result.json();
  const pos = async (path: string, data?: object, status = 200) => {
    const res = await gateway(
      new Request('https://api.cobrario.com/api/pos/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Point-Client': 'flutter',
          'X-Point-Session': session,
        },
        body: data ? JSON.stringify(data) : undefined,
      }),
    );
    assert.equal(res.status, status, path);
    return res.json();
  };
  const activate = async (plan: string) => {
    const quote = await pos('subscription/quote', { plan, code: '' });
    return pos('subscription/activate', {
      plan,
      code: '',
      due: quote.due,
      months: quote.months,
      requestId: id(),
    });
  };
  return { pos, activate };
};
const call = async (slug: string, action: string, data: object, status = 200) => {
  const res = await gateway(
    new Request('https://api.cobrario.com/mock/' + action, {
      method: 'POST',
      headers: { Origin: 'https://' + slug + '.cobrario.com', 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  );
  assert.equal(res.status, status, action);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('access-control-allow-credentials'), null);
  return res.json();
};
try {
  const a = await owner('coffee-a'),
    b = await owner('coffee-b');
  await a.pos('publish', {}, 403);
  await b.activate('Pro');
  await b.pos('publish', {}, 403);
  await b.pos('shop/check', { slug: 'cafe' }, 403);
  const profile = {
    description: 'Café recién molido',
    color: '#1d5355',
    contact: '',
    hours: 'De 9 a 17 h',
    location: 'Plaza central',
    cover: '',
    logo: '',
  };
  const jpeg = await new Bun.Image(PNG.sync.write(new PNG({ width: 32, height: 32, fill: true })))
    .jpeg({ quality: 88 })
    .toBuffer();
  for (const c of [a, b]) {
    await c.activate('Plus');
    const p = await c.pos('products', {
      requestId: id(),
      code: 'ABC1',
      name: 'Café',
      category: 'Grano',
      price: 2300,
      cost: 1200,
      stock: 8,
    });
    await c.pos('settings', { version: 0, open: true, pickup: 'Mostrador', hidden: [] });
    const invalid = { ...profile, logo: 'data:image/jpeg;base64,AAAA' };
    await c.pos('shop/save', { version: 0, profile: invalid, slug: '' }, 400);
    const record = await c.pos('shop/save', {
      version: 0,
      profile: { ...profile, logo: 'data:image/jpeg;base64,' + jpeg.toString('base64') },
      slug: '',
    });
    assert.equal(record.status, 'unpublished');
    assert.equal((await call(record.slug, 'store', { code: record.code })).open, false);
    await c.pos('publish', {});
    const online = await c.pos('shop');
    assert.equal(online.url, 'https://' + record.slug + '.cobrario.com/');
    const view = await call(record.slug, 'store', { code: record.code });
    assert.equal(view.products[0].id, p.id);
    assert(view.profile.logo.startsWith('data:image/jpeg;base64,'));
    assert.equal(
      (await call(record.slug, 'store', { code: record.code, profileVersion: view.profileVersion }))
        .profile,
      undefined,
    );
  }
  const aa = await a.pos('shop'),
    bb = await b.pos('shop');
  assert.notEqual(aa.slug, bb.slug);
  assert.equal(aa.slug, 'cafedelcentro');
  for (const action of ['store', 'place', 'track', 'store-event'])
    await call(aa.slug, action, { code: bb.code }, 403);
  const closed = await new Promise<number>((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + server.port + '/api/pos/live', {
      headers: { Origin: 'https://' + aa.slug + '.cobrario.com' },
    });
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'store', code: bb.code }));
    ws.onmessage = () => reject(Error('Notificación de otra sucursal'));
    ws.onclose = (e) => resolve(e.code);
    ws.onerror = () => reject(Error('WS'));
  });
  assert.equal(closed, 4403);
  const renamed = await a.pos('shop/save', {
    version: aa.version,
    profile: aa.profile,
    slug: 'Café Pino',
  });
  assert.equal(renamed.slug, 'cafepino');
  assert.equal((await call(aa.slug, 'store-domain', {})).code, aa.code);
  assert.equal((await b.pos('shop/check', { slug: aa.slug })).available, false);
  const db = new Database(database, { readwrite: true });
  try {
    for (const days of [1, 32]) {
      db.query("UPDATE trial_subscriptions SET until_ms=? WHERE tenant='coffee-a'").run(
        Date.now() - days * 86400000,
      );
      const view = await call(aa.slug, 'store', { code: aa.code });
      assert.equal(view.status, days === 1 ? 'grace' : 'expired');
      assert.equal(view.profile, undefined);
      assert.deepEqual(view.products, []);
      assert.equal((await call(aa.slug, 'store-domain', {})).redirect, days > 30);
    }
  } finally {
    db.close();
  }
  await a.activate('Plus');
  assert.equal((await call(aa.slug, 'store', { code: aa.code })).profile.logo, aa.profile.logo);
  console.log(
    'OK · Esencial, Pro, Plus, imágenes, borrador, publicación, aislamiento HTTP y WS, nombres duplicados, cambio, QR anterior, gracia, vencimiento y reactivación.',
  );
} finally {
  server.stop(true);
  api.kill();
  await api.exited;
  rmSync(dir, { recursive: true, force: true });
}
