// Shared test fixture. Neither mode verifies ownership of phone numbers.
import { liveBridge } from './live';
import { rustBridge } from './rust-bridge';
import { pointOrigin, walletOrigin } from '../src/wallet-origins';
import { networkInterfaces } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  isWalletCode,
  gross,
  balances,
  type WalletTicket,
  type Profile,
  type Redemption,
} from '../wallet/src/types';
import { marketDemo } from './market-demo';
import { validPayments } from '../src/app/payments';
import { subtotal } from '../src/app/units';
import { phoneKey } from '../src/app/model';

const hosts = Object.entries(networkInterfaces())
  .sort(([a], [b]) => Number(b === 'en0') - Number(a === 'en0'))
  .flatMap(([, list]) => list ?? [])
  .filter(
    (i) =>
      i.family === 'IPv4' &&
      !i.internal &&
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
  );
const rust = process.env.POINT_MARKET_RUST === '1';
const address = rust ? undefined : hosts[0]?.address;
const port = rust ? 4303 : Number(process.env.POINT_WALLET_PORT || 4203);
const hosted = process.env.POINT_WALLET_HOSTED === '1';
const publicUrl = hosted ? walletOrigin + '/' : 'http://' + (address || 'localhost') + ':' + port + '/';
const file = process.env.POINT_WALLET_FILE || '.tools/wallet-demo.json';
const market = rust ? null : marketDemo(file + '.stores', publicUrl);
const apiPort = Number(process.env.POINT_API_PORT ?? 4300);
const apiToken = process.env.POINT_API_TOKEN ?? '';
if (rust && (hosted || !/^[a-f0-9]{64}$/i.test(apiToken))) {
  throw Error('Cobrario API requiere modo local y una credencial de servicio.');
}
const bridge = rust ? rustBridge(apiPort, apiToken) : undefined;
if (!rust) mkdirSync(dirname(file), { recursive: true });
const random = () => crypto.randomUUID().replaceAll('-', '');
type Account = {
  profile: Profile;
  pinHash?: string;
  session: string;
  bindings: Record<string, string>;
  tickets: WalletTicket[];
  scopes?: Record<string, string>;
  redemptions?: Redemption[];
};
function account(phone: string, name: string, demo = false): Account {
  return {
    profile: { name, phone, code: 'PW1' + random().slice(0, 20).toUpperCase(), demo },
    session: random(),
    bindings: {},
    tickets: [],
  };
}
const accounts: Account[] = rust ? [] : existsSync(file)
  ? JSON.parse(readFileSync(file, 'utf8'))
  : [account('525512345678', 'Valeria Torres', true)];
function save() {
  writeFileSync(file + '.tmp', JSON.stringify(accounts), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
if (!rust && !existsSync(file)) save();
const snapshot = ({ profile, tickets, session, redemptions }: Account) => ({
  profile,
  tickets,
  session,
  redemptions,
});
function cleanTicket(t: WalletTicket): WalletTicket {
  const str = (v: unknown) => typeof v === 'string' && v.trim() && v.length <= 100;
  const num = (v: number) => Number.isSafeInteger(v) && v >= 0;
  if (
    !t ||
    !/^PT1[A-F0-9]{32}$/.test(t.ref) ||
    !num(t.id) ||
    !num(t.at) ||
    t.at > 8640000000000000 ||
    ![t.shop, t.box, t.method].every(str) ||
    !num(t.credited) ||
    !Array.isArray(t.lines) ||
    !t.lines.length ||
    t.lines.length > 500 ||
    !t.lines.every(
      (l) =>
        str(l.name) &&
        (!l.unit || l.unit === 'kg' || l.unit === 'L') &&
        num(l.price) &&
        num(l.qty) &&
        l.qty > 0,
    ) ||
    !num(gross(t)) ||
    t.credited > gross(t)
  )
    throw Error();
  return {
    ref: t.ref,
    id: t.id,
    at: t.at,
    shop: t.shop,
    box: t.box,
    method: t.method,
    ...(t.payments && validPayments(t.payments, gross(t)) ? { payments: t.payments } : {}),
    received: num(t.received!) ? t.received : undefined,
    ...(num(t.layawayId!) && t.layawayId && num(t.deposit!) && t.deposit && t.deposit < gross(t)
      ? { layawayId: t.layawayId, deposit: t.deposit }
      : {}),
    ...(num(t.rewardStep!) && t.rewardStep && t.rewardStep <= 99999999
      ? { rewardStep: t.rewardStep }
      : {}),
    lines: t.lines.map(
      ({ name, qty, price, unit, regularPrice, activeQty, warrantyDays, warrantyTerms }) => ({
        name,
        qty,
        price,
        ...(unit ? { unit } : {}),
        ...(num(warrantyDays!) &&
        warrantyDays &&
        warrantyDays <= 1095 &&
        typeof warrantyTerms === 'string' &&
        warrantyTerms.length <= 160
          ? {
              warrantyDays,
              warrantyTerms,
              activeQty: t.returned ? 0 : num(activeQty!) && activeQty! <= qty ? activeQty : qty,
            }
          : {}),
        ...(num(regularPrice!) && regularPrice! > price && num(subtotal({ unit }, qty, regularPrice!))
          ? { regularPrice }
          : {}),
      }),
    ),
    credited: t.credited,
    returned: t.returned === true,
    ...(num(t.exchangeOf!) && num(t.allowance!)
      ? { exchangeOf: t.exchangeOf, allowance: t.allowance }
      : {}),
  };
}
const root = resolve(rust ? 'dist/wallet-rust/browser' : 'dist/wallet/browser');
const origins = hosted
  ? [pointOrigin, walletOrigin]
  : [
      'http://localhost:4200',
      'http://127.0.0.1:4200',
      'http://localhost:4201',
      'http://127.0.0.1:4201',
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
      publicUrl.slice(0, -1),
      'http://localhost:' + port,
      'http://127.0.0.1:' + port,
    ];
// Bound PIN verification work and writes to the single demo store.
const attempts = new Map<string, number>();
let windowStart = Date.now();
function permitted(key: string, limit: number) {
  if (Date.now() - windowStart >= 60000) {
    attempts.clear();
    windowStart = Date.now();
  }
  const count = (attempts.get(key) ?? 0) + 1;
  attempts.set(key, count);
  return count <= limit;
}
const walletOnly = [
  '/mock/demo',
  '/mock/read',
  '/mock/login',
  '/mock/store',
  '/mock/place',
  '/mock/track',
];
export async function respond(req: Request) {
  const path = new URL(req.url).pathname;
  if (bridge && (path.startsWith('/mock/') || path.startsWith('/api/pos/'))) return bridge(req);
  if (!path.startsWith('/mock/')) {
    const name = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    const data = Bun.file(name);
    if (!name.startsWith(root + '/') || !(await data.exists()) || !['GET', 'HEAD'].includes(req.method))
      return new Response('No encontrado', { status: 404 });
    return new Response(data, {
      headers: { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  const origin = req.headers.get('origin');
  if (hosted && origin !== (walletOnly.includes(path) ? walletOrigin : pointOrigin))
    return new Response(null, { status: 403 });
  if (origin && !origins.includes(origin)) return new Response(null, { status: 403 });
  // The POS accepts a delivery token. Profile and purchase history are Wallet-only.
  if (
    ['/mock/demo', '/mock/read', '/mock/login'].includes(path) &&
    (!origin ||
      ![publicUrl.slice(0, -1), 'http://localhost:' + port, 'http://127.0.0.1:' + port].includes(origin))
  )
    return new Response(null, { status: 403 });
  const headers = {
    'Access-Control-Allow-Origin': origin ?? 'null',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return json(null, 405);
  if (hosted && !permitted('requests', 1800)) return json(null, 429);
  if (
    hosted &&
    ![
      '/mock/read',
      '/mock/demo',
      '/mock/track',
      '/mock/store',
      '/mock/info',
      '/mock/orders',
      '/mock/balance',
    ].includes(path) &&
    !permitted('changes', 180)
  )
    return json(null, 429);
  try {
    if (
      [
        '/mock/publish',
        '/mock/orders',
        '/mock/order-status',
        '/mock/store',
        '/mock/place',
        '/mock/track',
      ].includes(path)
    )
      return json(market!(path, await req.json()));
    const body = await req.json();
    if (path === '/mock/info') return json({ url: publicUrl });
    if (path === '/mock/demo') return json(snapshot(accounts[0]));
    if (path === '/mock/login') {
      const phone = phoneKey(body.phone);
      const pin = body.pin;
      if (!phone || typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return json({ invalidPin: true });
      if (hosted && (!permitted('login', 30) || !permitted(phone, 6)))
        return json({ error: 'Espera un minuto antes de volver a intentarlo.' }, 429);
      let a = accounts.find((a) => a.profile.phone === phone);
      if (a) {
        const valid = a.profile.demo
          ? pin === '123456'
          : a.pinHash && (await Bun.password.verify(pin, a.pinHash));
        if (!valid) return json({ invalidPin: true });
      } else {
        if (pin === '123456') return json({ reservedPin: true });
        const name = String(body.name ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!name || name.length > 50) return json({ needsName: true });
        if (hosted && accounts.length >= 500) return json(null, 503);
        const pinHash = await Bun.password.hash(pin);
        if (accounts.some((a) => a.profile.phone === phone)) return json({ invalidPin: true });
        a = account(phone, name);
        a.pinHash = pinHash;
        accounts.push(a);
        save();
      }
      return json(snapshot(a));
    }
    if (path === '/mock/read') {
      const a = accounts.find((a) => a.session === body.session);
      return a ? json(snapshot(a)) : json(null, 401);
    }
    // Use a fresh route for every cart so separate purchases do not share a shopper ID.
    if (path === '/mock/resolve') {
      const value = String(body.value).trim(),
        merchant = body.merchant;
      if (!/^[0-9a-f]{32}-\d{1,6}$/.test(merchant)) return json(null, 400);
      const a = accounts.find((a) =>
        isWalletCode(value)
          ? a.profile.code === value.toUpperCase()
          : a.profile.phone === phoneKey(value),
      );
      if (!a) return json(null);
      if (hosted && Object.keys(a.bindings).length >= 5000) return json(null, 503);
      const token = random();
      a.bindings[merchant + '-' + random()] = token;
      save();
      return json({ token });
    }
    if (['/mock/deliver', '/mock/balance', '/mock/redeem'].includes(path)) {
      const binding = String(body.token);
      const owner = accounts.find((a) => Object.values(a.bindings).includes(binding));
      if (!owner) return json(null, 404);
      const merchant = Object.keys(owner.bindings)
        .find((k) => owner.bindings[k] === binding)!
        .split('-')
        .slice(0, 2)
        .join('-');
      const scopes = (owner.scopes ??= {});
      const group = (scopes[merchant] ??= random());
      if (path !== '/mock/deliver') {
        const redeemed = (owner.redemptions ??= []);
        const points = Math.max(0, balances(owner.tickets, redeemed).get(group)?.points ?? 0);
        if (path === '/mock/balance') return json({ points });
        const { id, points: cost, product, shop } = body;
        if (
          !/^[0-9a-f]{32}$/.test(id) ||
          !Number.isSafeInteger(cost) ||
          cost < 1 ||
          cost > 999999 ||
          typeof product !== 'string' ||
          product.length > 100 ||
          typeof shop !== 'string' ||
          shop.length > 100
        )
          throw Error();
        const prior = redeemed.find((r) => r.id === id);
        if (prior)
          return json({
            ok: prior.group === group && prior.points === cost && prior.product === product,
            points,
          });
        if (cost > points) return json({ ok: false, points });
        redeemed.unshift({ id, group, points: cost, product, shop, at: Date.now() });
        save();
        return json({ ok: true, points: points - cost });
      }
      const ticket = cleanTicket(body.ticket);
      ticket.group = group;
      const previous = owner.tickets.find((t) => t.ref === ticket.ref);
      if (previous) {
        if (previous.group && previous.group !== group) throw Error();
        if (ticket.credited >= previous.credited) Object.assign(previous, ticket);
      } else {
        if (
          hosted &&
          (owner.tickets.length >= 1000 ||
            JSON.stringify(owner.tickets).length + JSON.stringify(ticket).length > 1000000)
        )
          return json(null, 503);
        owner.tickets.unshift(ticket);
      }
      save();
      return json({ ok: true });
    }
    return json(null, 404);
  } catch {
    return json({ error: 'Datos de demostración no válidos.' }, 400);
  }
}
if (import.meta.main) {
  for (const hostname of hosted ? ['0.0.0.0'] : ['127.0.0.1', ...(address ? [address] : [])]) {
    const live = rust ? liveBridge(apiPort, apiToken) : undefined;
    const options = { hostname, port, maxRequestBodySize: 256 * 1024 };
    if (!live) {
      Bun.serve({ ...options, fetch: respond });
      continue;
    }
    Bun.serve({
      ...options,
      websocket: live.websocket,
      fetch(req, server) {
        if (new URL(req.url).pathname === '/api/pos/live') return live.upgrade(req, server);
        return respond(req);
      },
    });
  }
  console.log('Cobrario Wallet · ' + publicUrl);
}
