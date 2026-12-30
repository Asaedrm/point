// Run from the workspace root. Use the optimized profile to avoid spending
// the gateway's login timeout on debug Argon2 under concurrent build load.
// cargo build --manifest-path backend/Cargo.toml --locked --offline
// bun --no-env-file tests/pilot-cash-live.ts
// cargo build --manifest-path backend/Cargo.toml --locked --offline --release
// bun --no-env-file tests/pilot-cash-live.ts --release
// bun --no-env-file tests/pilot-cash-live.ts --release --wss
// The last mode needs OpenSSL (or macOS LibreSSL) on PATH, Bun with per-client
// tls.ca on fetch and WebSocket, and about 130 s. Only its temporary CA is
// trusted by the clients. Nothing is installed in the system keychain.
// Deliberately fixed ceilings. No remote URL, DB path, token or provider is accepted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveBridge } from '../scripts/live';
import { rustBridge } from '../scripts/rust-bridge';

for (const name of Object.keys(process.env))
  if (/^POINT_|^(https?|all)_proxy$/i.test(name)) delete process.env[name];
const args = process.argv.slice(2);
const secure = args.length === 2 && args[0] === '--release' && args[1] === '--wss';
assert(
  secure || args.length === 0 || (args.length === 1 && args[0] === '--release'),
  'Usa [--release [--wss]]',
);
const pause = secure ? 125000 : 0;
if (secure) assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
const profile = args.length ? 'release' : 'debug';
const binary = join(import.meta.dir, '../backend/target', profile, 'point-api');
assert(
  await Bun.file(binary).exists(),
  'Compila backend/target/' + profile + '/point-api antes de la prueba.',
);
const waves = 6,
  perWave = 16,
  socketsPerClerk = 3;
const channels = ['web', 'flutter', 'tauri', 'web'] as const;
const expected = waves * perWave * channels.length;
const key = () => crypto.randomUUID().replaceAll('-', '');
const token = key() + key();
const start = performance.now();
const elapsed = (since: number) => Math.round((performance.now() - since) * 100) / 100;
const base = mkdtempSync(join(tmpdir(), 'pilot-cash-live-'));
function certificates() {
  const openssl = (args: string) =>
    execFileSync('openssl', args.split(' '), {
      cwd: base,
      stdio: 'pipe',
      env: { PATH: process.env.PATH, HOME: base, TMPDIR: base },
    });
  writeFileSync(
    join(base, 'ca.cnf'),
    [
      '[req]',
      'distinguished_name=dn',
      'x509_extensions=ca',
      '[dn]',
      '[ca]',
      'basicConstraints=critical,CA:TRUE',
      'keyUsage=critical,keyCertSign',
    ].join('\n') + '\n',
  );
  writeFileSync(
    join(base, 'server.cnf'),
    [
      'basicConstraints=critical,CA:FALSE',
      'subjectAltName=IP:127.0.0.1',
      'extendedKeyUsage=serverAuth',
    ].join('\n') + '\n',
  );
  for (const name of ['ca', 'unrelated']) {
    openssl(
      'req -config ca.cnf -newkey rsa:2048 -nodes -x509 -sha256 -days 1 -subj /CN=' +
        name +
        ' -keyout ' +
        name +
        '.key -out ' +
        name +
        '.crt',
    );
  }
  openssl('req -new -newkey rsa:2048 -nodes -subj /CN=localhost -keyout server.key -out server.csr');
  openssl(
    'x509 -req -in server.csr -CA ca.crt -CAkey ca.key -set_serial 1 -days 1 -sha256 -extfile server.cnf -out server.crt',
  );
  const pem = (name: string) => readFileSync(join(base, name), 'utf8');
  return {
    server: { key: pem('server.key'), cert: pem('server.crt') },
    client: { ca: pem('ca.crt'), rejectUnauthorized: true },
    wrong: { ca: pem('unrelated.crt'), rejectUnauthorized: true },
  };
}
const api = Bun.spawn([binary], {
  env: {
    POINT_API_DB: join(base, 'pilot.sqlite'),
    POINT_RELEASE: '1',
    POINT_REQUIRE_EXISTING: '0',
    POINT_API_PORT: '0',
    POINT_API_TOKEN: token,
    TZ: 'America/Mexico_City',
  },
  stdin: 'ignore',
  stdout: 'pipe',
  stderr: 'inherit',
});
const timeout = setTimeout(() => api.kill('SIGKILL'), 120000 + pause);
const latencies: number[] = [],
  reconnects: number[] = [];
let requests = 0,
  replays = 0,
  deferred = 0,
  unexpected = '',
  ready = 0,
  notices = 0,
  peakWrites = 0,
  pending = 0;
const paths = new Set([
  'register',
  'login',
  'staff',
  'tills',
  'products',
  'snapshot',
  'sales',
  'summary',
  'registers',
  'history',
]);
const tenant = 'piloto-local';
type Channel = (typeof channels)[number];
type Observer = { ready: boolean; changes: number; closed: number };
async function waitFor(label: string, done: () => boolean) {
  const deadline = performance.now() + 6000;
  while (!done()) {
    assert(!unexpected, unexpected);
    if (performance.now() > deadline) throw Error('Tiempo agotado · ' + label);
    await Bun.sleep(10);
  }
  assert(!unexpected, unexpected);
}
async function run(port: number) {
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const live = liveBridge(port, token);
  const bridge = rustBridge(port, token);
  const tls = secure ? certificates() : undefined;
  const pongs = new Map<object, number>();
  let arrivals = 0;
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: tls?.server,
    websocket: {
      ...live.websocket,
      pong(ws) {
        pongs.set(ws, (pongs.get(ws) ?? 0) + 1);
      },
    },
    fetch(req, server) {
      arrivals++;
      const path = new URL(req.url).pathname;
      if (path === '/api/pos/live') return live.upgrade(req, server);
      if (!path.startsWith('/api/pos/') || !paths.has(path.slice('/api/pos/'.length)))
        return new Response(null, { status: 404 });
      return bridge(req, server.requestIP(req)?.address);
    },
  });
  const host = '127.0.0.1:' + gateway.port + '/api/pos/';
  const http = (tls ? 'https://' : 'http://') + host;
  const socket = (tls ? 'wss://' : 'ws://') + host + 'live';
  function client(channel: Channel) {
    const binding = key();
    const headers: Record<string, string> =
      channel === 'web'
        ? { Origin: 'http://127.0.0.1:4301', 'X-Point-Binding': binding }
        : channel === 'tauri'
          ? { Origin: 'https://tauri.localhost' }
          : { 'X-Point-Client': 'flutter' };
    let session = '',
      branch = '';
    async function request(path: string, body?: object, status = 200) {
      const writing = path === 'sales';
      const t = performance.now();
      if (writing) {
        requests++;
        peakWrites = Math.max(peakWrites, ++pending);
      }
      try {
        const response = await fetch(http + path, {
          tls: tls?.client,
          method: body ? 'POST' : 'GET',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(7500),
          redirect: 'error',
        });
        const data = await response.json();
        assert.equal(response.status, status, path + ' · HTTP ' + response.status);
        if (path === 'login' || path === 'register') {
          branch = data.scope.branch;
          if (channel === 'web') {
            assert(!data.session);
            const cookie = response.headers.get('set-cookie')?.split(';')[0];
            assert(cookie?.startsWith('point_pos_' + binding + '='));
            headers.Cookie = cookie!;
          } else {
            assert(data.session);
            headers['X-Point-Session'] = session = data.session;
          }
        }
        return data;
      } finally {
        if (writing) {
          pending--;
          latencies.push(elapsed(t));
        }
      }
    }
    function subscribe(): Observer {
      const state: Observer = { ready: false, changes: 0, closed: 0 };
      const ws = new WebSocket(socket, { headers, tls: tls?.client });
      ws.onopen = () =>
        ws.send(
          JSON.stringify(
            channel === 'web' ? { kind: 'pos', binding } : { kind: 'pos', session, branch },
          ),
        );
      ws.onmessage = ({ data }) => {
        if (data === 'ready' && !state.ready) {
          state.ready = true;
          ready++;
        } else if (data === 'changed' && state.ready) {
          state.changes++;
          notices++;
        } else unexpected = 'Mensaje WS inesperado en ' + channel;
      };
      ws.onerror = () => {
        unexpected = 'Error WS en ' + channel;
      };
      ws.onclose = ({ code }) => {
        state.closed = code;
        if (code !== 1012) unexpected = 'Cierre WS inesperado ' + channel + ' ' + code;
      };
      return state;
    }
    return { request, subscribe };
  }
  try {
    if (tls) {
      // A successful positive connection alone would not prove TLS validation.
      // A different ephemeral CA must fail before either request reaches Bun.
      await assert.rejects(
        fetch(http + 'snapshot', {
          tls: tls.wrong,
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        }),
      );
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(socket, { headers: { 'X-Point-Client': 'flutter' }, tls: tls.wrong });
        const timer = setTimeout(() => reject(Error('Sin respuesta al certificado incorrecto')), 3000);
        ws.onopen = () => {
          clearTimeout(timer);
          ws.close();
          reject(Error('WSS aceptó una CA incorrecta'));
        };
        ws.onerror = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      assert.equal(arrivals, 0);
    }
    const owner = client('web').request;
    const { scope } = await owner('register', {
      tenant,
      login: 'titular',
      password: key(),
      name: 'Prueba local',
      branchName: 'Centro',
    });
    const catalog: { id: number; price: number }[] = [];
    // Over every six tickets each register sells six units of each SKU.
    for (const [i, price] of [1499, 2300].entries()) {
      const { id } = await owner('products', {
        requestId: key(),
        name: 'Artículo ' + i,
        code: 'SKU' + i,
        category: 'Pruebas',
        price,
        cost: 200,
        stock: expected,
      });
      catalog.push({ id, price });
    }
    async function register(channel: Channel, index: number) {
      const login = 'cajero' + index,
        password = key();
      const box = 'Caja ' + (index + 1),
        opening = 10000 + index * 500;
      await owner('staff', {
        login,
        password,
        branch: scope.branch,
        name: login,
        role: 'cashier',
        active: true,
      });
      const { request, subscribe } = client(channel);
      const {
        scope: { user },
      } = await request('login', { tenant, login, password });
      const { shiftId } = await owner('tills', {
        requestId: key(),
        action: 'open',
        amount: opening,
        box,
      });
      assert(shiftId);
      return { request, subscribe, user, box, opening, shiftId, index, cash: 0, count: 0 };
    }
    type Till = Awaited<ReturnType<typeof register>>;
    const tills: Till[] = [];
    for (const [i, channel] of channels.entries()) tills.push(await register(channel, i));
    const receipts = new Map<string, { id: number; total: number; box: string }>();
    const delayed: (() => Promise<void>)[] = [];
    const ids = new Set<number>();
    async function connect() {
      const clients = tills.flatMap((t) => Array.from({ length: socketsPerClerk }, () => t.subscribe()));
      await waitFor('suscripciones', () => clients.every((c) => c.ready));
      return clients;
    }
    async function sell(till: Till, amount: number) {
      for (let n = 0; n < amount; n++) {
        const k = till.count + till.index;
        const { id, price } = catalog[k % 2];
        const qty = (k % 3) + 1;
        const total = qty * price;
        const ref = 'PT1' + key().toUpperCase();
        const draft = {
          requestId: key(),
          ref,
          shiftId: till.shiftId,
          box: till.box,
          lines: [{ id, qty, price }],
          payments: { Efectivo: total },
          received: total,
        };
        const send = () => till.request('sales', draft);
        const attempt = send();
        // Some retries race the original. Others arrive after its commit.
        const duplicate = till.count % 4 === 0 ? send() : null;
        const [sale, concurrent] = await Promise.all([attempt, duplicate]);
        if (duplicate) {
          assert.deepEqual(concurrent, sale);
          replays++;
        }
        if (till.count % 4 === 2) {
          const retry = async () => {
            assert.deepEqual(await send(), sale);
            replays++;
          };
          // Model a missed acknowledgement by retaining one ticket per
          // cashier until every subscription has recovered.
          if (till.count % perWave === 2) delayed.push(retry);
          else await retry();
        }
        assert.equal(sale.ref, ref);
        assert.equal(sale.total, total);
        assert.equal(sale.sellerId, till.user);
        assert(!ids.has(sale.id));
        ids.add(sale.id);
        receipts.set(ref, { id: sale.id, total, box: till.box });
        till.count++;
        till.cash += total;
        await Bun.sleep(20);
      }
    }
    const batch = (n: number) => Promise.all(tills.map((t) => sell(t, n)));
    const snapshot = () => owner('snapshot');
    let sockets = await connect();
    const setupMs = elapsed(start);
    const started = performance.now();
    let idleMs = 0;
    let minimumPongs = 0;
    for (let round = 0; round < waves; round++) {
      const { cursor } = await snapshot();
      live.close(); // real service-restart close frames from the gateway
      await waitFor('cierre de grupo', () => sockets.every((c) => c.closed === 1012));
      await batch(4); // commits missed by all disconnected subscribers
      const since = performance.now();
      const connecting = connect().then((group) => {
        reconnects.push(elapsed(since));
        return group;
      });
      [sockets] = await Promise.all([connecting, batch(4)]);
      assert.equal(delayed.length, tills.length);
      deferred += delayed.length;
      await Promise.all(delayed.splice(0).map((retry) => retry()));
      // Ready may coalesce several commits. Re-read after reconnect and
      // prove that each cashier sees only their own receipts.
      await Promise.all(
        tills.map(async (t) => {
          const state = await t.request('snapshot?after=' + cursor);
          assert(state.cursor > cursor);
          assert.equal(state.branch.sales.length, t.count);
          assert(state.branch.sales.every((s: { sellerId: string }) => s.sellerId === t.user));
        }),
      );
      if (secure && round === waves / 2) {
        // No application requests. Only the unmodified gateway heartbeat
        // keeps these same subscribers alive across two idleTimeout windows.
        const hold = performance.now();
        pongs.clear();
        console.log('PILOT_WSS_IDLE', sockets.length, 'sockets', pause / 1000, 's');
        while (performance.now() - hold < pause) {
          await Bun.sleep(1000);
          assert(!unexpected, unexpected);
          assert(sockets.every((s) => !s.closed));
        }
        idleMs = elapsed(hold);
        assert.equal(pongs.size, sockets.length);
        minimumPongs = Math.min(...pongs.values());
        assert(minimumPongs >= 2);
      }
      const baseline = sockets.map((s) => s.changes);
      await batch(perWave - 8);
      await waitFor('avisos tras reconectar', () => sockets.every((s, i) => s.changes > baseline[i]));
      const progress = await owner('summary', {});
      assert.equal(progress.count, (round + 1) * perWave * tills.length);
      assert.equal(
        progress.total,
        tills.reduce((sum, t) => sum + t.cash, 0),
      );
    }
    const loadMs = Math.round((elapsed(started) - idleMs) * 100) / 100;
    assert.equal(receipts.size, expected);
    assert.equal(ids.size, expected);
    assert.equal(replays, expected / 2);
    assert.equal(deferred, waves * tills.length);
    assert.equal(requests, expected + replays);
    assert(peakWrites <= 8);
    assert.equal(ready, (waves + 1) * channels.length * socketsPerClerk);
    const total = expected * (1499 + 2300);
    const summary = await owner('summary', {});
    assert.deepEqual(
      [summary.count, summary.gross, summary.credited, summary.total, summary.units],
      [expected, total, 0, total, 0],
    );
    const state = await snapshot();
    for (const product of catalog)
      assert.equal(state.branch.products.find((p: { id: number }) => p.id === product.id).stock, 0);
    let before: number | undefined;
    for (let page = 0; page <= Math.ceil(expected / 100); page++) {
      const history = await owner('history', { before });
      for (const sale of history.sales) {
        assert.deepEqual(receipts.get(sale.ref), { id: sale.id, total: sale.total, box: sale.box });
        assert(ids.delete(sale.id));
        receipts.delete(sale.ref);
      }
      if (!history.before) break;
      before = history.before;
    }
    assert.equal(receipts.size, 0);
    assert.equal(ids.size, 0);
    const cuts = await Promise.all(
      tills.map(async (t) => {
        const body = {
          requestId: key(),
          action: 'close',
          box: t.box,
          shiftId: t.shiftId,
          amount: t.opening + t.cash,
        };
        const cut = await owner('tills', body);
        assert.equal(cut.name, t.box);
        assert.equal(cut.expected, body.amount);
        assert.equal(cut.difference, 0);
        assert.deepEqual(await owner('tills', body), cut);
        return cut;
      }),
    );
    const final = await owner('registers', {});
    assert.equal(final.boxes.filter((box: { open: boolean }) => box.open).length, 0);
    assert.equal(final.cuts.length, tills.length);
    for (const cut of cuts)
      assert(
        final.cuts.some(
          (row: { id: number; expected: number; count: number }) =>
            row.id === cut.id && row.expected === cut.expected && row.count === row.expected,
        ),
      );
    assert(!unexpected, unexpected);
    latencies.sort((a, b) => a - b);
    const percentile = (p: number) => latencies[Math.ceil(p * latencies.length) - 1];
    console.log(
      'PILOT_CASH_LIVE_OK',
      JSON.stringify({
        profile,
        transport: secure ? 'HTTPS/WSS' : 'HTTP/WS',
        idleMs,
        minimumPongs,
        tills: tills.length,
        tickets: expected,
        requests,
        replays,
        deferred,
        peakWrites,
        totalCents: total,
        stock: summary.units,
        cuts: cuts.length,
        deltaCents: cuts.reduce((sum, c) => sum + c.difference, 0),
        sockets: sockets.length,
        waves,
        ready,
        reconnections: ready - sockets.length,
        notices,
        setupMs,
        loadMs,
        elapsedMs: elapsed(start),
        ticketsPerSecond: Math.round((expected * 100000) / loadMs) / 100,
        saleRequestMs: { p50: percentile(0.5), p95: percentile(0.95), max: latencies.at(-1) },
        reconnectMs: reconnects,
      }),
    );
  } finally {
    live.close();
    await gateway.stop(true);
  }
}
try {
  const { value } = await api.stdout.getReader().read();
  await run(Number(new TextDecoder().decode(value).match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1]));
} finally {
  clearTimeout(timeout);
  if (api.exitCode === null) api.kill();
  await api.exited;
  rmSync(base, { recursive: true, force: true });
}
