// Explicit staging-only test. Persists one virtual card sale and one cash pickup
// in the seeded grocery. The separate recovery scenario requires the later pilot state.
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { gatewayOrigin, pointOrigin } from './origins';

const shop = 'https://laveracruzana.cobrario.com';
const id = () => crypto.randomUUID().replaceAll('-', '');
const binding = id();
const web: Record<string, string> = { Origin: pointOrigin, 'X-Point-Binding': binding };
let step = 'parámetros';
function check(value: unknown): asserts value {
  if (!value) throw Error();
}
async function call(route: string, data?: object, expected = 200) {
  const pub = route.startsWith('/mock/');
  const r = await fetch(gatewayOrigin + (pub || route === '/readyz' ? route : '/api/pos/' + route), {
    method: data ? 'POST' : 'GET',
    headers: {
      ...(pub ? { Origin: shop } : route === '/readyz' ? {} : web),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  });
  if (r.status !== expected) {
    console.error(route, 'HTTP', r.status);
    throw Error();
  }
  if (route === 'login') {
    const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
    check(
      cookie.startsWith('point_pos_' + web['X-Point-Binding'] + '=') &&
        /^[\da-f]{64}$/.test(cookie.split('=')[1]),
    );
    web.Cookie = cookie;
  }
  return r.json();
}
type Item = { name: string; id: number; price: number; stock: number; pickupHeld: number; code: string };
function item(b: { products: Item[] }, name: string) {
  const p = b.products.find((p) => p.name === name);
  check(p);
  return p;
}
async function run() {
  const recovery = Bun.argv[2] === '--resume-virtual-sale';
  check(Bun.argv.length === 3 && (recovery || Bun.argv[2] === '--two-fictitious-sales'));
  check(gatewayOrigin === 'https://api.cobrario.com' && pointOrigin === 'https://app.cobrario.com');
  const state = await call('/readyz');
  check(state.environment === 'staging' && state.ready);
  const f = '.tools/point-staging/hosted/la-veracruzana.json';
  const stat = lstatSync(f);
  check(stat.isFile() && !(stat.mode & 0o077));
  const creds = JSON.parse(readFileSync(f, 'utf8'));
  check(creds.tenant === 'la-veracruzana' && creds.login === 'marina');
  step = 'cuenta de prueba';
  await call('login', creds);
  const me = await call('me');
  check(
    me.scope.tenant === creds.tenant && me.card === 'sandbox' && (await call('subscription')).sandbox,
  );
  const branch = async () => (await call('snapshot')).branch;
  const b = await branch();
  const { code } = await call('/mock/store-domain', {});
  check(
    code === b.storefront.code && b.name === 'La Veracruzana' && b.sales.length === (recovery ? 10 : 7),
  );
  const catalog = () => call('/mock/store', { code });
  const box = 'Caja 01';
  const shiftId = b.boxes.find((till: { name: string }) => till.name === box)?.shiftId;
  check(typeof shiftId === 'string' && shiftId.length >= 8);
  check((await call('terminal/pending')) === null);
  if (recovery) {
    step = 'prerrequisitos del ensayo de recuperación';
    const p = item(b, 'Agua natural 1 L');
    check(
      p.price === 1600 &&
        p.stock > 10 &&
        p.pickupHeld === 2 &&
        item(await catalog(), p.name).stock === p.stock - p.pickupHeld,
    );
    const lines = [{ id: p.id, qty: 1, price: p.price }];
    const draft = { lines, amount: p.price, attempt: id() };
    // Fail closed even if the first call times out or a second process starts.
    writeFileSync('.tools/point-staging/hosted/resume-16.attempted', new Date().toISOString(), {
      flag: 'wx',
      mode: 0o600,
    });
    step = 'inicio de pago virtual';
    const started = Date.now();
    const first = await call('terminal', draft);
    check(/^ORD[A-Z0-9]+$/.test(first.order));
    step = 'recuperación tras nueva sesión';
    await call('logout', {});
    delete web.Cookie;
    web['X-Point-Binding'] = id();
    await call('login', creds);
    const pending = await call('terminal/pending');
    check(pending.order === first.order && pending.attempt === draft.attempt);
    const resumed = { ...draft, attempt: id() };
    await call('terminal', { ...resumed, lines: [{ ...lines[0], qty: 2 }], amount: 3200 }, 409);
    let result = await call('terminal', resumed);
    for (let i = 0; i < 60 && result.state === 'pending'; i++) {
      check(result.order === first.order);
      await Bun.sleep(1500);
      result = await call('terminal', { ...resumed, order: first.order });
    }
    check(result.state === 'approved' && result.order === first.order);
    step = 'conciliación de la venta recuperada';
    const sale = {
      box,
      shiftId,
      lines,
      requestId: id(),
      payments: { Tarjeta: p.price },
      received: p.price,
      paymentRef: 'MP-' + first.order,
    };
    const receipt = await call('sales', sale);
    check(
      receipt.total === p.price &&
        receipt.paymentRef === sale.paymentRef &&
        (await call('sales', sale)).id === receipt.id,
    );
    await call('sales', { ...sale, requestId: id() }, 409);
    const final = await branch();
    check(final.sales.length === 11 && (await call('terminal/pending')) === null);
    check(
      item(final, p.name).stock === p.stock - 1 &&
        item(final, p.name).pickupHeld === p.pickupHeld &&
        item(await catalog(), p.name).stock === p.stock - p.pickupHeld - 1,
    );
    console.log(
      'OK · Sandbox MXN 16 · nueva sesión, carrito distinto rechazado, una orden, un ticket, sin pendientes.',
      Date.now() - started,
      'ms. Agua',
      p.stock,
      '→',
      p.stock - 1,
    );
    return;
  }
  const card = item(b, 'Frijol negro 900 g');
  const cash = item(b, 'Azúcar estándar 1 kg');
  for (const p of [card, cash])
    check(p.stock > 12 && p.pickupHeld === 0 && p.stock === item(await catalog(), p.name).stock);
  check(card.price === 4200 && cash.price === 3200 && /^\d{13}$/.test(cash.code));
  const line = ({ id, price }: Item) => [{ id, qty: 1, price }];
  const draft = { lines: line(card), amount: card.price, attempt: id() };
  step = 'terminal virtual';
  const start = Date.now();
  let result = await call('terminal', draft);
  for (let n = 0; n < 42 && result.state === 'pending'; n++) {
    await Bun.sleep(1500);
    result = await call('terminal', { ...draft, order: result.order });
  }
  check(result.state === 'approved' && /^ORD[A-Z0-9]+$/.test(result.order));
  const time = Date.now() - start;
  step = 'confirmar tarjeta';
  const payment = {
    box,
    shiftId,
    requestId: id(),
    lines: line(card),
    payments: { Tarjeta: card.price },
    received: card.price,
    paymentRef: 'MP-' + result.order,
  };
  const ticket = await call('sales', payment);
  check(
    ticket.total === card.price &&
      ticket.paymentRef === payment.paymentRef &&
      (await call('sales', payment)).id === ticket.id,
  );
  check(item(await catalog(), card.name).stock === card.stock - 1);
  console.log(
    'OK · Point virtual MXN 42 · aprobación en',
    time,
    'ms, referencia validada, ticket único y stock actualizado.',
  );
  step = 'reserva';
  const order = { id: id(), code, channel: 'Tienda en línea', lines: line(cash) };
  const status = async () => (await call('/mock/track', order)).status;
  const created = await call('/mock/place', order);
  check(created.id === order.id && created.status === 'Nuevo');
  try {
    for (const status of ['En preparación', 'Listo'])
      await call('order-status', { id: order.id, status });
    check((await status()) === 'Listo');
    const reserved = item(await branch(), cash.name);
    check(
      reserved.stock === cash.stock &&
        reserved.pickupHeld === 1 &&
        item(await catalog(), cash.name).stock === cash.stock - 1,
    );
    step = 'cotejo de artículos';
    const sale = {
      requestId: id(),
      orderId: order.id,
      box,
      shiftId,
      lines: order.lines,
      payments: { Efectivo: cash.price },
      received: cash.price,
    };
    await call('sales', { ...sale, pickupScans: [{ code: card.code, qty: 1 }] }, 409);
    check((await status()) === 'Listo' && item(await branch(), cash.name).pickupHeld === 1);
    step = 'entrega';
    const complete = { ...sale, pickupScans: [{ code: cash.code, qty: 1 }] };
    const receipt = await call('sales', complete);
    check(
      receipt.total === cash.price &&
        (await call('sales', complete)).id === receipt.id &&
        (await status()) === 'Entregado',
    );
    const after = await branch(),
      p = item(after, cash.name);
    check(
      p.stock === cash.stock - 1 &&
        p.pickupHeld === 0 &&
        item(await catalog(), cash.name).stock === p.stock &&
        after.sales.length === 9,
    );
    console.log(
      'OK · Pedido en subdominio, reserva, rechazo de código ajeno, entrega por MXN 32, reintento y existencias finales.',
    );
  } catch (err) {
    if (['Nuevo', 'En preparación', 'Listo'].includes(await status()))
      await call('order-status', { id: order.id, status: 'Cancelado' });
    throw err;
  }
}
try {
  await run();
} catch {
  console.error('Revisa el piloto antes de repetir. Etapa de ' + step);
  process.exitCode = 1;
} finally {
  if (web.Cookie)
    await call('logout', {}).catch(() => {
      console.error('No se confirmó la salida.');
      process.exitCode = 1;
    });
}
