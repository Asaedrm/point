use super::*;

fn row(n: usize) -> Value {
    json!({"name":format!("Producto {n}"),"code":format!("00{n:08}"),"category":"Abarrotes","price":1500,"cost":950,"stock":2,"min":1})
}

async fn history(owner: &Router) -> Value {
    ok(owner, "/cash-list", json!({})).await
}
fn movement(kind: &str, amount: i64) -> Value {
    json!({"action":kind,"amount":amount,"box":"Caja","shiftId":"shift-001","concept":"Proveedor de pan","category":"Insumos"})
}
fn count(pieces: Value) -> Value {
    json!({"action":"count","box":"Caja","shiftId":"shift-001","pieces":pieces})
}

const WEIGHT_LABEL: &str = "2000042001254";
const AMOUNT_LABEL: &str = "2100042019997";

async fn scale_rule(app: &Router) -> Value {
    let product = ok(
        app,
        "/products",
        json!({"name":"Queso","category":"Comida","price":15990,"unit":"kg","stock":2000}),
    )
    .await;
    json!({"action":"configure","id":product["id"],"version":product["version"],"retail":{"plu":"00042"}})
}

async fn pack_rule(app: &Router, code: &str) -> Value {
    let product = ok(app, "/catalog", json!({"id":1})).await;
    json!({"action":"configure","id":1,"version":product["products"][0]["version"],
        "retail":{"packs":[{"name":"Paquete","price":500,"size":6,"code":code}]}})
}

#[tokio::test]
async fn plu_reserves_weight_and_amount_labels_across_product_pack_and_import() {
    let (_dir, db, owner) = setup(7).await;
    let other = client(&db, "b", "owner");
    let seller = client(&db, "a", "cashier");
    let request = json!({"action":"request","code":WEIGHT_LABEL});
    ok(&seller, "/counter", request.clone()).await;
    let rule = scale_rule(&owner).await;
    let saved = ok(&owner, "/retail", rule.clone()).await;
    let open = ok(&seller, "/counter-list", json!({})).await;
    assert_eq!(open["requests"], json!([]));
    call(&seller, "/counter", request, 409).await;
    for code in [WEIGHT_LABEL, AMOUNT_LABEL, "2000042001255"] {
        let mut item = row(1);
        item["code"] = json!(code);
        call(&owner, "/products", item.clone(), 409).await;
        call(&owner, "/retail", pack_rule(&owner, code).await, 409).await;
        let batch = json!({"action":"import","rows":[row(2),item]});
        let preview = ok(&owner, "/counter-list", batch.clone()).await;
        assert_eq!(preview["errors"][0]["row"], 2);
        call(&owner, "/counter", batch, 409).await;
        let source = ok(&other, "/products", item).await;
        let transfer = json!({"id":source["id"],"qty":1,"destination":"a"});
        call(&other, "/transfers", transfer, 409).await;
        let remaining = ok(&other, "/catalog", json!({"code":code})).await;
        assert_eq!(remaining["products"][0]["stock"], 2);
    }
    call(&owner, "/catalog", json!({"code":row(2)["code"]}), 404).await;
    // Adjacent PLU, ordinary prefix, short and nonnumeric codes remain usable.
    for code in [
        "2000043001254",
        "2200042001254",
        "200004200125",
        "200004200125X",
    ] {
        let mut item = row(3);
        item["code"] = json!(code);
        ok(&owner, "/products", item).await;
    }
    // Other branches and near matches cannot prevent editing the rule.
    let mut edited = rule;
    edited["version"] = saved["version"].clone();
    ok(&owner, "/retail", edited).await;
}

#[tokio::test]
async fn plu_cannot_shadow_an_existing_piece_or_pack_then_releases_on_removal() {
    let (_dir, _db, owner) = setup(7).await;
    let rule = scale_rule(&owner).await;
    let mut item = row(1);
    item["code"] = json!(WEIGHT_LABEL);
    let piece = ok(&owner, "/products", item).await;
    call(&owner, "/retail", rule.clone(), 409).await;
    let change = json!({"id":piece["id"],"version":piece["version"],"code":"Té"});
    let updated = ok(&owner, "/products", change).await;
    let pack = pack_rule(&owner, AMOUNT_LABEL).await;
    let saved = ok(&owner, "/retail", pack).await;
    call(&owner, "/retail", rule.clone(), 409).await;
    let remove = json!({"action":"configure","id":1,"version":saved["version"],"retail":{}});
    ok(&owner, "/retail", remove).await;
    let scale = ok(&owner, "/retail", rule).await;
    let change = json!({"id":piece["id"],"version":updated["version"],"code":AMOUNT_LABEL});
    call(&owner, "/products", change.clone(), 409).await;
    let remove =
        json!({"action":"configure","id":scale["id"],"version":scale["version"],"retail":{}});
    ok(&owner, "/retail", remove).await;
    ok(&owner, "/products", change).await;
}

#[tokio::test]
async fn counter_preflight_batch_of_500_and_safe_undo() {
    let (_dir, db, owner) = setup(7).await;
    let cashier = client(&db, "a", "cashier");
    let other = client(&db, "b", "owner");
    let mut code = row(0);
    code["code"] = json!("123456789012");
    let invalid = json!({"rows":[row(1),code,row(1),{"name":"Pan"}]});
    let checked = ok(&owner, "/counter-list", invalid.clone()).await;
    assert_eq!(checked["valid"], false);
    assert_eq!(checked["errors"][0]["row"], 2);
    assert_eq!(checked["errors"][2]["row"], 4);
    call(
        &owner,
        "/counter",
        json!({"action":"import","rows":invalid["rows"]}),
        409,
    )
    .await;
    let values: Vec<_> = (1..=500).map(row).collect();
    let upload = json!({"action":"import","rows":values,"requestId":"catalog-batch-001"});
    let preview = ok(&owner, "/counter-list", upload.clone()).await;
    assert_eq!(preview["valid"], true);
    assert_eq!(preview["count"], 500);
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 7);
    call(&cashier, "/counter", upload.clone(), 403).await;
    let import = ok(&owner, "/counter", upload.clone()).await;
    assert_eq!(ok(&owner, "/counter", upload.clone()).await, import);
    assert_eq!(
        ok(
            &owner,
            "/counter-list",
            json!({"attempt":"catalog-batch-001"})
        )
        .await["result"],
        import
    );
    let saved = ok(&owner, "/catalog", json!({"code":"0000000001"})).await;
    assert_eq!(saved["products"][0]["code"], "0000000001");
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 1007);
    let reversal = json!({"action":"undo","id":import["id"]});
    call(&other, "/counter", reversal.clone(), 409).await;
    assert_eq!(ok(&owner, "/counter", reversal.clone()).await["count"], 500);
    call(&owner, "/counter", reversal, 409).await;
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 7);
    let second = ok(
        &owner,
        "/counter",
        json!({"action":"import","rows":[row(1),row(2)]}),
    )
    .await;
    let active = ok(&owner, "/catalog", json!({"code":"0000000001"})).await;
    let p = active["products"][0]["id"].clone();
    let mut purchase = sale(1);
    purchase["lines"][0]["id"] = p;
    purchase["lines"][0]["price"] = json!(1500);
    purchase["payments"]["Efectivo"] = json!(1500);
    purchase["received"] = json!(1500);
    ok(&cashier, "/sales", purchase).await;
    call(
        &owner,
        "/counter",
        json!({"action":"undo","id":second["id"]}),
        409,
    )
    .await;
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 10);
}

#[tokio::test]
async fn counter_request_deduplicates_and_is_scoped_until_product_created() {
    let (_dir, db, owner) = setup(7).await;
    let seller = client(&db, "a", "cashier");
    let other = client(&db, "b", "owner");
    let request = json!({"action":"request","code":"0333333333333"});
    let r = ok(&seller, "/counter", request.clone()).await;
    assert_eq!(
        r["id"],
        ok(
            &seller,
            "/counter",
            json!({"action":"request","code":"333333333333"})
        )
        .await["id"]
    );
    let open = ok(&owner, "/counter-list", json!({})).await;
    assert_eq!(open["requests"].as_array().unwrap().len(), 1);
    assert_eq!(
        ok(&other, "/counter-list", json!({})).await["requests"],
        json!([])
    );
    call(
        &seller,
        "/counter",
        json!({"action":"dismiss","id":r["id"]}),
        403,
    )
    .await;
    let mut product = row(1);
    product["code"] = r["code"].clone();
    let batch = ok(
        &owner,
        "/counter",
        json!({"action":"import","rows":[product]}),
    )
    .await;
    assert_eq!(
        ok(&owner, "/counter-list", json!({})).await["requests"],
        json!([])
    );
    ok(
        &owner,
        "/counter",
        json!({"action":"undo","id":batch["id"]}),
    )
    .await;
    assert_eq!(
        ok(&owner, "/counter-list", json!({})).await["requests"],
        open["requests"]
    );
    ok(&other, "/counter", request.clone()).await;
    let product = ok(&owner, "/products", product).await;
    ok(
        &owner,
        "/transfers",
        json!({"destination":"b","id":product["id"],"qty":1}),
    )
    .await;
    assert_eq!(
        ok(&other, "/counter-list", json!({})).await["requests"],
        json!([])
    );
    assert_eq!(
        ok(&owner, "/counter-list", json!({})).await["requests"],
        json!([])
    );
    call(&seller, "/counter", request, 409).await;
}

#[tokio::test]
async fn counter_expense_once_withdrawal_separate_blind_recount_and_owner_report() {
    let (dir, db, owner) = setup(30).await;
    call(&owner, "/cash-list", json!({"to":"9999-12-31"}), 400).await;
    let clerk = employee(&db, "cashier", "turno", &["tills", "sell"]);
    let second = employee(&db, "cashier", "relevo", &["tills"]);
    call(&clerk, "/cash", movement("expense", 80), 403).await;
    let mut incoming = movement("in", 10000);
    incoming["requestId"] = json!("cash-entry-001");
    ok(&clerk, "/cash", incoming).await;
    assert_eq!(
        ok(&clerk, "/cash-list", json!({"attempt":"cash-entry-001"})).await["found"],
        true
    );
    assert_eq!(
        ok(&second, "/cash-list", json!({"attempt":"cash-entry-001"})).await["found"],
        false
    );
    let mut expense = movement("expense", 8000);
    expense["requestId"] = json!("cash-expense-001");
    let (a, b) = tokio::join!(
        ok(&owner, "/cash", expense.clone()),
        ok(&owner, "/cash", expense)
    );
    assert_eq!(a, b);
    assert_eq!(a["kind"], "expense");
    assert_eq!(a["concept"], "Proveedor de pan");
    call(&clerk, "/cash", movement("out", 2501), 409).await;
    ok(&clerk, "/cash", movement("out", 500)).await;
    ok(&clerk, "/sales", sale(3)).await;
    let rows = history(&owner).await;
    assert_eq!(rows["movements"].as_array().unwrap().len(), 3);
    assert_eq!(rows["summary"]["expenses"], 8000);
    assert_eq!(rows["summary"]["incoming"], 10000);
    assert_eq!(rows["summary"]["outgoing"], 500);
    assert_eq!(rows["summary"]["collected"], 300);
    let costs:(i64,i64)=db.read.run(|c|Ok(c.query_row(
        "SELECT count(*),sum(body->>'amount') FROM op_documents WHERE kind='expenses' AND body->>'source'='Caja'",[],|r|Ok((r.get(0)?,r.get(1)?)))?)).await.unwrap();
    assert_eq!(costs, (1, 8000));
    assert!(history(&clerk).await.get("summary").is_none());
    call(&clerk, "/cash-list", json!({"actor":"turno"}), 403).await;
    let filtered = ok(&owner, "/cash-list", json!({"actor":"turno","box":"Caja"})).await;
    assert_eq!(filtered["movements"].as_array().unwrap().len(), 2);
    assert_eq!(filtered["summary"]["expenses"], 0);
    assert_eq!(filtered["summary"]["sold"], 300);
    assert_eq!(
        history(&client(&db, "b", "owner")).await["summary"]["sold"],
        0
    );
    call(&clerk, "/cash", count(json!({"100":-1})), 400).await;
    call(&clerk, "/cash", count(json!({"300":2})), 400).await;
    let wrong = count(json!({"2000":1}));
    let first = ok(&clerk, "/cash", wrong.clone()).await;
    assert_eq!(first["recount"], true);
    assert!(first.get("expected").is_none());
    assert!(first.get("difference").is_none());
    assert!(
        ok(&clerk, "/registers", json!({})).await["boxes"][0]
            .get("cash")
            .is_none()
    );
    assert_eq!(
        ok(&clerk, "/cash-list", json!({"box":"Caja"})).await["firstId"],
        first["id"]
    );
    let pending = ok(&second, "/cash-list", json!({"box":"Caja"})).await;
    assert!(pending["firstId"].is_null());
    assert_eq!(pending["pendingFirst"], true);
    call(&owner, "/cash", wrong, 409).await;
    call(
        &owner,
        "/tills",
        json!({"action":"close","amount":2000,"box":"Caja","shiftId":"shift-001"}),
        409,
    )
    .await;
    let mut final_count = count(json!({"2000":1,"100":2}));
    final_count["firstId"] = first["id"].clone();
    final_count["requestId"] = json!("cash-close-002");
    call(&second, "/cash", final_count.clone(), 409).await;
    let closed = ok(&clerk, "/cash", final_count.clone()).await;
    assert_eq!(closed["expected"], 2300);
    assert_eq!(closed["difference"], -100);
    assert_eq!(closed["firstCount"], 2000);
    assert_eq!(closed["count"], 2200);
    assert_eq!(closed, ok(&clerk, "/cash", final_count).await);
    let log = history(&owner).await;
    assert_eq!(
        ok(&second, "/registers", json!({})).await["cuts"],
        json!([])
    );
    assert_eq!(
        ok(&clerk, "/registers", json!({})).await["cuts"][0]["id"],
        closed["id"]
    );
    assert_eq!(log["cuts"][0]["firstPieces"]["2000"], 1);
    assert_eq!(log["cuts"][0]["pieces"]["100"], 2);
    assert_eq!(log["summary"]["difference"], -100);
    assert!(
        db.read
            .run(|c| Ok(c
                .prepare("SELECT 1 FROM audit_log WHERE action='cash.difference'")?
                .exists([])?))
            .await
            .unwrap()
    );
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
    let copy = dir.path().join("check.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &copy).unwrap();
    let saved = rusqlite::Connection::open(&copy).unwrap();
    saved
        .execute("UPDATE counter_counts SET second='{}'", [])
        .unwrap();
    assert!(crate::db::verify(&copy).is_err());
}

#[tokio::test]
async fn counter_protects_batches_referenced_by_supplier_orders_and_quotes() {
    for kind in ["purchases", "quotes"] {
        let (_dir, db, owner) = setup(10).await;
        let batch = ok(
            &owner,
            "/counter",
            json!({"action":"import","rows":[row(1),row(2)]}),
        )
        .await;
        db.write.run(move |c| {
            let doc = json!({"status":"Pendiente","until":"2099-01-01","lines":[{"id":3,"qty":2}]});
            c.execute("INSERT INTO op_documents(tenant,branch,kind,id,at,body) VALUES('shop','a',?,1,1,?)",params![kind,doc.to_string()])?;
            Ok(())
        }).await.unwrap();
        call(
            &owner,
            "/counter",
            json!({"action":"undo","id":batch["id"]}),
            409,
        )
        .await;
        assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 14);
    }
}

#[tokio::test]
async fn counter_sale_invalidates_old_recount_before_new_close() {
    let (_dir, _db, owner) = setup(2).await;
    let first = ok(&owner, "/cash", count(json!({}))).await;
    ok(&owner, "/sales", sale(1)).await;
    let mut stale = count(json!({"100":5}));
    stale["firstId"] = first["id"].clone();
    call(&owner, "/cash", stale, 409).await;
    let close = ok(&owner, "/cash", count(json!({"500":1,"100":1}))).await;
    assert_eq!(close["difference"], 0);
    assert_eq!(close["recount"], false);
}

#[tokio::test]
async fn counter_drawer_one_time_same_shift_actor_and_positive_cash() {
    let (_dir, db, owner) = setup(8).await;
    let clerk = client(&db, "a", "cashier");
    let a = ok(&clerk, "/sales", sale(1)).await;
    let v = json!({"box":"Caja","shiftId":"shift-001","ticket":a["id"]});
    call(&owner, "/drawer", v.clone(), 409).await;
    assert_eq!(ok(&clerk, "/drawer", v.clone()).await["reserved"], true);
    call(&clerk, "/drawer", v, 409).await;
    let b = ok(&clerk, "/sales", sale(2)).await;
    ok(
        &owner,
        "/refunds",
        json!({"box":"Caja","shiftId":"shift-001","ref":b["ref"],"lines":[{"id":1,"qty":1}]}),
    )
    .await;
    call(
        &clerk,
        "/drawer",
        json!({"box":"Caja","shiftId":"shift-001","ticket":b["id"]}),
        409,
    )
    .await;
    let mut card = sale(1);
    card["payments"] = json!({"Tarjeta":100});
    let t = ok(&owner, "/sales", card).await;
    call(
        &owner,
        "/drawer",
        json!({"box":"Caja","shiftId":"shift-001","ticket":t["id"]}),
        409,
    )
    .await;
    let last = ok(&clerk, "/sales", sale(1)).await;
    ok(&owner, "/cash", count(json!({"100":8}))).await;
    ok(
        &owner,
        "/tills",
        json!({"action":"open","box":"Caja","amount":800,"shiftId":"shift-002"}),
    )
    .await;
    call(
        &clerk,
        "/drawer",
        json!({"box":"Caja","shiftId":"shift-002","ticket":last["id"]}),
        409,
    )
    .await;
}
