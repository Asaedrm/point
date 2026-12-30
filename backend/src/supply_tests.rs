use super::*;

fn api(db: &Database, branch: &str, grants: Option<&[&str]>) -> Router {
    let s = Scope {
        tenant: "shop".into(),
        branch: branch.into(),
        role: if grants.is_none() { "owner" } else { "manager" }.into(),
        user: if grants.is_none() { "owner" } else { "manager" }.into(),
        permissions: grants.map(|g| g.iter().map(|x| x.to_string()).collect()),
    };
    routes()
        .merge(crate::operations::routes())
        .layer(Extension(s))
        .with_state(db.clone())
}

async fn report(app: &Router, path: &str) -> Value {
    let res = app
        .clone()
        .oneshot(Request::get(path).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    serde_json::from_slice(&to_bytes(res.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

async fn start(db: &Database) -> Router {
    let a = api(db, "a", None);
    ok(
        &a,
        "/suppliers",
        json!({"name":"Molino","phone":"1234567890"}),
    )
    .await;
    a
}
async fn today(a: &Router) -> String {
    ok(a, "/supply-list", json!({})).await["today"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn draft() -> Value {
    json!({"action":"create","supplierId":1,"lines":[{"id":1,"qty":10,"cost":40}]})
}
fn receipt(day: &str) -> Value {
    json!({"id":1,"action":"receive","version":1,"invoice":"MX-1",
        "lines":[{"id":1,"qty":8,"cost":50}],"paid":100,"due":day,"method":"Caja",
        "box":"Caja","shiftId":"shift-001","requestId":"delivery-001"})
}

#[tokio::test]
async fn partial_delivery_retries_cash_closure_and_backup() {
    let (dir, db, _) = setup(0).await;
    let app = start(&db).await;
    let date = today(&app).await;
    let purchase = ok(&app, "/supply", draft()).await;
    assert_eq!(purchase["order"]["balance"], 0);
    assert_eq!(purchase["order"]["lines"][0]["pending"], 10);
    let data = receipt(&date);
    let (one, two) = tokio::join!(
        ok(&app, "/supply", data.clone()),
        ok(&app, "/supply", data.clone())
    );
    assert_eq!(one, two);
    assert_eq!(one["order"]["lines"][0]["pending"], 2);
    assert_eq!(one["order"]["lines"][0]["received"], 8);
    assert_eq!(one["order"]["received"], 400);
    assert_eq!(one["order"]["paid"], 100);
    assert_eq!(one["order"]["balance"], 300);
    assert_eq!(one["order"]["status"], "Pendiente");
    assert_eq!(one["event"]["lines"][0]["oldCost"], 40);
    assert_eq!(one["event"]["lines"][0]["marginDown"], true);
    assert_eq!(report(&app, "/forecast").await["items"][0]["pending"], 2);
    let stock = ok(&app, "/catalog", json!({})).await;
    assert_eq!(stock["products"][0]["stock"], 8);
    assert_eq!(stock["products"][0]["cost"], 50);
    let summary = ok(&app, "/supply-list", json!({})).await;
    assert_eq!(summary["payable"], 300);
    assert_eq!(summary["actions"][0]["kind"], "pay");
    let attempt = ok(&app, "/supply-list", json!({"attempt":"delivery-001"})).await;
    assert_eq!(attempt["result"], one);
    let money = ok(&app, "/cash-list", json!({})).await;
    assert_eq!(money["movements"].as_array().unwrap().len(), 1);
    assert_eq!(money["summary"]["expenses"], 0);
    assert_eq!(money["summary"]["outgoing"], 100);
    assert_eq!(money["summary"]["collected"], 0);
    let pay = json!({"action":"pay","id":1,"version":2,"amount":200,"method":"Caja","box":"Caja",
                   "shiftId":"shift-001","requestId":"invoice-pay01"});
    let abono = ok(&app, "/supply", pay.clone()).await;
    assert_eq!(abono["order"]["balance"], 100);
    let cut = ok(
        &app,
        "/cash",
        json!({"action":"count","box":"Caja","shiftId":"shift-001","pieces":{"200":1}}),
    )
    .await;
    assert_eq!(cut["difference"], 0);
    assert_eq!(ok(&app, "/supply", pay.clone()).await, abono);
    let mut stale = pay;
    stale["version"] = json!(3);
    stale["amount"] = json!(100);
    stale["requestId"] = json!("closed-till");
    call(&app, "/supply", stale, 409).await;
    let canceled = ok(
        &app,
        "/supply",
        json!({"action":"cancel","id":1,"version":3,"note":"Faltaron dos"}),
    )
    .await;
    assert_eq!(canceled["order"]["lines"][0]["cancelled"], 2);
    assert_eq!(canceled["order"]["balance"], 100);
    assert_eq!(canceled["order"]["status"], "Cancelado");
    let sale = ok(
        &app,
        "/tills",
        json!({"action":"open","box":"Caja","amount":0,"shiftId":"shift-002"}),
    )
    .await;
    let mut sold = super::sale(1);
    sold["shiftId"] = sale["shiftId"].clone();
    ok(&app, "/sales", sold).await;
    let finance = report(&app, "/finance").await;
    assert_eq!(finance["spending"], 0);
    assert_eq!(finance["cost"], 50);
    assert_eq!(finance["profit"], 50);
    let backup = dir.path().join("copy.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &backup).unwrap();
    crate::db::verify(&backup).unwrap();
    let restored = Database::open_existing(&backup).unwrap();
    let recovered = api(&restored, "a", None);
    assert_eq!(ok(&recovered, "/supply", data).await, one);
    assert_eq!(
        ok(&recovered, "/supply-list", json!({})).await["payable"],
        100
    );
    let settled = ok(
        &recovered,
        "/supply",
        json!({"id":1,"version":4,"action":"pay","amount":100,"method":"Externo"}),
    )
    .await;
    assert_eq!(settled["order"]["balance"], 0);
    assert!(settled["order"]["due"].is_null());
    assert_eq!(
        ok(&recovered, "/supply-list", json!({"id":1})).await["debts"],
        json!([])
    );
    crate::db::verify(&backup).unwrap();
}

#[tokio::test]
async fn legacy_order_partial_receipt_isolated_from_whole_order_and_other_branches() {
    let (_dir, db, _) = setup(0).await;
    let a = start(&db).await;
    let b = api(&db, "b", None);
    let day = today(&a).await;
    ok(&a, "/purchases", draft()).await;
    assert_eq!(
        ok(&a, "/supply-list", json!({"id":1})).await["order"]["legacy"],
        true
    );
    let mut msg = receipt(&day);
    call(&b, "/supply", msg.clone(), 404).await;
    assert_eq!(ok(&b, "/supply-list", json!({})).await["orders"], json!([]));
    ok(&a, "/supply", msg.clone()).await;
    for action in ["receive", "cancel"] {
        call(&a, "/purchases", json!({"action":action,"id":1}), 409).await;
    }
    assert_eq!(
        ok(&b, "/supply-list", json!({"attempt":"delivery-001"})).await["found"],
        false
    );
    assert_eq!(ok(&b, "/supply-list", json!({})).await["payable"], 0);
    msg["requestId"] = json!("another-delivery");
    msg["lines"][0]["qty"] = json!(2);
    call(&a, "/supply", msg.clone(), 409).await;
    msg["version"] = json!(2);
    msg["invoice"] = json!(" mx-1 ");
    call(&a, "/supply", msg.clone(), 409).await;
    msg["invoice"] = json!("MX-2");
    let two = ok(&a, "/supply", msg).await;
    assert_eq!(two["order"]["status"], "Recibido");
    assert_eq!(two["order"]["lines"][0]["received"], 10);
    assert_eq!(two["order"]["balance"], 300);
    let old = ok(&a, "/purchases", draft()).await;
    ok(&a, "/purchases", json!({"id":old["id"],"action":"receive"})).await;
    let historic = ok(&a, "/supply-list", json!({"id":old["id"]})).await;
    assert_eq!(historic["order"]["balance"], 0);
    assert_eq!(historic["order"]["legacy"], true);
    assert_eq!(historic["order"]["lines"][0]["received"], 10);
}

#[tokio::test]
async fn permissions_insufficient_cash_and_duplicate_invoice_leave_no_partial_change() {
    let (_dir, db, _) = setup(0).await;
    let a = start(&db).await;
    let read_only = api(&db, "a", Some(&["finance"]));
    let stock = api(&db, "a", Some(&["finance", "inventory"]));
    let seller = api(&db, "a", Some(&["inventory"]));
    call(&seller, "/supply-list", json!({}), 403).await;
    call(&read_only, "/supply", draft(), 403).await;
    call(&read_only, "/purchases", draft(), 403).await;
    call(
        &read_only,
        "/supply-list",
        json!({"budget":500,"days":7}),
        403,
    )
    .await;
    assert!(
        ok(&read_only, "/supply-list", json!({}))
            .await
            .get("actions")
            .is_none()
    );
    ok(&stock, "/supply", draft()).await;
    let mut msg = receipt(&today(&a).await);
    call(&stock, "/supply", msg.clone(), 403).await;
    call(&read_only, "/supply", msg.clone(), 403).await;
    msg["paid"] = json!(600);
    msg["lines"][0]["cost"] = json!(90);
    call(&a, "/supply", msg.clone(), 409).await;
    msg["paid"] = json!(100);
    msg["lines"][0]["qty"] = json!(11);
    call(&a, "/supply", msg.clone(), 409).await;
    msg["lines"][0]["qty"] = json!(8);
    msg["due"] = json!("2026-02-29");
    call(&a, "/supply", msg.clone(), 400).await;
    let item = ok(&a, "/catalog", json!({})).await;
    assert_eq!(item["products"][0]["stock"], 0);
    assert_eq!(item["products"][0]["cost"], 40);
    assert_eq!(ok(&a, "/supply-list", json!({})).await["payable"], 0);
    ok(&a, "/counter", json!({"action":"shared","enabled":true})).await;
    let mut msg = receipt(&today(&a).await);
    call(&a, "/supply", msg.clone(), 403).await;
    msg["method"] = json!(" Caja ");
    call(&a, "/supply", msg.clone(), 400).await;
    msg["method"] = json!("Externo");
    ok(&a, "/supply", msg).await;
    assert_eq!(
        ok(&a, "/cash-list", json!({})).await["movements"],
        json!([])
    );
}

#[tokio::test]
async fn earliest_invoice_first_even_for_later_delivery_and_cancel_preserves_the_debt() {
    let (dir, db, _) = setup(0).await;
    let a = start(&db).await;
    let today = today(&a).await;
    let tomorrow: String = db
        .read
        .run(|c| Ok(c.query_row("SELECT date('now','localtime','+1 day')", [], |r| r.get(0))?))
        .await
        .unwrap();
    ok(&a, "/supply", draft()).await;
    let first = ok(
        &a,
        "/supply",
        json!({"action":"receive","id":1,"version":1,"invoice":"A1",
        "lines":[{"id":1,"qty":4,"cost":50}],"paid":0,"due":tomorrow}),
    )
    .await;
    let second = ok(
        &a,
        "/supply",
        json!({"action":"receive","id":1,"version":2,"invoice":"B2",
        "lines":[{"id":1,"qty":3,"cost":60}],"paid":0,"due":today}),
    )
    .await;
    assert_eq!(second["order"]["due"], today);
    let paid = ok(
        &a,
        "/supply",
        json!({"action":"pay","id":1,"version":3,"amount":200,"method":"Externo"}),
    )
    .await;
    assert_eq!(
        paid["event"]["allocations"],
        json!([
            {"receipt":second["event"]["id"],"amount":180},
            {"receipt":first["event"]["id"],"amount":20},
        ])
    );
    assert_eq!(paid["order"]["balance"], 180);
    assert_eq!(paid["order"]["due"], tomorrow);
    call(
        &a,
        "/supply",
        json!({"action":"pay","id":1,"version":4,"amount":181,"method":"Externo"}),
        409,
    )
    .await;
    let cancelled = ok(
        &a,
        "/supply",
        json!({"action":"cancel","id":1,"version":4,"note":"No llegó el faltante"}),
    )
    .await;
    assert_eq!(cancelled["order"]["balance"], 180);
    assert_eq!(cancelled["order"]["lines"][0]["cancelled"], 3);
    assert_eq!(
        ok(&a, "/catalog", json!({})).await["products"][0]["stock"],
        7
    );
    let path = dir.path().join("test.sqlite");
    crate::db::verify(&path).unwrap();
    db.write
        .run(|c| {
            c.execute(
                "UPDATE supply_debts SET balance=balance-1 WHERE balance>0",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(crate::db::verify(&path).is_err());
}

#[tokio::test]
async fn recommendation_respects_budget_unit_margin_pending_stock_and_supplier() {
    let (_dir, db, _) = setup(14).await;
    let a = start(&db).await;
    ok(&a, "/sales", sale(14)).await;
    let by_weight = ok(
        &a,
        "/products",
        json!({"name":"Azúcar","category":"Abarrotes","unit":"kg",
        "price":3000,"cost":2000,"stock":0,"min":1000,"code":"azucar"}),
    )
    .await;
    let before = ok(&a, "/supply-list", json!({"budget":1200,"days":7})).await;
    assert_eq!(before["items"][0]["name"], "Pan");
    assert_eq!(before["items"][0]["margin"], 60);
    assert_eq!(before["items"][0]["suggested"], 7);
    assert_eq!(before["items"][0]["qty"], 7);
    assert_eq!(before["items"][1]["unit"], "kg");
    assert_eq!(before["items"][1]["qty"], 460);
    assert_eq!(before["items"][1]["total"], 920);
    assert_eq!(before["spent"], 1200);
    assert_eq!(before["remaining"], 0);
    assert_eq!(before["groups"].as_array().unwrap().len(), 1);
    let order = ok(
        &a,
        "/supply",
        json!({"action":"create","supplierId":1,"lines":before["groups"][0]["lines"]}),
    )
    .await;
    assert_eq!(order["order"]["total"], 1200);
    let after = ok(&a, "/supply-list", json!({"budget":1000,"days":7})).await;
    assert_eq!(after["items"].as_array().unwrap().len(), 1);
    assert_eq!(after["items"][0]["name"], "Azúcar");
    assert_eq!(after["items"][0]["pending"], 460);
    assert_eq!(after["items"][0]["suggested"], 540);
    assert_eq!(after["items"][0]["qty"], 500);
    assert_eq!(after["items"][0]["supplierId"], 1);
    assert_eq!(after["groups"][0]["supplier"], "Molino");
    let mut msg = json!({"id":1,"action":"receive","version":1,"lines":[
        {"id":1,"qty":2,"cost":40},{"id":by_weight["id"],"qty":200,"cost":2000}
    ],"paid":480,"method":"Externo"});
    call(&a, "/supply", msg.clone(), 409).await;
    assert_eq!(
        ok(&a, "/catalog", json!({"code":"0123456789012"})).await["products"][0]["stock"],
        0
    );
    msg["lines"][1]["unit"] = json!("kg");
    let delivery = ok(&a, "/supply", msg).await;
    assert_eq!(delivery["order"]["received"], 480);
    let plan = ok(&a, "/supply-list", json!({"budget":1,"days":7})).await;
    assert_eq!(plan["items"][0]["pending"], 260);
    assert_eq!(plan["items"][0]["stock"], 200);
    assert_eq!(plan["items"][0]["suggested"], 540);
    assert_eq!(plan["items"][0]["qty"], 0);
    assert_eq!(plan["remaining"], 1);
    assert_eq!(plan["groups"], json!([]));
}

#[tokio::test]
async fn owner_actions_prioritize_cut_due_expiry_and_stock_in_the_same_branch() {
    let (_dir, db, _) = setup(5).await;
    let a = start(&db).await;
    let date = today(&a).await;
    ok(
        &a,
        "/lots",
        json!({"productId":1,"code":"A","expiry":date,"qty":2}),
    )
    .await;
    ok(&a,"/products",json!({"name":"Café","code":"CF","price":1800,"cost":1100,"category":"Bebidas","stock":0,"min":2})).await;
    ok(&a, "/supply", draft()).await;
    let mut msg = receipt(&date);
    msg["paid"] = json!(0);
    msg["method"] = Value::Null;
    ok(&a, "/supply", msg).await;
    let count = json!({"box":"Caja","shiftId":"shift-001","action":"count","pieces":{"200":2}});
    let first = ok(&a, "/cash", count.clone()).await;
    let mut second = count;
    second["firstId"] = first["id"].clone();
    ok(&a, "/cash", second).await;
    let list = ok(&a, "/supply-list", json!({})).await;
    let rows = list["actions"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["kind"], "cut");
    assert_eq!(rows[0]["amount"], -100);
    assert_eq!(rows[1]["kind"], "pay");
    assert_eq!(rows[1]["amount"], 400);
    assert_eq!(rows[2]["kind"], "expiry");
    assert_eq!(rows[2]["qty"], 2);
    assert_eq!(rows[3]["kind"], "stock");
    assert_eq!(rows[3]["name"], "Café");
    assert_eq!(
        ok(&api(&db, "b", None), "/supply-list", json!({})).await["actions"],
        json!([])
    );
}

#[tokio::test]
async fn supplier_cost_flags_each_margin_breach_without_repricing_the_catalog() {
    let (_dir, db, _) = setup(0).await;
    let a = start(&db).await;
    let product = ok(&a, "/catalog", json!({})).await["products"][0].clone();
    ok(
        &a,
        "/retail",
        json!({"action":"configure","id":1,"version":product["version"],
        "retail":{"minMargin":20,"wholesalePrice":75,"wholesaleQty":3,
            "packs":[{"name":"Caja de cuatro","size":4,"price":260,"code":"p-4"}]}}),
    )
    .await;
    ok(&a, "/supply", draft()).await;
    let data = json!({"id":1,"version":1,"action":"receive","paid":140,"method":"Externo",
        "lines":[{"id":1,"qty":2,"cost":70}]});
    let r = ok(&a, "/supply", data).await;
    let line = &r["event"]["lines"][0];
    assert_eq!(line["marginDown"], true);
    assert_eq!(line["minMargin"], 20);
    assert_eq!(line["belowMargin"], json!(["Mayoreo", "Caja de cuatro"]));
    assert_eq!(
        ok(&a, "/catalog", json!({})).await["products"][0]["price"],
        100
    );
    let second = ok(
        &a,
        "/supply",
        json!({"id":1,"version":2,"action":"receive","paid":170,
        "method":"Externo","lines":[{"id":1,"qty":2,"cost":85}]}),
    )
    .await;
    assert_eq!(
        second["event"]["lines"][0]["belowMargin"][0],
        "Precio regular"
    );
}

#[tokio::test]
async fn partial_payments_are_serialized_and_intents_are_actor_scoped() {
    let (_dir, db, _) = setup(0).await;
    let a = start(&db).await;
    let manager = api(&db, "a", Some(&["finance", "inventory", "tills"]));
    let mut delivery = receipt(&today(&a).await);
    delivery["paid"] = json!(0);
    delivery["method"] = Value::Null;
    ok(&a, "/supply", draft()).await;
    ok(&a, "/supply", delivery).await;
    let pay = json!({"action":"pay","id":1,"version":2,"amount":320,"method":"Externo","requestId":"invoice-pay-intent"});
    let paid = ok(&a, "/supply", pay.clone()).await;
    call(&manager, "/supply", pay.clone(), 409).await;
    assert_eq!(
        ok(
            &manager,
            "/supply-list",
            json!({"attempt":"invoice-pay-intent"})
        )
        .await["found"],
        false
    );
    let mut invalid = pay.clone();
    invalid["amount"] = json!(250);
    call(&a, "/supply", invalid, 409).await;
    ok(
        &a,
        "/supply",
        json!({"action":"pay","id":1,"version":3,"amount":80,"method":"Externo"}),
    )
    .await;
    assert_eq!(ok(&a, "/supply", pay).await, paid);
    assert_eq!(ok(&a, "/supply-list", json!({})).await["payable"], 0);
    assert_eq!(
        ok(&a, "/supply-list", json!({"id":1})).await["events"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}
