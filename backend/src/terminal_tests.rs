use super::*;

const ORDER: &str = "ORD1234567890";
const OTHER: &str = "ORD0987654321";

fn scope() -> Scope {
    Scope {
        permissions: None,
        tenant: "shop".into(),
        branch: "a".into(),
        user: "owner".into(),
        role: "owner".into(),
    }
}

fn draft() -> Attempt {
    Attempt {
        attempt: "a".repeat(32),
        amount: 100,
        lines: json!([{"id":1,"qty":1,"price":100}]),
        order: None,
        state: None,
    }
}

fn bind(state: &str) -> Attempt {
    Attempt {
        order: Some(ORDER.into()),
        state: Some(state.into()),
        ..draft()
    }
}

fn approval(checked_at: i64) -> Approval {
    let d = draft();
    Approval {
        attempt: d.attempt,
        checked_at,
        amount: d.amount,
        lines: d.lines,
        order: ORDER.into(),
    }
}

async fn setup() -> (tempfile::TempDir, Database) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("terminal.sqlite")).unwrap();
    db.write.run(|c| {
        c.execute_batch(
            "INSERT INTO branches(tenant,id,name) VALUES('shop','a','Centro');
             INSERT INTO pos_tills VALUES('shop','a','Caja',1,0,0);
             INSERT INTO pos_shifts VALUES('shop','a','Caja','shift-001',NULL);
             INSERT INTO pos_products(tenant,branch,name,code,barcode,category,image,stock,price,cost,min)
             VALUES('shop','a','Pan','1','1','Panadería','',5,100,40,0);"
        )?;
        Ok(())
    }).await.unwrap();
    (dir, db)
}

async fn submit(db: &Database, v: Attempt, at: i64) -> Result<Value, Error> {
    db.write.metric(move |c| reserve(c, &scope(), v, at)).await
}

async fn check(db: &Database, v: Approval, at: i64) -> Result<Value, Error> {
    db.write.run(move |c| confirm(c, &scope(), &v, at)).await
}

async fn consume(db: &Database) -> Result<(), Error> {
    db.write.run(|c| {
        let sale = json!({"lines":draft().lines,"paymentRef":format!("MP-{ORDER}"),"payments":{"Tarjeta":100}});
        settle(c, &scope(), &sale, 100)
    }).await
}

async fn observe(db: &Database, id: &str, state: &str) {
    let Json(reply) = event(
        State(db.clone()),
        Extension(EventAccess::new(Some(scope().tenant), true, false, false)),
        Json(Event {
            event: id.into(),
            order: ORDER.into(),
            state: Some(state.into()),
        }),
    )
    .await
    .unwrap();
    assert_eq!(reply["ok"], true);
}

#[tokio::test]
async fn contradictory_observations_require_a_fresh_read_but_duplicate_events_do_not() {
    let (_dir, db) = setup().await;
    let t = now_ms() - 10_000;
    submit(&db, draft(), t).await.unwrap();
    submit(&db, bind("pending"), t).await.unwrap();
    observe(&db, "paid", "approved").await;
    // The webhook alone neither authorizes a ticket nor lets a delayed
    // negative response clear the attempt for another charge.
    assert!(matches!(consume(&db).await, Err(Error::Conflict)));
    assert!(matches!(
        submit(&db, bind("rejected"), t).await,
        Err(Error::Conflict)
    ));
    check(&db, approval(t), t).await.unwrap();
    observe(&db, "refund", "rejected").await;
    assert!(matches!(consume(&db).await, Err(Error::Conflict)));
    // Set an explicit event timestamp to exercise ordering without sleeping.
    db.write
        .run(move |c| {
            c.execute(
                "UPDATE mp_point_events SET at=? WHERE event_id='refund'",
                [t + 1],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    // A positive response to a read started before the rejection cannot
    // revalidate the order, even when it arrives later.
    assert!(matches!(
        check(&db, approval(t), t + 2).await,
        Err(Error::Conflict)
    ));
    check(&db, approval(t + 2), t + 2).await.unwrap();
    observe(&db, "refund", "rejected").await;
    consume(&db).await.unwrap();
    assert!(matches!(consume(&db).await, Err(Error::Conflict)));
}

#[tokio::test]
async fn single_creator_recovers_the_original_attempt_and_order_across_restart() {
    let (dir, db) = setup().await;
    let t = now_ms();
    let (a, b) = tokio::join!(submit(&db, draft(), t), submit(&db, draft(), t));
    assert!(matches!(
        (a, b),
        (Ok(_), Err(Error::Busy)) | (Err(Error::Busy), Ok(_))
    ));
    let reopened = || Attempt {
        attempt: "b".repeat(32),
        ..draft()
    };
    assert!(matches!(
        submit(&db, reopened(), t + CREATE_LEASE_MS - 1).await,
        Err(Error::Busy)
    ));
    let t = t + CREATE_LEASE_MS;
    let recovered = submit(&db, reopened(), t).await.unwrap();
    assert_eq!(recovered["attempt"], draft().attempt);
    assert!(recovered["order"].is_null());
    let (a, b) = tokio::join!(
        submit(&db, bind("pending"), t),
        submit(&db, bind("pending"), t)
    );
    assert_ne!(a.unwrap()["first"], b.unwrap()["first"]);
    drop(db);
    let db = Database::open(&dir.path().join("terminal.sqlite")).unwrap();
    assert_eq!(
        submit(&db, reopened(), t + APPROVAL_MS).await.unwrap(),
        json!({"attempt":draft().attempt,"order":ORDER,"checkedAt":t + APPROVAL_MS})
    );
    for wrong in [
        Attempt {
            order: Some(OTHER.into()),
            ..bind("pending")
        },
        Attempt {
            amount: 101,
            ..reopened()
        },
        Attempt {
            lines: json!([{"id":1,"qty":1,"price":100,"unit":"kg"}]),
            ..reopened()
        },
    ] {
        assert!(matches!(submit(&db, wrong, t).await, Err(Error::Conflict)));
    }
}

#[tokio::test]
async fn unknown_create_outcome_does_not_expire_into_a_new_charge() {
    let (_dir, db) = setup().await;
    let t = now_ms();
    submit(&db, draft(), t).await.unwrap();
    let later = Attempt {
        attempt: "b".repeat(32),
        ..draft()
    };
    assert!(matches!(
        submit(&db, later, t + APPROVAL_MS).await,
        Err(Error::Conflict)
    ));
    // Even a very late response can still bind the original reference.
    assert_eq!(
        submit(&db, bind("pending"), t + APPROVAL_MS).await.unwrap()["first"],
        true
    );
}

#[tokio::test]
async fn a_late_confirmation_cannot_revive_a_rejection_or_override_the_next_checkout() {
    let (_dir, db) = setup().await;
    let t = now_ms();
    submit(&db, draft(), t).await.unwrap();
    assert!(matches!(
        submit(&db, bind("rejected"), t).await,
        Err(Error::Conflict)
    ));
    submit(&db, bind("pending"), t).await.unwrap();
    submit(&db, bind("rejected"), t).await.unwrap();
    assert_eq!(
        submit(&db, bind("rejected"), t).await.unwrap()["first"],
        false
    );
    let next = Attempt {
        attempt: "b".repeat(32),
        ..draft()
    };
    submit(&db, next, t).await.unwrap();
    assert!(matches!(
        submit(&db, draft(), t).await,
        Err(Error::Conflict)
    ));
    assert!(matches!(
        check(&db, approval(t), t).await,
        Err(Error::Conflict)
    ));
    assert!(matches!(consume(&db).await, Err(Error::Conflict)));
    db.read
        .run(|c| {
            assert!(!c.prepare("SELECT 1 FROM mp_test_orders")?.exists([])?);
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn expired_approval_requires_revalidation_and_can_only_settle_once() {
    let (_dir, db) = setup().await;
    let t = now_ms() - APPROVAL_MS - 1;
    submit(&db, draft(), t).await.unwrap();
    submit(&db, bind("pending"), t).await.unwrap();
    let wrong = Approval {
        attempt: "b".repeat(32),
        ..approval(t)
    };
    assert!(matches!(check(&db, wrong, t).await, Err(Error::Conflict)));
    check(&db, approval(t), t).await.unwrap();
    assert!(matches!(
        submit(&db, bind("rejected"), t).await,
        Err(Error::Conflict)
    ));
    assert!(matches!(consume(&db).await, Err(Error::Conflict)));
    assert!(matches!(
        check(&db, approval(t), now_ms()).await,
        Err(Error::Conflict)
    ));
    let wrong = Approval {
        order: OTHER.into(),
        ..approval(now_ms())
    };
    assert!(matches!(
        check(&db, wrong, now_ms()).await,
        Err(Error::Conflict)
    ));
    assert!(matches!(consume(&db).await, Err(Error::Conflict)));
    check(&db, approval(now_ms()), now_ms()).await.unwrap();
    let (a, b) = tokio::join!(consume(&db), consume(&db));
    assert!(matches!(
        (a, b),
        (Ok(()), Err(Error::Conflict)) | (Err(Error::Conflict), Ok(()))
    ));
    assert!(matches!(
        check(&db, approval(now_ms()), now_ms()).await,
        Err(Error::Conflict)
    ));
    assert!(matches!(
        submit(&db, draft(), now_ms()).await,
        Err(Error::Conflict)
    ));
    db.read
        .run(|c| {
            assert_eq!(
                c.query_row(
                    "SELECT count(*) FROM mp_test_orders WHERE used=1",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                1
            );
            assert_eq!(
                c.query_row("SELECT state FROM mp_attempts", [], |r| r
                    .get::<_, String>(0))?,
                "settled"
            );
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn confirmed_pickup_holds_prevent_terminal_creation() {
    let (_dir, db) = setup().await;
    db.write.run(|c| {
        c.execute_batch(r#"
            INSERT INTO stores VALUES('store',x'01','{}');
            INSERT INTO orders(code,body,fingerprint) VALUES('store','{"id":"shop-order","status":"Listo"}',x'00');
            INSERT INTO pickup_holds VALUES('store','shop-order',1,5,NULL);
        "#)?;
        Ok(())
    }).await.unwrap();
    assert!(matches!(
        submit(&db, draft(), now_ms()).await,
        Err(Error::Conflict)
    ));
    db.read
        .run(|c| {
            assert!(!c.prepare("SELECT 1 FROM mp_attempts")?.exists([])?);
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn closed_register_prevents_a_new_charge_without_blocking_status_reads() {
    let (_dir, db) = setup().await;
    let at = now_ms();
    db.write
        .run(|c| {
            c.execute("UPDATE pos_tills SET open=0", [])?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(matches!(
        submit(&db, draft(), at).await,
        Err(Error::Conflict)
    ));
    db.write
        .run(|c| {
            assert!(!c.prepare("SELECT 1 FROM mp_attempts")?.exists([])?);
            c.execute("UPDATE pos_tills SET open=1", [])?;
            Ok(())
        })
        .await
        .unwrap();
    submit(&db, draft(), at).await.unwrap();
    submit(&db, bind("pending"), at).await.unwrap();
    db.write
        .run(|c| {
            c.execute("UPDATE pos_tills SET open=0", [])?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(submit(&db, draft(), at).await.unwrap()["order"], ORDER);
}

#[tokio::test]
async fn older_measured_attempts_recover_the_unit_without_creating_another_charge() {
    let (dir, db) = setup().await;
    db.write.run(|c| {
        c.execute("UPDATE pos_products SET unit='kg',stock=2000 WHERE id=1", [])?;
        let lines = json!([{"id":1,"qty":1000,"price":100}]);
        c.execute("INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,provider_id,created,updated,state)
            VALUES('shop','a','owner',?1,100,?2,?3,?4,?5,?5,'pending')",
            params!["a".repeat(32),basket(&lines)?.digest,lines.to_string(),ORDER,now_ms()])?;
        Ok(())
    }).await.unwrap();
    drop(db);
    let db = Database::open_existing(&dir.path().join("terminal.sqlite")).unwrap();
    let lines = json!([{"id":1,"qty":1000,"price":100,"unit":"kg"}]);
    let now = now_ms();
    let next = submit(
        &db,
        Attempt {
            lines: lines.clone(),
            ..draft()
        },
        now,
    )
    .await
    .unwrap();
    assert_eq!(next["order"], ORDER);
    check(
        &db,
        Approval {
            lines,
            ..approval(now)
        },
        now,
    )
    .await
    .unwrap();
}
