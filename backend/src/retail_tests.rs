use super::*;

#[tokio::test]
async fn transfer_preserves_stock_if_a_pack_owns_the_destination_barcode() {
    let (_dir, db, owner) = setup(24).await;
    ok(&owner, "/retail", configure(&state(&owner).await, 0)).await;
    let north = client(&db, "b", "owner");
    let source = ok(
        &north,
        "/products",
        json!({"name":"Leche","price":100,"stock":9,
        "code":"0123456789019","cost":40,"category":"Alimentos"}),
    )
    .await;
    call(
        &north,
        "/transfers",
        json!({"id":source["id"],"destination":"a","qty":2}),
        409,
    )
    .await;
    let r = ok(&north, "/catalog", json!({"id":source["id"]})).await;
    assert_eq!(r["products"][0]["stock"], 9);
    assert_eq!(state(&owner).await["stock"], 24);
}

#[tokio::test]
async fn no_new_lan_sale_or_reservation_can_bypass_a_deposit_or_a_margin() {
    let (_dir, db, owner) = setup(24).await;
    let scope = Scope {
        permissions: None,
        tenant: "shop".into(),
        branch: "a".into(),
        role: "owner".into(),
        user: "owner".into(),
    };
    let p = ok(
        &owner,
        "/products",
        json!({"name":"Leche","price":100,"stock":9,
        "code":"LECHE","cost":40,"category":"Alimentos"}),
    )
    .await;
    ok(
        &owner,
        "/retail",
        json!({"action":"configure","id":p["id"],"version":p["version"],
        "retail":{"minMargin":20}}),
    )
    .await;
    ok(
        &owner,
        "/promotions",
        json!({"productId":p["id"],"name":"Día de oferta","min":1,
        "percent":60,"start":"2000-01-01","end":"2099-12-31","active":true}),
    )
    .await;
    ok(&owner, "/retail", configure(&state(&owner).await, 20)).await;
    db.write
        .run(move |c| {
            let below_floor = json!([{"id":p["id"],"qty":1,"price":40}]);
            assert!(matches!(
                quote(c, &scope, &below_floor),
                Err(Error::Conflict)
            ));
            assert!(matches!(
                reserve(c, &scope, &below_floor, "2099-01-01"),
                Err(Error::Conflict)
            ));
            let input = &sale(1)["lines"];
            assert!(matches!(
                reserve(c, &scope, input, "2099-01-01"),
                Err(Error::Conflict)
            ));
            assert!(matches!(quote(c, &scope, input), Err(Error::Conflict)));
            check_existing_order(c, &scope, input).unwrap();
            c.execute(
                "INSERT INTO trial_subscriptions VALUES ('shop','Plus',?)",
                [now_ms() + 86400000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let mut session = json!({"box":"Caja","shiftId":"shift-001","session":"11".repeat(16),"secret":"ee".repeat(16)});
    let snapshot = ok(&owner, "/lan/open", session.clone()).await;
    assert_eq!(snapshot["products"], json!([]));
    session["at"] = snapshot["opened"].clone();
    session["requestId"] = json!("33".repeat(16));
    session["seq"] = json!(1);
    session["source"] = json!("mobile");
    session["ref"] = json!(format!("PT1{}", "AA".repeat(16)));
    session["lines"] = sale(1)["lines"].clone();
    session["received"] = json!(100);
    call(&owner, "/lan/sale", session, 409).await;
    assert_eq!(state(&owner).await["stock"], 24);
}

#[tokio::test]
async fn migration_v10_keeps_pack_sales_and_validates_integration_indexes() {
    let (dir, _, owner) = setup(30).await;
    ok(&owner, "/retail", configure(&state(&owner).await, 0)).await;
    let sale = ok(&owner, "/sales", packed()).await;
    let copy = dir.path().join("legacy-pack.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &copy).unwrap();
    {
        let c = Connection::open(&copy).unwrap();
        let (phase_five, _) = crate::db::LEGACY_FIXTURE
            .split_once("DROP TABLE supply_debts")
            .unwrap();
        c.execute_batch(phase_five).unwrap();
        c.pragma_update(None, "user_version", 10).unwrap();
    }
    crate::db::verify(&copy).unwrap();
    let app = client(&Database::open(&copy).unwrap(), "a", "owner");
    assert_eq!(
        ok(&app, "/history", json!({})).await["sales"][0]["ref"],
        sale["ref"]
    );
    assert_eq!(state(&app).await["stock"], 22);
    assert_eq!(ok(&app, "/card-list", json!({})).await["orders"], json!([]));
    crate::db::verify(&copy).unwrap();
    let c = Connection::open(&copy).unwrap();
    c.execute("DROP INDEX provider_once", []).unwrap();
    assert!(crate::db::verify(&copy).is_err());
}

#[tokio::test]
async fn migration_v9_preserves_original_receipts_and_adds_empty_packaging_ledger() {
    let (dir, _, owner) = setup(30).await;
    let receipt = ok(&owner, "/sales", sale(6)).await;
    let copy = dir.path().join("legacy.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &copy).unwrap();
    {
        let c = Connection::open(&copy).unwrap();
        let (phase_four, _) = crate::db::LEGACY_FIXTURE
            .split_once("DROP TABLE credit_consumptions")
            .unwrap();
        c.execute_batch(phase_four).unwrap();
        c.pragma_update(None, "user_version", 9).unwrap();
    }
    crate::db::verify(&copy).unwrap();
    let app = client(&Database::open(&copy).unwrap(), "a", "owner");
    assert_eq!(
        ok(&app, "/history", json!({})).await["sales"][0]["ref"],
        receipt["ref"]
    );
    assert_eq!(ok(&app, "/retail-list", json!({})).await["liability"], 0);
    assert_eq!(ok(&app, "/supply-list", json!({})).await["payable"], 0);
    let product = state(&app).await;
    assert_eq!(product["stock"], 24);
    ok(&app, "/retail", configure(&product, 0)).await;
    ok(&app, "/sales", packed()).await;
    crate::db::verify(&copy).unwrap();
    assert_eq!(state(&app).await["stock"], 16);
    let c = Connection::open(&copy).unwrap();
    c.execute("UPDATE retail_net SET amount=amount+1", [])
        .unwrap();
    assert!(crate::db::verify(&copy).is_err());
}

async fn state(app: &Router) -> Value {
    ok(app, "/catalog", json!({"id":1})).await["products"][0].clone()
}

fn configure(p: &Value, deposit: i64) -> Value {
    json!({"action":"configure","id":p["id"],"version":p["version"],"retail":{"packs":[
        {"code":"123456789019","name":"Paquete","size":6,"price":500}],"minMargin":20,
        "wholesaleQty":8,"wholesalePrice":85,"deposit":deposit,"plu":""}})
}
async fn finance(db: &Database) -> Value {
    let s = Scope {
        permissions: None,
        tenant: "shop".into(),
        branch: "a".into(),
        role: "owner".into(),
        user: "owner".into(),
    };
    let app = crate::operations::routes()
        .layer(Extension(s))
        .with_state(db.clone());
    let resp = app
        .oneshot(Request::get("/finance").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    serde_json::from_slice(&to_bytes(resp.into_body(), 100_000).await.unwrap()).unwrap()
}
fn packed() -> Value {
    let mut draft = sale(8);
    draft["lines"][0] = json!({"id":1,"qty":8,"price":85,"retail":true,
        "pack":{"code":"123456789019","size":6,"count":1,"price":500}});
    draft["received"] = json!(670);
    draft["payments"] = json!({"Efectivo":670});
    draft
}

#[tokio::test]
async fn twenty_four_less_pack_and_two_then_refunds_reconcile_to_the_cent() {
    let (dir, db, owner) = setup(24).await;
    let config = configure(&state(&owner).await, 0);
    ok(&owner, "/retail", config.clone()).await;
    call(&owner, "/retail", config, 409).await;
    let quote = ok(&owner, "/quote", packed()).await;
    assert_eq!(quote["total"], 670);
    let mut draft = packed();
    draft["requestId"] = json!("sale-pack-first");
    let first = ok(&owner, "/sales", draft.clone()).await;
    assert_eq!(ok(&owner, "/sales", draft).await, first);
    assert_eq!(
        ok(&owner, "/retail-list", json!({"attempt":"sale-pack-first"})).await["result"],
        first
    );
    assert_eq!(first["lines"][0]["pack"]["name"], "Paquete");
    assert_eq!(state(&owner).await["stock"], 16);
    let report = finance(&db).await;
    assert_eq!(report["revenue"], 670);
    assert_eq!(report["profit"], 350);
    assert_eq!(report["cost"], 320);
    let p = state(&owner).await;
    ok(
        &owner,
        "/retail",
        json!({"action":"configure","id":1,"version":p["version"],"retail":{}}),
    )
    .await;
    let mut refunded = 0;
    for (qty, expected) in [(2, 170), (1, 83), (1, 84), (3, 250), (1, 83)] {
        let refund = json!({"ref":first["ref"],"requestId":format!("refund-{refunded}"),"box":"Caja","shiftId":"shift-001",
            "expectedCredited":refunded,"lines":[{"id":1,"qty":qty}]});
        let receipt = ok(&owner, "/refunds", refund.clone()).await;
        assert_eq!(receipt, ok(&owner, "/refunds", refund).await);
        assert_eq!(receipt["refund"]["total"], expected);
        assert_eq!(receipt["refund"]["lines"][0]["total"], expected);
        refunded += expected;
        assert_eq!(finance(&db).await["revenue"], 670 - refunded);
    }
    assert_eq!(state(&owner).await["stock"], 24);
    assert_eq!(
        ok(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        0
    );
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn codes_and_margin_cannot_be_overridden_by_stale_data_or_client_prices() {
    let (_dir, db, owner) = setup(24).await;
    let config = configure(&state(&owner).await, 0);
    let cashier = client(&db, "a", "cashier");
    call(&cashier, "/retail", config.clone(), 403).await;
    let mut invalid = config.clone();
    invalid["retail"]["packs"][0]["code"] = json!("123456789012");
    call(&owner, "/retail", invalid.clone(), 409).await;
    invalid = config.clone();
    invalid["retail"]["minMargin"] = json!(55);
    call(&owner, "/retail", invalid, 409).await;
    ok(&owner, "/retail", config).await;
    let product =
        ok(&cashier, "/catalog", json!({"code":"0123456789019"})).await["products"][0].clone();
    assert_eq!(product["id"], 1);
    assert_eq!(product["retail"]["packs"][0]["price"], 500);
    assert!(product.get("cost").is_none());
    assert!(product["retail"].get("minMargin").is_none());
    call(
        &owner,
        "/products",
        json!({"name":"Otra","code":"0123456789019","price":123,"category":"Pan"}),
        409,
    )
    .await;
    let mut forged = packed();
    forged["lines"][0]["pack"]["size"] = json!(3);
    call(&cashier, "/sales", forged, 409).await;
    let mut changed = packed();
    changed["lines"][0]["price"] = json!(100);
    call(&owner, "/sales", changed, 409).await;
    let mut discounted = sale(2);
    discounted["lines"][0]["manualDiscount"] = json!(51);
    discounted["lines"][0]["price"] = json!(49);
    discounted["received"] = json!(98);
    discounted["payments"] = json!({"Efectivo":98});
    call(&owner, "/sales", discounted, 409).await;
    assert_eq!(state(&owner).await["stock"], 24);
    let mut loose = sale(8);
    loose["lines"][0]["retail"] = json!(true);
    loose["lines"][0]["price"] = json!(85);
    loose["received"] = json!(680);
    loose["payments"] = json!({"Efectivo":680});
    assert_eq!(ok(&cashier, "/sales", loose).await["total"], 680);
}

#[tokio::test]
async fn paid_pending_and_returned_bottles_are_separate_from_margin_and_credit() {
    let (dir, db, owner) = setup(24).await;
    let config = configure(&state(&owner).await, 200);
    ok(&owner, "/retail", config).await;
    call(&owner, "/sales", sale(4), 409).await;
    let mut t = sale(4);
    t["requestId"] = json!("sale-with-bottles");
    t["containers"] = json!([{"id":1,"deposit":199,"returned":1,"paid":2}]);
    call(&owner, "/sales", t.clone(), 409).await;
    t["containers"][0]["deposit"] = json!(200);
    let first = ok(&owner, "/sales", t.clone()).await;
    assert_eq!(first, ok(&owner, "/sales", t).await);
    assert_eq!(first["total"], 400);
    assert_eq!(first["depositTotal"], 400);
    assert_eq!(first["containers"][0]["pending"], 1);
    let summary = ok(&owner, "/cash-list", json!({})).await["summary"].clone();
    assert_eq!(summary["incoming"], 400);
    assert_eq!(summary["sold"], 400);
    assert_eq!(summary["collected"], 400);
    assert_eq!(summary["charged"], 0);
    assert_eq!(finance(&db).await["profit"], 240);
    assert_eq!(
        ok(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        800
    );
    let holds = ok(&owner, "/retail-list", json!({})).await;
    assert_eq!(holds["pending"], 1);
    assert_eq!(holds["liability"], 400);
    let other = client(&db, "b", "owner");
    assert_eq!(
        ok(&other, "/retail-list", json!({"ref":first["ref"]})).await["liability"],
        0
    );
    let cash = client(&db, "a", "cashier");
    assert_eq!(ok(&cash, "/retail-list", json!({})).await["liability"], 0);
    let mut ret = json!({"requestId":"return-now","action":"return","ref":first["ref"],"id":1,"version":1,
       "paid":1,"pending":1,"box":"Caja","shiftId":"shift-001"});
    call(&cash, "/retail", ret.clone(), 403).await;
    let mut other_request = ret.clone();
    other_request["requestId"] = json!("other-return");
    let receipt = ok(&owner, "/retail", ret.clone()).await;
    assert_eq!(receipt["refund"], 200);
    assert_eq!(ok(&owner, "/retail", ret.clone()).await, receipt);
    call(&owner, "/retail", other_request, 409).await;
    let remaining = ok(&owner, "/retail-list", json!({})).await;
    assert_eq!(remaining["containers"][0]["returned"], 3);
    assert_eq!(remaining["pending"], 0);
    assert_eq!(remaining["liability"], 200);
    ret["pending"] = json!(0);
    ret["version"] = json!(2);
    ret["requestId"] = json!("final-return");
    ok(&owner, "/retail", ret).await;
    let summary = ok(&owner, "/cash-list", json!({})).await["summary"].clone();
    assert_eq!(summary["outgoing"], 400);
    assert_eq!(summary["expenses"], 0);
    assert_eq!(
        ok(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        400
    );
    assert_eq!(finance(&db).await["profit"], 240);
    let backup = dir.path().join("restore.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &backup).unwrap();
    let c = Connection::open(&backup).unwrap();
    c.execute("UPDATE retail_containers SET version=version+1", [])
        .unwrap();
    assert!(crate::db::verify(&backup).is_err());
}

#[tokio::test]
async fn measured_product_plu_unique_in_store_and_refunds_match_once_rounded_price() {
    let (_dir, _, owner) = setup(24).await;
    for i in 2..=3 {
        let product = ok(
            &owner,
            "/products",
            json!({"name":"Queso","code":format!("Queso{i}"),"category":"Comida",
            "price":15990,"unit":"kg","stock":2000,"cost":10000}),
        )
        .await;
        call(&owner,"/retail",json!({"action":"configure","id":i,"version":product["version"],"retail":{"plu":"00042"}}),if i==2{200}else{409}).await;
    }
    let mut order = sale(1);
    order["lines"] = json!([{"id":2,"price":15990,"unit":"kg","qty":125}]);
    order["payments"] = json!({"Efectivo":1999});
    order["received"] = json!(2000);
    let ticket = ok(&owner, "/sales", order).await;
    let mut refunded = 0;
    for qty in [47, 50, 28] {
        let res = ok(
            &owner,
            "/refunds",
            json!({"ref":ticket["ref"],"box":"Caja","shiftId":"shift-001",
            "expectedCredited":refunded,"lines":[{"id":2,"unit":"kg","qty":qty}]}),
        )
        .await;
        refunded += res["refund"]["total"].as_i64().unwrap();
    }
    assert_eq!(refunded, 1999);
    assert_eq!(
        ok(&owner, "/catalog", json!({"id":2})).await["products"][0]["stock"],
        2000
    );
}
