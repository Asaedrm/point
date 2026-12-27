// bun deploy/staging/verify-pilot.ts [--domains]
// Only the three short-lived login/logout sessions and their audit events write
// to staging. No registrations, messages, support inspections or commerce writes.
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminOrigin, gatewayOrigin, pointOrigin, walletOrigin } from './origins';

const shops = [
  { file: 'la-veracruzana', slug: 'laveracruzana', name: 'La Veracruzana' },
  { file: 'papel-y-tinta', slug: 'papelytinta', name: 'Papel y Tinta' },
] as const;
type Shop = (typeof shops)[number];
type HeadersMap = Record<string, string>;
type Path =
  | '/readyz'
  | '/api/pos/identity'
  | '/api/pos/login'
  | '/api/pos/me'
  | '/api/pos/shop'
  | '/api/pos/shop/stats'
  | '/api/pos/shops/list'
  | '/api/pos/subscription'
  | '/api/pos/support/businesses'
  | '/api/pos/snapshot'
  | '/api/pos/logout'
  | '/mock/store-domain'
  | '/mock/store';
const domains = process.argv.includes('--domains');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../.tools/point-staging/hosted');
const deadline = () => AbortSignal.timeout(10_000);
const codePattern = /^[a-f0-9]{32}$/;

// Never print arbitrary response bodies, filesystem exceptions, cookies,
// request headers or assertion diffs. Every diagnostic is written locally.
class PilotFailure extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new PilotFailure(message);
}

function credentials(file: 'super-admin' | Shop['file']) {
  const path = join(root, file + '.json');
  try {
    check(realpathSync(path) === path, 'Se requiere el archivo original de credenciales.');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      check(
        stat.isFile() && stat.nlink === 1 && (stat.mode & 0o077) === 0 && stat.size <= 4096,
        'Revisa los permisos del archivo de credenciales.',
      );
      const { tenant, login, password } = JSON.parse(readFileSync(fd, 'utf8'));
      check(
        tenant === (file === 'super-admin' ? 'operacion-cobrario' : file) &&
          typeof login === 'string' &&
          login.length &&
          typeof password === 'string' &&
          password.length,
        'Credenciales incompletas o de otro negocio.',
      );
      return { tenant, login, password };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof PilotFailure) throw error;
    throw new PilotFailure('No se pudo leer el archivo privado del piloto.');
  }
}

async function request(path: Path, headers: HeadersMap = {}, data?: object) {
  const res = await fetch(gatewayOrigin + path, {
    method: data ? 'POST' : 'GET',
    headers: data ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: data ? JSON.stringify(data) : undefined,
    redirect: 'error',
    cache: 'no-store',
    signal: deadline(),
  });
  check(res.status === 200, path + ' devolvió HTTP ' + res.status);
  // A policy error on the login response still needs to trigger logout.
  if (path !== '/api/pos/login') checkHeaders(path, headers, res);
  return res;
}

function checkHeaders(path: Path, headers: HeadersMap, res: Response) {
  check(/no-store/i.test(res.headers.get('cache-control') ?? ''), path + ' permite caché.');
  if (headers.Origin) {
    check(
      res.headers.get('access-control-allow-origin') === headers.Origin,
      path + ' rechazó el origen.',
    );
    const domain = shops.some(({ slug }) => headers.Origin === 'https://' + slug + '.cobrario.com');
    check(
      res.headers.get('access-control-allow-credentials') === (domain ? null : 'true'),
      path + ' tiene una política CORS inesperada.',
    );
  }
}

async function live(Origin: string, code: string) {
  // Bun supports custom Origin for a WebSocket client. Only a public catalog
  // reference is sent. No staff cookies are available to the socket.
  const Socket = WebSocket as unknown as new (
    url: string,
    options: { headers: HeadersMap },
  ) => WebSocket;
  const ws = new Socket('wss://api.cobrario.com/api/pos/live', { headers: { Origin } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolveReady, reject) => {
      const fail = () => reject(new PilotFailure('WSS no confirmó la suscripción pública.'));
      timer = setTimeout(fail, 8000);
      ws.onopen = () => ws.send(JSON.stringify({ kind: 'store', code }));
      ws.onmessage = ({ data }) => (data === 'ready' ? resolveReady() : fail());
      ws.onerror = ws.onclose = fail;
    });
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}

type Product = {
  id: number;
  name: string;
  price: number;
  stock: number;
  pickupHeld: number;
  archived: boolean;
};
type Branch = {
  name: string;
  remoteId: string;
  products: Product[];
  storefront: { code: string; open: boolean; published: boolean; hidden: number[]; visible?: number[] };
};

async function catalog(Origin: string, branch: Branch, active: boolean) {
  const { code, hidden, visible } = branch.storefront;
  const data = await (await request('/mock/store', { Origin }, { code })).json();
  if (!active) {
    check(
      data?.open === false &&
        data.products.length === 0 &&
        !data.profile &&
        !('profileVersion' in data) &&
        !data.pickup,
      'El catálogo Esencial debe estar cerrado y no mostrar personalización.',
    );
    return;
  }
  check(
    data?.open === true && data.name === branch.name,
    'La tienda está pausada o no corresponde a la sucursal.',
  );
  check(Array.isArray(data.products) && data.products.length > 0, 'Catálogo público vacío.');
  check(Number.isSafeInteger(data.profileVersion), 'Falta la versión del diseño.');
  const refreshed = await (
    await request('/mock/store', { Origin }, { code, profileVersion: data.profileVersion })
  ).json();
  check(
    refreshed.open === true &&
      refreshed.status === 'active' &&
      refreshed.profileVersion === data.profileVersion &&
      !refreshed.profile &&
      Array.isArray(refreshed.products) &&
      refreshed.name === branch.name,
    'La actualización de existencias reenvió el diseño o cambió la tienda.',
  );
  const inventory = new Map(branch.products.map((item) => [item.id, item]));
  const seen = new Set<number>();
  for (const p of data.products) {
    const row = inventory.get(p.id);
    check(
      row &&
        !seen.has(p.id) &&
        !row.archived &&
        !hidden.includes(p.id) &&
        (!visible || visible.includes(p.id)),
      'Hay un artículo ajeno, oculto, archivado o duplicado.',
    );
    check(
      p.name === row.name &&
        p.price === row.price &&
        Number.isSafeInteger(p.stock) &&
        p.stock > 0 &&
        p.stock <= row.stock - row.pickupHeld,
      'El precio o las existencias públicas no coinciden con Caja.',
    );
    check(
      !['cost', 'code', 'barcode', 'pickupHeld', 'supplier'].some((field) => field in p),
      'El catálogo incluye datos privados.',
    );
    seen.add(p.id);
  }
  await live(Origin, code);
}

async function store(shop: Shop, auth: HeadersMap, branchId: string) {
  const { branch } = (await (await request('/api/pos/snapshot', auth)).json()) as { branch: Branch };
  check(branch.remoteId === branchId && branch.name === shop.name, 'Sucursal principal incorrecta.');
  const { code, published, open } = branch.storefront;
  const active = shop.file === 'la-veracruzana';
  const entry = await (await request('/api/pos/shop', auth)).json();
  check(
    entry.plan === (active ? 'Plus' : 'Esencial') && entry.slug === shop.slug && entry.code === code,
    'Plan, alias o código incorrecto.',
  );
  check(
    !active ||
      (published &&
        open &&
        entry.status === 'active' &&
        (!domains || entry.url === 'https://' + shop.slug + '.cobrario.com/')),
    'Falta una tienda Plus publicada y abierta.',
  );
  check(
    active || (!entry.url && !entry.fallback && entry.status !== 'active'),
    'Se ofreció un enlace de venta sin Plus.',
  );
  check(codePattern.test(code), 'Falta el código original.');
  if (active) {
    check(
      Number.isSafeInteger(entry.until) && entry.until > Date.now(),
      'Revisar el vencimiento del periodo Plus simulado.',
    );
    console.log('Vigencia Plus del piloto hasta', new Date(entry.until).toISOString());
    for (const days of [7, 30, 90]) {
      const stats = await (await request('/api/pos/shop/stats', auth, { days })).json();
      check(
        [stats.current, stats.previous].every(
          (row) =>
            row &&
            ['visits', 'orders', 'completed', 'sales'].every(
              (k) => Number.isSafeInteger(row[k]) && row[k] >= 0,
            ),
        ) &&
          stats.branches?.length === 2 &&
          stats.branches.some((row: { name: string }) => row.name === branch.name) &&
          Array.isArray(stats.products) &&
          stats.products.length <= 10,
        'Las estadísticas de la tienda Plus no incluyen los dos periodos y las dos sucursales.',
      );
    }
    console.log('OK · Informes Plus de 7, 30 y 90 días por sucursal y periodo.');
  }
  await catalog(walletOrigin, branch, active);
  if (domains) {
    const Origin = 'https://' + shop.slug + '.cobrario.com';
    const home = await fetch(Origin + '/', { redirect: 'error', cache: 'no-store', signal: deadline() });
    check(
      home.status === 200 && home.headers.get('content-type')?.includes('text/html'),
      'El alias no sirve HTML por HTTPS.',
    );
    const html = await home.text();
    check(
      html.includes('<title>Staging · ') && html.includes('<point-wallet>'),
      'El alias no sirve la tienda de staging.',
    );
    const alias = await (await request('/mock/store-domain', { Origin }, {})).json();
    check(alias?.code === code, 'El alias apunta a otra tienda.');
    await catalog(Origin, branch, active);
  }
  return code;
}

async function session(shop?: Shop) {
  const creds = credentials(shop?.file ?? 'super-admin');
  const binding = crypto.randomUUID().replaceAll('-', '');
  const web = { Origin: shop ? pointOrigin : adminOrigin, 'X-Point-Binding': binding };
  const response = await request('/api/pos/login', web, creds);
  const [cookie, ...attrs] = (response.headers.get('set-cookie') ?? '').split(/;\s*/);
  const [name, value] = cookie.split('=');
  const valid = name === 'point_pos_' + binding && /^[a-f0-9]{64}$/.test(value);
  const auth = { ...web, Cookie: cookie };
  try {
    checkHeaders('/api/pos/login', web, response);
    const login = await response.json();
    check(
      !login.twoFactorRequired,
      'La cuenta ya exige verificación en dos pasos. Usa el acceso interactivo.',
    );
    check(
      valid &&
        !login.session &&
        !login.deviceToken &&
        ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/pos/'].every((attr) =>
          attrs.includes(attr),
        ) &&
        !attrs.some((attr) => /^domain=/i.test(attr)),
      'Cookie de sesión inesperada.',
    );
    const me = await (await request('/api/pos/me', auth)).json();
    check(
      me.scope?.tenant === creds.tenant &&
        me.scope.role === 'owner' &&
        me.scope.branch === login.scope?.branch &&
        me.scope.user === login.scope?.user,
      'El perfil no corresponde a la sesión.',
    );
    check(
      me.twoFactor === false && me.twoFactorAvailable === true,
      'Revisa la configuración de dos pasos del piloto.',
    );
    const plan = await (await request('/api/pos/subscription', auth)).json();
    check(
      plan.sandbox === true && plan.superAdmin === !shop,
      'El rol de plataforma o el entorno es incorrecto.',
    );
    if (shop) {
      check(me.verified === true, 'El propietario de prueba no tiene un correo verificado.');
      return await store(shop, auth, me.scope.branch);
    }
    const list = await (await request('/api/pos/shops/list', auth, {})).json();
    check(
      list.summary?.stores >= 2 &&
        list.summary.active >= 1 &&
        list.rows?.some(
          (s: any) => s.slug === 'papelytinta' && s.plan === 'Esencial' && s.status !== 'active',
        ),
      'Falta el directorio de tiendas del piloto.',
    );
    for (const { file } of shops) {
      const directory = await (
        await request('/api/pos/support/businesses', auth, { search: file })
      ).json();
      check(
        directory.rows?.some(
          (row: { tenant: string; branches: number }) => row.tenant === file && row.branches > 0,
        ),
        'El directorio de soporte no incluye ambos negocios del piloto.',
      );
    }
  } finally {
    if (valid) {
      const logout = await request('/api/pos/logout', auth, {});
      check(
        /Max-Age=0\b/i.test(logout.headers.get('set-cookie') ?? ''),
        'No se confirmó el cierre de la sesión.',
      );
    }
  }
}

let step = 'entorno de staging';
try {
  check(
    process.argv.slice(2).every((arg) => arg === '--domains'),
    'Solo se admite --domains.',
  );
  check(
    process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
      gatewayOrigin === 'https://api.cobrario.com' &&
      pointOrigin === 'https://caja.cobrario.com' &&
      adminOrigin === 'https://admin.cobrario.com' &&
      walletOrigin === 'https://wallet.cobrario.com',
    'Revisa TLS y los orígenes fijos de staging.',
  );
  const ready = await (await request('/readyz')).json();
  check(
    ready?.service === 'point-api' && ready.environment === 'staging' && ready.ready === true,
    'La API no confirmó staging. No se enviaron credenciales.',
  );
  const config = await (
    await request('/api/pos/identity', { Origin: pointOrigin }, { action: 'config' })
  ).json();
  check(
    config.legacy === false && config.emailOnly === true && config.verification === true,
    'Se esperaba un registro con verificación por correo.',
  );
  console.log(
    'OK · HTTPS y staging. Registro por correo ' +
      (config.verification ? 'habilitado' : 'deshabilitado') +
      '. No se enviaron mensajes.',
  );
  step = 'superadministración';
  await session();
  console.log('OK · Acceso, perfil, directorio de soporte y cierre de sesión.');
  const codes = new Set<string>();
  for (const shop of shops) {
    step = shop.name;
    const code = await session(shop);
    check(code && !codes.has(code), 'Las tiendas deben tener códigos distintos.');
    codes.add(code);
    console.log(
      'OK · ' +
        step +
        (shop.file === 'la-veracruzana'
          ? ' · Perfil, inventario, catálogo y WSS'
          : ' · Catálogo cerrado, alias reservado') +
        (domains ? ', incluido el alias HTTPS.' : '.'),
    );
  }
  if (!domains) console.log('Alias externos omitidos. Usa --domains después de configurar DNS y TLS.');
} catch (error) {
  console.error(
    'Fallo en ' +
      step +
      ' · ' +
      (error instanceof PilotFailure ? error.message : 'No se pudo validar la conexión o la respuesta.'),
  );
  process.exitCode = 1;
}
