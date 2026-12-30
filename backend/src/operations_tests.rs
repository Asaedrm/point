use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

struct App {
    db: Database,
    _dir: tempfile::TempDir,
}
impl App {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("point.sqlite")).unwrap();
        db.write.run(|conn|{
            conn.execute_batch(
                "INSERT INTO branches(tenant,id,name) VALUES('a','1','Centro'),('a','2','Norte'),('b','1','Ajena');
                 INSERT INTO pos_tills VALUES('a','1','Caja 1',1,0,0),('a','1','Caja 2',1,0,0);
                 INSERT INTO pos_shifts VALUES('a','1','Caja 1','shift-001',NULL),('a','1','Caja 2','shift-002',NULL);
                 INSERT INTO pos_products(tenant,branch,name,code,barcode,category,image,stock,price,cost,min)
                    VALUES('a','1','Pan','1','1','Alimentos','',4,100,40,1),('a','1','Agua','2','2','Bebidas','',1,150,70,1);"
            )?;
            Ok(())
        }).await.unwrap();
        Self { db, _dir: dir }
    }
    fn router(&self, role: &str, branch: &str) -> Router {
        let scope = Scope {
            permissions: None,
            tenant: "a".into(),
            branch: branch.into(),
            role: role.into(),
            user: role.into(),
        };
        routes()
            .merge(sales::routes())
            .layer(Extension(scope))
            .with_state(self.db.clone())
    }
    async fn stock(&self) -> i64 {
        self.db
            .read
            .run(|conn| {
                Ok(
                    conn.query_row("SELECT stock FROM pos_products WHERE id=1", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .await
            .unwrap()
    }
}

async fn call(app: &Router, path: &str, mut data: Value, expected: u16) -> Value {
    let request = if data.is_null() {
        Request::get(path).body(Body::empty()).unwrap()
    } else {
        if data["requestId"].is_null() {
            data["requestId"] = json!(uuid::Uuid::new_v4().simple().to_string());
        }
        if matches!(path, "/sales" | "/layaways" | "/refunds" | "/approvals")
            && data.get("shiftId").is_none()
        {
            data["shiftId"] = match data["box"].as_str() {
                Some("Caja 1") => json!("shift-001"),
                Some("Caja 2") => json!("shift-002"),
                _ => Value::Null,
            };
        }
        Request::post(path)
            .header("content-type", "application/json")
            .body(Body::from(data.to_string()))
            .unwrap()
    };
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(
        status,
        expected,
        "{path}: {}",
        String::from_utf8_lossy(&bytes)
    );
    serde_json::from_slice(&bytes).unwrap()
}
async fn get(app: &Router, path: &str) -> Value {
    call(app, path, Value::Null, 200).await
}
async fn post(app: &Router, path: &str, data: Value) -> Value {
    call(app, path, data, 200).await
}

#[tokio::test]
async fn purchases_are_atomic_scoped_and_retryable() {
    let app = App::new().await;
    let mgr = app.router("manager", "1");
    let cashier = app.router("cashier", "1");
    call(&cashier, "/suppliers", json!({"name":"A"}), 403).await;
    post(
        &mgr,
        "/suppliers",
        json!({"name":"Distribuidora Norte","phone":"+52 555 123 4567"}),
    )
    .await;
    call(
        &mgr,
        "/suppliers",
        json!({"name":"distribuidora    norte"}),
        409,
    )
    .await;
    let order = post(
        &mgr,
        "/purchases",
        json!({"supplierId":1,"lines":[{"id":1,"qty":3,"cost":70},{"id":2,"qty":1,"cost":80}]}),
    )
    .await;
    assert_eq!(order["total"], 290);
    assert_eq!(app.stock().await, 4);
    call(
        &app.router("manager", "2"),
        "/purchases?id=1",
        Value::Null,
        404,
    )
    .await;
    app.db
        .write
        .run(|c| {
            c.execute("UPDATE pos_products SET archived=1 WHERE id=2", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let close = json!({"requestId":"receive-01","id":1,"action":"receive"});
    call(&mgr, "/purchases", close.clone(), 409).await;
    assert_eq!(app.stock().await, 4);
    app.db
        .write
        .run(|c| {
            c.execute("UPDATE pos_products SET archived=0 WHERE id=2", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let one = post(&mgr, "/purchases", close.clone()).await;
    assert_eq!(one, post(&mgr, "/purchases", close).await);
    call(&mgr, "/purchases", json!({"id":1,"action":"cancel"}), 409).await;
    assert_eq!(app.stock().await, 7);
    let doc = get(&mgr, "/purchases?limit=1").await;
    assert_eq!(doc["items"][0]["status"], "Recibido");
}

#[tokio::test]
async fn lan_allows_receipts_for_committed_installments_without_a_second_debit() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let cashier = app.router("cashier", "1");
    app.db
        .write
        .run(|c| {
            c.execute(
                "INSERT INTO trial_subscriptions VALUES('a','Plus',?)",
                [now_ms() + 86_400_000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let order = post(
        &cashier,
        "/layaways",
        json!({"deposit":50,"box":"Caja 1","due":"2099-01-01",
               "lines":[{"id":1,"qty":3,"price":100}]}),
    )
    .await;
    let payment = json!({"id":order["id"],"box":"Caja 1","action":"pay",
                         "amount":100,"requestId":"installment-1"});
    let receipt = post(&cashier, "/layaways", payment.clone()).await;
    assert_eq!(receipt["paid"], 150);
    post(
        &owner,
        "/lan/open",
        json!({"session":"a".repeat(32),"secret":"b".repeat(32),"box":"Caja 1","shiftId":"shift-001"}),
    )
    .await;
    assert_eq!(post(&cashier, "/layaways", payment.clone()).await, receipt);
    let mut changed = payment.clone();
    changed["amount"] = json!(50);
    call(&cashier, "/layaways", changed, 409).await;
    let mut next = payment;
    next["requestId"] = json!("installment-2");
    call(&cashier, "/layaways", next, 409).await;
    assert_eq!(get(&cashier, "/layaways?id=1").await["paid"], 150);
    let registers = post(&owner, "/registers", json!({})).await;
    assert_eq!(registers["boxes"][0]["cash"], 150);
}

#[tokio::test]
async fn stale_installments_and_cancellations_cannot_change_the_reviewed_balance() {
    let app = App::new().await;
    let first = app.router("cashier", "1");
    let second = app.router("manager", "1");
    let order = post(
        &first,
        "/layaways",
        json!({"deposit":50,"box":"Caja 1","due":"2099-01-01",
               "lines":[{"id":1,"qty":3,"price":100}]}),
    )
    .await;
    // Two registers have both seen the initial deposit. A second partial
    // payment would now settle the order without a checkout at either till.
    let pay = json!({"id":order["id"],"action":"pay","amount":125,"box":"Caja 1",
                     "expectedPaid":50,"requestId":"payment-first"});
    let mut delayed = json!({"id":order["id"],"action":"pay","amount":125,"box":"Caja 2",
                             "expectedPaid":50,"requestId":"payment-second"});
    let applied = post(&first, "/layaways", pay.clone()).await;
    assert_eq!(applied["paid"], 175);
    call(&second, "/layaways", delayed.clone(), 409).await;
    call(
        &second,
        "/layaways",
        json!({"id":order["id"],"box":"Caja 2","action":"cancel","expectedPaid":50}),
        409,
    )
    .await;
    assert_eq!(get(&second, "/layaways?id=1").await["paid"], 175);
    assert_eq!(app.stock().await, 1);
    let blind = post(&second, "/registers", json!({})).await;
    assert!(blind["boxes"][0].get("cash").is_none());
    let boxes = post(&app.router("owner", "1"), "/registers", json!({})).await;
    assert_eq!(boxes["boxes"][0]["cash"], 175);
    assert_eq!(boxes["boxes"][1]["cash"], 0);
    delayed["expectedPaid"] = json!(175);
    let settled = post(&second, "/layaways", delayed).await;
    assert_eq!(settled["status"], "Liquidado");
    assert_eq!(post(&first, "/layaways", pay).await, applied);
}

#[tokio::test]
async fn layaway_installments_and_cancel_match_each_till() {
    let app = App::new().await;
    let mgr = app.router("manager", "1");
    let cashier = app.router("cashier", "1");
    let cart = json!([{"id":1,"qty":2,"price":100}]);
    let draft = json!({"deposit":50,"box":"Caja 1","due":"2099-01-01","lines":cart});
    let hold = post(&cashier, "/layaways", draft.clone()).await;
    assert_eq!(app.stock().await, 2);
    assert!(hold["lines"][0].get("cost").is_none());
    call(
        &cashier,
        "/layaways",
        json!({"id":1,"box":"Caja 1","action":"cancel"}),
        403,
    )
    .await;
    let pay = json!({"id":1,"box":"Caja 2","action":"pay","amount":100,"requestId":"retry-100"});
    post(&cashier, "/layaways", pay.clone()).await;
    assert_eq!(post(&cashier, "/layaways", pay).await["paid"], 150);
    assert_eq!(get(&mgr, "/finance").await["revenue"], 0);
    let settled = post(
        &cashier,
        "/layaways",
        json!({"id":1,"box":"Caja 2","action":"pay","amount":50}),
    )
    .await;
    assert_eq!(settled["status"], "Liquidado");
    assert_eq!(get(&mgr, "/finance").await["revenue"], 200);
    assert_eq!(
        get(&mgr, "/reconcile?box=Caja%201").await["expected"]["Efectivo"],
        50
    );
    assert_eq!(
        get(&mgr, "/reconcile?box=Caja%202").await["expected"]["Efectivo"],
        150
    );
    assert_eq!(app.stock().await, 2);
    post(&cashier, "/layaways", draft).await;
    assert_eq!(app.stock().await, 0);
    post(
        &mgr,
        "/layaways",
        json!({"id":2,"box":"Caja 1","action":"cancel"}),
    )
    .await;
    assert_eq!(app.stock().await, 2);
    assert_eq!(get(&mgr, "/reconcile").await["expected"]["Efectivo"], 200);
}

#[tokio::test]
async fn net_sales_claims_ledger_and_forecast_follow_partial_returns() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let cashier = app.router("cashier", "1");
    post(
        &owner,
        "/policies",
        json!({"productId":1,"days":30,"terms":"Prueba"}),
    )
    .await;
    post(
        &owner,
        "/expenses",
        json!({"category":"Renta","concept":"Local","amount":10}),
    )
    .await;
    let ticket = post(
        &cashier,
        "/sales",
        json!({"box":"Caja 1","lines":[{"id":1,"qty":4,"price":100}],
        "received":400,"payments":{"Efectivo":100,"Tarjeta":300}}),
    )
    .await;
    let id = &ticket["id"];
    let line = &ticket["lines"][0];
    assert!(line["warrantyUntil"].as_i64().unwrap() > now_ms());
    assert_eq!(line["warrantyDate"].as_str().unwrap().len(), 10);
    post(&owner, "/policies", json!({"productId":1,"days":0})).await;
    assert_eq!(get(&owner, "/policies").await["items"], json!([]));
    let data = json!({"ticket":id,"productId":1,"reason":"Producto dañado"});
    let claim = post(&cashier, "/claims", data.clone()).await;
    assert_eq!(claim["expires"], line["warrantyUntil"]);
    call(&cashier, "/claims", data, 409).await;
    post(
        &owner,
        "/refunds",
        json!({"ref":ticket["ref"],"box":"Caja 2","lines":[{"id":1,"qty":1}]}),
    )
    .await;
    let finance = get(&owner, "/finance").await;
    assert_eq!(finance["profit"], 170);
    assert_eq!(finance["top"][0]["qty"], 3);
    assert_eq!(
        get(&owner, "/forecast?days=14").await["items"][0]["suggested"],
        2
    );
    post(&owner, "/suppliers", json!({"name":"Centro"})).await;
    post(
        &owner,
        "/purchases",
        json!({"supplierId":1,"lines":[{"id":1,"cost":10,"qty":2}]}),
    )
    .await;
    assert_eq!(
        get(&owner, "/forecast?days=14").await["items"][0]["suggested"],
        0
    );
    let invoice = post(&cashier, "/invoices", json!({"ticket":id,"rfc":"privado"})).await;
    assert_eq!(invoice["total"], 300);
    assert!(invoice.get("rfc").is_none());
    call(&cashier, "/invoices", json!({"ticket":id}), 409).await;
    let overview = get(&owner, "/overview").await;
    assert_eq!(overview["total"], 300);
    assert_eq!(overview["branches"].as_array().unwrap().len(), 2);
    let ledger = get(&owner, "/reconcile").await;
    let report=post(&owner,"/reviews",json!({"date":ledger["date"],"expected":ledger["expected"],"actual":{"Efectivo":0,"Tarjeta":280,"Transferencia":0,"NFC":0}})).await;
    assert_eq!(report["difference"]["Tarjeta"], -20);
    call(&owner, "/reconcile?date=2025-02-29", Value::Null, 400).await;
    post(
        &owner,
        "/refunds",
        json!({"ref":ticket["ref"],"box":"Caja 2","lines":[{"id":1,"qty":3}]}),
    )
    .await;
    assert_eq!(
        get(&cashier, "/claims?id=1").await["status"],
        "Producto devuelto"
    );
    assert_eq!(get(&owner, "/finance").await["profit"], -10);
}

#[tokio::test]
async fn customer_quotes_hide_costs_and_validate_current_prices() {
    let app = App::new().await;
    let mgr = app.router("manager", "1");
    let doc = post(
        &mgr,
        "/quotes",
        json!({"days":7,"lines":[{"id":1,"qty":1}]}),
    )
    .await;
    assert_eq!(doc["total"], 100);
    assert!(doc["lines"][0].get("cost").is_none());
    assert_eq!(app.stock().await, 4);
    app.db
        .write
        .run(|c| {
            c.execute("UPDATE pos_products SET price=300 WHERE id=1", [])?;
            Ok(())
        })
        .await
        .unwrap();
    call(&mgr, "/quotes", json!({"id":1,"action":"load"}), 409).await;
    call(&mgr, "/overview", Value::Null, 403).await;
}

#[tokio::test]
async fn wallet_points_and_gift_stock_commit_together() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let link=app.db.write.run(|c|{
        c.execute("INSERT INTO wallet_accounts(name,phone,code,pin_hash) VALUES('Test','525500001111','PW1ABC','fixture')",[])?;
        let merchant:String=c.query_row("SELECT merchant FROM branches WHERE tenant='a' AND id='1'",[],|r|r.get(0))?;
        crate::wallet::resolve_for_merchant(c,&merchant,"5500001111")
    }).await.unwrap();
    let token = &link["token"];
    let rule = post(
        &owner,
        "/reward-rule",
        json!({"active":true,"threshold":2,"step":100,"gift":2}),
    )
    .await;
    post(
        &owner,
        "/sales",
        json!({"box":"Caja 1","lines":[{"id":1,"qty":4,"price":100}],"payments":{"Efectivo":400},
        "received":400,"walletToken":token}),
    )
    .await;
    let mut request = json!({"token":token,"requestId":"gift-retry","productId":2,"points":2,"ruleVersion":rule["version"]});
    for (field, wrong) in [
        ("productId", json!(1)),
        ("points", json!(4)),
        ("ruleVersion", json!("old")),
    ] {
        let mut stale = request.clone();
        stale[field] = wrong;
        call(&owner, "/gifts", stale, 409).await;
    }
    call(&owner, "/gifts", json!({"token":token}), 409).await;
    let changed = json!({"active":true,"threshold":4,"step":100,"gift":2});
    post(&owner, "/reward-rule", changed.clone()).await;
    call(&owner, "/gifts", request.clone(), 409).await;
    let restored = post(
        &owner,
        "/reward-rule",
        json!({"active":true,"threshold":2,"step":100,"gift":2}),
    )
    .await;
    assert_ne!(restored["version"], rule["version"]);
    call(&owner, "/gifts", request.clone(), 409).await;
    request["ruleVersion"] = restored["version"].clone();
    let gift = post(&owner, "/gifts", request.clone()).await;
    assert_eq!(gift["productId"], 2);
    assert_eq!(gift["points"], 2);
    post(&owner, "/reward-rule", changed).await;
    assert_eq!(gift["balance"], 2);
    assert_eq!(post(&owner, "/gifts", request).await, gift);
    call(&owner, "/gifts", json!({"token":token}), 409).await;
    assert_eq!(get(&owner, "/finance").await["rewards"], 70);
    let redeemed = app
        .db
        .read
        .run(|c| {
            Ok(
                c.query_row("SELECT sum(points) FROM wallet_redemptions", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .await
        .unwrap();
    assert_eq!(redeemed, 2);
}

#[tokio::test]
async fn dashboard_compares_equivalent_periods_and_nets_payments() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let ticket = post(
        &owner,
        "/sales",
        json!({"box":"Caja 1","lines":[{"id":1,"qty":4,"price":100}],
        "received":400,"payments":{"Efectivo":100,"Tarjeta":300}}),
    )
    .await;
    post(
        &owner,
        "/refunds",
        json!({"box":"Caja 1","ref":ticket["ref"],"lines":[{"id":1,"qty":1}]}),
    )
    .await;
    let doc = get(&owner, "/insights?kind=dashboard&days=14").await;
    assert_eq!(doc["total"], 300);
    assert_eq!(doc["stats"]["today"]["value"], 300);
    assert_eq!(doc["stats"]["average"]["value"], 300);
    assert!(doc["stats"]["today"]["pct"].is_null());
    assert_eq!(doc["payments"][0]["value"], 0);
    assert_eq!(doc["payments"][1]["value"], 300);
    assert_eq!(doc["leaders"][0]["qty"], 3);
    assert_eq!(doc["points"][13]["now"], 300);
    let history=app.db.write.run(|c|{
        // An ordinary Monday immediately after a short February.
        for (date,amount) in [("2026-02-01",150),("2026-02-03",100),("2026-02-23",200),("2026-02-24",80),("2026-03-01",250),("2026-03-02",500)]{
            c.execute("INSERT INTO pos_sales(tenant,branch,ref,at,body,total) VALUES('a','1',?1,unixepoch(?1,'utc')*1000,'{}',?2)",params![date,amount])?;
        }
        let scope=Scope{permissions:None,tenant:"a".into(),branch:"1".into(),role:"owner".into(),user:"x".into()};
        dashboard(c,&scope,"2026-03-02",7)
    }).await.unwrap();
    assert_eq!(history["stats"]["today"]["pct"], 100.0);
    assert_eq!(history["stats"]["week"]["prior"], 200);
    assert_eq!(history["stats"]["month"]["value"], 750);
    assert_eq!(history["stats"]["month"]["prior"], 150);
    assert_eq!(history["points"][6]["previous"], 200);
}

#[tokio::test]
async fn assistant_is_scoped_validates_ranges_and_surfaces_alerts() {
    let app = App::new().await;
    let mgr = app.router("manager", "1");
    let cashier = app.router("cashier", "1");
    call(&cashier, "/insights?kind=sales", Value::Null, 403).await;
    call(&mgr, "/insights?kind=branches", Value::Null, 403).await;
    call(&mgr, "/insights?kind=idle&days=61", Value::Null, 400).await;
    call(&mgr, "/insights?kind=unsupported", Value::Null, 400).await;
    let ranking = get(
        &app.router("owner", "1"),
        "/insights?kind=branches&period=week",
    )
    .await;
    assert_eq!(ranking["branches"].as_array().unwrap().len(), 2);
    app.db
        .write
        .run(|conn| {
            conn.execute(
                "INSERT INTO pos_lots(tenant,branch,product,code,expiry,qty,cost)
             VALUES('a','1',1,'old','2000-01-01',3,40)",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        get(&mgr, "/insights?kind=expiring").await["items"][0]["expired"],
        true
    );
    assert_eq!(
        get(&mgr, "/insights?kind=stock&productId=1").await["items"][0]["available"],
        1
    );
    assert_eq!(
        get(&mgr, "/insights?kind=idle").await["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(get(&mgr, "/insights?kind=prices").await["items"], json!([]));
    assert_eq!(get(&mgr, "/insights?kind=orders").await["count"], 0);
    post(&mgr,"/layaways",json!({"box":"Caja 1","deposit":10,"due":"2099-01-01","lines":[{"id":1,"qty":1,"price":100}]})).await;
    assert_eq!(get(&mgr, "/insights?kind=layaways").await["total"], 90);
}

#[tokio::test]
async fn invalid_reservation_and_cancelled_purchase_leave_stock_unchanged() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    call(
        &owner,
        "/policies",
        json!({"productId":1,"days":30,"terms":"🧾".repeat(81)}),
        400,
    )
    .await;
    let draft = json!({"box":"Caja 1","lines":[{"id":1,"qty":3,"price":100}],"due":"2099-01-01",
        "deposit":50,"walletToken":"a".repeat(32)});
    call(&owner, "/layaways", draft, 404).await;
    assert_eq!(app.stock().await, 4);
    assert_eq!(get(&owner, "/reconcile").await["expected"]["Efectivo"], 0);
    post(&owner, "/suppliers", json!({"name":"Central"})).await;
    post(
        &owner,
        "/purchases",
        json!({"supplierId":1,"lines":[{"id":1,"cost":50,"qty":3}]}),
    )
    .await;
    post(&owner, "/purchases", json!({"id":1,"action":"cancel"})).await;
    call(
        &owner,
        "/purchases",
        json!({"id":1,"action":"receive"}),
        409,
    )
    .await;
    assert_eq!(app.stock().await, 4);
    post(&owner, "/favorites", json!({"productId":1,"active":true})).await;
    post(&owner, "/favorites", json!({"productId":1,"active":false})).await;
    assert_eq!(get(&owner, "/favorites?id=1").await["active"], false);
}

#[tokio::test]
async fn purchases_and_financial_reports_price_measured_lines_per_litre() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let sku = post(&owner,"/products",json!({"name":"Aceite","category":"Alimentos","unit":"L","stock":0,"cost":1000,"price":2001})).await;
    let supplier = post(&owner, "/suppliers", json!({"name":"Cooperativa"})).await;
    let mut buy =
        json!({"supplierId":supplier["id"],"lines":[{"id":sku["id"],"qty":1500,"cost":1001}]});
    call(&owner, "/purchases", buy.clone(), 409).await;
    buy["lines"][0]["unit"] = json!("L");
    let doc = post(&owner, "/purchases", buy).await;
    assert_eq!(doc["total"], 1502);
    assert_eq!(doc["lines"][0]["unit"], "L");
    post(
        &owner,
        "/purchases",
        json!({"id":doc["id"],"action":"receive"}),
    )
    .await;
    post(
        &owner,
        "/stock",
        json!({"id":sku["id"],"action":"waste","qty":100,"reason":"Merma"}),
    )
    .await;
    let lines = json!([{"id":sku["id"],"qty":1000,"price":2001,"unit":"L"}]);
    assert_eq!(
        post(&owner, "/quotes", json!({"days":7,"lines":lines})).await["lines"][0]["unit"],
        "L"
    );
    let ticket = post(
        &owner,
        "/sales",
        json!({"box":"Caja 1","lines":lines,"received":2001,"payments":{"Efectivo":2001}}),
    )
    .await;
    post(
        &owner,
        "/refunds",
        json!({"ref":ticket["ref"],"box":"Caja 1","lines":[{"id":sku["id"],"qty":500,"unit":"L"}]}),
    )
    .await;
    let report = get(&owner, "/finance").await;
    assert_eq!(report["revenue"], 1001);
    assert_eq!(report["cost"], 501);
    assert_eq!(report["waste"], 100);
    assert_eq!(report["profit"], 400);
    assert_eq!(report["top"][0]["unit"], "L");
    assert_eq!(report["top"][0]["qty"], 500);
    let dashboard = get(&owner, "/insights?kind=dashboard&days=14").await;
    assert_eq!(dashboard["total"], 1001);
    assert_eq!(dashboard["leaders"][0]["value"], 1001);
    assert_eq!(dashboard["leaders"][0]["unit"], "L");
    let forecast = get(&owner, "/forecast?days=14").await;
    let row = forecast["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == sku["id"])
        .unwrap();
    assert_eq!(row["unit"], "L");
    assert_eq!(row["sold"], 500);
    assert_eq!(row["stock"], 900);
}

#[tokio::test]
async fn restored_ledger_supports_sales_returns_reconciliation_and_close() {
    let mut app = App::new().await;
    let dir = app._dir.path();
    let restored = dir.join("restored.sqlite");
    crate::db::backup(&dir.join("point.sqlite"), &restored).unwrap();
    crate::db::verify(&restored).unwrap();
    app.db = Database::open_existing(&restored).unwrap();
    let owner = app.router("owner", "1");
    let before = get(&owner, "/reconcile").await;
    call(
        &owner,
        "/reviews",
        json!({"date":before["date"], "actual":before["expected"]}),
        409,
    )
    .await;
    let sale = post(&owner, "/sales", json!({"box":"Caja 1","shiftId":"shift-001","lines":[{"id":1,"qty":2,"price":100}],"received":200,"payments":{"Efectivo":200}})).await;
    assert_eq!(app.stock().await, 2);
    call(
        &owner,
        "/reviews",
        json!({"date":before["date"],"expected":before["expected"],"actual":before["expected"]}),
        409,
    )
    .await;
    assert_eq!(get(&owner, "/reviews").await["items"], json!([]));
    let page = post(&owner, "/history", json!({"export":true})).await;
    assert!(page["version"].is_number());
    post(
        &owner,
        "/refunds",
        json!({"box":"Caja 1","shiftId":"shift-001","ref":sale["ref"],"lines":[{"id":1,"qty":1}]}),
    )
    .await;
    call(
        &owner,
        "/history",
        json!({"export":true,"before":page["before"],"version":page["version"]}),
        409,
    )
    .await;
    assert_eq!(app.stock().await, 3);
    let ledger = get(&owner, "/reconcile").await;
    assert_eq!(ledger["expected"]["Efectivo"], 100);
    let saved = post(
        &owner,
        "/reviews",
        json!({"date":ledger["date"],"expected":ledger["expected"],"actual":ledger["expected"]}),
    )
    .await;
    assert_eq!(saved["difference"]["Efectivo"], 0);
    let cut = post(
        &owner,
        "/tills",
        json!({"box":"Caja 1","shiftId":"shift-001","action":"close","amount":100}),
    )
    .await;
    assert_eq!(cut["difference"], 0);
}

#[tokio::test]
async fn layaway_installments_and_cancellations_cannot_cross_openings() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let deposit = json!({"deposit":50,"box":"Caja 1","shiftId":"shift-001","due":"2099-01-01","lines":[{"id":1,"qty":2,"price":100}]});
    let hold = post(&owner, "/layaways", deposit.clone()).await;
    post(
        &owner,
        "/tills",
        json!({"action":"close","box":"Caja 1","shiftId":"shift-001","amount":50}),
    )
    .await;
    post(
        &owner,
        "/tills",
        json!({"action":"open","box":"Caja 1","shiftId":"shift-003","amount":100}),
    )
    .await;
    call(&owner, "/layaways", deposit, 409).await;
    for (action, amount) in [("pay", 50), ("pay", 150), ("cancel", 0)] {
        let draft = json!({"id":hold["id"],"action":action,"amount":amount,"box":"Caja 1","shiftId":"shift-001","expectedPaid":50});
        call(&owner, "/layaways", draft, 409).await;
    }
    assert_eq!(get(&owner, "/layaways?id=1").await, hold);
    assert_eq!(app.stock().await, 2);
    assert_eq!(get(&owner, "/finance").await["count"], 0);
    assert_eq!(
        post(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        0
    );
    assert_eq!(get(&owner, "/reconcile").await["expected"]["Efectivo"], 50);
}

#[tokio::test]
async fn terminal_holds_block_quote_creation_and_loading_until_expiry_or_release() {
    let app = App::new().await;
    let owner = app.router("owner", "1");
    let draft = json!({"days":7,"lines":[{"id":2,"qty":1}]});
    let quoted = post(&owner, "/quotes", draft.clone()).await;
    let load = json!({"id":quoted["id"],"action":"load"});
    app.db.write.run(|c|{
        c.execute("INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,created,updated,state)
           VALUES ('a','1','owner',?1,150,x'00',?2,?3,?3,'pending')",
            params!["a".repeat(32),json!([{"id":2,"qty":1,"price":150}]).to_string(), now_ms()])?;
        Ok(())
    }).await.unwrap();
    for (state, held) in [
        ("pending", true),
        ("expired", false),
        ("approved", true),
        ("settled", false),
    ] {
        app.db
            .write
            .run(move |c| {
                if state == "expired" {
                    c.execute("UPDATE mp_attempts SET created=1", [])?;
                } else {
                    c.execute("UPDATE mp_attempts SET state=?", [state])?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let status = if held { 409 } else { 200 };
        call(&owner, "/quotes", draft.clone(), status).await;
        call(&owner, "/quotes", load.clone(), status).await;
        call(&owner, "/quote", draft.clone(), status).await;
        assert_eq!(
            post(&owner, "/catalog", json!({})).await["products"][1]["available"],
            i64::from(!held)
        );
    }
}
