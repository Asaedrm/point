use super::*;
use crate::db;
use membership::paid_plan;

fn platform() -> Scope {
    Scope {
        permissions: None,
        tenant: "platform".into(),
        branch: "main".into(),
        user: "admin".into(),
        role: "owner".into(),
    }
}

fn setup(path: &std::path::Path) -> Connection {
    db::init(path).unwrap();
    let c = Connection::open(path).unwrap();
    c.execute_batch(
        "INSERT INTO branches(tenant,id,name) VALUES('shop','a','Centro'),('other','b','Sur');
         INSERT INTO staff(tenant,id,branch,login,name,role,hash)
         SELECT tenant,id,id,id,'Dueño','owner','' FROM branches;",
    )
    .unwrap();
    c
}

fn utc(c: &Connection, day: &str) -> i64 {
    c.query_row("SELECT unixepoch(?)*1000", [day], |r| r.get(0))
        .unwrap()
}

fn payment(reference: &str, day: &str, plan: &str) -> Payment {
    Payment {
        reference: reference.into(),
        tenant: "shop".into(),
        plan: plan.into(),
        day: day.into(),
        gross: match plan {
            "Pro" => 7900,
            "Plus" => 14900,
            _ => unreachable!(),
        },
        refunded: 0,
    }
}
fn check(p: &Payment) -> Verification {
    Verification {
        reference: p.reference.clone(),
        tenant: p.tenant.clone(),
        plan: p.plan.clone(),
        paid_at: p.day.clone(),
        gross: p.gross,
        refunded: p.refunded,
        currency: "MXN".into(),
        status: if p.refunded > 0 { "refunded" } else { "paid" }.into(),
        confirmed: true,
        coupon: None,
        rate_version: Some(1),
    }
}
fn import_one(c: &Connection, p: &Payment) {
    let _ = reconcile(c, &platform(), std::slice::from_ref(p), false).unwrap();
}
fn approve(c: &Connection, p: &Payment, at: i64) -> Value {
    verify(c, &platform(), check(p), at).unwrap().0
}

#[test]
fn end_of_month_renewal_and_refund_are_isolated_per_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let c = setup(&dir.path().join("private.sqlite"));
    let mut first = payment("bank:private-01", "2024-01-31", "Plus");
    let mut next = payment("bank:private-02", "2024-02-19", "Plus");
    let (start, boundary, end) = (
        utc(&c, &first.day),
        utc(&c, "2024-02-29"),
        utc(&c, "2024-03-29"),
    );
    let now = utc(&c, &next.day);
    import_one(&c, &first);
    import_one(&c, &next);
    assert_eq!(paid_plan(&c, "shop", now).unwrap().0, "Esencial");
    let confirmation = approve(&c, &first, now);
    assert_eq!(
        confirmation,
        json!({"status":"paid","plan":"Plus","rateVersion":1,"starts":start,"until":boundary,"active":true,"unchanged":false})
    );
    assert_eq!(paid_plan(&c, "shop", start - 1).unwrap().0, "Esencial");
    assert_eq!(paid_plan(&c, "shop", start).unwrap().1, Some(boundary));
    assert_eq!(paid_plan(&c, "shop", boundary).unwrap().0, "Esencial");
    let renewal = approve(&c, &next, now);
    assert_eq!(renewal["starts"], boundary);
    assert_eq!(renewal["until"], end);
    assert_eq!(renewal["active"], false);
    assert_eq!(paid_plan(&c, "shop", now).unwrap().1, Some(end));
    assert_eq!(paid_plan(&c, "shop", boundary).unwrap().1, Some(end));
    assert_eq!(paid_plan(&c, "shop", end).unwrap().0, "Esencial");
    assert_eq!(paid_plan(&c, "other", now).unwrap().0, "Esencial");
    assert_eq!(approve(&c, &first, end)["unchanged"], true);
    assert_eq!(approve(&c, &first, end)["active"], false);

    let stale = check(&first);
    first.refunded = 1;
    import_one(&c, &first);
    assert_eq!(paid_plan(&c, "shop", boundary - 1).unwrap().0, "Esencial");
    assert_eq!(paid_plan(&c, "shop", boundary).unwrap().1, Some(end));
    assert_eq!(
        verify(&c, &platform(), stale, boundary).unwrap_err(),
        Error::Conflict
    );
    let revoked = approve(&c, &first, boundary);
    assert_eq!(revoked["active"], false);
    assert!(revoked["until"].is_null());
    assert_eq!(approve(&c, &first, boundary)["unchanged"], true);
    first.refunded = first.gross;
    import_one(&c, &first);
    assert_eq!(approve(&c, &first, boundary)["unchanged"], false);
    assert_eq!(paid_plan(&c, "shop", boundary).unwrap().1, Some(end));
    next.refunded = next.gross;
    import_one(&c, &next);
    assert_eq!(paid_plan(&c, "shop", boundary).unwrap().0, "Esencial");
    let (count, raw): (i64, String) = c
        .query_row(
            "SELECT count(*),group_concat(entity) FROM audit_log WHERE action='membership.verify'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(count, 4);
    assert!(!raw.contains("bank:"));
}

#[test]
fn earlier_or_inconsistent_payments_cannot_displace_an_existing_plan() {
    let dir = tempfile::tempdir().unwrap();
    let c = setup(&dir.path().join("private.sqlite"));
    let now = utc(&c, "2024-08-08");
    let paid = payment("bank:one", "2024-08-05", "Plus");
    let prior = payment("bank:prior", "2024-07-01", "Plus");
    let mut smaller = payment("bank:discount", "2024-08-06", "Pro");
    smaller.gross = 1;
    let mut returned = payment("bank:return", "2024-08-07", "Plus");
    returned.refunded = returned.gross;
    let downgrade = payment("bank:downgrade", "2024-08-08", "Pro");
    let mut other = platform();
    other.tenant = "shop".into();
    let _ = reconcile(&c, &platform(), std::slice::from_ref(&paid), true).unwrap();
    assert_eq!(
        verify(&c, &platform(), check(&paid), now).unwrap_err(),
        Error::Conflict
    );
    for row in [&paid, &prior, &smaller, &returned, &downgrade] {
        import_one(&c, row);
    }
    assert_eq!(
        verify(&c, &other, check(&paid), now).unwrap_err(),
        Error::Forbidden
    );
    assert_eq!(
        verify(&c, &platform(), check(&paid), utc(&c, "2024-08-04")).unwrap_err(),
        Error::Conflict
    );
    assert_eq!(
        verify(&c, &platform(), check(&smaller), now).unwrap_err(),
        Error::Invalid
    );
    let mut forged = check(&paid);
    forged.tenant = "other".into();
    assert_eq!(
        verify(&c, &platform(), forged, now).unwrap_err(),
        Error::Conflict
    );
    let mut no = check(&paid);
    no.confirmed = false;
    assert_eq!(
        verify(&c, &platform(), no, now).unwrap_err(),
        Error::Invalid
    );
    assert!(!approve(&c, &returned, now)["active"].as_bool().unwrap());
    assert_eq!(paid_plan(&c, "shop", now).unwrap().0, "Esencial");
    approve(&c, &paid, now);
    assert_eq!(
        verify(&c, &platform(), check(&prior), now).unwrap_err(),
        Error::Conflict
    );
    let flip = utc(&c, "2024-09-05");
    assert_eq!(approve(&c, &downgrade, now)["starts"], flip);
    assert_eq!(
        paid_plan(&c, "shop", flip - 1).unwrap(),
        ("Plus".into(), Some(flip))
    );
    assert_eq!(
        paid_plan(&c, "shop", flip).unwrap(),
        ("Pro".into(), Some(utc(&c, "2024-10-05")))
    );
    // Unit-test mode is trial-only and cannot read paid terms.
    assert_eq!(
        membership::tenant_plan(&c, "shop", now).unwrap().0,
        "Esencial"
    );
}

#[tokio::test]
async fn v5_imports_migrate_without_grants_and_backups_keep_confirmed_terms() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v5.sqlite");
    let p = payment("bank:secret", "2024-03-31", "Pro");
    let now = {
        let c = setup(&path);
        c.execute_batch(crate::db::LEGACY_FIXTURE).unwrap();
        c.execute_batch(
            "DROP VIEW membership_terms; DROP TABLE membership_settlements;
            DROP TABLE credit_events; DROP TABLE credit_debts; DROP TABLE credit_accounts; DROP TABLE credit_settings;
            DROP INDEX membership_by_business; PRAGMA user_version=5;",
        )
        .unwrap();
        import_one(&c, &p);
        utc(&c, "2024-04-01")
    };
    db::verify(&path).unwrap();
    drop(Database::open_existing(&path).unwrap());
    let c = Connection::open(&path).unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        11
    );
    assert_eq!(paid_plan(&c, "shop", now).unwrap().0, "Esencial");
    assert_eq!(
        totals(&c, &platform(), false).unwrap()["sales"][0]["payments"],
        1
    );
    assert_eq!(approve(&c, &p, now)["until"], utc(&c, "2024-04-30"));
    drop(c);
    let file = dir.path().join("backup.sqlite");
    db::backup(&path, &file).unwrap();
    db::verify(&file).unwrap();
    let copy = Connection::open(&file).unwrap();
    assert_eq!(paid_plan(&copy, "shop", now).unwrap().0, "Pro");
    assert_eq!(approve(&copy, &p, now)["unchanged"], true);
}

#[tokio::test]
async fn audit_failure_rolls_back_new_rights() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("atomic.sqlite");
    let c = setup(&path);
    let p = payment("bank:atomic", "2024-01-01", "Plus");
    let now = utc(&c, &p.day);
    import_one(&c, &p);
    c.execute_batch(
        "CREATE TRIGGER reject_confirmation BEFORE INSERT ON audit_log
        WHEN NEW.action='membership.verify' BEGIN SELECT raise(ABORT,'injected'); END;",
    )
    .unwrap();
    let db = Database::open_existing(&path).unwrap();
    let result = db
        .write
        .run(move |c| verify(c, &platform(), check(&p), now))
        .await;
    assert_eq!(result.unwrap_err(), Error::Internal);
    assert_eq!(paid_plan(&c, "shop", now).unwrap().0, "Esencial");
}

#[test]
fn only_the_affected_business_gets_one_private_notification_per_rights_change() {
    let dir = tempfile::tempdir().unwrap();
    let c = setup(&dir.path().join("live.sqlite"));
    c.execute(
        "INSERT INTO branches(tenant,id,name) VALUES('shop','b','Norte')",
        [],
    )
    .unwrap();
    let mut p = payment("bank:secret", "2024-05-01", "Plus");
    let now = utc(&c, &p.day);
    let alerts = || {
        c.prepare(
        "SELECT tenant,branch,user_id,role,entity FROM audit_log WHERE action='subscription.changed' ORDER BY seq"
    ).unwrap().query_map([],|r| Ok(json!([r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?]))).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    import_one(&c, &p);
    assert!(alerts().is_empty());
    approve(&c, &p, now);
    approve(&c, &p, now);
    let pair = [
        json!(["shop", "a", "system", "system", "membership"]),
        json!(["shop", "b", "system", "system", "membership"]),
    ];
    assert_eq!(alerts(), pair);
    p.refunded = 1;
    let _ = reconcile(&c, &platform(), std::slice::from_ref(&p), true).unwrap();
    assert_eq!(alerts(), pair);
    import_one(&c, &p);
    let both = [pair.clone(), pair.clone()].concat();
    assert_eq!(alerts(), both);
    import_one(&c, &p);
    approve(&c, &p, now);
    p.refunded = p.gross;
    import_one(&c, &p);
    approve(&c, &p, now);
    assert_eq!(alerts(), both);
}

#[test]
fn payment_day_pins_version_no_retroactive_edit_no_double_term_on_upgrade() {
    let dir = tempfile::tempdir().unwrap();
    let c = setup(&dir.path().join("rates.sqlite"));
    let plus = payment("old", "2024-01-31", "Plus");
    let pro = payment("old-pro", "2024-02-05", "Pro");
    let next_plus = payment("old-upgrade", "2024-02-06", "Plus");
    let now = utc(&c, "2024-02-10");
    for p in [&plus, &pro, &next_plus] {
        import_one(&c, p);
    }
    let one = approve(&c, &plus, now);
    let two = approve(&c, &pro, now);
    let three = approve(&c, &next_plus, now);
    assert_eq!(one["until"], two["starts"]);
    assert_eq!(two["until"], three["starts"]);
    assert_eq!(
        paid_plan(&c, "shop", utc(&c, "2024-03-28")).unwrap().0,
        "Pro"
    );
    assert_eq!(
        paid_plan(&c, "shop", utc(&c, "2024-03-29")).unwrap().0,
        "Plus"
    );
    assert!(
        c.execute("UPDATE membership_rates SET gross=1", [])
            .is_err()
    );
    assert!(c.execute("DELETE FROM membership_rates", []).is_err());
    assert!(
        c.execute(
            "INSERT INTO membership_rates VALUES(0,'Pro',2,'2024-02-05',8000,1)",
            []
        )
        .is_err()
    );
    c.execute(
        "INSERT INTO membership_rates VALUES(0,'Pro',2,'2100-02-28',8000,1)",
        [],
    )
    .unwrap();
    let boundary = utc(&c, "2100-02-28");
    assert_eq!(
        membership::rates::current_price(&c, false, "Pro", boundary - 1).unwrap(),
        (7900, 1)
    );
    assert_eq!(
        membership::rates::current_price(&c, false, "Pro", boundary).unwrap(),
        (8000, 2)
    );
    assert_eq!(
        membership::rates::current_price(&c, true, "Pro", boundary).unwrap(),
        (7900, 1)
    );
    assert_eq!(approve(&c, &pro, boundary)["until"], two["until"]);
    // Simulate a future accounting day without changing the server clock.
    let mut future = payment("later", "2100-02-28", "Pro");
    future.gross = 8000;
    let digest = Sha256::digest(future.reference.as_bytes());
    c.execute(
        "INSERT INTO membership_payments VALUES(0,?,'shop','Pro','2100-02-28',8000,0,?)",
        params![&digest[..], boundary],
    )
    .unwrap();
    assert_eq!(
        verify(&c, &platform(), check(&future), boundary).unwrap_err(),
        Error::Conflict
    );
    let mut correct = check(&future);
    correct.rate_version = Some(2);
    let result = verify(&c, &platform(), correct, boundary).unwrap().0;
    assert_eq!(result["rateVersion"], 2);
    assert_eq!(result["until"], utc(&c, "2100-03-28"));
    assert_eq!(
        totals(&c, &platform(), false).unwrap()["review"]["pending"],
        0
    );
    assert_eq!(
        totals(&c, &platform(), true).unwrap()["rates"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    membership::validate_rates(&c).unwrap();
}

#[tokio::test]
async fn v8_confirmations_survive_the_rate_migration_with_their_original_periods() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("existing.sqlite");
    let p = payment("external-v8", "2024-03-31", "Pro");
    let now;
    let original;
    {
        let c = setup(&path);
        now = utc(&c, "2024-04-01");
        import_one(&c, &p);
        original = approve(&c, &p, now);
        c.execute_batch(crate::db::LEGACY_FIXTURE).unwrap();
        c.execute_batch(include_str!("counter.sql")).unwrap();
        assert_eq!(paid_plan(&c, "shop", now).unwrap().0, "Pro");
    }
    db::verify(&path).unwrap();
    drop(Database::open_existing(&path).unwrap());
    let c = Connection::open(&path).unwrap();
    let replay = approve(&c, &p, now);
    assert_eq!(replay["rateVersion"], 1);
    assert_eq!(replay["unchanged"], true);
    assert_eq!(replay["starts"], original["starts"]);
    assert_eq!(replay["until"], original["until"]);
    assert_eq!(paid_plan(&c, "shop", now).unwrap().0, "Pro");
}

#[test]
fn website_discount_requires_matching_receipt_and_only_one_use() {
    let dir = tempfile::tempdir().unwrap();
    let c = setup(&dir.path().join("offers.sqlite"));
    let now = utc(&c, "2026-11-11");
    c.execute(
        "INSERT INTO site_campaigns VALUES(0,'BUENFIN-2026','Buen Fin',20,?,?,NULL)",
        params![now, now + 7 * 86400000],
    )
    .unwrap();
    let mut p = payment("provider-receipt-1", "2026-11-11", "Pro");
    p.gross = 6320;
    import_one(&c, &p);
    let discounted = |p: &Payment| {
        let mut input = check(p);
        input.coupon = Some("BUENFIN-2026".into());
        input
    };
    assert!(verify(&c, &platform(), check(&p), now).is_err());
    assert!(verify(&c, &platform(), discounted(&p), now).is_ok());
    assert_eq!(
        verify(&c, &platform(), discounted(&p), now).unwrap().0["unchanged"],
        true
    );
    p.reference = "provider-receipt-2".into();
    import_one(&c, &p);
    assert!(verify(&c, &platform(), discounted(&p), now).is_err());
    p.reference = "provider-receipt-1".into();
    p.refunded = 6320;
    import_one(&c, &p);
    assert!(verify(&c, &platform(), discounted(&p), now + 30 * 86400000).is_ok());
}
