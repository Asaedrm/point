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
    // An orphan approval cannot be consumed. The failed sale must leave
    // the approval and inventory intact for the matching attempt.
    call(&owner, "/sales", draft.clone(), 409).await;
    db.write
        .run(|c| {
            c.execute(
                "INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,provider_id,created,updated,state)
                 SELECT tenant,branch,actor,?,amount,basket,?,id,at,at,'approved'
                 FROM mp_test_orders WHERE id='ORD1234567890' AND used=0",
                params!["a".repeat(32), sale(1)["lines"].to_string()],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    call(&client(&db, "a", "cashier"), "/sales", draft.clone(), 409).await;
    call(&owner, "/sales", sale(1), 409).await;
    let receipt = ok(&owner, "/sales", draft.clone()).await;
    assert_eq!(ok(&owner, "/sales", draft.clone()).await, receipt);
    draft["requestId"] = json!("terminal-2");
    call(&owner, "/sales", draft, 409).await;
    assert_eq!(ok(&owner, "/summary", json!({})).await["count"], 1);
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

#[tokio::test]
async fn uncoded_products_have_distinct_identities_and_can_receive_a_code_later() {
    let (_dir, db, owner) = setup(2).await;
    let mut product = json!({"name":"Bolillo","category":"Pan","price":650,"cost":215,"stock":3});
    let bread = ok(&owner, "/products", product.clone()).await;
    product["code"] = json!("  ");
    let other = ok(&owner, "/products", product).await;
    assert_ne!(bread["id"], other["id"]);
    assert_eq!(bread["code"], "");
    assert_eq!(other["code"], "");
    assert!(other.get("barcode").is_none());
    assert!(other.get("unit").is_none());
    call(&owner, "/catalog", json!({"code":""}), 400).await;
    call(
        &owner,
        "/transfers",
        json!({"id":other["id"],"qty":1,"destination":"b"}),
        400,
    )
    .await;
    ok(
        &owner,
        "/sales",
        json!({"box":"Caja","lines":[{"id":bread["id"],"qty":1,"price":650}],
        "payments":{"Efectivo":650},"received":650}),
    )
    .await;
    let catalog = ok(&owner, "/catalog", json!({})).await;
    assert_eq!(catalog["products"][1]["stock"], 2);
    assert_eq!(catalog["products"][2]["stock"], 3);

    let mut edit = json!({"id":other["id"],"version":other["version"],"code":"123456789012"});
    call(&owner, "/products", edit.clone(), 409).await; // alias of the existing UPC
    edit["code"] = json!("INTERNO-001");
    let saved = ok(&owner, "/products", edit).await;
    assert_eq!(
        ok(&owner, "/catalog", json!({"code":"INTERNO-001"})).await["products"][0]["id"],
        other["id"]
    );
    ok(
        &owner,
        "/products",
        json!({"id":saved["id"],"version":saved["version"],"code":""}),
    )
    .await;
    call(&owner, "/catalog", json!({"code":"INTERNO-001"}), 404).await;
    call(
        &client(&db, "a", "cashier"),
        "/products",
        json!({"name":"Sin permiso"}),
        403,
    )
    .await;
}

#[tokio::test]
async fn measured_checkout_rounds_per_line_and_partial_credits_balance_to_the_cent() {
    let (_dir, db, owner) = setup(2).await;
    let mut data = json!({"name":"Frijol","category":"Granos","stock":1200,"unit":"g","cost":1234,"price":2999});
    call(&owner, "/products", data.clone(), 400).await;
    data["unit"] = json!("kg");
    let rice = ok(&owner, "/products", data).await;
    assert_eq!(rice["unit"], "kg");
    call(
        &owner,
        "/products",
        json!({"id":rice["id"],"version":rice["version"],"unit":"L"}),
        409,
    )
    .await;
    let cashier = client(&db, "a", "cashier");
    let line = json!({"id":rice["id"],"qty":1000,"unit":"kg","price":2999});
    let mut draft =
        json!({"box":"Caja","lines":[line],"received":2999,"payments":{"Efectivo":2999}});
    for wrong in [json!(null), json!("L")] {
        let mut invalid = draft.clone();
        invalid["lines"][0]["unit"] = wrong;
        call(&cashier, "/sales", invalid, 409).await;
    }
    let mut invalid = draft.clone();
    invalid["lines"][0]["qty"] = json!(0.5);
    call(&cashier, "/sales", invalid, 400).await;
    let mut invalid = draft.clone();
    invalid["lines"][0]["qty"] = json!(1201);
    call(&cashier, "/sales", invalid, 409).await;
    let paused = ok(
        &cashier,
        "/paused",
        json!({"action":"hold","box":"Caja","lines":draft["lines"]}),
    )
    .await;
    assert_eq!(
        ok(
            &cashier,
            "/paused",
            json!({"action":"resume","id":paused["id"]})
        )
        .await["total"],
        2999
    );

    let link = db.write.run(|c| {
        c.execute("INSERT INTO wallet_accounts(name,phone,code,pin_hash) VALUES('Test','525500001111','PW1ABC','fixture')",[])?;
        let merchant:String=c.query_row("SELECT merchant FROM branches WHERE tenant='shop' AND id='a'",[],|r|r.get(0))?;
        crate::wallet::resolve_for_merchant(c,&merchant,"5500001111")
    }).await.unwrap();
    draft["walletToken"] = link["token"].clone();
    draft["requestId"] = json!("rice-sale");
    let ticket = ok(&cashier, "/sales", draft.clone()).await;
    assert_eq!(ticket, ok(&cashier, "/sales", draft).await);
    assert_eq!(ticket["lines"][0]["unit"], "kg");
    assert!(ticket["lines"][0].get("cost").is_none());
    let summary = ok(&owner, "/summary", json!({})).await;
    assert_eq!(summary["grams"], 200);
    assert_eq!(summary["units"], 2);
    let refund =
        json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":rice["id"],"qty":500,"unit":"kg"}]});
    for (credit, cumulative, stock) in [(1499, 1499, 700), (1500, 2999, 1200)] {
        let sale = ok(&owner, "/refunds", refund.clone()).await;
        assert_eq!(sale["refund"]["total"], credit);
        assert_eq!(sale["refund"]["lines"][0]["total"], credit);
        assert_eq!(sale["refund"]["lines"][0]["unit"], "kg");
        assert_eq!(sale["sale"]["credited"], cumulative);
        let summary = ok(&owner, "/summary", json!({})).await;
        assert_eq!(summary["grams"], stock);
        assert_eq!(summary["total"], 2999 - cumulative);
        let wallet: Value = db
            .read
            .run(|c| {
                let raw: String =
                    c.query_row("SELECT body FROM wallet_tickets", [], |r| r.get(0))?;
                Ok(serde_json::from_str(&raw)?)
            })
            .await
            .unwrap();
        assert_eq!(wallet["credited"], cumulative);
        assert_eq!(wallet["lines"][0]["unit"], "kg");
        assert!(wallet["lines"][0].get("cost").is_none());
    }
    call(&owner, "/refunds", refund, 409).await;
    assert_eq!(
        ok(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        0
    );
    let export = ok(&owner, "/export", json!({"kind":"inventory"})).await;
    assert!(export["csv"].as_str().unwrap().contains("1.200 kg"));
}

#[tokio::test]
async fn measured_stock_transfers_preserve_scale_and_subcent_returns_are_rejected() {
    let (_dir, db, owner) = setup(0).await;
    let north = client(&db, "b", "owner");
    let data = json!({"name":"Agua","category":"Líquidos","code":"AGUA","price":100,"cost":30,"unit":"L","stock":2000});
    let water = ok(&owner, "/products", data).await;
    let transfer = json!({"id":water["id"],"destination":"b","qty":500});
    let dest = ok(&owner, "/transfers", transfer.clone()).await;
    let item = ok(&north, "/catalog", json!({"id":dest["productId"]})).await["products"][0].clone();
    assert_eq!(item["unit"], "L");
    assert_eq!(item["stock"], 500);
    ok(
        &north,
        "/products",
        json!({"id":item["id"],"version":item["version"],"code":"BOTELLA"}),
    )
    .await;
    ok(
        &north,
        "/products",
        json!({"name":"Botella","category":"Bebidas","price":500,"cost":100,"code":"AGUA"}),
    )
    .await;
    call(&owner, "/transfers", transfer, 409).await;
    call(
        &owner,
        "/quote",
        json!({"lines":[{"id":water["id"],"qty":1,"unit":"L"}]}),
        400,
    )
    .await;
    let ticket = ok(
        &owner,
        "/sales",
        json!({"box":"Caja","lines":[{"id":water["id"],"qty":10,"unit":"L","price":100}],
        "received":1,"payments":{"Efectivo":1}}),
    )
    .await;
    for qty in [1, 9] {
        call(&owner,"/refunds",json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":water["id"],"unit":"L","qty":qty}]}),400).await;
    }
    assert_eq!(ok(&owner, "/summary", json!({})).await["milliliters"], 1490);
    ok(
        &owner,
        "/refunds",
        json!({"box":"Caja","ref":ticket["ref"],"lines":[{"id":water["id"],"unit":"L","qty":10}]}),
    )
    .await;
    assert_eq!(ok(&owner, "/summary", json!({})).await["milliliters"], 1500);
}

#[tokio::test]
async fn terminal_holds_survive_restart_and_are_released_only_in_the_matching_sale() {
    let (dir, db, owner) = setup(1).await;
    db.write.run(|c| {
        c.execute("INSERT INTO trial_subscriptions VALUES ('shop','Plus',?)", [now_ms()+86400000])?;
        c.execute("INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,provider_id,created,updated,state)
            VALUES ('shop','a','owner',?1,100,?2,?3,'ORD1234567890',?4,?4,'pending')",
            params!["a".repeat(32), Sha256::digest(b"[[1,1,100]]").to_vec(),sale(1)["lines"].to_string(),now_ms()])?;
        Ok(())
    }).await.unwrap();
    let other = client(&db, "a", "cashier");
    call(&other, "/sales", sale(1), 409).await;
    call(&other, "/quote", json!({"lines":[{"id":1,"qty":1}]}), 409).await;
    call(
        &owner,
        "/products",
        json!({"id":1,"price":150,"version":2}),
        409,
    )
    .await;
    call(&owner, "/promotions", json!({"productId":1,"name":"Oferta","min":1,"percent":10,"start":"2000-01-01","end":"2099-12-31","active":true}),409).await;
    call(
        &owner,
        "/lan/open",
        json!({"box":"Caja","session":"11".repeat(16),"secret":"ee".repeat(16)}),
        409,
    )
    .await;
    db.write.run(|c| {
        c.execute("UPDATE mp_attempts SET state='approved',created=1", [])?;
        c.execute("INSERT INTO mp_test_orders SELECT provider_id,tenant,branch,actor,amount,basket,?,0 FROM mp_attempts", [now_ms()])?;
        Ok(())
    }).await.unwrap();
    drop((other, owner, db));
    let reopened = Database::open_existing(&dir.path().join("test.sqlite")).unwrap();
    let owner = client(&reopened, "a", "owner");
    let other = client(&reopened, "a", "cashier");
    let mut draft = sale(1);
    draft["payments"] = json!({"Tarjeta":100});
    draft["paymentRef"] = json!("MP-ORD1234567890");
    draft["box"] = json!("Cerrada");
    call(&owner, "/sales", draft.clone(), 409).await;
    assert_eq!(
        ok(&owner, "/catalog", json!({})).await["products"][0]["available"],
        0
    );
    call(&other, "/sales", sale(1), 409).await;
    draft["box"] = json!("Caja");
    draft["requestId"] = json!("terminal-reserved");
    let receipt = ok(&owner, "/sales", draft.clone()).await;
    assert_eq!(ok(&owner, "/sales", draft).await, receipt);
    assert_eq!(ok(&owner, "/summary", json!({})).await["count"], 1);
}

#[tokio::test]
async fn stale_pending_stock_can_be_sold_without_forgetting_the_payment_attempt() {
    let (_dir, db, _) = setup(1).await;
    db.write.run(|c| {
        c.execute("INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,created,updated,state)
            VALUES ('shop','a','owner',?1,100,x'00',?2,1,1,'pending')",
            params!["a".repeat(32), sale(1)["lines"].to_string()])?;
        Ok(())
    }).await.unwrap();
    ok(&client(&db, "a", "cashier"), "/sales", sale(1)).await;
    assert!(
        db.read
            .run(|c| Ok(c
                .prepare("SELECT 1 FROM mp_attempts WHERE state='pending'")?
                .exists([])?))
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn stale_partial_refund_cannot_duplicate_credit_or_use_an_old_approval() {
    let (_dir, db, owner) = setup(4).await;
    let cashier = client(&db, "a", "cashier");
    let ticket = ok(&owner, "/sales", sale(3)).await;
    let req = ok(
        &cashier,
        "/approvals",
        json!({"action":"request","ref":ticket["ref"],"box":"Caja"}),
    )
    .await;
    ok(
        &owner,
        "/approvals",
        json!({"action":"approve","id":req["id"]}),
    )
    .await;
    let first = json!({"requestId":"refund-1","ref":ticket["ref"],"box":"Caja","expectedCredited":0,
                         "lines":[{"id":1,"qty":1}]});
    let result = ok(&owner, "/refunds", first.clone()).await;
    assert_eq!(ok(&owner, "/refunds", first.clone()).await, result);
    let mut stale = first;
    stale["requestId"] = json!("refund-2");
    call(&owner, "/refunds", stale.clone(), 409).await;
    stale["expectedCredited"] = json!(100);
    call(&cashier, "/refunds", stale.clone(), 409).await;
    assert_eq!(
        ok(&owner, "/history", json!({"ref":ticket["ref"]})).await["credited"],
        100
    );
    assert_eq!(ok(&owner, "/refunds", stale).await["sale"]["credited"], 200);
}
