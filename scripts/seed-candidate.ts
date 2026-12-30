// Hosted mode runs OFFLINE in the staging image, on a disposable volume copy.
// Discard the copy on failure. No public route, remote call or production mode.
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { randomBytes, randomInt } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startApi } from './point-api';
import { stagingImage, walletOrigin } from '../src/wallet-origins';

const [mode, ...extra] = Bun.argv.slice(2);
const dry = mode === '--check';
const hosted = mode === '--hosted-staging';
const hostedDB = '/data/point.sqlite';
if (
  extra.length ||
  (hosted
    ? !stagingImage ||
      walletOrigin !== 'https://wallet.cobrario.com' ||
      process.env.POINT_API_DB !== hostedDB
    : stagingImage || (!dry && mode !== '--local-staging'))
)
  throw Error('El modo de preparación no corresponde a este entorno.');
process.umask(0o077);
for (const name of Object.keys(process.env)) if (name.startsWith('POINT_')) delete process.env[name];
process.env.POINT_RELEASE = '1';
process.env.TZ = 'America/Mexico_City';
const local = resolve(import.meta.dir, '../.tools/point-staging');
if (!dry && !hosted) {
  mkdirSync(local, { recursive: true, mode: 0o700 });
  if (realpathSync(local) !== local) throw Error('Se requiere una carpeta local sin enlaces.');
}
const folder = hosted
  ? '/data/pilot'
  : dry
    ? mkdtempSync(join(tmpdir(), 'cobrario-candidate-'))
    : join(local, 'candidate');
if (!dry && !hosted) {
  if (existsSync(folder)) throw Error('Ya existe un candidato. No se sobrescribieron datos.');
  mkdirSync(folder, { mode: 0o700 });
}
const database = hosted ? hostedDB : join(folder, 'point.sqlite');
const environment = hosted ? 'hosted-staging' : 'local-staging';
type Pilot = { admin: string; shops: [string, string]; pin: string; totpKey: string };
function readPilot(): Pilot {
  try {
    const dir = lstatSync(folder);
    const db = lstatSync(database);
    const uid = process.geteuid!();
    if (
      !dir.isDirectory() ||
      realpathSync(folder) !== folder ||
      (dir.mode & 0o777) !== 0o700 ||
      dir.uid !== uid ||
      !db.isFile() ||
      realpathSync(database) !== database ||
      db.nlink !== 1 ||
      !db.size ||
      ['runtime.json', 'escenarios.json'].some((name) =>
        lstatSync(join(folder, name), { throwIfNoEntry: false }),
      )
    )
      throw Error();
    const fd = openSync(
      join(folder, 'credentials.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const file = fstatSync(fd);
      if (
        !file.isFile() ||
        file.uid !== uid ||
        file.nlink !== 1 ||
        ![0o400, 0o600].includes(file.mode & 0o777) ||
        file.size > 4096
      )
        throw Error();
      const data = JSON.parse(readFileSync(fd, 'utf8'));
      if (
        !Array.isArray(data?.shops) ||
        data.shops.length !== 2 ||
        typeof data.pin !== 'string' ||
        !/^\d{6}$/.test(data.pin) ||
        data.pin === '123456' ||
        typeof data.totpKey !== 'string' ||
        !/^[a-fA-F0-9]{64}$/.test(data.totpKey)
      )
        throw Error();
      const passwords = [data.admin, ...data.shops];
      if (
        new Set(passwords).size !== 3 ||
        passwords.some(
          (p) => typeof p !== 'string' || Array.from(p.trim()).length < 15 || Buffer.byteLength(p) > 256,
        )
      )
        throw Error();
      return { ...data, totpKey: data.totpKey.toLowerCase() };
    } finally {
      closeSync(fd);
    }
  } catch {
    throw Error(
      'Revisa la copia de staging, el directorio privado y las credenciales del piloto. No se inició el alta.',
    );
  }
}
const pilot = hosted ? readPilot() : undefined;
if (hosted) {
  // SQLite may need to recover WAL state on the offline copy after a shutdown.
  const db = new Database(database, { readwrite: true, create: false });
  try {
    db.run('PRAGMA query_only=ON');
    const exists = (sql: string) => !!db.query(sql).get();
    if (!exists("SELECT 1 FROM branches WHERE tenant='point-staging' LIMIT 1"))
      throw Error('La copia no contiene el negocio de staging.');
    if (
      exists(
        "SELECT 1 FROM branches WHERE tenant IN ('operacion-cobrario','la-veracruzana','papel-y-tinta')",
      ) ||
      exists("SELECT 1 FROM wallet_accounts WHERE phone='520000000061'") ||
      (exists("SELECT 1 FROM sqlite_master WHERE type='table' AND name='verified_contacts'") &&
        exists(
          "SELECT 1 FROM verified_contacts WHERE realm='wallet' AND email='compras@example.invalid'",
        )) ||
      (exists("SELECT 1 FROM sqlite_master WHERE type='table' AND name='trial_coupons'") &&
        exists(
          "SELECT 1 FROM trial_coupons WHERE code IN ('VERACRUZ-PLUS','BIENVENIDA-25','REGRESO-CLASES')",
        )) ||
      (exists("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shop_domains'") &&
        exists("SELECT 1 FROM shop_domains WHERE slug IN ('laveracruzana','papelytinta')"))
    )
      throw Error('Ya existen datos del piloto. No se inició el alta.');
  } finally {
    db.close();
  }
}
const save = (name: string, data: object) =>
  writeFileSync(join(folder, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const secret = () => randomBytes(24).toString('base64url');
const id = () => crypto.randomUUID().replaceAll('-', '');
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const barcode = (shop: number, entry: number) => {
  const body = '20991' + shop + String(entry).padStart(6, '0');
  const sum = [...body].reduce((a, v, i) => a + Number(v) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
};

type Product = [string, string, number, number, number, number, number?];
type Shop = {
  tenant: string;
  login: string;
  name: string;
  display: string;
  address: string;
  pickup: string;
  supplier: string;
  inventory: Product[];
  issue: [string, string, string];
};
const shops: Shop[] = [
  {
    tenant: 'la-veracruzana',
    login: 'marina',
    name: 'Marina Robles',
    display: 'La Veracruzana',
    address: 'Pasaje del Cafetal 18, colonia Ensayo, Xalapa, Veracruz (ficticia)',
    pickup: 'Mostrador de abarrotes, junto a la entrada. Lunes a sábado de 8 a 19 h.',
    supplier: 'Distribuidora del Cafetal',
    issue: [
      'stock',
      'Pocas piezas de leche y pan',
      'Ya pedimos reposición al proveedor. ¿Cómo actualizamos las existencias cuando llegue la mercancía?',
    ],
    inventory: [
      ['Café de Coatepec molido 250 g', 'Café', 13900, 8650, 24, 6],
      ['Leche entera 1 L', 'Lácteos', 2850, 2120, 6, 6, 2],
      ['Pan blanco 620 g', 'Panadería', 4700, 3450, 5, 5, 5],
      ['Agua natural 1 L', 'Bebidas', 1600, 910, 55, 12, 4],
      ['Frijol negro 900 g', 'Despensa', 4200, 3160, 31, 6, 13],
      ['Arroz extra 1 kg', 'Despensa', 3450, 2430, 29, 7, 7],
      ['Azúcar estándar 1 kg', 'Despensa', 3200, 2250, 24, 6, 15],
      ['Huevos blancos 12 pzas', 'Frescos', 4650, 3520, 16, 4, 6],
      ['Aceite vegetal 1 L', 'Despensa', 4800, 3710, 19, 5, 9],
      ['Yogur natural 1 L', 'Lácteos', 4950, 3680, 14, 4, 14],
      ['Jugo de naranja 1 L', 'Bebidas', 3600, 2480, 17, 5, 11],
      ['Refresco de cola 600 ml', 'Bebidas', 2000, 1410, 36, 8, 1],
      ['Papas clásicas 45 g', 'Botanas', 1800, 1210, 34, 8, 3],
      ['Galletas de chocolate 120 g', 'Botanas', 2650, 1670, 23, 5, 10],
      ['Sal de mesa 1 kg', 'Despensa', 2150, 1410, 17, 4, 12],
      ['Miel de azahar 350 g', 'Producto local', 9200, 6450, 10, 3],
      ['Salsa de chile seco 150 g', 'Producto local', 5850, 3690, 0, 3],
      ['Bolsa reutilizable', 'Mostrador', 2500, 1200, 40, 6],
    ],
  },
  {
    tenant: 'papel-y-tinta',
    login: 'diego',
    name: 'Diego Olvera',
    display: 'Papel y Tinta',
    address: 'Andador del Boceto 7, colonia Muestra, Puebla, Puebla (ficticia)',
    pickup: 'Área de impresiones del local 7. Lunes a viernes de 9 a 18 h.',
    supplier: 'Mayorista Escolar del Valle',
    issue: [
      'store',
      'Confirmar la entrega de un pedido',
      'El pedido ya está listo. ¿Cómo revisamos los artículos antes de cobrarlo en mostrador?',
    ],
    inventory: [
      ['Cuaderno profesional rayado 100 hojas', 'Cuadernos', 4900, 3150, 36, 8],
      ['Bolígrafo azul punto medio', 'Escritura', 950, 430, 9, 10],
      ['Lápiz de grafito HB', 'Escritura', 750, 350, 32, 10],
      ['Resaltador amarillo', 'Escritura', 2200, 1150, 23, 5],
      ['Goma blanca suave', 'Escritura', 1100, 550, 35, 7],
      ['Sacapuntas metálico', 'Escritura', 1250, 650, 29, 6],
      ['Carpeta de argollas 1 pulgada', 'Archivo', 8250, 5300, 15, 4],
      ['Hojas tamaño carta 500 pzas', 'Papel', 12800, 9450, 14, 4],
      ['Cartulina blanca 50 × 65 cm', 'Papel', 950, 410, 60, 15],
      ['Pegamento en barra 21 g', 'Manualidades', 2800, 1550, 22, 6],
      ['Tijeras escolares 13 cm', 'Manualidades', 3650, 2070, 12, 4],
      ['Colores de madera 12 pzas', 'Dibujo', 8900, 5810, 20, 6],
      ['Regla transparente 30 cm', 'Dibujo', 1800, 895, 14, 5],
      ['Cinta adhesiva 18 mm', 'Oficina', 2450, 1420, 15, 5],
      ['Marcador para pizarrón negro', 'Oficina', 2900, 1590, 0, 4],
      ['Impresión en blanco y negro', 'Mostrador', 150, 55, 700, 100],
    ],
  },
];
const admin = { tenant: 'operacion-cobrario', login: 'plataforma', password: pilot?.admin ?? secret() };
// Insert only synthetic fixture data into the offline copy. Never configure,
// store or simulate the owner's second factor to populate the demonstration.
function fixture(write: (db: Database) => void) {
  const db = new Database(database, { readwrite: true, create: false });
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.transaction(() => write(db))();
  } finally {
    db.close();
  }
}
let api: Awaited<ReturnType<typeof startApi>> | undefined;
let session = '',
  branch = '';
async function call(path: string, body?: object, expected = 200) {
  const { env } = api!;
  const response = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/' + path, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      Authorization: 'Bearer ' + env.POINT_API_TOKEN,
      'Content-Type': 'application/json',
      ...(session ? { 'X-Point-Session': session } : {}),
      ...(branch ? { 'X-Point-Branch': branch } : {}),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, expected, path + ' HTTP ' + response.status);
  return response.json();
}
const pos = (path: string, body?: object, expected?: number) => call('pos/' + path, body, expected);
const write = (path: string, body: object) => pos(path, { ...body, requestId: id() });
const logout = async () => {
  branch = '';
  await pos('logout', {});
  session = '';
};
const attach = async (credentials: object) => {
  const result = await pos('login', credentials);
  assert.ok(result.session);
  session = result.session;
  return result.scope;
};
const cases: string[] = [];
const summary: object[] = [];
try {
  api = await startApi({ database });
  const operator = await pos('register', {
    ...admin,
    name: 'Operación de Cobrario',
    branchName: 'Plataforma',
    business: { businessName: 'Operación de Cobrario', address: 'Oficina virtual de pruebas' },
  });
  session = operator.session;
  await logout();
  api.api.kill();
  await api.api.exited;
  const principal = admin.tenant + '/' + operator.scope.user;
  process.env.POINT_SUPER_ADMIN = principal;
  process.env.POINT_TOTP_KEY = pilot?.totpKey ?? randomBytes(32).toString('hex');
  api = await startApi({ database, trialAdmin: principal });
  if (!hosted) save('super-admin.json', admin);
  await pos('login', admin, 403);
  const now = Math.floor(Date.now() / 60000) * 60000;
  fixture((db) => {
    const add = db.prepare(
      'INSERT INTO trial_coupons(code,plan,kind,benefit,max_uses,starts,ends,active,created) VALUES(?,?,?,?,?,?,?,1,?)',
    );
    for (const offer of [
      ['VERACRUZ-PLUS', 'Plus', 'months', 2, 1],
      ['BIENVENIDA-25', '*', 'percent', 25, 10],
      ['REGRESO-CLASES', 'Pro', 'amount', 2000, 5],
    ]) {
      add.run(...offer, now - 60000, now + 90 * 86400000, now);
    }
  });
  const wallet = { phone: '0000000061', pin: pilot?.pin ?? String(randomInt(200000, 999999)) };
  const buyer = await call('identity/signup', {
    app: 'wallet',
    contact: { email: 'compras@example.invalid', phone: '52' + wallet.phone },
    data: { ...wallet, name: 'Ana Luna' },
  });
  assert.ok(buyer.session);
  await call('logout', { session: buyer.session });
  if (!hosted) save('wallet.json', wallet);
  for (const [index, shop] of shops.entries()) {
    const credentials = {
      tenant: shop.tenant,
      login: shop.login,
      password: pilot?.shops[index] ?? secret(),
    };
    const account = await call('identity/signup', {
      app: 'pos',
      contact: { email: shop.login + '@example.invalid', phone: '' },
      data: {
        ...credentials,
        name: shop.name,
        branchName: shop.display,
        business: { businessName: shop.display, address: shop.address },
      },
    });
    session = account.session;
    const profile = await pos('business');
    assert.equal(profile.businessName, shop.display);
    assert.equal(profile.latitude, null);
    if (!hosted) save(shop.tenant + '.json', credentials);
    assert.equal((await pos('subscription')).superAdmin, false);
    await pos('support/businesses', {}, 403);
    if (index === 0) {
      const campaign = { plan: 'Plus', code: 'VERACRUZ-PLUS' };
      const offer = await pos('subscription/quote', campaign);
      assert.equal(offer.due, 0);
      await write('subscription/activate', { ...campaign, due: offer.due, months: offer.months });
    }
    const products = [];
    for (const [i, [name, category, price, cost, stock, min, image]] of shop.inventory.entries()) {
      products.push(
        await write('products', {
          name,
          category,
          price,
          cost,
          stock,
          min,
          image: image ? image + '.png' : '',
          code: barcode(index + 1, i + 1),
        }),
      );
    }
    const line = (i: number, qty = 1) => ({ id: products[i].id, qty, price: products[i].price });
    if (index === 0) {
      await write('lots', { productId: products[1].id, code: 'LAC-001', expiry: day(4), qty: 6 });
      await write('lots', { productId: products[9].id, code: 'YOG-002', expiry: day(12), qty: 14 });
    }
    await write('promotions', {
      productId: products[3].id,
      name: 'Paquete de tres',
      min: 3,
      percent: 10,
      start: day(-1),
      end: day(30),
      active: true,
    });
    const supplier = await write('suppliers', { name: shop.supplier });
    await write('purchases', {
      supplierId: supplier.id,
      lines: [1, products.length - 2].map((i) => ({
        id: products[i].id,
        cost: products[i].cost,
        qty: 24,
      })),
    });
    const box = 'Caja 01',
      fund = 50000;
    let { shiftId } = await write('tills', { box, action: 'open', amount: fund });
    let shift = fund,
      total = 0;
    const baskets = [
      [line(1), line(2)],
      [line(3), line(4, 2)],
      [line(7), line(8)],
      [line(9), line(4)],
      [line(0), line(1)],
      [line(11), line(12)],
      [line(3), line(5), line(6)],
    ];
    for (const [turn, lines] of baskets.entries()) {
      const amount = lines.reduce((sum, one) => sum + one.qty * one.price, 0);
      const sale = await write('sales', {
        box,
        shiftId,
        lines,
        payments: { Efectivo: amount },
        received: amount,
      });
      assert.equal(sale.total, amount);
      shift += amount;
      total += amount;
      if (turn === 3) {
        const cut = await write('tills', { box, shiftId, action: 'close', amount: shift });
        assert.equal(cut.difference, 0);
        ({ shiftId } = await write('tills', { box, action: 'open', amount: fund }));
        shift = fund;
      }
    }
    // Model a former Plus subscriber with an outstanding pickup. This runs
    // only on a fresh, offline staging seed, never as a migration.
    const fixturePlan = (insert: boolean) => {
      const db = new Database(database, { readwrite: true, create: false });
      try {
        const result = insert
          ? db
              .query("INSERT INTO trial_subscriptions(tenant,plan,until_ms) VALUES(?,'Plus',?)")
              .run(shop.tenant, now + 86400000)
          : db
              .query(
                "UPDATE trial_subscriptions SET until_ms=? WHERE tenant=? AND plan='Plus' AND until_ms=?",
              )
              .run(now - 86400000, shop.tenant, now + 86400000);
        assert.equal(result.changes, 1);
      } finally {
        db.close();
      }
    };
    if (index === 1) fixturePlan(true);
    await pos('settings', {
      version: 0,
      pickup: shop.pickup,
      open: true,
      hidden: [products.at(-1).id],
      receiptNote: 'Gracias por comprar en ' + shop.display + '. Ticket de prueba sin valor fiscal.',
    });
    const pub = await pos('publish', {});
    assert.equal(pub.slug, index === 0 ? 'laveracruzana' : 'papelytinta');
    const lines = [line(0), line(3, 2)];
    const order = await call('place', { code: pub.code, id: id(), channel: 'Tienda en línea', lines });
    assert.equal(order.status, 'Nuevo');
    await pos('order-status', { id: order.id, status: 'En preparación' });
    await pos('order-status', { id: order.id, status: 'Listo' });
    const catalog = await call('store', { code: pub.code });
    assert.equal(catalog.products.length, products.length - 2);
    const { branch: current } = await pos('snapshot');
    assert.equal(current.sales.length, baskets.length);
    assert.equal(current.customerOrders[0].status, 'Listo');
    assert.equal(current.products.length, products.length);
    for (const l of lines) {
      const p = current.products.find((row: { id: number }) => row.id === l.id);
      assert.equal(p.pickupHeld, l.qty);
      assert.equal(
        catalog.products.find((row: { id: number }) => row.id === l.id).stock,
        p.stock - l.qty,
      );
    }
    if (index === 1) {
      fixturePlan(false);
      const paused = await call('store', { code: pub.code });
      assert.equal(paused.open, false);
      assert.deepEqual(paused.products, []);
      assert.equal((await call('track', { code: pub.code, id: order.id })).status, 'Listo');
    }
    const [category, subject, message] = shop.issue;
    const ticket = await write('support/create', {
      branch: account.scope.branch,
      category,
      priority: 'normal',
      subject,
      message,
    });
    cases.push(ticket.id);
    if (index === 1) await pos('support/thread', { id: cases[0] }, 404);
    if (index === 0) {
      branch = (await pos('branches', { name: 'La Veracruzana Norte' })).id;
      await pos('business', {
        businessName: shop.display,
        address: 'Calle La Prueba 20, local 2, Xalapa (ficticia)',
      });
      for (const p of products.slice(0, 8)) {
        const { name, category, price, cost, min, image, code } = p;
        await write('products', { name, category, price, cost, min, image, code, stock: 12 });
      }
      await write('tills', { box, action: 'create' });
      branch = '';
    }
    const overview = await pos('overview');
    assert.equal(overview.branches.length, index === 0 ? 2 : 1);
    summary.push({
      tenant: shop.tenant,
      name: shop.display,
      plan: (await pos('subscription')).plan,
      products: products.length,
      branches: overview.branches.length,
      online: index === 0 ? catalog.products.length : 0,
      sales: baskets.length,
      totalMXN: total / 100,
      drawerMXN: shift / 100,
      slug: pub.slug,
      store: (hosted ? walletOrigin : 'http://127.0.0.1:4603') + '/#tienda/' + pub.code,
      order: lines.map((l) => {
        const p = products.find((row) => row.id === l.id);
        return { name: p.name, code: p.code, qty: l.qty };
      }),
    });
    await logout();
    await attach(credentials);
    assert.equal((await pos('me')).verified, true);
    await logout();
  }
  fixture((db) => {
    const at = Date.now();
    const find = db.prepare("SELECT 1 FROM support_cases WHERE id=? AND tenant=? AND state='open'");
    for (const [i, shop] of shops.entries()) assert(find.get(cases[i], shop.tenant));
    const reply = db.prepare(
      "INSERT INTO support_messages(case_id,actor_tenant,actor_id,request_id,sender,message,state,at) VALUES(?,?,?,?,'support',?,'waiting',?)",
    );
    reply.run(
      cases[0],
      admin.tenant,
      operator.scope.user,
      id(),
      'En Compras, abre el pedido de Distribuidora del Cafetal y confirma la recepción al contar las piezas. Revisa después Inventario.',
      at,
    );
    const update = db.prepare(
      "UPDATE support_cases SET state='waiting',version=2,updated=? WHERE id=? AND version=1",
    );
    assert.equal(update.run(at, cases[0]).changes, 1);
    assert(
      db
        .query("SELECT 1 FROM trial_activations WHERE code='VERACRUZ-PLUS' AND tenant='la-veracruzana'")
        .get(),
    );
    assert(!db.query('SELECT 1 FROM staff_totp WHERE tenant=?').get(admin.tenant));
  });
  save('escenarios.json', {
    environment,
    created: new Date().toISOString(),
    businesses: summary,
  });
  save('runtime.json', {
    environment,
    POINT_SUPER_ADMIN: principal,
    POINT_TOTP_KEY: process.env.POINT_TOTP_KEY,
  });
  for (const file of hosted
    ? ['runtime.json', 'escenarios.json']
    : [
        'point.sqlite',
        'runtime.json',
        'super-admin.json',
        'wallet.json',
        ...shops.map((s) => s.tenant + '.json'),
      ]) {
    assert.equal(lstatSync(join(folder, file)).mode & 0o077, 0);
  }
  console.log(
    'OK · 2 comercios, 3 sucursales, 42 productos, 14 ventas, 2 cortes, 2 pedidos listos, 2 casos, 3 cupones y Wallet.',
  );
  if (!dry && !hosted) console.log('Candidato local:', folder, '\nPOINT_SUPER_ADMIN=' + principal);
} catch (error) {
  if (hosted)
    throw Error('El piloto no se completó. Descarta esta copia de staging y revisa la configuración.');
  throw error;
} finally {
  if (api && api.api.exitCode === null) {
    api.api.kill();
    await api.api.exited;
  }
  if (dry) rmSync(folder, { recursive: true, force: true });
}
