use super::*;

fn link(mode: &str) -> Value {
    json!({"mode":mode,"action":"link","product":1,"item":"MLM1234","sku":"PAN-1","qty":1})
}

async fn local(app: &Router) -> Value {
    let day = ok(app, "/channels-list", json!({})).await["today"].clone();
    json!({"mode":"local","action":"create","product":1,"reference":"R-001","qty":1,"day":day,
       "window":"14 a 16 h","destination":"Portal del pueblo","cost":40,"price":100,"fee":5,"shipping":20})
}

async fn availability(app: &Router) -> Value {
    ok(app, "/catalog", json!({"id":1})).await["products"][0].clone()
}

#[tokio::test]
async fn channels_last_unit_is_exclusive_across_market_local_and_checkout() {
    let (dir, db, app) = setup(1).await;
    let other = client(&db, "b", "owner");
    let staff = client(&db, "a", "cashier");
    let mut local = local(&app).await;
    let mut listing = link("demo");
    listing["requestId"] = json!("channel-test-link");
    call(&staff, "/channels-list", json!({}), 403).await;
    call(&staff, "/channels", listing.clone(), 403).await;
    call(&app, "/channels", link("ml"), 403).await;
    let saved = ok(&app, "/channels", listing.clone()).await;
    assert_eq!(ok(&app, "/channels", listing).await, saved);
    assert_eq!(availability(&app).await["available"], 0);
    call(&app, "/sales", sale(1), 409).await;
    call(&app, "/channels", local.clone(), 409).await;
    let mut purchase = json!({"mode":"demo","action":"create","listing":saved["id"],"version":1,"reference":"1234",
        "qty":1,"price":160,"cost":40,"shipping":25,"fee":10});
    call(&other, "/channels", purchase.clone(), 409).await;
    let order = ok(&app, "/channels", purchase.clone()).await["order"].clone();
    assert_eq!(order["margin"], 85);
    assert_eq!(availability(&app).await["available"], 0);
    let cancel = json!({"mode":"demo","action":"cancel","id":order["id"],"version":1});
    ok(&app, "/channels", cancel).await;
    assert_eq!(availability(&app).await["available"], 0);
    purchase["version"] = json!(3);
    call(&app, "/channels", purchase, 409).await;
    let mut release = link("demo");
    release["action"] = json!("sync");
    release["id"] = saved["id"].clone();
    release["version"] = json!(3);
    release["qty"] = json!(0);
    ok(&app, "/channels", release).await;
    assert_eq!(availability(&app).await["available"], 1);
    local["requestId"] = json!("channel-order-direct");
    let req = |path: &'static str, body: Value| {
        app.clone().oneshot(
            Request::post(path)
                .header("Content-Type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };
    let mut till = sale(1);
    till["requestId"] = json!("channel-sale-race");
    let (a, b) = tokio::join!(req("/channels", local), req("/sales", till));
    let mut codes = [a.unwrap().status().as_u16(), b.unwrap().status().as_u16()];
    codes.sort();
    assert_eq!(codes, [200, 409]);
    assert_eq!(availability(&app).await["available"], 0);
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn channels_delivery_returns_preserve_cost_and_keep_drawer_separate() {
    let (dir, db, app) = setup(3).await;
    let mut draft = local(&app).await;
    draft["qty"] = json!(3);
    let ticket = ok(&app, "/channels", draft.clone()).await["order"].clone();
    assert_eq!(ticket["margin"], 155);
    call(&app, "/channels", draft, 409).await;
    let action = |name: &str, version: i64| json!({"action":name,"mode":"local","id":ticket["id"],"version":version});
    call(&app, "/channels", action("deliver", 1), 409).await;
    ok(&app, "/channels", action("dispatch", 1)).await;
    assert_eq!(availability(&app).await["stock"], 0);
    call(&app, "/channels", action("cancel", 2), 409).await;
    let mut deliver = action("deliver", 2);
    call(&app, "/channels", deliver.clone(), 400).await;
    deliver["settled"] = json!(true);
    ok(&app, "/channels", deliver).await;
    let mut back = action("return", 3);
    for (k, v) in [("count", 1), ("restock", 1), ("feeRefund", 1), ("extra", 4)] {
        back[k] = json!(v);
    }
    back["requestId"] = json!("channel-return-partial");
    back["settled"] = json!(true);
    back["received"] = json!(true);
    let after = ok(&app, "/channels", back.clone()).await;
    assert_eq!(after["order"]["margin"], 92);
    assert_eq!(ok(&app, "/channels", back.clone()).await, after);
    let recovered = ok(
        &app,
        "/channels-list",
        json!({"attempt":"channel-return-partial"}),
    )
    .await;
    assert_eq!(recovered["result"], after);
    back.as_object_mut().unwrap().remove("requestId");
    call(&app, "/channels", back.clone(), 409).await;
    back["version"] = json!(4);
    back["count"] = json!(2);
    let end = ok(&app, "/channels", back).await;
    assert_eq!(end["order"]["state"], "Devuelto");
    assert_eq!(end["order"]["margin"], -71);
    assert_eq!(availability(&app).await["stock"], 2);
    let report = ok(&app, "/channels-list", json!({})).await;
    assert_eq!(report["summary"][0]["margin"], -71);
    assert_eq!(
        ok(&app, "/registers", json!({})).await["boxes"][0]["cash"],
        0
    );
    let b = client(&db, "b", "owner");
    call(&b, "/channels-list", json!({"id":ticket["id"]}), 404).await;
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn channels_private_provider_reconciles_sold_units_before_stock_release() {
    let (dir, _db, app) = setup(2).await;
    let apply = |mut data: Value| {
        data["tenant"] = json!("shop");
        data["branch"] = json!("a");
        data["seller"] = json!("1200");
        data["mode"] = json!("test");
        data
    };
    let mut bind = apply(link("test"));
    bind["sold"] = json!(100);
    bind["qty"] = json!(0);
    bind["target"] = json!(2);
    let key = ok(&app, "/internal-channels", bind.clone()).await["id"].clone();
    assert_eq!(availability(&app).await["available"], 0);
    bind["target"] = json!(0);
    bind["action"] = json!("sync");
    bind["id"] = key.clone();
    bind["version"] = json!(1);
    bind["sold"] = json!(101);
    bind["qty"] = json!(1);
    bind["release"] = json!(true);
    let sync = ok(&app, "/internal-channels", bind).await;
    assert_eq!(sync["reserved"], 2);
    let purchase = apply(
        json!({"action":"create","listing":key,"sku":"PAN-1","item":"MLM1234","version":2,
        "reference":"10000001","price":155,"cost":40,"fee":12,"shipping":18,"observed":1,"sold":101,"qty":1,"orderedAt":now_ms()}),
    );
    let mut earlier = purchase.clone();
    earlier["orderedAt"] = json!(1);
    call(&app, "/internal-channels", earlier, 409).await;
    let mut altered = purchase.clone();
    altered["seller"] = json!("2");
    call(&app, "/internal-channels", altered, 409).await;
    let order = ok(&app, "/internal-channels", purchase).await["order"].clone();
    assert_eq!(order["margin"], 85);
    assert_eq!(availability(&app).await["available"], 0);
    let mut action = apply(
        json!({"action":"dispatch","id":order["id"],"version":1,"item":"MLM1234","qty":1,"reference":"10000001","sku":"PAN-1"}),
    );
    call(&app, "/channels", action.clone(), 403).await;
    ok(&app, "/internal-channels", action.clone()).await;
    action["action"] = json!("deliver");
    action["settled"] = json!(true);
    action["version"] = json!(2);
    ok(&app, "/internal-channels", action.clone()).await;
    action["action"] = json!("return");
    action["received"] = json!(true);
    action["version"] = json!(3);
    action["claim"] = json!("70001");
    for (k, n) in [
        ("count", 1),
        ("restock", 1),
        ("extra", 0),
        ("feeRefund", 12),
        ("observed", 2),
    ] {
        action[k] = json!(n);
    }
    let back = ok(&app, "/internal-channels", action).await;
    assert_eq!(back["order"]["margin"], -18);
    let p = availability(&app).await;
    assert_eq!(p["stock"], 2);
    assert_eq!(p["available"], 0);
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}
