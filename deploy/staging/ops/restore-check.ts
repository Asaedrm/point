// Only restores an encrypted archive to a brand-new local temp folder.
// No production volume, no credentials loaded into Rust, no external requests.
import { mkdtempSync, rmSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { startApi } from '../../../scripts/point-api';
process.umask(0o077);
for (const name of Object.keys(process.env)) if (name.startsWith('POINT_')) delete process.env[name];
const [archive, key] = Bun.argv.slice(2).map((s) => resolve(s));
for (const path of [archive, key]) {
  const stat = lstatSync(path);
  assert(stat.isFile() && !(stat.mode & 0o077));
}
const dir = mkdtempSync(join(tmpdir(), 'cobrario-check-'));
const dbFile = join(dir, 'restored.sqlite');
const started = performance.now();
try {
  const child = Bun.spawn(
    [
      process.env.OPENSSL_BIN || 'openssl',
      'cms',
      '-decrypt',
      '-binary',
      '-inform',
      'DER',
      '-in',
      archive,
      '-inkey',
      key,
      '-out',
      dbFile,
    ],
    { stderr: 'ignore', stdout: 'ignore' },
  );
  assert.equal(await child.exited, 0, 'No se pudo verificar y abrir el contenedor CMS');
  const check = () => {
    const db = new Database(dbFile, { readonly: true });
    try {
      const get = (query: string) => db.query(query).values()[0][0];
      assert.equal(get('PRAGMA integrity_check'), 'ok');
      assert.equal(db.query('PRAGMA foreign_key_check').values().length, 0);
      for (const t of [
        'staff_sessions',
        'staff_devices',
        'wallet_sessions',
        'push_devices',
        'push_queue',
      ])
        assert.equal(get('SELECT count(*) FROM ' + t), 0);
      const tenant = "tenant IN ('papel-y-tinta','la-veracruzana')";
      const sales = db
        .query(
          'SELECT tenant,count(*),sum(total),sum(credited) FROM pos_sales WHERE ' +
            tenant +
            ' GROUP BY tenant ORDER BY tenant',
        )
        .values();
      const stock = db
        .query(
          'SELECT tenant,count(*),sum(stock) FROM pos_products WHERE ' +
            tenant +
            ' GROUP BY tenant ORDER BY tenant',
        )
        .values();
      const orders = get(
        'SELECT count(*) FROM orders JOIN branch_publications USING(code) WHERE ' + tenant,
      );
      const shops = get(
        'SELECT count(*) FROM shop_aliases JOIN branch_publications USING(code) WHERE ' + tenant,
      );
      assert.equal(sales.length, 2);
      assert.equal(stock.length, 2);
      assert(Number(shops) >= 2);
      return { sales, stock, orders, shops };
    } finally {
      db.close();
    }
  };
  const before = check();
  process.env.POINT_RELEASE = '1';
  const { env, api } = await startApi({
    database: dbFile,
    requireExisting: true,
    trialAdmin: 'isolated-restore',
  });
  try {
    const res = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/health', {
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.POINT_API_TOKEN },
      signal: AbortSignal.timeout(3500),
    });
    assert.equal(res.status, 204);
  } finally {
    api.kill();
    await api.exited;
  }
  assert.deepEqual(check(), before);
  console.log(
    JSON.stringify({
      ...before,
      ms: Math.round(performance.now() - started),
      integrity: 'ok',
      sessions: 0,
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
