use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

fn client(db: &Database, branch: &str, role: &str) -> Router {
    let scope = Scope {
        tenant: "shop".into(),
        branch: branch.into(),
        role: role.into(),
        user: role.into(),
    };
    routes().layer(Extension(scope)).with_state(db.clone())
}
async fn call(app: &Router, path: &str, mut data: Value, status: u16) -> Value {
    if data.get("requestId").is_none() {
        data["requestId"] = json!(Uuid::new_v4().simple().to_string())
    }
    let resp = app
        .clone()
        .oneshot(
            Request::post(path)
                .header("Content-Type", "application/json")
                .body(Body::from(data.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let actual = resp.status().as_u16();
    let bytes = to_bytes(resp.into_body(), 4 * 1024 * 1024).await.unwrap();
    assert_eq!(actual, status, "{path} {} {:?}", data, bytes);
    serde_json::from_slice(&bytes).unwrap()
}
async fn ok(app: &Router, path: &str, data: Value) -> Value {
    call(app, path, data, 200).await
}
async fn setup(qty: i64) -> (tempfile::TempDir, Database, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    db.write.run(|c| {
        c.execute("INSERT INTO branches(tenant,id,name) VALUES('shop','a','Centro'),('shop','b','Norte'),('else','c','Sur')",[])?;
        Ok(())
    }).await.unwrap();
    let owner = client(&db, "a", "owner");
    let p=ok(&owner,"/products",json!({"name":"Pan","price":100,"stock":qty,"code":"0123456789012","cost":40,"category":"Alimentos"})).await;
    assert_eq!(p["id"], 1);
    ok(
        &owner,
        "/tills",
        json!({"box":"Caja","action":"open","amount":500}),
    )
    .await;
    (dir, db, owner)
}
fn sale(qty: i64) -> Value {
    json!({"box":"Caja","lines":[{"id":1,"qty":qty,"price":100}],"payments":{"Efectivo":qty*100},"received":qty*100})
}

#[tokio::test]
async fn checkout_serializes_stock_and_replays_exactly_once() {
    let (_dir, db, app) = setup(2).await;
    let cashier = client(&db, "a", "cashier");
    let mut draft = sale(1);
    draft["requestId"] = json!("key-sale");
    let (a, b) = tokio::join!(
        ok(&cashier, "/sales", draft.clone()),
        ok(&cashier, "/sales", draft.clone())
    );
    assert_eq!(a, b);
    assert!(a["lines"][0].get("cost").is_none());
    draft["received"] = json!(200);
    call(&cashier, "/sales", draft, 409).await;
    let mut calls = tokio::task::JoinSet::new();
    for _ in 0..12 {
        let app = cashier.clone();
        calls.spawn(async move {
            app.oneshot(
                Request::post("/sales")
                    .header("Content-Type", "application/json")
                    .body(Body::from({
                        let mut v = sale(1);
                        v["requestId"] = json!(Uuid::new_v4().simple().to_string());
                        v.to_string()
                    }))
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
            .as_u16()
        });
    }
    let mut successes = 0;
    while let Some(value) = calls.join_next().await {
        match value.unwrap() {
            200 => successes += 1,
            409 => {}
            other => panic!("HTTP {other}"),
        }
    }
    assert_eq!(successes, 1);
    let stats = ok(&app, "/summary", json!({})).await;
    assert_eq!(stats["total"], 200);
    assert_eq!(stats["units"], 0);
    assert_eq!(
        ok(&app, "/registers", json!({})).await["boxes"][0]["cash"],
        200
    );
    let other = client(&db, "b", "owner");
    call(&other, "/history", json!({"ref":a["ref"]}), 404).await;
    assert_eq!(ok(&other, "/history", json!({})).await["sales"], json!([]));
}

#[tokio::test]
async fn allocations_promotions_refunds_and_replacement_are_atomic() {
    let (_dir, _, app) = setup(7).await;
    for (code, date, qty) in [
        ("A", "2099-02-01", 2),
        ("B", "2099-01-01", 1),
        ("C", "2000-01-01", 2),
    ] {
        ok(
            &app,
            "/lots",
            json!({"productId":1,"code":code,"expiry":date,"qty":qty}),
        )
        .await;
    }
    for discount in [25, 5] {
        ok(&app,"/promotions",json!({"productId":1,"name":"Promo","min":3,"percent":discount,"start":"2000-01-01","end":"2099-12-31","active":true})).await;
    }
    call(&app, "/sales", sale(3), 409).await;
    call(&app, "/quote", json!({"lines":[{"id":1,"qty":6}]}), 409).await;
    let ticket = ok(
        &app,
        "/sales",
        json!({"box":"Caja","received":300,"lines":[{"id":1,"qty":3,"price":75}],
        "payments":{"Efectivo":100,"Tarjeta":125}}),
    )
    .await;
    assert_eq!(ticket["lines"][0]["allocations"][0]["id"], 2);
    assert_eq!(ticket["lines"][0]["regularPrice"], 100);
    let mut ret = json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":1,"qty":1}]});
    let first = ok(&app, "/refunds", ret.clone()).await;
    assert_eq!(first["refund"]["payments"], json!({"Efectivo":75}));
    assert_eq!(
        ok(&app, "/catalog", json!({})).await["lots"][0]["code"],
        "B"
    );
    ret["lines"][0]["qty"] = json!(2);
    ret["replacement"] = json!([{"id":1,"qty":4,"price":75}]);
    call(&app, "/refunds", ret.clone(), 409).await;
    assert_eq!(
        ok(&app, "/history", json!({"ref":ticket["ref"]})).await["credited"],
        75
    );
    ret["replacement"] = json!([{"id":1,"qty":1,"price":100}]);
    let exchange = ok(&app, "/refunds", ret.clone()).await;
    assert_eq!(exchange["replacement"]["payments"], json!({"Tarjeta":100}));
    assert_eq!(exchange["refund"]["difference"], -50);
    call(&app, "/refunds", ret, 409).await;
    assert_eq!(ok(&app, "/summary", json!({})).await["total"], 100);
    let cut = ok(
        &app,
        "/tills",
        json!({"box":"Caja","action":"close","amount":490}),
    )
    .await;
    assert_eq!(cut["expected"], 500);
    assert_eq!(cut["difference"], -10);
    call(&app, "/sales", sale(1), 409).await;
}

#[tokio::test]
async fn counts_transfers_archive_and_waste_preserve_inventory() {
    let (_dir, db, app) = setup(5).await;
    let product = ok(&app, "/catalog", json!({"code":"123456789012"})).await["products"][0].clone();
    let save = json!({"action":"save","lines":[{"id":1,"version":product["version"],"qty":3}]});
    ok(&app, "/counts", save).await;
    let move_two = json!({"id":1,"qty":2,"destination":"b"});
    call(
        &app,
        "/transfers",
        json!({"id":1,"qty":1,"destination":"c"}),
        400,
    )
    .await;
    call(
        &client(&db, "a", "cashier"),
        "/transfers",
        move_two.clone(),
        403,
    )
    .await;
    let target = ok(&app, "/transfers", move_two).await;
    assert_eq!(
        ok(
            &client(&db, "b", "owner"),
            "/catalog",
            json!({"id":target["productId"]})
        )
        .await["products"][0]["stock"],
        2
    );
    call(&app, "/counts", json!({"action":"apply"}), 409).await;
    let lot = ok(
        &app,
        "/lots",
        json!({"productId":1,"code":"A","expiry":"2000-01-01","qty":2}),
    )
    .await;
    let version = ok(&app, "/catalog", json!({})).await["products"][0]["version"].clone();
    ok(
        &app,
        "/counts",
        json!({"action":"save","lines":[{"id":1,"version":version,"qty":1}]}),
    )
    .await;
    call(&app, "/counts", json!({"action":"apply"}), 409).await;
    ok(
        &app,
        "/counts",
        json!({"action":"save","lines":[{"id":1,"version":version,"qty":2}]}),
    )
    .await;
    ok(&app, "/counts", json!({"action":"apply"})).await;
    // Only an expired batch remains. The shelf still has two units.
    let snapshot = ok(&app, "/summary", json!({})).await;
    assert_eq!(snapshot["units"], 2);
    assert_eq!(snapshot["low"], 1);
    call(
        &app,
        "/stock",
        json!({"id":1,"action":"out","qty":1,"reason":"Retiro"}),
        409,
    )
    .await;
    let after = ok(
        &app,
        "/stock",
        json!({"id":1,"action":"waste","qty":2,"reason":"Caducado","lotId":lot["id"]}),
    )
    .await;
    assert_eq!(after["stock"], 0);
    let changes = ok(&app, "/movements", json!({})).await;
    assert_eq!(
        changes["changes"].as_array().unwrap().last().unwrap()["waste"],
        1
    );
    ok(
        &app,
        "/products",
        json!({"id":1,"version":after["version"],"archived":true}),
    )
    .await;
    assert!(
        ok(&client(&db, "a", "cashier"), "/catalog", json!({})).await["products"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn wallet_failure_and_bad_payments_roll_back_approval_consumed_once() {
    let (_dir, db, app) = setup(2).await;
    let mut draft = sale(2);
    draft["walletToken"] = json!("b".repeat(32));
    call(&app, "/sales", draft, 404).await;
    let mut bad = sale(2);
    bad["payments"] = json!({"Tarjeta":100});
    call(&app, "/sales", bad, 400).await;
    assert_eq!(ok(&app, "/summary", json!({})).await["total"], 0);
    let cashier = client(&db, "a", "cashier");
    let h = ok(
        &cashier,
        "/paused",
        json!({"action":"hold","box":"Caja","lines":sale(2)["lines"]}),
    )
    .await;
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 2);
    let resumed = ok(&cashier, "/paused", json!({"action":"resume","id":h["id"]})).await;
    assert_eq!(resumed["total"], 200);
    let another = ok(
        &cashier,
        "/paused",
        json!({"action":"hold","box":"Caja","lines":sale(1)["lines"]}),
    )
    .await;
    assert_ne!(another["id"], h["id"]);
    call(
        &cashier,
        "/paused",
        json!({"action":"resume","id":h["id"]}),
        404,
    )
    .await;
    let ticket = ok(&cashier, "/sales", sale(2)).await;
    let ret = json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":1,"qty":1}]});
    call(&cashier, "/refunds", ret.clone(), 409).await;
    let req = ok(
        &cashier,
        "/approvals",
        json!({"box":"Caja","ref":ticket["ref"],"action":"request"}),
    )
    .await;
    let approve = json!({"action":"approve","id":req["id"]});
    call(&cashier, "/approvals", approve.clone(), 403).await;
    ok(&app, "/approvals", approve).await;
    ok(&cashier, "/refunds", ret.clone()).await;
    call(&cashier, "/refunds", ret, 409).await;
    assert_eq!(ok(&app, "/summary", json!({})).await["total"], 100);
}

#[tokio::test]
async fn export_requires_management_escapes_formulas_and_checks_pagination() {
    let (_dir, db, app) = setup(3).await;
    ok(&app,"/products",json!({"name":"=2+2","code":"@danger","category":"Línea \"A\", local","price":1234,"cost":250})).await;
    let first = ok(&app, "/export", json!({"kind":"inventory","limit":1})).await;
    assert_eq!(first["rows"], 1);
    assert_eq!(first["after"], 1);
    let page =
        json!({"kind":"inventory","limit":1,"after":first["after"],"version":first["version"]});
    let next = ok(&app, "/export", page.clone()).await;
    assert!(next["after"].is_null());
    assert_eq!(
        next["csv"],
        "\"'@danger\",\"'=2+2\",\"Línea \"\"A\"\", local\",\"2.50\",\"12.34\",\"0\",\"0\"\r\n"
    );
    let ticket = ok(&app, "/sales", sale(2)).await;
    call(&app, "/export", page, 409).await;
    ok(
        &app,
        "/refunds",
        json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":1,"qty":1}]}),
    )
    .await;
    let report = ok(&app, "/export", json!({"kind":"sales"})).await;
    assert!(
        report["csv"]
            .as_str()
            .unwrap()
            .contains("\"2.00\",\"1.00\",\"1.00\",\"Devolución parcial\",\"1.00\"")
    );
    call(
        &client(&db, "a", "cashier"),
        "/export",
        json!({"kind":"sales"}),
        403,
    )
    .await;
}

#[tokio::test]
async fn wallet_projection_uses_bound_branch_and_cumulative_refunds() {
    let (_dir, db, app) = setup(3).await;
    let (local,other)=db.write.run(|c|{
        c.execute("INSERT INTO wallet_accounts(phone,name,code,pin_hash) VALUES('525512345699','Test','PW1DEMO','test')",[])?;
        let link=|branch:&str| {
            let merchant:String=c.query_row("SELECT merchant FROM branches WHERE tenant='shop' AND id=?",[branch],|r|r.get(0))?;
            crate::wallet::resolve_for_merchant(c,&merchant,"5512345699")
        };
        Ok((link("a")?,link("b")?))
    }).await.unwrap();
    let mut draft = sale(3);
    draft["walletToken"] = other["token"].clone();
    call(&app, "/sales", draft.clone(), 403).await;
    draft["walletToken"] = local["token"].clone();
    let ticket = ok(&app, "/sales", draft).await;
    let ret = json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":1,"qty":1}]});
    for qty in 1..=3 {
        ok(&app, "/refunds", ret.clone()).await;
        let snapshot: Value = db
            .read
            .run(|c| {
                let raw: String =
                    c.query_row("SELECT body FROM wallet_tickets", [], |r| r.get(0))?;
                Ok(serde_json::from_str(&raw)?)
            })
            .await
            .unwrap();
        assert_eq!(snapshot["credited"], qty * 100);
        assert_eq!(snapshot["returned"], qty == 3);
        assert_eq!(snapshot["lines"][0]["qty"], 3);
        assert!(snapshot["lines"][0].get("cost").is_none());
        assert!(snapshot.get("walletToken").is_none());
    }
}

#[tokio::test]
async fn offline_receipts_keep_the_printed_reference_and_collisions_roll_back() {
    let (_dir, _db, app) = setup(5).await;
    let mut body = sale(1);
    let reference = format!("PT1{}", "A".repeat(32));
    body["ref"] = json!(reference);
    body["requestId"] = json!("offline-first");
    let confirmed = ok(&app, "/sales", body.clone()).await;
    assert_eq!(confirmed["ref"], reference);
    assert_eq!(ok(&app, "/sales", body.clone()).await, confirmed);
    body["requestId"] = json!("offline-other");
    call(&app, "/sales", body.clone(), 409).await;
    body["ref"] = json!("PT1broken");
    call(&app, "/sales", body, 400).await;
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 4);
    let replacement = format!("PT1{}", "B".repeat(32));
    let result = ok(
        &app,
        "/refunds",
        json!({"box":"Caja","ref":reference,"lines":[{"id":1,"qty":1}],
        "replacement":[{"id":1,"qty":1,"price":100}],"replacementRef":replacement}),
    )
    .await;
    assert_eq!(result["replacement"]["ref"], replacement);
}

#[tokio::test]
async fn terminal_approval_is_scoped_consumed_and_retryable() {
    let (_dir, db, owner) = setup(5).await;
    let mut draft = sale(1);
    draft["payments"] = json!({"Tarjeta":100});
    draft["paymentRef"] = json!("MP-ORD1234567890");
    draft["requestId"] = json!("terminal-1");
    call(&owner, "/sales", draft.clone(), 409).await;
    let digest = Sha256::digest(b"[[1,1,100]]").to_vec();
    db.write
        .run(move |c| {
            c.execute(
                "INSERT INTO mp_test_orders VALUES('ORD1234567890','shop','a','owner',100,?,0,0)",
                [digest],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    // An old approval is not evidence of a recent authorization.
    call(&owner, "/sales", draft.clone(), 409).await;
    db.write
        .run(|c| {
            c.execute(
                "UPDATE mp_test_orders SET at=? WHERE id='ORD1234567890'",
                [now_ms()],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    call(&client(&db, "a", "cashier"), "/sales", draft.clone(), 409).await;
    let receipt = ok(&owner, "/sales", draft.clone()).await;
    assert_eq!(ok(&owner, "/sales", draft.clone()).await, receipt);
    draft["requestId"] = json!("terminal-2");
    call(&owner, "/sales", draft, 409).await;
}

#[tokio::test]
async fn lan_fences_branch_preserves_business_time_and_replays_after_expiration() {
    let (_dir, db, owner) = setup(3).await;
    let cashier = client(&db, "a", "cashier");
    let session = json!({"box":"Caja","session":"11".repeat(16),"secret":"ee".repeat(16)});
    call(&owner, "/lan/open", session.clone(), 403).await;
    db.write
        .run(|c| {
            c.execute(
                "INSERT INTO trial_subscriptions VALUES ('shop','Plus',?)",
                [now_ms() + 86400000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    ok(&owner,"/promotions",json!({"productId":1,"name":"Mayoreo","min":2,"percent":10,"start":"2000-01-01","end":"2099-12-31","active":true})).await;
    call(&cashier, "/lan/open", session.clone(), 403).await;
    let snapshot = ok(&owner, "/lan/open", session.clone()).await;
    assert_eq!(
        snapshot["products"][0]["tiers"],
        json!([{"min":2,"price":90}])
    );
    assert_eq!(
        ok(&owner, "/lan/open", session.clone()).await["opened"],
        snapshot["opened"]
    );
    let mut impostor = session.clone();
    impostor["secret"] = json!("55".repeat(16));
    call(&owner, "/lan/open", impostor, 409).await;
    call(&cashier, "/sales", sale(1), 409).await;
    call(
        &owner,
        "/tills",
        json!({"box":"Caja","action":"close","amount":500}),
        409,
    )
    .await;
    let mut attempt = session.clone();
    attempt["at"] = snapshot["opened"].clone();
    attempt["requestId"] = json!("33".repeat(16));
    attempt["seq"] = json!(1);
    attempt["source"] = json!("mobile");
    attempt["ref"] = json!(format!("PT1{}", "AA".repeat(16)));
    attempt["lines"] = json!([{"id":1,"qty":2,"price":100}]);
    attempt["received"] = json!(200);
    call(&owner, "/lan/sale", attempt.clone(), 409).await;
    attempt["lines"][0]["price"] = json!(90);
    db.write
        .run(|c| {
            c.execute("DELETE FROM trial_subscriptions", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let (a, b) = tokio::join!(
        ok(&owner, "/lan/sale", attempt.clone()),
        ok(&owner, "/lan/sale", attempt.clone())
    );
    assert_eq!(a, b);
    assert_eq!(a["total"], 180);
    let mut another = attempt.clone();
    another["requestId"] = json!("44".repeat(16));
    call(&owner, "/lan/sale", another.clone(), 409).await;
    another["seq"] = json!(2);
    another["ref"] = json!(format!("PT1{}", "BB".repeat(16)));
    call(&owner, "/lan/sale", another.clone(), 409).await;
    let mut close = session.clone();
    close["count"] = json!(2);
    call(&owner, "/lan/close", close.clone(), 409).await;
    close["count"] = json!(1);
    for _ in 0..2 {
        ok(&owner, "/lan/close", close.clone()).await;
    }
    assert_eq!(ok(&owner, "/lan/sale", attempt).await, a);
    call(&owner, "/lan/sale", another, 409).await;
    let history = ok(&owner, "/history", json!({})).await;
    assert_eq!(history["sales"][0]["at"], snapshot["opened"]);
    assert_eq!(
        ok(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        180
    );
    ok(&cashier, "/sales", sale(1)).await;
    call(&cashier, "/sales", sale(1), 409).await;
}
