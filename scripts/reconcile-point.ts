// Read-only review of a private, sanitized snapshot. No API or provider requests.
// A reference recovered here is evidence to look up, never a new payment order.
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fingerprint } from './mercado-pago';

type Attempt = {
  actor: string;
  attempt: string;
  amount: number;
  lines: string;
  created: number;
  state: string;
  orderId: string | null;
  observedPaid: number;
  observedRejection: number;
  receipts: number;
  recorded: number;
};

export function reconciliation(file: string, tenant: string, branch: string) {
  if (
    !file ||
    !tenant ||
    !branch ||
    !isAbsolute(file) ||
    !lstatSync(file).isFile() ||
    ['-wal', '-shm', '-journal'].some((suffix) => existsSync(file + suffix))
  )
    throw Error('Usa una copia independiente con ruta absoluta, negocio y sucursal.');
  const db = new Database(file, { readonly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    if (
      db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode !== 'delete' ||
      db.query('SELECT 1 FROM staff_sessions UNION ALL SELECT 1 FROM wallet_sessions LIMIT 1').get()
    )
      throw Error('La copia debe estar cerrada y sin sesiones.');
    if (!db.query('SELECT 1 FROM branches WHERE tenant=? AND id=?').get(tenant, branch))
      throw Error('La sucursal no está en la copia.');

    const tickets = `WITH tickets AS (
      SELECT substr(body->>'paymentRef',4) AS provider_id, count(*) AS receipts, sum(total) AS recorded
      FROM pos_sales WHERE tenant=?1 AND branch=?2 AND body->>'paymentRef' GLOB 'MP-*'
      GROUP BY 1)`;
    const cardAmount = db
      .query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='point_tenders'")
      .get()
      ? 'coalesce((SELECT p.card FROM point_tenders p WHERE p.tenant=a.tenant AND p.branch=a.branch AND p.actor=a.actor AND p.attempt=a.attempt),a.amount)'
      : 'a.amount';
    const attempts = db
      .query<Attempt, [string, string]>(
        tickets +
          `,
      observations AS (
        SELECT provider_id,max(state='approved') AS paid,max(state='rejected') AS rejected
        FROM mp_point_events WHERE tenant=?1 GROUP BY provider_id)
      SELECT a.actor,a.attempt,${cardAmount} AS amount,a.lines,a.created,a.state,a.provider_id AS orderId,
             coalesce(e.paid,0) AS observedPaid,coalesce(e.rejected,0) AS observedRejection,
             coalesce(t.receipts,0) AS receipts,coalesce(t.recorded,0) AS recorded
      FROM mp_attempts a LEFT JOIN tickets t USING(provider_id) LEFT JOIN observations e USING(provider_id)
      WHERE a.tenant=?1 AND a.branch=?2 AND (
        a.state IN ('pending','approved')
        OR (a.state='rejected' AND (e.paid OR t.receipts>0))
        OR (a.state='settled' AND (e.rejected OR t.receipts IS NULL OR t.receipts<>1 OR t.recorded<>a.amount)))
      ORDER BY a.created`,
      )
      .all(tenant, branch)
      .map(({ actor, attempt, amount, lines, created, ...details }) => ({
        ...details,
        startedUtc: new Date(created).toISOString(),
        expectedCents: amount,
        externalReference: fingerprint(
          { tenant, branch, user: actor },
          { attempt, amount, lines: JSON.parse(lines) },
        ),
      }));
    const unlinked = db
      .query(
        tickets +
          `
      SELECT provider_id AS orderId,receipts,recorded FROM tickets t WHERE NOT EXISTS (
        SELECT 1 FROM mp_attempts a WHERE a.tenant=?1 AND a.branch=?2 AND a.provider_id=t.provider_id)
      ORDER BY provider_id`,
      )
      .all(tenant, branch);
    const openLan = db
      .query(
        'SELECT opened,deadline,applied FROM pos_lan WHERE tenant=? AND branch=? AND closed IS NULL',
      )
      .get(tenant, branch);
    return { attempts, unlinked, openLan };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [, , file, tenant, branch] = Bun.argv;
  try {
    console.log(JSON.stringify(reconciliation(file, tenant, branch), null, 2));
  } catch {
    console.error(
      'No se pudo revisar la copia. Comprueba el esquema, la ruta absoluta, el negocio y la sucursal.',
    );
    process.exitCode = 1;
  }
}
