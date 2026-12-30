use super::*;
use crate::db::backup;

fn user(tenant: &str) -> (Scope, HeaderMap) {
    let scope = Scope {
        permissions: None,
        tenant: tenant.into(),
        branch: "centro".into(),
        user: "ana".into(),
        role: "owner".into(),
    };
    let mut headers = HeaderMap::new();
    headers.insert("x-point-session", tenant.repeat(64).parse().unwrap());
    (scope, headers)
}

async fn register(db: &Database, tenant: &str, fid: &str) -> Output {
    let (s, headers) = user(tenant);
    enable(
        State(db.clone()),
        Extension(s),
        headers,
        Json(Registration {
            platform: "web".into(),
            fid: fid.into(),
        }),
    )
    .await
}

async fn fixture() -> (tempfile::TempDir, Database) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    db.write.run(|c| {
        for tenant in ["a","b"] {
            c.execute("INSERT INTO branches(tenant,id,name) VALUES(?,'centro','Centro')",[tenant])?;
            c.execute("INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES(?,'ana','centro','ana','Ana','owner','dummy')",[tenant])?;
            c.execute("INSERT INTO staff_sessions VALUES(?,?,'ana',?)",params![session_key(&user(tenant).1)?,tenant,now_ms()+3600000])?;
        }
        Ok(())
    }).await.unwrap();
    (dir, db)
}

#[tokio::test]
async fn push_is_scoped_revoked_and_removed_from_backups() {
    let (dir, db) = fixture().await;
    let fid = "e".repeat(22);
    let (s, headers) = user("a");
    let mut manager = s.clone();
    manager.role = "manager".into();
    assert_eq!(
        status(State(db.clone()), Extension(manager), headers.clone())
            .await
            .unwrap_err(),
        Error::Forbidden
    );
    assert_eq!(
        register(&db, "a", "invalid").await.unwrap_err(),
        Error::Invalid
    );
    assert_eq!(register(&db, "a", &fid).await.unwrap().0["enabled"], true);
    assert_eq!(register(&db, "a", &fid).await.unwrap().0["used"], 0);
    assert_eq!(register(&db, "b", &fid).await.unwrap_err(), Error::Conflict);
    db.write
        .run(|c| {
            user("b").0.audit(c, "order.receive", "other-tenant")?;
            assert!(batch(c, now_ms())?.is_empty());
            user("a").0.audit(c, "order.receive", "private-order-id")?;
            Ok(())
        })
        .await
        .unwrap();
    let target = dir.path().join("backup.sqlite");
    backup(&dir.path().join("test.sqlite"), &target).unwrap();
    let copy = Connection::open(target).unwrap();
    assert!(
        !copy
            .prepare("SELECT 1 FROM push_devices UNION ALL SELECT 1 FROM push_queue")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert_eq!(
        disable(State(db.clone()), Extension(s.clone()), headers.clone())
            .await
            .unwrap()
            .0["enabled"],
        false
    );
    assert_eq!(claim(State(db.clone())).await.unwrap().0, json!([]));
    assert_eq!(register(&db, "a", &fid).await.unwrap().0["enabled"], true);
    db.write
        .run(|c| {
            user("a").0.audit(c, "order.receive", "test")?;
            c.execute("DELETE FROM staff_sessions WHERE tenant='a'", [])?;
            assert!(
                !c.prepare("SELECT 1 FROM push_devices UNION ALL SELECT 1 FROM push_queue")?
                    .exists([])?
            );
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn outbox_checks_current_plan_retry_and_quota_atomically() {
    let (_dir, db) = fixture().await;
    assert_eq!(
        register(&db, "a", &"d".repeat(22)).await.unwrap().0["limit"],
        300
    );
    let rollback = db
        .write
        .run(|c| {
            user("a").0.audit(c, "order.receive", "rollback")?;
            Err::<(), _>(Error::Conflict)
        })
        .await;
    assert_eq!(rollback, Err(Error::Conflict));
    db.write.run(|c| {
        let now=now_ms();
        let s=user("a").0;
        s.audit(c,"pos/refunds","private")?;
        assert!(batch(c,now)?.is_empty());
        c.execute("INSERT INTO push_usage VALUES('a',strftime('%Y-%m','now'),299)",[])?;
        s.audit(c,"order.receive","one")?;
        s.audit(c,"order.receive","two")?;
        let jobs=batch(c,now)?;
        assert_eq!(jobs.len(),1);
        assert_eq!(jobs[0]["kind"],"order");
        assert!(!jobs[0].to_string().contains("one"));
        assert_eq!(usage(c,"a")?,300);
        assert!(batch(c,now+50000)?.is_empty());
        let retry=batch(c,now+60000)?;
        assert_eq!(retry[0]["id"],jobs[0]["id"]);
        assert_eq!(retry[0]["attempt"],2);
        assert_eq!(usage(c,"a")?,300);
        c.execute("INSERT INTO trial_subscriptions VALUES('a','Pro',?)",[now+120000])?;
        c.execute("INSERT INTO pos_products(tenant,branch,name,code,barcode,category,image,stock,price,cost,min) VALUES('a','centro','Test','A','X','food','',5,5,3,3)",[])?;
        c.execute("UPDATE pos_products SET stock=3",[])?;
        c.execute("UPDATE pos_products SET stock=2",[])?;
        c.execute("INSERT INTO pos_cuts(tenant,branch,name,at,expected,count,actor) VALUES('a','centro','Caja',0,0,0,'ana')",[])?;
        let pro=batch(c,now)?;
        assert_eq!(pro.len(),1);
        assert_eq!(pro[0]["kind"],"stock");
        c.execute("UPDATE trial_subscriptions SET plan='Plus'",[])?;
        s.audit(c,"pos/refunds","private")?;
        c.execute("INSERT INTO pos_cuts(tenant,branch,name,at,expected,count,actor) VALUES('a','centro','Caja',0,0,0,'ana')",[])?;
        let plus=batch(c,now)?;
        assert_eq!(plus.len(),2);
        assert_eq!(plus[0]["kind"],"refund");
        assert_eq!(plus[1]["kind"],"cut");
        s.audit(c,"pos/refunds","after-cancellation")?;
        c.execute("DELETE FROM trial_subscriptions",[])?;
        assert!(batch(c,now)?.is_empty());
        assert_eq!(usage(c,"a")?,303);
        c.execute("UPDATE push_usage SET month='2020-01'",[])?;
        s.audit(c,"order.receive","new-month")?;
        assert_eq!(batch(c,now)?.len(),1);
        assert_eq!(usage(c,"a")?,1);
        Ok(())
    }).await.unwrap();
}

#[tokio::test]
async fn invalid_fid_does_not_revoke_its_replacement() {
    let (_dir, db) = fixture().await;
    let fid = "d".repeat(22);
    assert_eq!(register(&db, "a", &fid).await.unwrap().0["enabled"], true);
    db.write
        .run(|c| user("a").0.audit(c, "order.receive", "test"))
        .await
        .unwrap();
    let jobs = claim(State(db.clone())).await.unwrap().0;
    let id = jobs[0]["id"].as_i64().unwrap();
    let other = "e".repeat(22);
    assert_eq!(register(&db, "a", &other).await.unwrap().0["enabled"], true);
    for (key, expected) in [(fid, true), (other, false)] {
        let _ = finish(
            State(db.clone()),
            Json(vec![ResultItem {
                id,
                attempt: 1,
                fid: key,
                outcome: Outcome::Invalid,
                retry_after: 0,
            }]),
        )
        .await
        .unwrap();
        let (s, h) = user("a");
        assert_eq!(
            status(State(db.clone()), Extension(s), h).await.unwrap().0["enabled"],
            expected
        );
    }
}
