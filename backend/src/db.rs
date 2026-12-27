use crate::market::Error;
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use std::{
    fs::OpenOptions,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot, watch};

struct Outcome {
    succeeded: bool,
    notify: bool,
    reply: Box<dyn FnOnce()>,
}

type Job = Box<dyn FnOnce(&Connection) -> Outcome + Send>;

// Share one disk sync across writes already queued, without delaying an idle till.
// Dropping replies on any transaction failure makes every waiter receive 503.
fn write_batch(
    conn: &mut Connection,
    first: Job,
    rx: &mut mpsc::Receiver<Job>,
) -> rusqlite::Result<bool> {
    let mut tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut replies = Vec::with_capacity(16);
    let mut notify = false;
    let queued = std::iter::from_fn(|| rx.try_recv().ok());
    for job in std::iter::once(first).chain(queued).take(16) {
        let savepoint = tx.savepoint()?;
        let outcome = job(&savepoint);
        if outcome.succeeded {
            savepoint.commit()?;
            notify |= outcome.notify;
        } else {
            savepoint.finish()?;
        }
        replies.push(outcome.reply);
    }
    tx.commit()?;
    for reply in replies {
        reply();
    }
    Ok(notify)
}

#[derive(Clone)]
pub struct Worker(mpsc::Sender<Job>);

impl Worker {
    pub fn available(&self) -> bool {
        !self.0.is_closed() && self.0.capacity() > 0
    }
    fn start(mut conn: Connection, changes: Option<watch::Sender<u64>>) -> Self {
        let (tx, mut rx) = mpsc::channel::<Job>(32);
        tokio::task::spawn_blocking(move || {
            while let Some(job) = rx.blocking_recv() {
                if let Some(ref changes) = changes {
                    match write_batch(&mut conn, job, &mut rx) {
                        Ok(true) => changes.send_modify(|seq| *seq = seq.wrapping_add(1)),
                        Ok(false) => {}
                        Err(err) => eprintln!("SQLite commit: {:?}", err.sqlite_error_code()),
                    }
                } else {
                    (job(&conn).reply)();
                }
            }
        });
        Self(tx)
    }

    pub async fn run<T: Send + 'static>(
        &self,
        op: impl FnOnce(&Connection) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        self.submit(true, op).await
    }

    // Visits do not change inventory. Avoid waking every POS and public
    // WebSocket for each analytics event.
    pub async fn metric<T: Send + 'static>(
        &self,
        op: impl FnOnce(&Connection) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        self.submit(false, op).await
    }

    async fn submit<T: Send + 'static>(
        &self,
        notify: bool,
        op: impl FnOnce(&Connection) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        let session = crate::auth::CURRENT.try_with(Clone::clone).ok();
        let (tx, rx) = oneshot::channel();
        self.0
            .try_send(Box::new(move |conn| {
                let result = if tx.is_closed() {
                    Err(Error::Busy)
                } else {
                    session
                        .map_or(Ok(()), |s| s.recheck(conn))
                        .and_then(|()| op(conn))
                };
                Outcome {
                    succeeded: result.is_ok(),
                    notify,
                    reply: Box::new(move || {
                        let _ = tx.send(result);
                    }),
                }
            }))
            .map_err(|_| Error::Busy)?;
        rx.await.map_err(|_| Error::Busy)?
    }
}

#[derive(Clone)]
pub struct Database {
    pub read: Worker,
    pub storefront: Worker,
    pub traffic: crate::shops::Traffic,
    pub write: Worker,
    pub changes: watch::Receiver<u64>,
}

fn resolve(path: &Path) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    Ok(parent
        .canonicalize()?
        .join(path.file_name().ok_or("Falta nombre de archivo")?))
}

fn read_only(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    conn.busy_timeout(Duration::from_secs(2))?;
    conn.execute_batch("PRAGMA trusted_schema=OFF")?;
    Ok(conn)
}

pub fn backup(source: &Path, target: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let target = resolve(target)?;
    let conn = read_only(&resolve(source)?)?;
    let tmp = tempfile::Builder::new()
        .prefix(".point-backup-")
        .tempfile_in(target.parent().unwrap())?;
    conn.execute(
        "VACUUM INTO ?",
        [tmp.path().to_str().ok_or("Ruta no válida")?],
    )?;
    // A restored backup must not re-enable a staff or Wallet session revoked
    // after the snapshot. Remove session digests from the copy, never the source.
    {
        let clean = Connection::open_with_flags(
            tmp.path(),
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        clean.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;",
        )?;
        if clean.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? >= 2 {
            clean.execute_batch("BEGIN")?;
            // The backup command also accepts databases from before mobile access.
            if clean
                .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_devices'")?
                .exists([])?
            {
                clean.execute("DELETE FROM staff_devices", [])?;
            }
            if clean
                .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='push_devices'")?
                .exists([])?
            {
                clean.execute_batch("DELETE FROM push_queue; DELETE FROM push_devices;")?;
            }
            clean.execute_batch(
                "DELETE FROM staff_sessions; DELETE FROM wallet_sessions; COMMIT;",
            )?;
        }
    }
    let snapshot = read_only(tmp.path())?;
    let check: String = snapshot.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if check != "ok" || snapshot.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("Falló la verificación de la copia".into());
    }
    snapshot.prepare("SELECT code FROM stores UNION ALL SELECT code FROM orders")?;
    drop(snapshot);
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(target)?;
    Ok(())
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let path = resolve(path)?;
        // Create the file privately before SQLite creates its journal alongside it.
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        if let Err(err) = options.open(&path)
            && err.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(err.into());
        }
        let mut conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        conn.busy_timeout(Duration::from_secs(2))?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            PRAGMA fullfsync=ON; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;",
        )?;
        let tx = conn.transaction()?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if !(0..=2).contains(&version) {
            return Err("Versión desconocida de la base de Point".into());
        }
        if version == 0 {
            tx.execute_batch(include_str!("schema.sql"))?;
        }
        if version < 2 {
            for schema in [
                include_str!("auth.sql"),
                include_str!("sales.sql"),
                include_str!("operations.sql"),
                include_str!("wallet.sql"),
            ] {
                tx.execute_batch(schema)?;
            }
            tx.pragma_update(None, "user_version", 2)?;
        }
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS mp_test_orders (
            id TEXT PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL,
            amount INTEGER NOT NULL, basket BLOB NOT NULL, at INTEGER NOT NULL,
            used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1))) STRICT;",
        )?;
        tx.execute_batch(include_str!("identity.sql"))?;
        tx.execute_batch(include_str!("devices.sql"))?;
        let migrate_shops = !tx
            .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shop_daily'")?
            .exists([])?;
        tx.execute_batch(include_str!("terminal.sql"))?;
        tx.execute_batch(include_str!("shops.sql"))?;
        if migrate_shops {
            tx.execute_batch(
                "INSERT INTO shop_daily (code,day,orders,completed,sales)
                 SELECT o.code,(o.body->>'at')/86400000,count(*),sum(o.status='Entregado'),
                        sum(CASE WHEN o.status='Entregado' THEN coalesce((
                            SELECT sum((value->>'price')*(value->>'qty'))
                            FROM json_each(o.body,'$.lines')),0) ELSE 0 END)
                 FROM orders o JOIN branch_publications p ON p.code=o.code
                 WHERE o.body->>'channel'='Tienda en línea'
                   AND o.body->>'at' >= (unixepoch()/86400-179)*86400000
                 GROUP BY 1,2",
            )?;
        }
        let backfill = !tx
            .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='inventory_slots'")?
            .exists([])?;
        tx.execute_batch(include_str!("membership.sql"))?;
        tx.execute_batch(include_str!("support.sql"))?;
        tx.execute_batch(include_str!("lan.sql"))?;
        tx.execute_batch(include_str!("push.sql"))?;
        if backfill {
            tx.execute_batch(
                "INSERT INTO inventory_slots
                 SELECT t.tenant,t.branch,t.at/900000,l.value->>'id',
                    sum((l.value->>'qty')-coalesce(l.value->>'refundedQty',0))
                 FROM pos_sales t, json_each(t.body,'$.lines') l
                 GROUP BY 1,2,3,4 HAVING sum((l.value->>'qty')-coalesce(l.value->>'refundedQty',0))>0;"
            )?;
        }
        tx.commit()?;
        let reader = read_only(&path)?;
        let (notify, changes) = watch::channel(0);
        Ok(Self {
            changes,
            storefront: Worker::start(read_only(&path)?, None),
            traffic: crate::shops::Traffic::default(),
            read: Worker::start(reader, None),
            write: Worker::start(conn, Some(notify)),
        })
    }
}
