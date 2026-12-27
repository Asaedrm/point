// Simulate the staging image and its offline copy in a private temporary tree.
// Paths are rewritten only in the fixture. The deployed binary cannot override /data.
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Database } from 'bun:sqlite';
import { startApi } from '../scripts/point-api';

process.umask(0o077);
for (const k of Object.keys(process.env)) if (k.startsWith('POINT_')) delete process.env[k];
process.env.POINT_RELEASE = '1';
const root = mkdtempSync(join(realpathSync(tmpdir()), 'cobrario-seed-'));
const path = (s: string) => join(root, s);
const database = path('data/point.sqlite');
const pilot = path('data/pilot');
const credentialPath = join(pilot, 'credentials.json');
const id = () => crypto.randomUUID().replaceAll('-', '');
const credentials = { admin: id(), shops: [id(), id()], pin: '827153', totpKey: id() + id() };
const secrets = [credentials.admin, ...credentials.shops, credentials.pin, credentials.totpKey];
let api: Awaited<ReturnType<typeof startApi>> | undefined;
const stop = async () => {
  if (api && api.api.exitCode === null) {
    api.api.kill();
    await api.api.exited;
  }
};
try {
  for (const folder of ['data/pilot', 'src', 'scripts', 'backend/target/release'])
    mkdirSync(path(folder), { recursive: true, mode: 0o700 });
  symlinkSync(resolve('backend/target/release/point-api'), path('backend/target/release/point-api'));
  copyFileSync('deploy/staging/origins.ts', path('src/wallet-origins.ts'));
  copyFileSync('scripts/point-api.ts', path('scripts/point-api.ts'));
  const source = readFileSync('scripts/seed-candidate.ts', 'utf8').replaceAll(
    "'/data/",
    "'" + path('data') + '/',
  );
  writeFileSync(path('scripts/seed-candidate.ts'), source);
  const build = Bun.spawn(
    ['bun', '--no-env-file', 'build', 'scripts/seed-candidate.ts', '--target=bun', '--outdir=scripts'],
    { cwd: root, stdout: 'ignore', stderr: 'inherit' },
  );
  assert.equal(await build.exited, 0);
  api = await startApi({ database });
  const request = async (route: string, body: object, session?: string) => {
    const env = api!.env;
    const response = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/' + route, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
        ...(session ? { 'X-Point-Session': session } : {}),
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, route);
    return response.json();
  };
  const old = { tenant: 'point-staging', login: 'existente', password: id() };
  const original = await request('pos/register', {
    ...old,
    branchName: 'Centro',
    name: 'Usuario existente',
  });
  await request(
    'pos/products',
    {
      requestId: id(),
      name: 'Existente',
      category: 'Pruebas',
      price: 4500,
      cost: 1000,
      stock: 2,
      code: '99111',
    },
    original.session,
  );
  await request('pos/logout', {}, original.session);
  const existingBuyer = await request('identity/signup', {
    app: 'wallet',
    contact: { email: 'otro@example.invalid', phone: '520000000001' },
    data: { phone: '0000000001', pin: '658102', name: 'Antes' },
  });
  await request('logout', { session: existingBuyer.session });
  await stop();
  const run = async (success: boolean, db = database) => {
    const child = Bun.spawn(['bun', '--no-env-file', 'scripts/seed-candidate.js', '--hosted-staging'], {
      cwd: root,
      env: { PATH: process.env.PATH, POINT_API_DB: db },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const log = out + err;
    assert(
      secrets.every((s) => !log.includes(s)),
      'La salida no debe contener datos privados.',
    );
    assert.equal(code === 0, success, log.slice(0, 950));
  };
  const write = (value: string) => writeFileSync(credentialPath, value, { mode: 0o600 });
  write(JSON.stringify(credentials));
  await run(false, path('data/otra.sqlite'));
  chmodSync(credentialPath, 0o644);
  await run(false);
  chmodSync(credentialPath, 0o600);
  renameSync(credentialPath, path('data/test.json'));
  symlinkSync(path('data/test.json'), credentialPath);
  await run(false);
  unlinkSync(credentialPath);
  write('{"admin":"' + credentials.admin);
  await run(false);
  write(JSON.stringify(credentials));
  await run(true);
  assert.deepEqual(readdirSync(pilot).sort(), ['credentials.json', 'escenarios.json', 'runtime.json']);
  for (const file of readdirSync(pilot)) assert.equal(statSync(join(pilot, file)).mode & 0o777, 0o600);
  const runtime = JSON.parse(readFileSync(join(pilot, 'runtime.json'), 'utf8'));
  assert(runtime.environment === 'hosted-staging' && runtime.POINT_TOTP_KEY === credentials.totpKey);
  const report = readFileSync(join(pilot, 'escenarios.json'), 'utf8');
  assert(secrets.every((s) => !report.includes(s)));
  const scenarios = JSON.parse(report);
  assert(scenarios.environment === 'hosted-staging' && scenarios.businesses.length === 2);
  assert(
    scenarios.businesses.every((s: { store: string }) =>
      s.store.startsWith('https://wallet.cobrario.com/#tienda/'),
    ),
  );
  await run(false);
  for (const file of ['runtime.json', 'escenarios.json'])
    renameSync(join(pilot, file), path('data/' + file));
  await run(false);
  assert.deepEqual(readdirSync(pilot), ['credentials.json']);
  const db = new Database(database, { readwrite: true, create: false });
  assert(db.query("SELECT 1 FROM pos_products WHERE tenant='point-staging' AND id=1").get());
  assert(db.query("SELECT 1 FROM wallet_accounts WHERE phone='520000000001'").get());
  db.close();
  api = await startApi({ database });
  for (const [tenant, login, password] of [
    ['operacion-cobrario', 'plataforma', credentials.admin],
    ['la-veracruzana', 'marina', credentials.shops[0]],
    ['papel-y-tinta', 'diego', credentials.shops[1]],
    [old.tenant, old.login, old.password],
  ]) {
    const result = await request('pos/login', { tenant, login, password });
    assert(result.scope.tenant === tenant);
    await request('pos/logout', {}, result.session);
  }
  const buyer = await request('login', { phone: '0000000061', pin: credentials.pin });
  assert(buyer.session);
  await request('logout', { session: buyer.session });
  console.log(
    'OK · Imagen simulada, preservación del comercio y comprador previos, altas con credenciales suministradas, rutas, permisos, archivos privados y rechazo de duplicados.',
  );
} finally {
  await stop();
  rmSync(root, { recursive: true, force: true });
}
