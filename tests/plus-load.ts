// Run from the project root with a fresh --release build. The child binds
// loopback port 0. This script has no configurable host or database path.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { startApi } from '../scripts/point-api';
import { adminOtp, enrollAdmin } from './admin-totp';

for (const key of Object.keys(process.env)) {
  if (key.startsWith('POINT_')) delete process.env[key];
}
const operator = randomBytes(16).toString('hex');
process.env.POINT_SUPER_ADMIN = 'platform/' + operator;
process.env.POINT_TOTP_KEY = randomBytes(32).toString('hex');
const directory = mkdtempSync(join(tmpdir(), 'cobrario-plus-'));
const file = join(directory, 'synthetic.sqlite');
const binary = resolve(import.meta.dir, '../backend/target/release/point-api');
const smoke = Bun.argv.includes('--smoke');
const scales = smoke ? [100] : [100, 500, 1000, 5000, 10000];
const samples = smoke ? 32 : 4096;
const perShop = 50;
const sessions: string[] = [];
const digest = (s: string | Buffer) => createHash('sha256').update(s).digest();
const round = (n: number) => Math.round(n * 1000) / 1000;
const code = (i: number) => i.toString(16).padStart(32, '0');
const report = (data: object) => console.log(JSON.stringify(data));

function seed(db: Database, previous: number, next: number) {
  const branch = db.prepare("INSERT INTO branches(tenant,id,name,merchant) VALUES(?,'local',?,?)");
  const owner = db.prepare(`INSERT INTO staff(tenant,id,branch,login,name,role,hash)
      VALUES(?,?,'local','owner','Titular','owner','disabled')`);
  const session = db.prepare('INSERT INTO staff_sessions VALUES(?,?,?,?)');
  const plan = db.prepare("INSERT INTO trial_subscriptions VALUES(?,'Plus',?)");
  const publish = db.prepare("INSERT INTO branch_publications VALUES(?,?,'local')");
  const domain = db.prepare('INSERT INTO shop_domains VALUES(?,?)');
  const profile = db.prepare(`INSERT INTO shop_profiles(code,published,version,profile)
      VALUES(?,1,1,'{"description":"Pan dulce y pan de mesa","color":"#6B3928","hours":"8 a 18 h","location":"Centro","contact":"","cover":"","logo":""}')`);
  const totals = db.prepare('INSERT INTO shop_daily(code,day,visits) VALUES(?,?,10)');
  const items = db.prepare(`WITH RECURSIVE n(j) AS (VALUES(1) UNION ALL SELECT j+1 FROM n WHERE j<?1)
      INSERT INTO pos_products(id,tenant,branch,name,code,barcode,category,image,stock,price,cost,min)
      SELECT ?2+j,?3,'local','Pan artesanal '||j,'SKU'||j,'sku'||j,'Panadería','',10+j,1200+j,500,1 FROM n`);
  const config =
    db.prepare(`INSERT INTO branch_settings SELECT ?1,'local',1,json_object('version',1,'open',json('true'),
      'pickup','Mostrador','visible',json_group_array(id),'hidden',json('[]'),'receiptNote','Gracias por su compra')
      FROM pos_products WHERE tenant=?1 AND branch='local'`);
  const store =
    db.prepare(`INSERT INTO stores SELECT ?1,?2,json_object('name',?3,'open',json('true'),'pickup','Mostrador','products',
      json_group_array(json_object('id',id,'name',name,'category',category,'price',price,'stock',stock,'offers',json('[]'))))
      FROM pos_products WHERE tenant=?4 AND branch='local'`);
  const until = Date.now() + 86400000;
  const day = Math.floor(Date.now() / 86400000);
  const populate = db.transaction((first: number, last: number) => {
    for (let i = first; i <= last; i++) {
      const tenant = 'bench' + i;
      const name = 'Panadería ' + i;
      const merchant = code(i) + '-0';
      const user = code(i);
      const key = randomBytes(32).toString('hex');
      sessions[i] = key;
      branch.run(tenant, name, merchant);
      owner.run(tenant, user);
      session.run(digest(key), tenant, user, until);
      plan.run(tenant, until);
      items.run(perShop, (i - 1) * perShop, tenant);
      config.run(tenant);
      store.run(code(i), digest(merchant), name, tenant);
      publish.run(code(i), tenant);
      domain.run(code(i), 'panaderia' + i);
      profile.run(code(i));
      totals.run(code(i), day);
    }
  });
  for (let i = previous + 1; i <= next; i += 250) populate(i, Math.min(next, i + 249));
  const check = db.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number };
  assert.equal(check.busy, 0);
  assert.deepEqual(db.query('SELECT count(*) AS n FROM pos_products').get(), { n: next * perShop });
  return statSync(file).size;
}

function percentiles(ms: number[]) {
  const sorted = [...ms].sort((a, b) => a - b);
  const value = (p: number) => (sorted.length ? round(sorted[Math.ceil(sorted.length * p) - 1]) : null);
  return { n: ms.length, p50: value(0.5), p95: value(0.95), p99: value(0.99), max: value(1) };
}

async function main() {
  const binaryHash = digest(readFileSync(binary)).toString('hex');
  report({
    kind: 'setup',
    utc: new Date().toISOString(),
    binaryHash,
    bun: Bun.version,
    platform: platform(),
    arch: arch(),
    cpu: cpus()[0].model,
    cores: cpus().length,
    ramBytes: totalmem(),
    samples,
    perShop,
  });
  const service = await startApi({ database: file, trialAdmin: 'local-only' });
  const base = 'http://127.0.0.1:' + service.env.POINT_API_PORT + '/v1/';
  const db = new Database(file);
  const usage = () => {
    const data = service.api.resourceUsage();
    return data ? { maxRSS: data.maxRSS, cpuUs: Number(data.cpuTime.total) } : null;
  };
  const request = async (path: string, i: number) => {
    const snapshot = path === 'pos/snapshot';
    const publicRead = path === 'store';
    const begin = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(base + path, {
        method: snapshot ? 'GET' : 'POST',
        headers: {
          Authorization: 'Bearer ' + service.env.POINT_API_TOKEN,
          'Content-Type': 'application/json',
          ...(!publicRead
            ? { 'X-Point-Session': sessions[i], 'X-Point-Portal': snapshot ? 'app' : 'admin' }
            : {}),
        },
        body: snapshot ? undefined : JSON.stringify(publicRead ? { code: code(i) } : {}),
        redirect: 'error',
        signal: controller.signal,
      });
      const body = await res.json();
      const ms = performance.now() - begin;
      if (res.status !== 200) throw Error('HTTP ' + res.status + ' ' + path);
      if (publicRead) {
        assert.equal(body.status, 'active');
        assert.equal(body.products.length, perShop);
        assert.equal(body.products[0].id, (i - 1) * perShop + 1);
        assert.equal(body.products[0].cost, undefined);
      } else if (snapshot) {
        assert.equal(body.branch.products.length, perShop);
        assert.equal(body.branch.name, 'Panadería ' + i);
      } else {
        assert.equal(body.rows.length, 50);
        assert.equal(body.total, body.summary.active);
      }
      return ms;
    } finally {
      clearTimeout(timer);
    }
  };
  let failures = 0;
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
    const admin = { tenant: 'platform', login: 'owner', password: randomBytes(24).toString('hex') };
    db.run("INSERT INTO branches(tenant,id,name) VALUES('platform','local','Operación')");
    db.run(
      "INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES('platform',?,'local','owner','Titular','owner',?)",
      [operator, await Bun.password.hash(admin.password, { algorithm: 'argon2id' })],
    );
    const { secret } = await enrollAdmin(
      Number(service.env.POINT_API_PORT),
      service.env.POINT_API_TOKEN,
      admin,
    );
    const result = await fetch(base + 'pos/login', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + service.env.POINT_API_TOKEN,
        'Content-Type': 'application/json',
        'X-Point-Portal': 'admin',
      },
      body: JSON.stringify({ ...admin, otp: adminOtp(secret) }),
    });
    assert.equal(result.status, 200);
    sessions[0] = (await result.json()).session;
    assert(sessions[0]);
    let previous = 0;
    for (const shops of scales) {
      const begin = performance.now();
      const bytes = seed(db, previous, shops);
      previous = shops;
      report({ kind: 'size', shops, bytes, seedMs: round(performance.now() - begin) });
      // No retries and no cache layer. 3/4 reads are public, 1/4 full POS
      // snapshots. The rotating permutation touches different tenant IDs.
      for (const concurrency of [8, 16]) {
        const run = async (count: number, warmup: boolean) => {
          const store: number[] = [],
            snapshot: number[] = [];
          let next = 0,
            storeErrors = 0,
            snapshotErrors = 0;
          const started = performance.now();
          await Promise.all(
            Array.from({ length: concurrency }, async () => {
              for (;;) {
                const idx = next++;
                if (idx >= count) return;
                const pos = idx % 4 === 3;
                const shop = 1 + ((idx * 7919 + 13 + (concurrency === 8 ? 0 : 104729)) % shops);
                try {
                  const ms = await request(pos ? 'pos/snapshot' : 'store', shop);
                  (pos ? snapshot : store).push(ms);
                } catch (e) {
                  if (warmup) throw e;
                  if (pos) snapshotErrors++;
                  else storeErrors++;
                  failures++;
                }
              }
            }),
          );
          const elapsed = (performance.now() - started) / 1000;
          if (!warmup)
            report({
              kind: 'load',
              shops,
              concurrency,
              seconds: round(elapsed),
              rps: round((store.length + snapshot.length) / elapsed),
              store: { ...percentiles(store), errors: storeErrors },
              snapshot: { ...percentiles(snapshot), errors: snapshotErrors },
            });
        };
        await run(128, true);
        const before = usage();
        await run(samples, false);
        const after = usage();
        if (before && after)
          report({
            kind: 'resources',
            shops,
            concurrency,
            cpuUs: after.cpuUs - before.cpuUs,
            maxRSS: after.maxRSS,
          });
      }
      const admin: number[] = [];
      for (let j = 0; j < 26; j++) {
        try {
          const elapsed = await request('pos/shops/list', 0);
          if (j > 0) admin.push(elapsed);
        } catch (e) {
          report({ kind: 'admin-error', shops, j, error: String(e) });
          failures++;
          if (j > 0 && j - admin.length >= 3) break;
        }
      }
      report({ kind: 'admin', shops, ...percentiles(admin), errors: 25 - admin.length });
    }
    assert.equal(failures, 0, 'Errores en consultas medidas');
  } finally {
    db.close();
    service.api.kill();
    await service.api.exited;
    report({ kind: 'complete', failures, usage: usage() });
  }
}
try {
  await main();
} finally {
  rmSync(directory, { recursive: true, force: true });
}
