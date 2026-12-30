use super::*;
use axum::{
    body::{Body, to_bytes},
    http::{Request, header},
};
use tower::ServiceExt;

const MERCHANT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-0";
const OTHER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1";
const PHONE: &str = "5567890000";

fn service() -> (tempfile::TempDir, Database, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    let app = routes().with_state(db.clone());
    (dir, db, app)
}

async fn post(app: &Router, action: &str, payload: Value, status: u16) -> Value {
    let req = Request::post(format!("/v1/{action}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(payload.to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), status, "{action}");
    let bytes = to_bytes(res.into_body(), 8 * 1024 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

async fn customer(app: &Router) -> Value {
    post(
        app,
        "login",
        json!({"phone":PHONE,"name":"  Ana   Rosa ","pin":"470268"}),
        200,
    )
    .await
}

fn receipt() -> Value {
    json!({
        "ref":"PT1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "id":9001, "at":1728588000000i64, "box":"Caja 01",
        "shop":"Centro", "method":"Mixto", "payments":{"Efectivo":500,"Tarjeta":1500}, "received":2000,
        "lines":[{"name":"Pan","price":1000,"qty":2,"regularPrice":1250,"cost":200,
                  "warrantyTerms":"Fallas", "warrantyDays":30}],
        "credited":0,"rewardStep":100,"points":10000,"group":"fake","private":"secret"
    })
}

#[tokio::test]
async fn signup_authentication_throttling_and_session_revocation() {
    let (_dir, db, app) = service();
    assert_eq!(
        post(&app, "login", json!({"phone":PHONE,"pin":"123456"}), 200).await["reservedPin"],
        true
    );
    assert_eq!(
        post(&app, "login", json!({"phone":PHONE,"pin":"470268"}), 200).await["needsName"],
        true
    );
    let first = customer(&app).await;
    assert_eq!(first["profile"]["phone"], "525567890000");
    assert_eq!(first["profile"]["name"], "Ana Rosa");
    assert_eq!(first["profile"]["demo"], false);
    assert_eq!(first["tickets"], json!([]));
    let session = json!({"session":first["session"]});
    assert_eq!(post(&app, "read", session.clone(), 200).await, first);
    let stored: (String, Vec<u8>) = db
        .read
        .run(|c| {
            Ok(c.query_row(
                "SELECT pin_hash,digest FROM wallet_accounts a
                 JOIN wallet_sessions s ON a.id=s.account",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .await
        .unwrap();
    assert!(stored.0.starts_with("$argon2id$"));
    assert_eq!(stored.1, digest(first["session"].as_str().unwrap()));
    assert_eq!(
        post(&app, "login", json!({"phone":PHONE,"pin":"470269"}), 200).await["invalidPin"],
        true
    );
    let second = post(
        &app,
        "login",
        json!({"phone":"+52 55 6789-0000","pin":"470268"}),
        200,
    )
    .await;
    assert_ne!(first["session"], second["session"]);
    post(&app, "logout", session.clone(), 200).await;
    post(&app, "read", session, 401).await;
    let other = json!({"session":second["session"]});
    assert_eq!(post(&app, "read", other.clone(), 200).await, second);
    db.write
        .run(|c| {
            c.execute("UPDATE wallet_sessions SET expires=0", [])?;
            Ok(())
        })
        .await
        .unwrap();
    post(&app, "read", other, 401).await;
    // Alternate formatting cannot sidestep the same persisted attempt budget.
    post(&app, "login", json!({"phone":PHONE,"pin":"222222"}), 200).await;
    post(
        &app,
        "login",
        json!({"phone":"+52 55 6789 0000","pin":"470268"}),
        429,
    )
    .await;
}

#[tokio::test]
async fn warranty_and_points_follow_only_cumulative_refunds() {
    let (_dir, _db, app) = service();
    let account = customer(&app).await;
    let link = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":account["profile"]["code"]}),
        200,
    )
    .await;
    assert_eq!(link.as_object().unwrap().len(), 1);
    let next = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    assert_ne!(link, next);
    let other = post(
        &app,
        "resolve",
        json!({"merchant":OTHER,"value":PHONE}),
        200,
    )
    .await;
    let original = json!({"token":link["token"],"ticket":receipt()});
    let mut forged = original.clone();
    forged["ticket"]["lines"][0]["warrantyUntil"] = json!(1_999_999_999_999_i64);
    forged["ticket"]["lines"][0]["warrantyDate"] = json!("2033-05-18");
    post(&app, "deliver", forged, 400).await;
    post(&app, "deliver", original.clone(), 200).await;
    post(
        &app,
        "deliver",
        json!({"token":other["token"],"ticket":receipt()}),
        409,
    )
    .await;
    assert_eq!(post(&app, "balance", next.clone(), 200).await["points"], 20);
    assert_eq!(post(&app, "balance", other, 200).await["points"], 0);
    let mut update = original.clone();
    update["ticket"]["credited"] = json!(1000);
    update["ticket"]["lines"][0]["activeQty"] = json!(1);
    post(&app, "deliver", update.clone(), 200).await;
    let mut stale_conflict = original.clone();
    stale_conflict["ticket"]["id"] = json!(9002);
    post(&app, "deliver", stale_conflict, 409).await;
    post(&app, "deliver", original, 200).await;
    assert_eq!(post(&app, "balance", next.clone(), 200).await["points"], 10);
    let data = post(&app, "read", json!({"session":account["session"]}), 200).await;
    assert_eq!(data["tickets"].as_array().unwrap().len(), 1);
    let saved = &data["tickets"][0];
    assert_eq!(saved["lines"][0]["activeQty"], 1);
    assert_eq!(saved["lines"][0]["warrantyTerms"], "Fallas");
    assert_eq!(saved["payments"]["Tarjeta"], 1500);
    assert_ne!(saved["group"], "fake");
    for key in ["private", "points", "cost"] {
        assert!(saved.get(key).is_none() && saved["lines"][0].get(key).is_none());
    }
    let mut altered = update.clone();
    altered["ticket"]["rewardStep"] = json!(1);
    post(&app, "deliver", altered, 409).await;
    update["ticket"]["credited"] = json!(2000);
    update["ticket"]["returned"] = json!(true);
    post(&app, "deliver", update, 200).await;
    assert_eq!(post(&app, "balance", next, 200).await["points"], 0);
}

#[tokio::test]
async fn refunded_items_cannot_be_reassigned_to_a_warranty_after_restart() {
    let (dir, db, app) = service();
    let account = customer(&app).await;
    let link = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    let mut sale = receipt();
    sale["lines"][0]["qty"] = json!(1);
    sale["lines"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"Café","price":1000,"qty":1}));
    let mut update = json!({"token":link["token"],"ticket":sale});
    update["ticket"]["credited"] = json!(1000);
    post(&app, "deliver", update.clone(), 200).await;
    let session = json!({"session":account["session"]});
    let snapshot = post(&app, "read", session.clone(), 200).await;
    drop(app);
    drop(db);
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    let app = routes().with_state(db);
    post(&app, "deliver", update.clone(), 200).await;
    update["ticket"]["lines"][0]["activeQty"] = json!(0);
    post(&app, "deliver", update.clone(), 409).await;
    update["ticket"]["credited"] = json!(1001);
    post(&app, "deliver", update.clone(), 409).await;
    assert_eq!(post(&app, "read", session, 200).await, snapshot);
    update["ticket"]["credited"] = json!(2000);
    update["ticket"]["returned"] = json!(true);
    post(&app, "deliver", update, 200).await;
    assert_eq!(post(&app, "balance", link, 200).await["points"], 0);
}

#[tokio::test]
async fn interrupted_redemption_rolls_back_the_debit_and_retries_once() {
    let (dir, db, app) = service();
    let account = customer(&app).await;
    let link = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    post(
        &app,
        "deliver",
        json!({"token":link["token"],"ticket":receipt()}),
        200,
    )
    .await;
    let session = json!({"session":account["session"]});
    let before = post(&app, "read", session.clone(), 200).await;
    // Fail the insert after the debit and revision update. The temporary
    // trigger belongs only to this test's writer connection.
    db.write
        .run(|c| {
            c.execute_batch(
                "CREATE TEMP TRIGGER fail_redemption BEFORE INSERT ON wallet_redemptions
                 BEGIN SELECT RAISE(ABORT, 'test interruption'); END;",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let request =
        json!({"token":link["token"],"id":random(),"points":15,"shop":"Centro","product":"Pan"});
    post(&app, "redeem", request.clone(), 500).await;
    drop(app);
    drop(db);
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    let app = routes().with_state(db);
    assert_eq!(post(&app, "read", session.clone(), 200).await, before);
    assert_eq!(post(&app, "balance", link, 200).await["points"], 20);
    for _ in 0..2 {
        assert_eq!(
            post(&app, "redeem", request.clone(), 200).await,
            json!({"ok":true,"points":5})
        );
    }
    let after = post(&app, "read", session, 200).await;
    assert_eq!(after["redemptions"].as_array().unwrap().len(), 1);
    assert_eq!(after["revision"], before["revision"].as_i64().unwrap() + 1);
}

#[tokio::test]
async fn concurrent_redemptions_do_not_double_spend_or_duplicate_on_retry() {
    let (_dir, db, app) = service();
    let account = customer(&app).await;
    let link = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    post(
        &app,
        "deliver",
        json!({"token":link["token"],"ticket":receipt()}),
        200,
    )
    .await;
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..8 {
        let app = app.clone();
        let request = json!({"token":link["token"],"id":random(),"points":15,"shop":"Centro","product":"Pan"});
        tasks.spawn(async move {
            let response = post(&app, "redeem", request.clone(), 200).await;
            (request, response)
        });
    }
    let mut winners = vec![];
    while let Some(task) = tasks.join_next().await {
        let (request, result) = task.unwrap();
        if result["ok"] == true {
            winners.push(request);
        }
    }
    assert_eq!(winners.len(), 1);
    let mut retry = winners.remove(0);
    let new_link = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    let mut changed = retry.clone();
    changed["token"] = new_link["token"].clone();
    assert_eq!(post(&app, "redeem", changed, 200).await["ok"], false);
    let mut other = retry.clone();
    other["id"] = json!(random());
    other["points"] = json!(1);
    assert_eq!(post(&app, "redeem", other, 200).await["ok"], false);
    db.write
        .run(|conn| {
            conn.execute("UPDATE wallet_links SET issued=0", [])?;
            Ok(())
        })
        .await
        .unwrap();
    post(&app, "balance", link.clone(), 403).await;
    assert_eq!(
        post(&app, "redeem", retry.clone(), 200).await,
        json!({"ok":true,"points":5})
    );
    retry["points"] = json!(1);
    assert_eq!(post(&app, "redeem", retry, 200).await["ok"], false);
    let profile = post(&app, "read", json!({"session":account["session"]}), 200).await;
    assert_eq!(profile["redemptions"].as_array().unwrap().len(), 1);
    assert_eq!(
        profile["redemptions"][0]["group"],
        profile["tickets"][0]["group"]
    );
    let mut refunded = receipt();
    refunded["returned"] = json!(true);
    refunded["credited"] = json!(2000);
    post(
        &app,
        "deliver",
        json!({"token":link["token"],"ticket":refunded}),
        200,
    )
    .await;
    let next = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    assert_eq!(post(&app, "balance", next.clone(), 200).await["points"], 0);
    let mut fresh = receipt();
    fresh["ref"] = json!("PT1BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
    post(
        &app,
        "deliver",
        json!({"token":next["token"],"ticket":fresh}),
        200,
    )
    .await;
    assert_eq!(post(&app, "balance", next, 200).await["points"], 5);
}

#[tokio::test]
async fn pos_and_legacy_delivery_capabilities_are_disjoint() {
    let (_dir, db, app) = service();
    customer(&app).await;
    let legacy = post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        200,
    )
    .await;
    let token = db
        .write
        .run(move |conn| {
            conn.execute(
            "INSERT INTO branches(tenant,id,name,merchant) VALUES ('tenant','store','Centro',?)",
            [MERCHANT],
        )?;
            let auth = resolve_for_merchant(conn, MERCHANT, PHONE)?;
            let token = auth["token"].as_str().unwrap();
            let legacy_token = legacy["token"].as_str().unwrap();
            assert!(balance_for_merchant(conn, MERCHANT, legacy_token).is_err());
            assert!(deliver_for_merchant(conn, OTHER, token, receipt()).is_err());
            deliver_for_merchant(conn, MERCHANT, token, receipt())?;
            assert_eq!(balance_for_merchant(conn, MERCHANT, token)?["points"], 20);
            let points =
                redeem_for_merchant(conn, MERCHANT, token, &random(), 10, "Pan", "Centro")?;
            assert_eq!(points, Some(10));
            Ok(token.to_owned())
        })
        .await
        .unwrap();
    post(
        &app,
        "resolve",
        json!({"merchant":MERCHANT,"value":PHONE}),
        403,
    )
    .await;
    post(&app, "balance", json!({"token":token}), 404).await;
    post(
        &app,
        "deliver",
        json!({"token":token,"ticket":receipt()}),
        404,
    )
    .await;
}

#[test]
fn measured_warranty_refunds_match_the_remaining_rounded_balance() {
    let partial = |qty: i64, credited: i64| {
        let mut value = receipt();
        value["payments"] = json!({"Efectivo":500,"Tarjeta":501});
        value["received"] = json!(1001);
        value["lines"] = json!([{"name":"Producto","price":1001,"qty":1000,"unit":"kg",
                                "warrantyDays":30,"activeQty":qty}]);
        value["credited"] = json!(credited);
        serde_json::from_value::<Ticket>(value).unwrap()
    };
    let first = partial(500, 500);
    let second = partial(250, 751);
    let (before, _) = first.document("scope").unwrap();
    let (after, _) = second.document("scope").unwrap();
    assert!(second.advances(before.clone(), &after).unwrap());
    assert!(!first.advances(after, &before).unwrap());
    assert!(partial(500, 501).document("scope").is_err());
}

#[test]
fn validates_phone_and_receipt_arithmetic() {
    assert_eq!(phone("+1 (555) 123-4567").as_deref(), Some("15551234567"));
    assert!(phone("+52 55 1234").is_none());
    for qty in [0, -1, i64::MAX] {
        let mut input = receipt();
        input["lines"][0]["qty"] = json!(qty);
        let ticket: Ticket = serde_json::from_value(input).unwrap();
        assert!(ticket.document("scope").is_err());
    }
    let mut input = receipt();
    input["payments"]["Efectivo"] = json!(3000);
    let ticket: Ticket = serde_json::from_value(input).unwrap();
    assert!(ticket.document("scope").is_err());
    let mut input = receipt();
    input["method"] = json!("Tarjeta");
    let ticket: Ticket = serde_json::from_value(input).unwrap();
    assert!(ticket.document("scope").is_err());
}

#[tokio::test]
async fn pages_history_and_only_syncs_modified_receipts() {
    let (_dir, db, app) = service();
    let account = customer(&app).await;
    let session = account["session"].clone();
    let token = db
        .write
        .run(|conn| {
            let auth = resolve_for_merchant(conn, MERCHANT, PHONE)?;
            let token = auth["token"].as_str().unwrap();
            for id in 1..=101 {
                let mut ticket = receipt();
                ticket["ref"] = json!(format!("PT1{id:032X}"));
                ticket["id"] = json!(id);
                deliver_for_merchant(conn, MERCHANT, token, ticket)?;
            }
            Ok(token.to_owned())
        })
        .await
        .unwrap();
    let first = post(&app, "read", json!({"session":session}), 200).await;
    assert_eq!(first["tickets"].as_array().unwrap().len(), 100);
    assert_eq!(first["tickets"][0]["id"], 101);
    let page = json!({"session":session,"revision":first["revision"],"before":first["next"]});
    let last = post(&app, "read", page.clone(), 200).await;
    assert_eq!(last["tickets"].as_array().unwrap().len(), 1);
    assert_eq!(last["tickets"][0]["id"], 1);
    assert!(last.get("next").is_none());
    let since = json!({"session":session,"since":first["revision"]});
    assert_eq!(
        post(&app, "read", since.clone(), 200).await["tickets"],
        json!([])
    );
    let mut refunded = last["tickets"][0].clone();
    refunded["returned"] = json!(true);
    refunded["credited"] = json!(2000);
    db.write
        .run(move |conn| {
            deliver_for_merchant(conn, MERCHANT, &token, refunded)?;
            redeem_for_merchant(conn, MERCHANT, &token, &random(), 10, "Pan", "Centro")?;
            Ok(())
        })
        .await
        .unwrap();
    post(&app, "read", page, 409).await;
    let changes = post(&app, "read", since, 200).await;
    assert_eq!(changes["tickets"].as_array().unwrap().len(), 1);
    assert_eq!(changes["tickets"][0]["returned"], true);
    assert_eq!(changes["redemptions"][0]["points"], 10);
    assert_eq!(changes["revision"], 103);
}
