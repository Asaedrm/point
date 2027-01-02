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

#[cfg(test)]
pub(crate) const LEGACY_FIXTURE: &str = "DROP TABLE point_returns; DROP TABLE point_tenders;
     DROP TABLE IF EXISTS provider_links; DROP TABLE IF EXISTS provider_jobs;
     DROP INDEX IF EXISTS wallet_ticket_scopes;
     DROP TABLE IF EXISTS wallet_passes; DROP TABLE IF EXISTS wallet_authorizations; DROP TABLE IF EXISTS wallet_baskets;
     DROP VIEW inventory_holds; DROP VIEW IF EXISTS channel_holds;
     DROP TABLE IF EXISTS channel_events; DROP TABLE IF EXISTS channel_orders; DROP TABLE IF EXISTS channel_stock;
     CREATE VIEW inventory_holds AS SELECT product,qty,expires FROM pickup_holds UNION ALL SELECT product,qty,NULL FROM terminal_holds;
     DROP TABLE supply_debts; DROP TABLE supply_events;
     DROP TABLE retail_container_events; DROP TABLE retail_containers; DROP TABLE retail_net;
     DROP TRIGGER retail_product_insert; DROP TRIGGER retail_product_update;
     DROP TABLE retail_codes; DROP TABLE retail_products;
     DROP TABLE credit_consumptions; DROP TABLE credit_reservations;
     DROP TRIGGER credit_detach_contact; DROP TABLE credit_cases; DROP TABLE credit_notices;
     DROP TABLE credit_contact; DROP TABLE deposits; DROP TABLE deposit_batches;
     DROP TRIGGER membership_pin_payment; DROP TRIGGER membership_pin_trial;
     DROP TABLE membership_cancellations; DROP TABLE membership_trial_rates;
     DROP TABLE membership_payment_rates; DROP TABLE membership_rates;
     DROP TABLE counter_settings; DROP TABLE counter_confirmations;
     DROP TABLE counter_items; DROP TABLE counter_requests; DROP TABLE counter_batches;
     DROP TABLE counter_moves; DROP TRIGGER counter_recount; DROP TABLE counter_counts;
     DROP TABLE counter_sales; DROP TABLE counter_flow;";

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
    if !(1..=11).contains(&version) {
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
            "SELECT id,tenant,branch,name,code,barcode,category,image,stock,price,cost,min,archived,version FROM pos_products INDEXED BY pos_products_catalog",
            "SELECT id,tenant,branch,product,code,expiry,qty,cost FROM pos_lots INDEXED BY pos_lots_fefo",
            "SELECT id,tenant,branch,product,name,min,percent,start,end,active FROM pos_promotions INDEXED BY pos_promos_product",
            "SELECT id,tenant,branch,ref,at,body,total,credited FROM pos_sales INDEXED BY pos_sales_history",
            "SELECT tenant,branch,at,total,credited FROM pos_sales INDEXED BY pos_sales_summary",
            "SELECT tenant,branch,actor,request_id,action,digest,result,at FROM pos_requests",
            "SELECT tenant,branch,name,open,float,cash FROM pos_tills",
            "SELECT id,tenant,branch,name,at,expected,count,actor FROM pos_cuts INDEXED BY pos_cuts_history",
            "SELECT id,tenant,branch,actor,box,ticket,at,status FROM pos_approvals",
            "SELECT id,tenant,branch,box,at,lines,wallet FROM pos_paused INDEXED BY pos_paused_branch",
            "SELECT tenant,branch,product,version,expected,qty,code FROM pos_counts",
            "SELECT tenant,branch,ticket,token FROM pos_wallet_links",
            "SELECT id,tenant,branch,product,at,qty,stock,reason,actor,cost,lot,waste FROM pos_movements INDEXED BY pos_movement_log",
            "SELECT tenant,branch,kind,id,at,body,status FROM op_documents INDEXED BY op_activity",
            "SELECT tenant,branch,at,box,cash,card,transfer,nfc,refund FROM op_receipts INDEXED BY op_receipt_date",
            "SELECT tenant,branch,ticket,at,product,name,qty,price,cost FROM op_net_lines INDEXED BY op_net_date",
            "SELECT id,revision FROM wallet_accounts",
            "SELECT digest,expires FROM wallet_sessions",
            "SELECT ref,body FROM wallet_tickets",
            "SELECT link,points FROM wallet_redemptions",
        ] {
            conn.prepare(query)?;
        }
        for (table, index) in [
            ("pos_approvals", "pos_approval_active"),
            ("op_documents", "op_invoice"),
        ] {
            require_unique_index(conn, table, index)?;
        }
    }
    if version >= 3 {
        conn.prepare("SELECT unit FROM pos_products")?;
    }
    if version >= 4 {
        conn.prepare("SELECT permissions FROM staff")?;
        conn.prepare("SELECT seller FROM pos_sales INDEXED BY pos_sales_seller")?;
        conn.prepare("SELECT seller FROM pos_paused")?;
    }
    if version >= 5 {
        conn.prepare("SELECT tenant,branch,name,shift_id,cut_id FROM pos_shifts")?;
        require_unique_index(conn, "pos_shifts", "pos_shift_open")?;
    }
    if version >= 6 {
        conn.prepare("SELECT id,sandbox,reference_digest,starts_ms,until_ms,confirmed_refund,confirmed_at FROM membership_settlements")?;
        conn.prepare("SELECT tenant,plan,day,starts_ms,until_ms FROM membership_terms")?;
        conn.prepare("SELECT sandbox,reference_digest,tenant,plan,day,gross,refunded,imported_at FROM membership_payments INDEXED BY membership_by_business")?;
        require_unique_index(conn, "membership_settlements", "membership_settled_once")?;
    }
    if version >= 7 {
        conn.prepare("SELECT tenant,branch,enabled FROM credit_settings")?;
        conn.prepare("SELECT id,tenant,branch,name,limit_cents,balance,version,blocked,wallet,invite,expires FROM credit_accounts")?;
        conn.prepare("SELECT ticket,sale,account,due,original,outstanding,waived FROM credit_debts INDEXED BY credit_due")?;
        conn.prepare("SELECT account,ticket,at,kind,amount,balance,actor,box,shift_id,note,reverses FROM credit_events INDEXED BY credit_history")?;
        require_unique_index(conn, "credit_accounts", "credit_wallet_branch")?;
        require_unique_index(conn, "credit_accounts", "credit_invite")?;
        require_unique_index(conn, "credit_events", "credit_opening")?;
        if !conn.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='credit_accounts' AND name='credit_wallet_change'")?.exists([])? {
            return Err("Falta el aviso de actualización del fiado en Wallet".into());
        }
    }
    if version >= 8 {
        for statement in [
            "SELECT tenant,branch,shared FROM counter_settings",
            "SELECT session,tenant,branch,actor,expires FROM counter_confirmations",
            "SELECT id,actor,code,barcode,resolved FROM counter_requests",
            "SELECT id,tenant,branch,count,undone FROM counter_batches INDEXED BY counter_recent",
            "SELECT batch,product,version,request FROM counter_items",
            "SELECT amount,concept,kind,category,expense,shift_id FROM counter_moves INDEXED BY counter_period",
            "SELECT count,expected,pieces,second,cut,cancelled,shift_id FROM counter_counts",
            "SELECT ticket,shift_id,drawer_at FROM counter_sales",
            "SELECT at,actor,box,shift_id,sold,collected,cash FROM counter_flow INDEXED BY counter_dates",
        ] {
            conn.prepare(statement)?;
        }
        require_unique_index(conn, "counter_counts", "counter_pending")?;
        require_unique_index(conn, "counter_requests", "counter_open_code")?;
        if !conn
            .prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='counter_recount'")?
            .exists([])?
        {
            return Err("Falta la validación de segundos conteos".into());
        }
    }
    if version >= 9 {
        crate::membership::validate_rates(conn)?;
        for sql in [
            "SELECT id,tenant,branch,actor,at,count,total FROM deposit_batches",
            "SELECT id,ticket,method,reference,amount,batch FROM deposits INDEXED BY deposits_pending",
            "SELECT account,consent,start_hour,end_hour,actor,changed FROM credit_contact",
            "SELECT id,account,actor,at,day,balance FROM credit_notices",
            "SELECT id,account,ticket,at,wallet,opened_by,question,answer,closed_at,closed_by FROM credit_cases INDEXED BY credit_case_list",
            "SELECT id,account,device,actor,box,shift_id,amount,remaining,created,expires,due,next,closed FROM credit_reservations INDEXED BY credit_devices WHERE closed IS NULL",
            "SELECT reservation,seq,issued,ticket FROM credit_consumptions",
        ] {
            conn.prepare(sql)?;
        }
        require_unique_index(conn, "credit_reservations", "credit_one_reservation")?;
        require_unique_index(conn, "credit_cases", "credit_case_open")?;
        if !conn
            .prepare(
                "SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='credit_detach_contact'",
            )?
            .exists([])?
        {
            return Err("Falta la revocación de avisos de Wallet".into());
        }
    }
    if version >= 10 {
        for sql in [
            "SELECT id,tenant,branch,purchase,action,movement,amount,paid,lines,allocations FROM supply_events INDEXED BY supply_order",
            "SELECT receipt,balance FROM supply_debts",
            "SELECT product,tenant,branch,plu,body FROM retail_products",
            "SELECT tenant,branch,barcode,product FROM retail_codes INDEXED BY retail_by_product",
            "SELECT ticket,product,amount FROM retail_net",
            "SELECT ticket,product,tenant,branch,name,qty,deposit,returned,paid,pending,version FROM retail_containers INDEXED BY retail_open WHERE paid+pending>0",
            "SELECT id,ticket,product,actor,at,box,shift_id,initial,paid,pending,movement FROM retail_container_events INDEXED BY retail_history",
        ] {
            conn.prepare(sql)?;
        }
        require_unique_index(conn, "retail_container_events", "retail_initial")?;
        require_unique_index(conn, "supply_events", "supply_invoice")?;
        if conn.query_row("SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('retail_product_insert','retail_product_update')",[],|r|r.get::<_,i64>(0))?!=2 {
            return Err("Falta la protección de códigos de presentación".into());
        }
    }
    if version >= 11 {
        for sql in [
            "SELECT id,owner,scope,buyer,charged,spent,accepted,revoked FROM wallet_authorizations",
            "SELECT grant_id,link,receipt,amount,at FROM wallet_passes",
            "SELECT creator,buyer,code,order_id,items,fingerprint FROM wallet_baskets",
            "SELECT ticket,mode,subject,action,state,folio,movement,cancelled_by FROM provider_jobs",
            "SELECT token,ticket,job,claimant,expires FROM provider_links",
            "SELECT product,qty,linked,observed,sold FROM channel_stock",
            "SELECT product,qty,state,reference FROM channel_orders",
            "SELECT ticket,at,action,delta,version FROM channel_events",
            "SELECT product,qty FROM channel_holds",
        ] {
            conn.prepare(sql)?;
        }
        require_unique_index(conn, "provider_jobs", "provider_once")?;
        require_unique_index(conn, "channel_stock", "channel_remote_item")?;
        require_unique_index(conn, "channel_orders", "channel_remote_order")?;
        conn.prepare(
            "SELECT account,box,shift_id,card,ticket,settlement,fee,net FROM point_tenders",
        )?;
        conn.prepare("SELECT id,provider_id,amount,previous,completed FROM point_returns INDEXED BY point_unconfirmed WHERE completed IS NULL")?;
    }
    if version >= 4
        || conn
            .prepare("SELECT 1 FROM sqlite_schema WHERE name='storage_probe'")?
            .exists([])?
    {
        for query in [
            "SELECT id,touched FROM storage_probe",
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

fn require_unique_index(conn: &Connection, table: &str, index: &str) -> DbResult<()> {
    if !conn
        .prepare("SELECT 1 FROM pragma_index_list(?) WHERE name=? AND [unique]=1")?
        .exists([table, index])?
    {
        return Err(format!("Falta el índice único {index} de {table}").into());
    }
    Ok(())
}

fn check_open_shifts(conn: &Connection) -> DbResult<()> {
    if conn
        .prepare(
            "SELECT 1 FROM pos_tills t WHERE t.open <> EXISTS(
            SELECT 1 FROM pos_shifts s WHERE s.tenant=t.tenant AND s.branch=t.branch
            AND s.name=t.name AND s.cut_id IS NULL) LIMIT 1",
        )?
        .exists([])?
    {
        return Err("Los turnos abiertos no coinciden con el estado de las cajas".into());
    }
    Ok(())
}

// Run during explicit verification and before publishing a backup. Check the
// ledger against both projections, including the branch of the source ticket.
fn check_credit(conn: &Connection) -> DbResult<()> {
    for sql in [
        "SELECT 1 FROM credit_accounts a WHERE a.balance<>(
            SELECT coalesce(sum(d.outstanding),0) FROM credit_debts d WHERE d.account=a.id)",
        "SELECT 1 FROM credit_debts d JOIN credit_accounts a ON a.id=d.account
           JOIN pos_sales s ON s.id=d.sale
           WHERE s.tenant<>a.tenant OR s.branch<>a.branch OR s.body->>'$.method' IS NOT 'Fiado'
           OR s.body->>'$.credit.id' IS NOT a.id OR s.body->>'$.credit.original' IS NOT d.original
           OR s.body->>'$.credit.outstanding' IS NOT d.outstanding OR s.body->>'$.credit.waived' IS NOT d.waived
           OR s.body->>'$.credit.due' IS NOT d.due
           OR s.total-s.credited IS NOT d.outstanding+d.waived+(s.body->>'$.payments.Efectivo')
              -coalesce((SELECT sum(value->>'$.payments.Efectivo') FROM json_each(s.body,'$.refunds')),0)",
        "SELECT 1 FROM credit_debts d WHERE d.ticket<0 AND NOT EXISTS(
           SELECT 1 FROM credit_events e WHERE e.account=d.account AND e.ticket=d.ticket
             AND e.kind='Apertura' AND e.amount=d.original AND length(e.note)>0)",
        "SELECT 1 FROM pos_sales s WHERE s.body->>'$.method'='Fiado'
            AND NOT EXISTS(SELECT 1 FROM credit_debts d WHERE d.ticket=s.id)",
        "SELECT 1 FROM credit_debts d LEFT JOIN credit_events e ON e.ticket=d.ticket
             GROUP BY d.ticket HAVING sum(e.amount) IS NOT d.outstanding OR min(e.account=d.account) IS NOT 1",
        "SELECT 1 FROM (SELECT balance,sum(amount) OVER(PARTITION BY account ORDER BY id) AS running
             FROM credit_events) WHERE balance<>running",
    ] {
        if conn.prepare(sql)?.exists([])? {
            return Err("La libreta de fiado no coincide con los tickets y movimientos".into());
        }
    }
    Ok(())
}

// A structurally valid backup can still contain a broken drawer receipt or
// an incomplete import. Validate the same boundaries used by undo and close.
fn check_counter(conn: &Connection) -> DbResult<()> {
    for sql in [
        "SELECT 1 FROM counter_batches b WHERE b.count<>(SELECT count(*)
         FROM counter_items i JOIN pos_products p ON p.id=i.product
         WHERE i.batch=b.id AND p.tenant=b.tenant AND p.branch=b.branch)",
        "SELECT 1 FROM counter_sales r JOIN pos_sales s ON r.ticket=s.id
         JOIN pos_shifts h ON h.tenant=r.tenant AND h.branch=r.branch AND h.shift_id=r.shift_id
         WHERE r.tenant<>s.tenant OR r.branch<>s.branch OR h.name IS NOT (s.body->>'box')",
        "SELECT 1 FROM counter_moves m LEFT JOIN op_documents d
         ON d.tenant=m.tenant AND d.branch=m.branch AND d.kind='expenses' AND d.id=m.expense
         WHERE m.kind='expense' AND ((d.body->>'source') IS NOT 'Caja'
         OR (d.body->>'shiftId') IS NOT m.shift_id OR (d.body->>'box') IS NOT m.box
         OR (d.body->>'amount') IS NOT m.amount OR (d.body->>'actor') IS NOT m.actor)",
        "SELECT 1 FROM counter_counts f JOIN pos_shifts h USING(tenant,branch,shift_id)
         LEFT JOIN pos_cuts t ON t.id=f.cut
         WHERE f.count<>coalesce((SELECT sum(CAST(key AS INTEGER)*value) FROM json_each(f.pieces)),0)
         OR (f.cancelled IS NULL AND h.cut_id IS NOT f.cut)
         OR (f.cut IS NOT NULL AND (f.cancelled IS NOT NULL OR f.expected<>t.expected
             OR t.tenant<>h.tenant OR t.branch<>h.branch OR t.name<>h.name
             OR (f.second IS NULL)<>(f.count=f.expected)
             OR t.count<>coalesce((SELECT sum(CAST(key AS INTEGER)*value)
                                 FROM json_each(coalesce(f.second,f.pieces))),0)))",
    ] {
        if conn.prepare(sql)?.exists([])? {
            return Err("Hay movimientos, cortes o lotes de mostrador inconsistentes".into());
        }
    }
    Ok(())
}

fn check_continuity(c: &Connection) -> DbResult<()> {
    for sql in [
        "SELECT 1 FROM credit_cases i JOIN credit_debts d USING(ticket) WHERE i.account<>d.account",
        "SELECT 1 FROM deposits p JOIN pos_sales s ON p.ticket=s.id
           WHERE s.tenant<>p.tenant OR s.branch<>p.branch OR s.total<>p.amount
           OR (s.body->>'$.external.method') IS NOT p.method
           OR (s.body->>'$.external.reference') IS NOT p.reference
           OR (s.body->>'$.external.verified') IS NOT 1",
        "SELECT 1 FROM pos_sales s LEFT JOIN deposits d ON d.ticket=s.id
           WHERE json_type(s.body,'$.external')='object' AND d.id IS NULL",
        "SELECT 1 FROM deposit_batches b LEFT JOIN deposits d
           ON d.batch=b.id AND d.tenant=b.tenant AND d.branch=b.branch
           GROUP BY b.id HAVING count(d.id)<>b.count OR sum(d.amount)<>b.total",
        "SELECT 1 FROM credit_reservations r JOIN credit_accounts a ON a.id=r.account
           JOIN pos_shifts h ON h.tenant=r.tenant AND h.branch=r.branch AND h.shift_id=r.shift_id
           WHERE a.tenant<>r.tenant OR a.branch<>r.branch OR h.name<>r.box OR
           (r.closed IS NULL AND (h.cut_id IS NOT NULL OR a.balance+r.remaining>a.limit_cents))",
        "SELECT 1 FROM credit_reservations WHERE closed IS NULL GROUP BY tenant,branch
           HAVING count(DISTINCT device)<>1 OR count(DISTINCT actor)<>1 OR count(DISTINCT shift_id)<>1",
        "SELECT 1 FROM credit_reservations r LEFT JOIN credit_consumptions p ON p.reservation=r.id
           LEFT JOIN credit_debts d ON d.ticket=p.ticket AND d.account=r.account
           GROUP BY r.id HAVING count(d.ticket)<>r.next-1 OR coalesce(max(p.seq),0)<>r.next-1
            OR coalesce(sum(d.original),0)<>r.amount-r.remaining",
        "SELECT 1 FROM credit_consumptions p JOIN credit_reservations r ON r.id=p.reservation
           JOIN pos_sales s ON s.id=p.ticket WHERE p.seq<1 OR p.issued>=r.expires OR p.issued<r.created-60000
           OR (s.body->>'$.credit.provisional') IS NOT ('R'||r.id||'-'||p.seq)",
    ] {
        if c.prepare(sql)?.exists([])? {
            return Err("Hay cobros externos, aclaraciones o reservas de fiado inconsistentes".into())
        }
    }
    Ok(())
}

pub fn verify(path: &Path) -> DbResult<()> {
    let conn = read_only(&resolve(path)?)?;
    let tx = conn.unchecked_transaction()?;
    let version = schema(&tx)?;
    if version >= 5 {
        check_open_shifts(&tx)?;
    }
    if version >= 7 {
        check_credit(&tx)?;
    }
    if version >= 8 {
        check_counter(&tx)?;
    }
    if version >= 9 {
        check_continuity(&tx)?;
    }
    if version >= 10 {
        crate::sales::supply::validate(&tx)?;
        crate::sales::retail::validate(&tx)?;
    }
    if version >= 11 {
        crate::sales::channels::verify(&tx)?;
        crate::sales::providers::verify(&tx)?;
        crate::sales::point_sales::verify(&tx)?;
    }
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
            // Keep consumed QR bindings for refunds. A restored copy must not
            // reactivate delegated spending, shared baskets or invoice links.
            if clean.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? >= 11 {
                clean.execute_batch(
                    "UPDATE wallet_authorizations SET revoked=unixepoch()*1000 WHERE revoked IS NULL;
                     DELETE FROM wallet_passes WHERE link IS NULL AND receipt IS NULL;
                     DELETE FROM wallet_baskets WHERE buyer IS NULL;
                     DELETE FROM provider_links;",
                )?;
            }
            if clean.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? >= 7 {
                clean.execute("UPDATE credit_accounts SET invite=NULL,expires=NULL,version=version+1 WHERE invite IS NOT NULL", [])?;
            }
            // The copy may be restored after an enrollment or recovery code
            // was consumed. Keep only the confirmed authenticator and require
            // users to generate fresh recovery credentials after a restore.
            for table in [
                "admin_delivery",
                "admin_destination",
                "counter_confirmations",
                "staff_admin_sessions",
                "admin_recovery_codes",
                "staff_recovery_keys",
            ] {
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
    if version < 4 {
        tx.execute_batch(include_str!("permissions.sql"))?;
    }
    if version < 5 {
        tx.execute_batch(include_str!("shifts.sql"))?;
    }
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
    if version < 6 {
        tx.execute_batch(include_str!("settlements.sql"))?;
    }
    if version < 7 {
        tx.execute_batch(include_str!("credit.sql"))?;
    }
    if version < 8 {
        tx.execute_batch(include_str!("counter.sql"))?;
    }
    if version < 9 {
        tx.execute_batch(include_str!("rates.sql"))?;
        tx.execute_batch(include_str!("continuity.sql"))?;
    }
    if version < 10 {
        tx.execute_batch(include_str!("supply.sql"))?;
        tx.execute_batch(include_str!("retail.sql"))?;
    }
    if version < 11 {
        tx.execute_batch(include_str!("point_sales.sql"))?;
        tx.execute_batch(include_str!("providers.sql"))?;
        tx.execute_batch(include_str!("loyalty.sql"))?;
        tx.execute_batch(include_str!("channels.sql"))?;
        tx.pragma_update(None, "user_version", 11)?;
    }
    tx.execute_batch(include_str!("website.sql"))?;
    tx.execute_batch(include_str!("global_catalog.sql"))?;
    if !tx
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='global_catalog_labels'")?
        .exists([])?
    {
        tx.execute_batch(include_str!("catalog_moderation.sql"))?;
        crate::sales::restore_catalog_targets(&tx)?;
    }
    tx.execute_batch(include_str!("support.sql"))?;
    crate::support::recover_assignments(&tx)?;
    tx.execute_batch(include_str!("lan.sql"))?;
    tx.execute_batch(include_str!("push.sql"))?;
    tx.execute_batch(include_str!("admin_alerts.sql"))?;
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
    check_open_shifts(&tx)?;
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
