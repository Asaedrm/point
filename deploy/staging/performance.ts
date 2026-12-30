// Run from project root with Bun. Fixed staging target, only sales-fixture and resume-fixture write products and cash sales.
import { performance } from 'node:perf_hooks';
import { writeFileSync, mkdirSync } from 'node:fs';

const host = 'https://api.cobrario.com';
const origin = 'https://caja.cobrario.com';
const clock = () => performance.now();
const date = () => new Date().toISOString();
const round = (x: number) => Math.round(x * 10) / 10;
const started = date();
const folder = 'output/performance';
const file = folder + '/' + started.replace(/[:.]/g, '-') + '.json';
const mode = process.argv[2] || 'baseline';
if (!['baseline', 'load', 'events', 'sales-fixture', 'resume-fixture'].includes(mode))
  throw Error('baseline | load | events | sales-fixture | resume-fixture');
mkdirSync(folder, { recursive: true });
type Point = { op: string; ms: number; code: number; bytes: number; at: number };
const samples: Point[] = [];
const phases: object[] = [];
const dataset: Record<string, number> = {};
const zero = clock();
const starts: number[] = [];
let outstanding = 0,
  peak = 0,
  halt = '',
  ended = false,
  changes = 0;
const sockets: WebSocket[] = [];
const bindings = new Map<WebSocket, () => void>();
const sessions = new Set<Record<string, string>>();
const check = (ok: unknown, reason: string) => {
  if (!ok) throw Error(reason);
};
function stats(rows: Point[]) {
  const times = rows.map((p) => p.ms).sort((a, b) => a - b);
  const q = (x: number) => times[Math.ceil(times.length * x) - 1];
  return {
    n: times.length,
    errors: rows.filter((p) => p.code !== 200).length,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: q(1),
  };
}
function save() {
  writeFileSync(
    file,
    JSON.stringify(
      { host, mode, started, updated: date(), ended, halt, dataset, changes, phases, samples },
      null,
      1,
    ) + '\n',
    { mode: 0o600 },
  );
}
async function phase(name: string, work: () => Promise<void>, windowMs = 0) {
  const index = samples.length,
    t = clock(),
    start = date(),
    notices = changes;
  peak = 0;
  try {
    await work();
    if (halt) throw Error(halt);
  } finally {
    const elapsed = clock() - t,
      rows = samples.slice(index);
    const api = rows.filter((p) => !['ws', 'cycle', 'notice', 'refresh', 'readyz'].includes(p.op));
    const summary = {
      name,
      start,
      elapsedMs: round(elapsed),
      sockets: sockets.length,
      changes: changes - notices,
      peak,
      ...stats(api),
      rps: round((api.length * 1000) / Math.max(elapsed, windowMs)),
      byOp: Object.fromEntries(
        [...new Set(rows.map((p) => p.op))].map((op) => [op, stats(rows.filter((p) => p.op === op))]),
      ),
    };
    phases.push(summary);
    console.log(JSON.stringify(summary));
    save();
  }
}
function record(op: string, t: number, code = 200, bytes = 0) {
  const ms = clock() - t;
  samples.push({ op, at: round(t - zero), ms: round(ms), code, bytes });
  if (code !== 200 || ms > 2500) halt ||= op + ' ' + code + ' ' + round(ms) + 'ms';
}
async function ready() {
  const t = clock();
  const res = await fetch(host + '/readyz', { signal: AbortSignal.timeout(5000), redirect: 'error' });
  const body = await res.json();
  check(
    res.ok && body?.service === 'point-api' && body?.ready === true && body.environment === 'staging',
    'Staging no disponible',
  );
  record('readyz', t);
}
async function api(
  op: string,
  headers: Record<string, string>,
  body?: object,
  after?: number,
  cleanup = false,
) {
  if (op !== 'logout' && !cleanup) check(!halt, halt);
  const t = clock();
  while (starts.length && starts[0] < t - 60000) starts.shift();
  check(starts.length < 3200 || op === 'logout', 'Límite preventivo por minuto');
  starts.push(t);
  peak = Math.max(peak, ++outstanding);
  const path = after === undefined ? op : 'snapshot?after=' + after;
  let status = 0,
    bytes = 0;
  try {
    const response = await fetch(host + '/api/pos/' + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const buf = await response.arrayBuffer();
    bytes = buf.byteLength;
    status = response.status;
    check(status === 200, op + ' HTTP ' + status);
    const result = JSON.parse(new TextDecoder().decode(buf));
    if (op === 'me') check(result.scope?.tenant === 'point-staging' && result.card === 'disabled', 'me');
    if (op === 'snapshot' || op === 'delta')
      check(
        Number.isSafeInteger(result.cursor) &&
          (result.branch?.remoteId === branch || (after !== undefined && result.cursor === after)),
        op,
      );
    if (op === 'staff') check(Array.isArray(result.staff), 'staff');
    if (op === 'logout') check(result.ok, 'logout');
    if (op === 'login') {
      const cookie = response.headers.get('set-cookie')?.split(';')[0] || '';
      check(
        cookie.startsWith('point_pos_' + headers['X-Point-Binding'] + '=') &&
          result.scope?.tenant === 'point-staging',
        'Sesión inválida',
      );
      headers.Cookie = cookie;
      sessions.add(headers);
    }
    return result;
  } catch (e) {
    if (status === 200) status = -1;
    throw e;
  } finally {
    outstanding--;
    record(op, t, status, bytes);
  }
}
let auth: Record<string, string>, branch: string, cursor: number;
async function login() {
  const { tenant, login, password } = await Bun.file('.tools/point-staging/owner.json').json();
  check(tenant === 'point-staging' && login === 'owner' && password, 'Credencial staging');
  const headers = { Origin: origin, 'X-Point-Binding': crypto.randomUUID().replaceAll('-', '') };
  const data = await api('login', headers, { tenant, login, password });
  branch = data.scope.branch;
  return headers;
}
async function logout(h: Record<string, string>) {
  await api('logout', h, {});
  sessions.delete(h);
}
async function cycle(full: boolean, after = cursor) {
  const t = clock();
  await api('me', auth);
  const snapshot = full ? await api('snapshot', auth) : await api('delta', auth, undefined, after);
  if (snapshot.branch) await api('staff', auth);
  record('cycle', t);
  return snapshot.cursor;
}
function connect() {
  const t = clock();
  return new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(host.replace('https:', 'wss:') + '/api/pos/live', {
      headers: { Origin: origin, Cookie: auth.Cookie },
    });
    sockets.push(ws);
    let active = false;
    function fail() {
      if (ended) return;
      halt ||= 'WebSocket interrumpido';
      if (!active) {
        clearTimeout(timer);
        reject(Error(halt));
      }
    }
    const timer = setTimeout(fail, 5000);
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'pos', binding: auth['X-Point-Binding'] }));
    ws.onmessage = ({ data }) => {
      if (data === 'ready' && !active) {
        clearTimeout(timer);
        active = true;
        record('ws', t);
        resolve();
      }
      if (data === 'changed') {
        changes++;
        bindings.get(ws)?.();
      }
    };
    ws.onclose = fail;
    ws.onerror = fail;
  });
}
async function group(promises: Promise<unknown>[]) {
  const res = await Promise.allSettled(
    promises.map((p) =>
      p.catch((error) => {
        halt ||= error instanceof Error ? error.message : 'Fallo';
        throw error;
      }),
    ),
  );
  for (const r of res) if (r.status === 'rejected') throw r.reason;
}
async function grow(n: number) {
  await phase('connect-' + n, async () => {
    while (sockets.length < n) {
      check(!halt, halt);
      await group(Array.from({ length: Math.min(8, n - sockets.length) }, connect));
    }
  });
}
async function paced(n: number, period: number, rounds: number, mixed = false) {
  const duration = period * rounds;
  await phase(
    (mixed ? 'mixed-' : 'poll-') + n,
    async () => {
      const t = clock();
      await group(
        Array.from({ length: n }, async (_, i) => {
          let version = cursor;
          for (let j = 0; j < rounds; j++) {
            const due = t + j * period + (i * period) / n;
            await Bun.sleep(Math.max(0, due - clock()));
            if (halt) return;
            check(clock() - due < 500, 'Generador retrasado');
            version = await cycle(mixed && (i + j) % 2 === 0, version);
          }
        }),
      );
      await Bun.sleep(Math.max(0, t + duration - clock()));
    },
    duration,
  );
}
// A session audit event triggers the same branch invalidation as other commits.
async function event(n: number, action: () => Promise<unknown>, name: string) {
  await phase(name + '-' + n, async () => {
    const start = clock(),
      previous = cursor;
    const jobs = sockets.map(
      (ws) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Sin aviso')), 4000);
          bindings.set(ws, () => {
            bindings.delete(ws);
            clearTimeout(timer);
            record('notice', start);
            cycle(false, previous).then((v) => {
              if (v <= previous) {
                reject(Error('Versión sin cambios'));
                return;
              }
              cursor = v;
              record('refresh', start);
              resolve();
            }, reject);
          });
        }),
    );
    await group([...jobs, action()]);
    check(!bindings.size, 'Aviso incompleto');
  });
  await Bun.sleep(850);
}
// Explicit one-time fixture on an empty staging branch. Never sends a payment to a provider.
async function salesTest() {
  const resume = mode === 'resume-fixture';
  if (!resume) check(!dataset.products && !dataset.sales, 'El escenario requiere una sucursal vacía');
  const box = 'Prueba de carga 20261226';
  const prefix = 'perf20261226-';
  const products: number[] = [];
  const tickets = new Set<number>();
  const stock = Array(24).fill(100);
  let shiftId = '';
  let opened = false,
    count = 0;
  const before = await api('snapshot', auth);
  if (!resume)
    check(!before.branch.boxes.some((b: { name: string }) => b.name === box), 'Caja existente');
  async function sell() {
    const index = count++,
      offset = index % 24;
    const lines = [offset, (offset + 1) % 24].map((i) => ({ id: products[i], price: 1000, qty: 1 }));
    const sale = await api('sales', auth, {
      requestId: prefix + 'sale-' + index,
      lines,
      box,
      shiftId,
      payments: { Efectivo: 2000 },
      received: 2000,
    });
    check(
      Number.isSafeInteger(sale.id) && sale.total === 2000 && sale.box === box && !tickets.has(sale.id),
      'Venta inesperada',
    );
    tickets.add(sale.id);
    stock[offset]--;
    stock[(offset + 1) % 24]--;
  }
  try {
    if (resume) {
      const { boxes, products: items, sales } = before.branch;
      const till = boxes.find((b: { name: string }) => b.name === box);
      check(
        items.length === 24 &&
          [79, 80].includes(sales.length) &&
          till?.open &&
          till.cash === sales.length * 2000,
        'Estado inesperado',
      );
      for (let i = 0; i < 24; i++) {
        const item = items.find((p: { code: string }) => p.code === 'PERF26-' + (i + 1));
        check(item?.price === 1000 && item.name === 'Prueba de carga ' + (i + 1), 'Producto inesperado');
        products.push(item.id);
      }
      for (const sale of sales) {
        check(sale.box === box && sale.total === 2000 && sale.lines.length === 2, 'Venta ajena');
        tickets.add(sale.id);
        for (const line of sale.lines) {
          const idx = products.indexOf(line.id);
          check(idx >= 0 && line.qty === 1, 'Línea inesperada');
          stock[idx]--;
        }
      }
      count = tickets.size;
      check(
        count === sales.length &&
          products.every((id, i) => items.find((p: { id: number }) => p.id === id)?.stock === stock[i]),
        'Inventario sin conciliar',
      );
      console.log(JSON.stringify({ verified: count, stock: stock.reduce((a, b) => a + b, 0) }));
      shiftId = till.shiftId;
      check(!!shiftId, 'Turno sin identificar');
      opened = true;
      await phase('batch-16', () => group(Array.from({ length: 16 }, sell)));
      await Bun.sleep(1200);
    } else {
      await phase('inventory', async () => {
        for (let i = 0; i < 24; i++) {
          const p = await api('products', auth, {
            requestId: prefix + 'prod-' + i,
            name: 'Prueba de carga ' + (i + 1),
            code: 'PERF26-' + (i + 1),
            category: 'Pruebas',
            price: 1000,
            cost: 450,
            stock: 100,
          });
          check(p.stock === 100 && Number.isSafeInteger(p.id), 'Producto incorrecto');
          products.push(p.id);
        }
        const till = await api('tills', auth, {
          requestId: prefix + 'open',
          box,
          action: 'open',
          amount: 0,
        });
        shiftId = till.shiftId;
        opened = till.open && !!shiftId;
        check(opened, 'Caja cerrada');
      });
      for (const n of [1, 4, 8, 16]) {
        for (let j = 0; j < 2; j++) {
          await phase('batch-' + n, () => group(Array.from({ length: n }, sell)));
          await Bun.sleep(1100);
        }
      }
    }
    cursor = (await api('snapshot', auth)).cursor;
    for (const n of resume ? [16] : [4, 8, 12, 16]) {
      await grow(n);
      const rounds = resume ? 100 - count : n === 16 ? 30 : 4;
      for (let j = 0; j < rounds; j++) {
        const t = clock();
        await event(n, sell, 'sale');
        await Bun.sleep(Math.max(0, t + 2000 - clock()));
      }
    }
  } finally {
    if (opened) {
      // Reconcile even if a response was lost. Never close a till with unrecognized sales.
      const snapshot = await api('snapshot', auth, undefined, undefined, true);
      const own = snapshot.branch.sales.filter((sale: { box: string }) => sale.box === box);
      const till = snapshot.branch.boxes.find((b: { name: string }) => b.name === box);
      check(
        own.length === tickets.size &&
          own.every((sale: { id: number }) => tickets.has(sale.id)) &&
          till?.shiftId === shiftId &&
          till.cash === tickets.size * 2000,
        'Revisar caja antes del corte',
      );
      const cut = await api(
        'tills',
        auth,
        { requestId: prefix + 'close', box, shiftId, action: 'close', amount: till.cash },
        undefined,
        true,
      );
      check(cut.difference === 0 && !cut.open, 'Verificar corte');
      const final = await api('snapshot', auth, undefined, undefined, true);
      check(
        products.every(
          (id, i) => final.branch.products.find((p: { id: number }) => p.id === id)?.stock === stock[i],
        ),
        'Stock inesperado',
      );
      Object.assign(dataset, {
        tickets: tickets.size,
        finalProducts: final.branch.products.length,
        stock: stock.reduce((a, b) => a + b, 0),
        difference: cut.difference,
        finalBytes: samples.at(-1)?.bytes,
      });
      console.log(JSON.stringify(dataset));
    }
  }
  check(tickets.size === 100, 'Escenario incompleto');
}

console.log(file);
try {
  await ready();
  await phase('setup', async () => {
    auth = await login();
    const me = await api('me', auth);
    const snapshot = await api('snapshot', auth);
    cursor = snapshot.cursor;
    Object.assign(dataset, {
      branches: me.branches.length,
      products: snapshot.branch.products.length,
      sales: snapshot.branch.sales.length,
      boxes: snapshot.branch.boxes.length,
      bytes: samples.at(-1)?.bytes,
    });
    console.log(JSON.stringify(dataset));
    check(dataset.branches === 1, 'Se requiere una sucursal');
    await api('staff', auth);
  });
  if (mode === 'sales-fixture' || mode === 'resume-fixture') {
    await salesTest();
  } else if (mode === 'baseline') {
    await phase('sequential', async () => {
      for (let i = 0; i < 24 && !halt; i++) await cycle(i % 2 === 0);
    });
  } else if (mode === 'load') {
    for (const n of [24, 96, 160, 200]) {
      await grow(n);
      await paced(n, 12000, n === 24 ? 1 : 2);
      await ready();
    }
    await paced(200, 10000, 7, true);
  } else {
    for (const n of [8, 16, 24, 30]) {
      await grow(n);
      for (let j = 0; j < 2; j++) {
        let temp: Record<string, string>;
        await event(
          n,
          async () => {
            temp = await login();
          },
          'open',
        );
        await event(n, async () => logout(temp), 'close');
      }
    }
  }
} catch (e) {
  halt ||= e instanceof Error ? e.message : 'Fallo';
} finally {
  ended = true;
  sockets.forEach((ws) => ws.close());
  for (const session of sessions)
    try {
      await logout(session);
    } catch {
      halt += ' cierre pendiente';
    }
  try {
    await ready();
  } catch {
    halt += ' revisar disponibilidad';
  }
  save();
  console.log(JSON.stringify({ ended, halt, remaining: sessions.size, changes }));
  if (halt) process.exitCode = 1;
}
