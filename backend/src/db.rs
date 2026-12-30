use crate::market::Error;
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use std::{
    fs,
    panic::{AssertUnwindSafe, catch_unwind},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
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
    file: &DatabaseFile,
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
    if !file.attached() {
        return Err(rusqlite::Error::InvalidPath(file.path.clone()));
    }
    tx.commit()?;
    for reply in replies {
        reply();
    }
    Ok(notify)
}

#[derive(Default)]
pub struct WorkerStats {
    pub rejected: AtomicU64,
    pub panics: AtomicU64,
    pub failed_batches: AtomicU64,
    pub missing_file: AtomicU64,
}

// Never keep accepting sales on a detached inode after a volume loss or a
// restore performed with the server still running.
struct DatabaseFile {
    path: PathBuf,
    #[cfg(unix)]
    identity: (u64, u64),
}

impl DatabaseFile {
    fn new(path: &Path) -> std::io::Result<Self> {
        let metadata = path.symlink_metadata()?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err(std::io::Error::other("Base de Point ausente o vacía"));
        }
        Ok(Self {
            path: path.to_owned(),
            #[cfg(unix)]
            identity: {
                use std::os::unix::fs::MetadataExt;
                (metadata.dev(), metadata.ino())
            },
        })
    }
    fn attached(&self) -> bool {
        let Ok(now) = Self::new(&self.path) else {
            return false;
        };
        #[cfg(unix)]
        return self.identity == now.identity;
        #[cfg(not(unix))]
        return self.path == now.path;
    }
}

#[derive(Clone)]
pub struct Worker(mpsc::Sender<Job>, Arc<WorkerStats>);

impl Worker {
    pub fn available(&self) -> bool {
        !self.0.is_closed() && self.0.capacity() > 0
    }
    fn start(
        mut conn: Connection,
        changes: Option<watch::Sender<u64>>,
        file: Arc<DatabaseFile>,
        stats: Arc<WorkerStats>,
    ) -> Self {
        let (tx, mut rx) = mpsc::channel::<Job>(32);
        let worker = Self(tx, stats.clone());
        tokio::task::spawn_blocking(move || {
            while let Some(job) = rx.blocking_recv() {
                if !file.attached() {
                    stats.missing_file.fetch_add(1, Relaxed);
                    continue;
                }
                if let Some(ref changes) = changes {
                    match write_batch(&mut conn, job, &mut rx, &file) {
                        Ok(true) => changes.send_modify(|seq| *seq = seq.wrapping_add(1)),
                        Ok(false) => {}
                        Err(err) => {
                            stats.failed_batches.fetch_add(1, Relaxed);
                            eprintln!("SQLite commit: {:?}", err.sqlite_error_code());
                        }
                    }
                } else {
                    (job(&conn).reply)();
                }
            }
        });
        worker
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
        let stats = self.1.clone();
        self.0
            .try_send(Box::new(move |conn| {
                let result = if tx.is_closed() {
                    Err(Error::Busy)
                } else {
                    // Convert unwinding into a failed savepoint, not a dead
                    // worker. No reply or notification before the outer commit.
                    catch_unwind(AssertUnwindSafe(|| {
                        session
                            .map_or(Ok(()), |s| s.recheck(conn))
                            .and_then(|()| op(conn))
                    }))
                    .unwrap_or_else(|_| {
                        stats.panics.fetch_add(1, Relaxed);
                        Err(Error::Internal)
                    })
                };
                Outcome {
                    succeeded: result.is_ok(),
                    notify,
                    reply: Box::new(move || {
                        let _ = tx.send(result);
                    }),
                }
            }))
            .map_err(|_| {
                self.1.rejected.fetch_add(1, Relaxed);
                Error::Busy
            })?;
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
    pub stats: Arc<WorkerStats>,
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

type DbResult<T> = Result<T, Box<dyn std::error::Error>>;

fn require_new(path: &Path) -> DbResult<()> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        match fs::symlink_metadata(name) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
            Ok(_) => return Err("Ya existe la base o uno de sus archivos auxiliares".into()),
        }
    }
    Ok(())
}

fn schema(conn: &Connection) -> DbResult<i64> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if !(1..=3).contains(&version) {
        return Err("Versión desconocida de la base de Point".into());
    }
    // Prepare without reading business records. In particular, never recreate
    // missing idempotency or terminal journals on a previously upgraded DB.
    conn.prepare("SELECT code,merchant,catalog FROM stores")?;
    conn.prepare("SELECT code,id,body,fingerprint FROM orders")?;
    if version >= 2 {
        for query in [
            "SELECT tenant,id,merchant FROM branches",
            "SELECT tenant,id,hash FROM staff",
            "SELECT digest,expires FROM staff_sessions",
            "SELECT seq,tenant,action FROM audit_log",
            "SELECT tenant,branch,stock,price FROM pos_products",
            "SELECT ref,body,total,credited FROM pos_sales",
            "SELECT actor,request_id,digest,result FROM pos_requests",
            "SELECT tenant,branch,cash FROM pos_tills",
            "SELECT qty,stock FROM pos_movements",
            "SELECT * FROM op_documents",
            "SELECT id,revision FROM wallet_accounts",
            "SELECT digest,expires FROM wallet_sessions",
            "SELECT ref,body FROM wallet_tickets",
            "SELECT link,points FROM wallet_redemptions",
        ] {
            conn.prepare(query)?;
        }
    }
    if version >= 3 {
        conn.prepare("SELECT unit FROM pos_products")?;
    }
    if conn
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='storage_probe'")?
        .exists([])?
    {
        for query in [
            "SELECT id,used FROM mp_test_orders",
            "SELECT attempt,provider_id,state FROM mp_attempts",
            "SELECT provider_id,at,state FROM mp_point_events",
            "SELECT product,qty,expires FROM pickup_holds",
            "SELECT session,applied FROM pos_lan",
            "SELECT * FROM membership_payments",
            "SELECT enabled FROM staff_totp",
        ] {
            conn.prepare(query)?;
        }
    }
    Ok(version)
}

pub fn verify(path: &Path) -> DbResult<()> {
    let conn = read_only(&resolve(path)?)?;
    let tx = conn.unchecked_transaction()?;
    schema(&tx)?;
    let check: String = tx.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if check != "ok" || tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("Falló la verificación de la base de Point".into());
    }
    Ok(())
}

fn publish(tmp: tempfile::NamedTempFile, target: &Path) -> DbResult<()> {
    verify(tmp.path())?;
    tmp.as_file().sync_all()?;
    require_new(target)?;
    tmp.persist_noclobber(target)?;
    #[cfg(unix)]
    fs::File::open(target.parent().unwrap())?.sync_all()?;
    Ok(())
}

pub fn init(path: &Path) -> DbResult<()> {
    let path = resolve(path)?;
    require_new(&path)?;
    let tmp = tempfile::Builder::new()
        .prefix(".point-init-")
        .tempfile_in(path.parent().unwrap())?;
    {
        let conn = migrate(tmp.path(), true)?;
        // Publish a single, self-contained file with no live WAL.
        let mode: String = conn.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
        if mode != "delete" {
            return Err("No se pudo cerrar el WAL".into());
        }
    }
    publish(tmp, &path)
}

pub fn backup(source: &Path, target: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let target = resolve(target)?;
    require_new(&target)?;
    let conn = read_only(&resolve(source)?)?;
    schema(&conn)?;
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
            // The copy may be restored after an enrollment or recovery code
            // was consumed. Keep only the confirmed authenticator and require
            // the owner to generate fresh recovery codes after a restore.
            for table in ["staff_admin_sessions", "admin_recovery_codes"] {
                if clean
                    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")?
                    .exists([table])?
                {
                    clean.execute(&format!("DELETE FROM {table}"), [])?;
                }
            }
            if clean
                .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_totp'")?
                .exists([])?
            {
                clean.execute("DELETE FROM staff_totp WHERE enabled=0", [])?;
            }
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
    publish(tmp, &target)
}

fn migrate(path: &Path, fresh: bool) -> DbResult<Connection> {
    let mut conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    conn.busy_timeout(Duration::from_secs(2))?;
    conn.execute_batch("PRAGMA trusted_schema=OFF")?;
    let version = if fresh { 0 } else { schema(&conn)? };
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            PRAGMA fullfsync=ON; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;",
    )?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? != version {
        return Err("La versión de la base cambió durante el arranque".into());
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
    }
    if version < 3 {
        // NULL preserves piece quantities and prices on every existing SKU.
        // An older server must not reopen a catalog priced by kg or litre.
        tx.execute_batch(
            "ALTER TABLE pos_products ADD COLUMN unit TEXT CHECK(unit IN ('kg','L'));",
        )?;
        tx.pragma_update(None, "user_version", 3)?;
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
    // Earlier journals omitted kg/L even though the original quote validated
    // the unit. The SKU's scale is immutable. Keep the amount, digest, order
    // and line order intact so a pending measured ticket can resume.
    tx.execute_batch(
        "UPDATE mp_attempts AS a SET lines=(
             SELECT json_group_array(json(CASE WHEN p.unit IS NOT NULL
                 AND json_type(l.value,'$.unit') IS NULL THEN json_set(l.value,'$.unit',p.unit)
                 ELSE l.value END) ORDER BY l.key)
             FROM json_each(a.lines) l LEFT JOIN pos_products p
                 ON p.id=l.value->>'id' AND p.tenant=a.tenant AND p.branch=a.branch)
         WHERE a.state IN ('pending','approved') AND EXISTS (
             SELECT 1 FROM json_each(a.lines) l JOIN pos_products p ON p.id=l.value->>'id'
             WHERE p.tenant=a.tenant AND p.branch=a.branch AND p.unit IS NOT NULL
                 AND json_type(l.value,'$.unit') IS NULL);",
    )?;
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
    crate::support::recover_assignments(&tx)?;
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
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS storage_probe (
                id INTEGER PRIMARY KEY CHECK(id=1), touched INTEGER NOT NULL
             ) STRICT;
             INSERT OR IGNORE INTO storage_probe VALUES (1,0);",
    )?;
    schema(&tx)?;
    tx.commit()?;
    Ok(conn)
}

impl Database {
    pub fn open(path: &Path) -> DbResult<Self> {
        let path = resolve(path)?;
        if !path.try_exists()? {
            init(&path)?;
        }
        Self::open_existing(&path)
    }

    pub fn open_existing(path: &Path) -> DbResult<Self> {
        let path = resolve(path)?;
        let file = Arc::new(DatabaseFile::new(&path)?);
        let conn = migrate(&path, false)?;
        let reader = read_only(&path)?;
        let storefront = read_only(&path)?;
        if !file.attached() {
            return Err("Cambió el archivo de la base".into());
        }
        let (notify, changes) = watch::channel(0);
        let stats = Arc::new(WorkerStats::default());
        Ok(Self {
            changes,
            storefront: Worker::start(storefront, None, file.clone(), stats.clone()),
            traffic: crate::shops::Traffic::default(),
            read: Worker::start(reader, None, file.clone(), stats.clone()),
            write: Worker::start(conn, Some(notify), file, stats.clone()),
            stats,
        })
    }
}
