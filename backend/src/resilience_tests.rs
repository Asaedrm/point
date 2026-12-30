use super::*;
use axum::{body::Body, http::Request};
use market::Error;
use rusqlite::Connection;
use std::fs;
use tower::ServiceExt;

async fn probe(db: &Database, status: u16) {
    let req = Request::get("/health")
        .header(header::AUTHORIZATION, "Bearer test")
        .body(Body::empty())
        .unwrap();
    let res = app(db.clone(), "test").oneshot(req).await.unwrap();
    assert_eq!(res.status(), status);
    assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
    if status == 503 {
        assert_eq!(res.headers()[header::RETRY_AFTER], "2");
    }
}

#[tokio::test]
async fn initialization_is_explicit_and_never_reuses_an_orphaned_journal() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let path = base.join("point.sqlite");
    assert!(Database::open_existing(&path).is_err());
    assert!(db::verify(&path).is_err());
    assert!(!path.exists());
    db::init(&path).unwrap();
    db::verify(&path).unwrap();
    assert_eq!(fs::read_dir(base).unwrap().count(), 1);
    assert!(db::init(&path).is_err());
    for suffix in ["-wal", "-shm", "-journal"] {
        let name = format!("copy{suffix}.sqlite");
        let copy = base.join(&name);
        let orphan = base.join(format!("{name}{suffix}"));
        fs::write(&orphan, "keep").unwrap();
        assert!(db::backup(&path, &copy).is_err());
        assert!(db::init(&copy).is_err());
        assert!(Database::open(&copy).is_err());
        assert!(!copy.exists());
        assert_eq!(fs::read(&orphan).unwrap(), b"keep");
    }
    let empty = base.join("empty.sqlite");
    fs::write(&empty, []).unwrap();
    assert!(Database::open_existing(&empty).is_err());
    assert_eq!(fs::metadata(&empty).unwrap().len(), 0);
    let foreign = base.join("other.sqlite");
    Connection::open(&foreign)
        .unwrap()
        .execute_batch("CREATE TABLE unrelated (id INTEGER); PRAGMA user_version=3;")
        .unwrap();
    assert!(Database::open_existing(&foreign).is_err());
    assert!(db::verify(&foreign).is_err());
    assert!(db::backup(&foreign, &base.join("bad.sqlite")).is_err());
    assert!(!base.join("bad.sqlite").exists());
    probe(&Database::open_existing(&path).unwrap(), 204).await;
}

#[tokio::test]
async fn incomplete_ledgers_and_incompatible_versions_are_not_reinitialized() {
    let dir = tempfile::tempdir().unwrap();
    for (i, sql) in [
        "DROP TABLE pos_requests",
        "DROP TABLE mp_attempts",
        "DROP TABLE pos_sales",
        "DROP TABLE op_receipts",
        "DROP TABLE op_net_lines",
        "DROP TABLE pos_lots",
        "DROP TABLE storage_probe",
        "DROP TABLE pos_shifts",
        "DROP INDEX pos_shift_open",
        "DROP TABLE membership_settlements",
        "DROP VIEW membership_terms",
        "DROP INDEX membership_settled_once",
        "DROP INDEX membership_by_business",
        "DROP INDEX op_receipt_date",
        "DROP INDEX op_net_date",
        "DROP INDEX pos_lots_fefo",
        "ALTER TABLE op_receipts RENAME COLUMN nfc TO other",
        "DROP TABLE credit_debts",
        "DROP TABLE credit_events",
        "DROP INDEX credit_invite",
        "DROP TRIGGER credit_wallet_change",
        "DROP TABLE counter_moves",
        "DROP TABLE counter_flow",
        "DROP TABLE counter_sales",
        "DROP INDEX counter_pending",
        "DROP INDEX counter_open_code",
        "DROP TRIGGER counter_recount",
        "DROP TABLE retail_codes",
        "DROP TABLE retail_net",
        "DROP INDEX supply_invoice",
        "DROP TABLE supply_debts",
        "DROP TABLE retail_container_events",
        "DROP TABLE point_returns",
        "PRAGMA user_version=12",
        "DROP TABLE credit_consumptions",
        "DROP INDEX credit_one_reservation",
        "PRAGMA user_version=0",
    ]
    .iter()
    .enumerate()
    {
        let path = dir.path().join(format!("damaged-{i}.sqlite"));
        db::init(&path).unwrap();
        Connection::open(&path).unwrap().execute_batch(sql).unwrap();
        assert!(db::verify(&path).is_err(), "{sql}");
        assert!(Database::open_existing(&path).is_err(), "{sql}");
        let copy = dir.path().join("copy.sqlite");
        assert!(db::backup(&path, &copy).is_err());
        assert!(!copy.exists());
    }
}

#[tokio::test]
async fn health_detects_a_missing_ledger_after_startup() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("health.sqlite")).unwrap();
    probe(&db, 204).await;
    db.write
        .run(|c| {
            c.execute_batch("DROP TABLE op_receipts")?;
            Ok(())
        })
        .await
        .unwrap();
    probe(&db, 503).await;
}

#[tokio::test]
async fn a_panic_is_scoped_to_one_request_and_does_not_leak_changes() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("worker.sqlite")).unwrap();
    let failed = db
        .write
        .run(|c| -> Result<(), Error> {
            c.execute("INSERT INTO stores VALUES ('discard', x'11', '{}')", [])?;
            panic!("injected worker failure")
        })
        .await;
    assert_eq!(failed, Err(Error::Internal));
    assert!(!db.changes.has_changed().unwrap());
    for reader in [&db.read, &db.storefront] {
        assert_eq!(
            reader
                .run(|_| -> Result<(), Error> { panic!("injected reader failure") })
                .await,
            Err(Error::Internal)
        );
    }
    db.write
        .run(|c| {
            c.execute("INSERT INTO stores VALUES ('keep', x'11', '{}')", [])?;
            Ok(())
        })
        .await
        .unwrap();
    probe(&db, 204).await;
    assert_eq!(db.stats.panics.load(Relaxed), 3);
    let stored: String = db
        .read
        .run(|c| Ok(c.query_row("SELECT group_concat(code) FROM stores", [], |r| r.get(0))?))
        .await
        .unwrap();
    assert_eq!(stored, "keep");
}

#[tokio::test]
async fn a_lock_fails_readiness_without_a_false_ack_or_spurious_change() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lock.sqlite");
    let db = Database::open(&path).unwrap();
    let blocker = Connection::open(&path).unwrap();
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    probe(&db, 503).await;
    blocker.execute_batch("ROLLBACK").unwrap();
    probe(&db, 204).await;
    assert!(!db.changes.has_changed().unwrap());
    assert!(
        blocker
            .query_row("SELECT touched>0 FROM storage_probe", [], |row| row
                .get::<_, bool>(0))
            .unwrap()
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_swapped_database_is_never_reported_as_healthy() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("live.sqlite");
    let db = Database::open(&path).unwrap();
    let copy = dir.path().join("other.sqlite");
    db::init(&copy).unwrap();
    fs::rename(&path, dir.path().join("detached.sqlite")).unwrap();
    fs::rename(&copy, &path).unwrap();
    probe(&db, 503).await;
    assert_eq!(
        db.write
            .run(|c| {
                c.execute("INSERT INTO stores VALUES ('lost', x'11', '{}')", [])?;
                Ok(())
            })
            .await,
        Err(Error::Busy)
    );
    assert!(db.stats.missing_file.load(Relaxed) > 0);
}

#[tokio::test]
async fn sqlite_full_rolls_back_and_the_next_write_can_succeed() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("full.sqlite")).unwrap();
    // SQLite's per-connection page limit exercises SQLITE_FULL without
    // exhausting the actual filesystem. SQLite may roll back the whole batch.
    db.write
        .metric(|c| {
            let pages: i64 = c.query_row("PRAGMA page_count", [], |r| r.get(0))?;
            let max: i64 =
                c.query_row(&format!("PRAGMA max_page_count={pages}"), [], |r| r.get(0))?;
            assert_eq!(pages, max);
            Ok(())
        })
        .await
        .unwrap();
    let failed = db
        .write
        .run(|c| {
            c.execute("INSERT INTO stores VALUES ('partial', x'11', '{}')", [])?;
            c.execute(
                "INSERT INTO stores VALUES ('large', zeroblob(4000000), '{}')",
                [],
            )?;
            Ok(())
        })
        .await;
    assert!(failed.is_err());
    assert!(!db.changes.has_changed().unwrap());
    db.write
        .run(|c| {
            c.query_row("PRAGMA max_page_count=100000", [], |_| Ok(()))?;
            c.execute("INSERT INTO stores VALUES ('ok', x'11', '{}')", [])?;
            Ok(())
        })
        .await
        .unwrap();
    probe(&db, 204).await;
}

#[test]
fn restore_preserves_receipts_and_request_keys_and_discards_unconfirmed_access() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("origin.sqlite");
    db::init(&path).unwrap();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        "INSERT INTO branches(tenant,id,name) VALUES ('a','b','Branch');
         INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES ('a','id','b','user','Name','owner','test');
         INSERT INTO staff_totp VALUES ('a','id',x'01',0,1,-1);
         INSERT INTO staff_sessions VALUES (x'01','a','id',42);
         INSERT INTO pos_sales(tenant,branch,ref,at,body,total) VALUES ('a','b','ticket',123,'{}',500);
         INSERT INTO pos_requests VALUES ('a','b','id','retry-key','/sales',x'01','{}',123);"
    ).unwrap();
    let target = dir.path().join("restored.sqlite");
    db::backup(&path, &target).unwrap();
    db::verify(&target).unwrap();
    let copy = Connection::open(&target).unwrap();
    for table in ["staff_totp", "staff_sessions"] {
        let q = format!("SELECT 1 FROM {table}");
        assert!(conn.prepare(&q).unwrap().exists([]).unwrap());
        assert!(!copy.prepare(&q).unwrap().exists([]).unwrap());
    }
    assert!(
        copy.prepare("SELECT 1 FROM pos_requests WHERE request_id='retry-key'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert!(
        copy.prepare("SELECT 1 FROM pos_sales WHERE ref='ticket'")
            .unwrap()
            .exists([])
            .unwrap()
    );
}

#[tokio::test]
async fn cancelled_queued_write_is_skipped_and_other_jobs_still_commit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cancelled.sqlite");
    let db = Database::open(&path).unwrap();
    let (started, ready) = tokio::sync::oneshot::channel();
    let (resume, pause) = std::sync::mpsc::channel();
    let writer = db.write.clone();
    let held = tokio::spawn(async move {
        writer
            .metric(move |_| {
                started.send(()).unwrap();
                pause.recv_timeout(Duration::from_secs(5)).unwrap();
                Ok(())
            })
            .await
    });
    ready.await.unwrap();
    let cancelled = timeout(
        Duration::from_millis(25),
        db.write.run(|c| {
            c.execute("INSERT INTO stores VALUES ('unwanted', x'01', '{}')", [])?;
            Ok(())
        }),
    )
    .await;
    assert!(cancelled.is_err());
    resume.send(()).unwrap();
    held.await.unwrap().unwrap();
    db.write
        .run(|c| {
            c.execute("INSERT INTO stores VALUES ('retry', x'01', '{}')", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let count = db
        .read
        .run(|c| Ok(c.query_row("SELECT count(*) FROM stores", [], |r| r.get::<_, i64>(0))?))
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn verify_and_backup_reject_broken_foreign_keys_even_when_pages_are_intact() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("damaged.sqlite");
    db::init(&path).unwrap();
    let c = Connection::open(&path).unwrap();
    c.execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO wallet_sessions(digest,account,expires) VALUES(x'01',999,100);
        INSERT INTO pos_lots(tenant,branch,product,code,expiry,qty,cost) VALUES('a','b',999,'bad','2099-01-01',1,0)").unwrap();
    assert_eq!(
        c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(db::verify(&path).is_err());
    let dest = dir.path().join("copy.sqlite");
    assert!(db::backup(&path, &dest).is_err());
    assert!(!dest.exists());
}

#[tokio::test]
async fn backup_rejects_a_till_without_its_open_shift() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bad.sqlite");
    db::init(&path).unwrap();
    Connection::open(&path)
        .unwrap()
        .execute_batch("INSERT INTO pos_tills VALUES ('a','b','Caja',1,500,500)")
        .unwrap();
    assert!(db::verify(&path).is_err());
    assert!(Database::open_existing(&path).is_err());
    let copy = dir.path().join("copy.sqlite");
    assert!(db::backup(&path, &copy).is_err());
    assert!(!copy.exists());
}
