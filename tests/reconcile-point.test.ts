import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reconciliation } from '../scripts/reconcile-point';
import { fingerprint } from '../scripts/mercado-pago';

test('Conciliación privada recupera la referencia sin folio y separa otras sucursales y tickets cerrados', () => {
  const folder = mkdtempSync(join(tmpdir(), 'point-review-'));
  const path = join(folder, 'backup.sqlite');
  try {
    const db = new Database(path, { create: true });
    const draft = { attempt: 'a'.repeat(32), amount: 500, lines: [{ id: 1, qty: 2, price: 250 }] };
    try {
      db.exec('PRAGMA journal_mode=DELETE;');
      for (const schema of ['schema', 'auth', 'sales', 'wallet', 'lan', 'terminal'])
        db.exec(readFileSync(join(import.meta.dir, '../backend/src', schema + '.sql'), 'utf8'));
      db.exec(`
        INSERT INTO branches(tenant,id,name) VALUES ('shop','north','Norte'),('shop','south','Sur');
        INSERT INTO pos_lan(session,tenant,branch,actor,proof,box,opened,deadline,business_day,applied)
          VALUES('private','shop','north','staff',x'11','Caja',1,2,'2026-01-01',3);
        INSERT INTO pos_sales(tenant,branch,ref,at,body,total) VALUES
          ('shop','north','a',1,'{"paymentRef":"MP-ORD1234567890"}',500),
          ('shop','north','b',2,'{"paymentRef":"MP-ORD1234567891"}',500),
          ('shop','north','c',3,'{"paymentRef":"MP-ORD1234567892"}',500);`);
      const insert =
        db.query(`INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,provider_id,created,updated,state)
        VALUES('shop',?,'staff',?,500,x'11',?,?,1,2,?)`);
      for (const [key, branch, order, state] of [
        ['a', 'north', null, 'pending'],
        ['b', 'south', 'ORD0000000099', 'approved'],
        ['c', 'north', 'ORD1234567890', 'settled'],
        ['d', 'north', 'ORD1234567891', 'settled'],
      ] as const)
        insert.run(branch, key.repeat(32), JSON.stringify(draft.lines), order, state);
      db.exec(
        "INSERT INTO mp_point_events(provider_id,event_id,tenant,at,state,local_state) VALUES('ORD1234567891','id','shop',4,'rejected','settled')",
      );
    } finally {
      db.close();
    }
    const bytes = readFileSync(path);
    const result = reconciliation(path, 'shop', 'north');
    expect(result.attempts.map((item) => item.orderId)).toEqual([null, 'ORD1234567891']);
    expect(result.attempts[0].externalReference).toBe(
      fingerprint({ tenant: 'shop', branch: 'north', user: 'staff' }, draft),
    );
    expect(result.attempts[1].observedRejection).toBe(1);
    expect(result.unlinked).toEqual([{ orderId: 'ORD1234567892', receipts: 1, recorded: 500 }]);
    expect(result.openLan).toEqual({ opened: 1, deadline: 2, applied: 3 });
    expect(JSON.stringify(result)).not.toMatch(/staff|private|lines|ORD0000000099/);
    expect(() => reconciliation(path, 'other', 'north')).toThrow();
    expect(readFileSync(path).equals(bytes)).toBe(true);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
