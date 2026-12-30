// Read-only except for the optional, explicit creation of one staging campaign.
// Never activate a membership or use up an offer in the shared test business.
import assert from 'node:assert/strict';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminOrigin, pointOrigin } from './origins';

const api = 'https://api.cobrario.com';
const code = 'PRUEBA-PLUS2';
const create = process.argv.includes('--create-example');
const pilot = process.argv.includes('--pilot');
assert.ok(
  process.argv.slice(2).every((arg) => ['--pilot', '--create-example'].includes(arg)),
  'Opción desconocida.',
);
assert.ok(!pilot || !create, 'El piloto no permite crear campañas durante la verificación.');
assert.equal(adminOrigin, 'https://admin.cobrario.com');
assert.equal(pointOrigin, 'https://app.cobrario.com');
assert.ok(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Se requiere validación TLS.');
const root = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../.tools/point-staging',
  pilot ? 'hosted' : '.',
);
function account(file: string) {
  const path = resolve(root, file + '.json');
  try {
    if (realpathSync(path) !== path) throw Error();
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 4096) throw Error();
      const { tenant, login, password } = JSON.parse(readFileSync(fd, 'utf8'));
      if (![tenant, login, password].every((v) => typeof v === 'string' && v.length > 0)) throw Error();
      if (pilot && tenant !== (file === 'super-admin' ? 'operacion-cobrario' : file)) throw Error();
      if (!pilot && file === 'owner' && tenant !== 'point-staging') throw Error();
      return { tenant, login, password };
    } finally {
      closeSync(fd);
    }
  } catch {
    throw Error('Revisa el archivo privado de ' + file + ' y sus permisos.');
  }
}
const read = async (
  path: string,
  headers: Record<string, string> = {},
  body?: object,
  expected = 200,
) => {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(response.status, expected, path + ' HTTP ' + response.status);
  if (expected !== 200) {
    await response.body?.cancel();
    return { response, data: null };
  }
  return {
    response,
    data: await response.json().catch(() => {
      throw Error(path + ' devolvió JSON inválido.');
    }),
  };
};
assert.deepEqual((await read('/readyz')).data, {
  service: 'point-api',
  environment: 'staging',
  ready: true,
});
const owners = pilot ? [account('la-veracruzana'), account('papel-y-tinta')] : [account('owner')];
const independent = pilot || existsSync(resolve(root, 'super-admin.json'));
const operator = independent ? account('super-admin') : owners[0];
for (const [Origin, who] of [
  [adminOrigin, operator] as const,
  ...owners.map((owner) => [pointOrigin, owner] as const),
]) {
  const dedicated = Origin === adminOrigin && independent;
  const { tenant, login, password } = who;
  const headers = { 'X-Point-Binding': crypto.randomUUID().replaceAll('-', ''), Origin };
  let { response, data } = await read('/api/pos/login', headers, { tenant, login, password });
  if (data.twoFactorRequired) {
    if (process.stdin.isTTY) throw Error('Se requiere el código de autenticación por entrada estándar.');
    const otp = readFileSync(0, 'utf8').trim();
    if (!/^\d{6}$/.test(otp)) throw Error('Falta el código vigente del autenticador.');
    ({ response, data } = await read('/api/pos/login', headers, { tenant, login, password, otp }));
  }
  const [cookie, ...attrs] = (response.headers.get('Set-Cookie') ?? '').split(/;\s*/);
  const [key, value] = cookie.split('=');
  assert.ok(
    key === (dedicated ? 'point_admin_' : 'point_pos_') + headers['X-Point-Binding'] && /^[a-f0-9]{64}$/.test(value),
    'No se recibió una sesión de navegador.',
  );
  const auth = { ...headers, Cookie: cookie };
  const request = async (path: string, body?: object) =>
    (await read('/api/pos/' + path, auth, body)).data;
  try {
    assert.ok(data.scope?.tenant === tenant && data.scope.role === 'owner' && !data.session);
    assert.ok(
      ['HttpOnly', 'Secure', 'Path=/api/pos/', 'SameSite=Strict'].every((attr) =>
        attrs.includes(attr),
      ) && !attrs.some((attr) => /^domain=/i.test(attr)),
      'Se requiere una cookie privada de staging.',
    );
    if (dedicated && data.enrollmentRequired) {
      assert.equal((await request('me')).enrollmentRequired, true);
      console.log('OK · Configuración del autenticador requerida antes del acceso global.');
      continue;
    }
    const status = await request('subscription');
    assert.ok(status.sandbox);
    assert.equal(status.couponAdmin, !independent || dedicated);
    assert.equal(Boolean(status.superAdmin), dedicated);
    if (pilot) {
      assert.deepEqual(
        status.plans.map((p: { name: string; price: number }) => [p.name, p.price]),
        [
          ['Esencial', 0],
          ['Pro', 7900],
          ['Plus', 14900],
        ],
      );
    }
    if (Origin === adminOrigin) {
      if (dedicated) {
        for (const owner of owners) {
          const { rows } = await request('support/businesses', { search: owner.tenant });
          assert.ok(Array.isArray(rows));
          if (pilot) assert.ok(rows.some((row: { tenant: string }) => row.tenant === owner.tenant));
        }
        assert.ok(Array.isArray((await request('support/cases', {})).rows));
      }
      if (pilot) {
        const { coupons } = await request('coupons');
        for (const [name, plan, kind, benefit] of [
          ['VERACRUZ-PLUS', 'Plus', 'months', 2],
          ['BIENVENIDA-25', '*', 'percent', 25],
          ['REGRESO-CLASES', 'Pro', 'amount', 2000],
        ] as const) {
          const c = coupons.find((row: { code: string }) => row.code === name);
          assert.ok(
            c &&
              c.plan === plan &&
              c.kind === kind &&
              c.benefit === benefit &&
              c.active &&
              Number.isSafeInteger(c.used) &&
              c.used >= 0 &&
              c.used <= c.maxUses,
            'Revisa las campañas del piloto.',
          );
          if (name === 'VERACRUZ-PLUS') assert.ok(c.used === 1 && c.maxUses === 1 && c.total === 0);
        }
        console.log(
          'OK · Administración independiente, directorio de soporte y tres campañas del piloto.',
        );
        continue;
      }
      const find = async () =>
        (await request('coupons')).coupons.find((c: { code: string }) => c.code === code);
      let offer = await find();
      if (!offer && create) {
        const starts = Math.floor(Date.now() / 60000) * 60000;
        await request('coupons/save', {
          code,
          plan: 'Plus',
          kind: 'months',
          benefit: 2,
          starts,
          ends: starts + 30 * 86400000,
          maxUses: 1,
          active: true,
          version: 0,
        });
        offer = await find();
      }
      if (offer)
        console.log(code, {
          used: offer.used,
          maxUses: offer.maxUses,
          ends: new Date(offer.ends).toISOString(),
        });
    } else {
      if (pilot) {
        await read('/api/pos/coupons', auth, undefined, 403);
        await read('/api/pos/support/businesses', auth, {}, 403);
        await read('/api/pos/subscription/quote', auth, { plan: 'Plus', code: 'VERACRUZ-PLUS' }, 409);
        await read('/api/pos/subscription/quote', auth, { plan: 'Plus', code: 'REGRESO-CLASES' }, 409);
        // Integer MXN cents. These are read-only price previews, never activations.
        for (const [plan, coupon, price, due] of [
          ['Pro', '', 7900, 7900],
          ['Plus', '', 14900, 14900],
          ['Pro', 'BIENVENIDA-25', 7900, 5925],
          ['Plus', 'BIENVENIDA-25', 14900, 11175],
          ['Pro', 'REGRESO-CLASES', 7900, 5900],
        ] as const) {
          const preview = await request('subscription/quote', { plan, code: coupon });
          assert.ok(
            preview.price === price &&
              preview.due === due &&
              preview.months === 1 &&
              preview.plan === plan &&
              preview.code === coupon,
            'Cotización inesperada.',
          );
        }
        console.log(
          'OK · Precios en centavos, descuento porcentual, importe fijo y restricciones. Sin canjes.',
        );
      }
      if (create) {
        const preview = await request('subscription/quote', { plan: 'Plus', code });
        assert.equal(preview.due, 0);
        assert.equal(preview.months, 2);
        console.log('OK · Cotización Plus por 2 meses sin cargo. Cupón sin consumir.');
      }
      const ms: number[] = [];
      for (let n = 0; n < 24; n++) {
        const start = performance.now();
        const data = await request('inventory-insights?days=30&offsetMinutes=-360');
        assert.equal(data.plan, status.plan);
        ms.push(performance.now() - start);
        if (!n) console.log('Filas de inventario con ventas', data.rows.length, 'Plan', status.plan);
      }
      ms.sort((a, b) => a - b);
      console.log('24 lecturas secuenciales HTTPS de inventario, ms', {
        p50: ms[11],
        p95: ms[22],
        max: ms[23],
      });
    }
  } finally {
    await request('logout', {});
  }
}
