//! Exercise the same commands used by Caja and the connected mobile app.
use super::*;

async fn start(owner: &Router, limit: i64) -> Value {
    ok(owner, "/credit", json!({"action":"enable","enabled":true})).await;
    ok(
        owner,
        "/credit",
        json!({"action":"create","name":"Lupita · esquina","limit":limit}),
    )
    .await["account"]
        .clone()
}

async fn list(app: &Router) -> Value {
    ok(app, "/credit-list", json!({})).await
}
async fn detail(app: &Router) -> Value {
    ok(app, "/credit-list", json!({"id":1})).await
}
async fn cash(app: &Router) -> Value {
    ok(app, "/registers", json!({})).await["boxes"][0]["cash"].clone()
}

fn draft(qty: i64, initial: i64, version: i64, day: &Value) -> Value {
    let mut data = sale(qty);
    data["payments"] = json!({"Efectivo":initial});
    data["received"] = json!(initial);
    data["credit"] = json!({"id":1,"version":version,"due":day});
    data
}
fn pay(amount: i64, version: i64) -> Value {
    json!({"action":"pay","id":1,"version":version,"amount":amount,"box":"Caja","shiftId":"shift-001"})
}
fn ret(ticket: &Value, qty: i64, outstanding: i64) -> Value {
    json!({"box":"Caja","shiftId":"shift-001","ref":ticket["ref"],"expectedOutstanding":outstanding,"lines":[{"id":1,"qty":qty}]})
}
async fn report(db: &Database, path: &str) -> Value {
    let scope = Scope {
        tenant: "shop".into(),
        branch: "a".into(),
        role: "owner".into(),
        user: "owner".into(),
        permissions: None,
    };
    let resp = crate::operations::routes()
        .layer(Extension(scope))
        .with_state(db.clone())
        .oneshot(Request::get(path).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    serde_json::from_slice(&to_bytes(resp.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
async fn counter_reports_follow_the_seller_and_the_collector_on_different_days() {
    let (dir, db, owner) = setup(50).await;
    start(&owner, 5000).await;
    let seller = employee(&db, "cashier", "seller", &["sell", "credit"]);
    let collector = employee(&db, "cashier", "collector", &["sell", "credit"]);
    let today = list(&owner).await["today"].clone();
    let ticket = ok(&seller, "/sales", draft(30, 500, 1, &today)).await;
    ok(&collector, "/credit", pay(800, 2)).await;
    ok(&owner, "/refunds", ret(&ticket, 5, 1700)).await;
    let report = ok(&owner, "/cash-list", json!({})).await;
    let summary = &report["summary"];
    assert_eq!(summary["sold"], 2500);
    assert_eq!(summary["collected"], 1300);
    assert_eq!(summary["balance"], 1200);
    assert_eq!(summary["charged"], 2500);
    assert_eq!(summary["paid"], 800);
    // Simulate a v7 shop with this same ticket, deposit, payment and refund.
    // Old receipts have no reliable actor and must not be attributed to the seller.
    let old = dir.path().join("legacy.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &old).unwrap();
    {
        let c = rusqlite::Connection::open(&old).unwrap();
        c.execute_batch(crate::db::LEGACY_FIXTURE).unwrap();
        c.pragma_update(None, "user_version", 7).unwrap();
    }
    for _ in 0..2 {
        let migrated = Database::open(&old).unwrap();
        let legacy = client(&migrated, "a", "owner");
        assert_eq!(
            &ok(&legacy, "/cash-list", json!({})).await["summary"],
            summary
        );
        let sold = ok(&legacy, "/cash-list", json!({"actor":"seller"})).await;
        assert_eq!(sold["summary"]["sold"], 3000);
        assert_eq!(sold["summary"]["collected"], 0);
        assert_eq!(sold["partialAttribution"], true);
    }
    let yesterday:String=db.write.run(|c| {
        c.execute_batch("UPDATE credit_debts SET due=date(due,'-2 days');
            UPDATE credit_events SET at=unixepoch('now','localtime','start of day','utc')*1000-1000 WHERE kind='Cargo';
            UPDATE counter_flow SET at=(SELECT at FROM credit_events WHERE kind='Cargo') WHERE actor='seller';")?;
        Ok(c.query_row("SELECT date('now','localtime','-1 day')",[],|r|r.get(0))?)
    }).await.unwrap();
    let previous = ok(
        &owner,
        "/cash-list",
        json!({"from":yesterday,"to":yesterday,"actor":"seller","age":"week","box":"Caja"}),
    )
    .await;
    assert_eq!(previous["summary"]["balance"], 2500);
    assert_eq!(previous["summary"]["overdue"], 2500);
    assert_eq!(previous["summary"]["collected"], 500);
    assert_eq!(previous["summary"]["paid"], 0);
    let current = ok(
        &owner,
        "/cash-list",
        json!({"actor":"seller","age":"current"}),
    )
    .await;
    assert_eq!(current["summary"]["balance"], 0);
    let week = ok(&owner, "/cash-list", json!({"actor":"seller","age":"week"})).await;
    assert_eq!(week["summary"]["balance"], 1200);
    assert_eq!(week["summary"]["collected"], 0);
    let paid = ok(&owner, "/cash-list", json!({"actor":"collector"})).await;
    assert_eq!(paid["summary"]["balance"], 0);
    assert_eq!(paid["summary"]["paid"], 800);
    assert_eq!(paid["summary"]["cash"], 800);
    assert_eq!(paid["summary"]["sold"], 0);
    assert_eq!(paid["partialAttribution"], false);
}

#[tokio::test]
async fn no_phone_partial_credit_refunds_and_drawer_match() {
    let (_dir, db, app) = setup(120).await;
    let customer = start(&app, 10000).await;
    assert_eq!(customer["linked"], false);
    let today = list(&app).await["today"].clone();
    let mut input = draft(120, 2000, 1, &today);
    input["requestId"] = json!("ticket-lupita");
    let ticket = ok(&app, "/sales", input.clone()).await;
    assert_eq!(ticket["method"], "Fiado");
    assert_eq!(ticket["credit"]["outstanding"], 10000);
    assert!(!ticket.to_string().contains("Lupita"));
    assert_eq!(cash(&app).await, 2000);
    assert_eq!(list(&app).await["chargedToday"], 10000);
    let mut payment = pay(4000, 2);
    payment["requestId"] = json!("abono-lupita");
    let (a, b) = tokio::join!(
        ok(&app, "/credit", payment.clone()),
        ok(&app, "/credit", payment)
    );
    assert_eq!(a, b);
    assert_eq!(a["account"]["balance"], 6000);
    assert_eq!(ok(&app, "/sales", input).await, ticket);
    for (id, result) in [("ticket-lupita", &ticket), ("abono-lupita", &a)] {
        assert_eq!(
            ok(&app, "/credit-list", json!({"attempt":id})).await["result"],
            *result
        );
    }
    assert_eq!(cash(&app).await, 6000);
    call(&app, "/refunds", ret(&ticket, 25, 10000), 409).await;
    let mut request = ret(&ticket, 25, 6000);
    request["requestId"] = json!("partial-return");
    let reply = ok(&app, "/refunds", request).await;
    assert_eq!(
        ok(&app, "/credit-list", json!({"attempt":"partial-return"})).await["result"],
        reply
    );
    assert_eq!(reply["refund"]["creditReduction"], 2500);
    assert_eq!(reply["refund"]["payments"], json!({}));
    assert_eq!(reply["sale"]["credit"]["outstanding"], 3500);
    assert_eq!(detail(&app).await["debts"][0]["outstanding"], 3500);
    let report1 = report(&db, "/insights?kind=dashboard&days=14").await;
    assert_eq!(report1["total"], 9500);
    assert_eq!(report1["payments"][0]["value"], 6000);
    assert_eq!(report1["payments"][4]["method"], "Fiado");
    assert_eq!(report1["payments"][4]["value"], 3500);
    let csv = ok(&app, "/export", json!({"kind":"sales"})).await;
    assert!(
        csv["csv"]
            .as_str()
            .unwrap()
            .contains("Fiado pendiente 35.00")
    );
    assert_eq!(
        report(&db, "/reconcile").await["expected"]["Efectivo"],
        6000
    );
    ok(&app, "/credit", pay(3500, 4)).await;
    assert_eq!(cash(&app).await, 9500);
    assert_eq!(list(&app).await["paidToday"], 7500);
    let reply = ok(&app, "/refunds", ret(&ticket, 10, 0)).await;
    assert_eq!(reply["refund"]["payments"]["Efectivo"], 1000);
    assert_eq!(cash(&app).await, 8500);
    assert_eq!(
        report(&db, "/reconcile").await["expected"]["Efectivo"],
        8500
    );
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 35);
    assert_eq!(detail(&app).await["debts"], json!([]));
    ok(&app, "/refunds", ret(&ticket, 85, 0)).await;
    assert_eq!(cash(&app).await, 0);
    assert_eq!(report(&db, "/reconcile").await["expected"]["Efectivo"], 0);
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 120);
}

#[tokio::test]
async fn branch_permissions_freeze_and_stale_clients() {
    let (_dir, db, app) = setup(32).await;
    assert_eq!(list(&app).await["enabled"], false);
    start(&app, 1000).await;
    let other = client(&db, "b", "owner");
    let unpaid = list(&other).await;
    assert_eq!(unpaid["enabled"], false);
    assert_eq!(unpaid["accounts"], json!([]));
    call(&other, "/credit-list", json!({"id":1}), 404).await;
    call(&other, "/credit", pay(10, 1), 404).await;
    let today = list(&app).await["today"].clone();
    let mut src = draft(10, 0, 1, &today);
    src["requestId"] = json!("sale-by-seller");
    for role in ["manager", "cashier"] {
        let emp = client(&db, "a", role);
        call(&emp, "/credit-list", json!({}), 403).await;
        call(&emp, "/sales", src.clone(), 403).await;
    }
    let cashier = employee(&db, "cashier", "seller", &["credit", "sell"]);
    let reader = employee(&db, "cashier", "reader", &["credit"]);
    assert!(list(&reader).await.get("paidToday").is_none());
    call(&reader, "/sales", src.clone(), 403).await;
    call(&reader, "/credit", pay(10, 1), 403).await;
    for action in [
        "enable",
        "create",
        "update",
        "unlink",
        "invite",
        "adjust",
        "reschedule",
        "reverse",
    ] {
        call(&cashier, "/credit", json!({"action":action}), 403).await;
    }
    call(&cashier, "/sales", draft(11, 0, 1, &today), 409).await;
    call(
        &cashier,
        "/sales",
        draft(10, 0, 1, &json!("2000-01-01")),
        400,
    )
    .await;
    let mut mixed = src.clone();
    mixed["payments"] = json!({"Tarjeta":1000});
    call(&cashier, "/sales", mixed, 400).await;
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 32);
    let ticket = ok(&cashier, "/sales", src).await;
    assert_eq!(cash(&app).await, 0);
    assert_eq!(
        ok(
            &cashier,
            "/credit-list",
            json!({"attempt":"sale-by-seller"})
        )
        .await["result"],
        ticket
    );
    assert_eq!(
        ok(&app, "/credit-list", json!({"attempt":"sale-by-seller"})).await["found"],
        false
    );
    assert_eq!(detail(&cashier).await["events"][0]["actor"], "");
    assert_eq!(detail(&app).await["events"][0]["actor"], "seller");
    let mut block =
        json!({"action":"update","id":1,"version":2,"name":"Lupita","limit":999,"blocked":true});
    call(&app, "/credit", block.clone(), 409).await;
    block["limit"] = json!(2000);
    ok(&app, "/credit", block).await;
    call(&cashier, "/sales", draft(1, 0, 3, &today), 409).await;
    ok(&app, "/credit", json!({"action":"enable","enabled":false})).await;
    call(&cashier, "/sales", draft(1, 0, 3, &today), 403).await;
    let mut old_shift = pay(100, 3);
    old_shift["shiftId"] = json!("shift-002");
    call(&cashier, "/credit", old_shift, 409).await;
    call(&cashier, "/credit", pay(1001, 3), 409).await;
    call(&cashier, "/credit", pay(1, 2), 409).await;
    assert_eq!(cash(&app).await, 0);
    assert_eq!(detail(&app).await["events"].as_array().unwrap().len(), 1);
    ok(&cashier, "/credit", pay(500, 3)).await;
    assert_eq!(cash(&app).await, 500);
    assert_eq!(list(&app).await["balance"], 500);
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 22);
}

#[tokio::test]
async fn allocation_by_due_date_reversal_write_off_and_cash_ceiling() {
    let (dir, db, app) = setup(40).await;
    start(&app, 3000).await;
    let day = list(&app).await["today"].clone();
    let tomorrow: String = db
        .read
        .run(|c| Ok(c.query_row("SELECT date('now','localtime','+1 day')", [], |r| r.get(0))?))
        .await
        .unwrap();
    let a = ok(&app, "/sales", draft(10, 0, 1, &day)).await;
    let b = ok(&app, "/sales", draft(10, 200, 2, &day)).await;
    let change = json!({"action":"reschedule","id":1,"version":3,"ticket":a["id"],"due":tomorrow,"note":"Pasará mañana"});
    let change = ok(&app, "/credit", change).await;
    assert_eq!(change["events"][0]["kind"], "Plazo");
    assert_eq!(change["events"][0]["amount"], 0);
    assert_eq!(detail(&app).await["debts"][0]["ticket"], b["id"]);
    let payment = ok(&app, "/credit", pay(900, 4)).await;
    assert_eq!(payment["events"][1]["ticket"], b["id"]);
    assert_eq!(payment["events"][1]["amount"], -800);
    assert_eq!(payment["events"][0]["amount"], -100);
    assert_eq!(payment["account"]["balance"], 900);
    assert_eq!(cash(&app).await, 1100);
    let mut undo = json!({"action":"reverse","id":1,"version":6,"event":payment["events"][1]["id"],"note":"Cambio incorrecto","box":"Caja","shiftId":"shift-001"});
    call(&app, "/credit", undo.clone(), 409).await;
    undo["event"] = payment["events"][0]["id"].clone();
    let corrected = ok(&app, "/credit", undo.clone()).await;
    assert_eq!(corrected["account"]["balance"], 1000);
    assert_eq!(cash(&app).await, 1000);
    undo["version"] = json!(7);
    call(&app, "/credit", undo, 409).await;
    let mut p = pay(200, 7);
    p["ticket"] = a["id"].clone();
    ok(&app, "/credit", p).await;
    let mut waiver =
        json!({"action":"adjust","id":1,"version":8,"ticket":a["id"],"amount":300,"note":""});
    call(&app, "/credit", waiver.clone(), 400).await;
    waiver["note"] = json!("Acuerdo con la tienda");
    ok(&app, "/credit", waiver).await;
    assert_eq!(list(&app).await["balance"], 500);
    assert_eq!(list(&app).await["paidToday"], 1000);
    let refund = ok(&app, "/refunds", ret(&a, 9, 500)).await;
    assert_eq!(refund["refund"]["creditReduction"], 800);
    assert_eq!(refund["refund"]["waivedReduction"], 300);
    assert_eq!(refund["refund"]["payments"]["Efectivo"], 100);
    assert_eq!(list(&app).await["balance"], 0);
    assert_eq!(cash(&app).await, 1100);
    assert_eq!(
        report(&db, "/reconcile").await["expected"]["Efectivo"],
        1100
    );
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn two_tills_one_account_and_one_hundred_retries() {
    let (_dir, db, app) = setup(60).await;
    let a = start(&app, 1000).await;
    let other = start(&app, 1000).await;
    assert_eq!(a["name"], other["name"]);
    assert_ne!(a["id"], other["id"]);
    ok(
        &app,
        "/tills",
        json!({"action":"open","box":"Caja 2","amount":0,"shiftId":"shift-002"}),
    )
    .await;
    let day = list(&app).await["today"].clone();
    let mut left = draft(9, 0, 1, &day);
    left["requestId"] = json!("first-box");
    let mut right = left.clone();
    right["requestId"] = json!("second-box");
    right["box"] = json!("Caja 2");
    right["shiftId"] = json!("shift-002");
    let request = |data: &Value| {
        Request::post("/sales")
            .header("Content-Type", "application/json")
            .body(Body::from(data.to_string()))
            .unwrap()
    };
    let (x, y) = tokio::join!(
        app.clone().oneshot(request(&left)),
        app.clone().oneshot(request(&right))
    );
    let winner = match (x.unwrap().status().as_u16(), y.unwrap().status().as_u16()) {
        (200, 409) => left,
        (409, 200) => right,
        other => panic!("unexpected statuses {other:?}"),
    };
    let mut retries = tokio::task::JoinSet::new();
    for _ in 0..100 {
        let app = app.clone();
        let repeat = request(&winner);
        retries.spawn(async move { app.oneshot(repeat).await.unwrap() });
    }
    let mut busy = 0;
    while let Some(retry) = retries.join_next().await {
        let reply = retry.unwrap();
        if reply.status() == 503 {
            // The bounded worker queue rejects excess load. Replay the same
            // intent once those operations have finished, just like a client.
            busy += 1;
            continue;
        }
        assert_eq!(reply.status(), 200);
        let data: Value =
            serde_json::from_slice(&to_bytes(reply.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(data["credit"]["outstanding"], 900);
    }
    for _ in 0..busy {
        assert_eq!(
            ok(&app, "/sales", winner.clone()).await["credit"]["outstanding"],
            900
        );
    }
    let mut p = pay(900, 2);
    if winner["box"] == "Caja" {
        p["box"] = json!("Caja 2");
        p["shiftId"] = json!("shift-002");
    }
    let staff = employee(&db, "cashier", "cajero", &["sell", "credit"]);
    ok(&staff, "/credit", p).await;
    let summary = list(&app).await;
    assert_eq!(summary["balance"], 0);
    assert_eq!(summary["chargedToday"], 900);
    assert_eq!(summary["paidToday"], 900);
    assert_eq!(summary["breakdown"][0]["actor"], "cajero");
    assert_eq!(summary["breakdown"][0]["paid"], 900);
    assert_eq!(summary["accounts"][1]["version"], 1);
    assert!(summary["accounts"][0]["lastPayment"].is_number());
    assert_eq!(detail(&app).await["events"].as_array().unwrap().len(), 2);
    assert_eq!(ok(&app, "/summary", json!({})).await["units"], 51);
}

#[tokio::test]
async fn overdue_buckets_use_each_ticket_and_block_new_charges() {
    let (_dir, db, app) = setup(50).await;
    start(&app, 10000).await;
    let day = list(&app).await["today"].clone();
    for n in 1..=4 {
        ok(&app, "/sales", draft(n, 0, n, &day)).await;
    }
    // Move both projections back as if the server's business day advanced.
    db.write.run(|c|{
        c.execute_batch("UPDATE credit_debts SET due=date(due, CASE ticket WHEN 1 THEN '-31 days' WHEN 2 THEN '-8 days' WHEN 3 THEN '-7 days' ELSE '0 days' END);
            UPDATE pos_sales SET body=json_set(body,'$.credit.due',(SELECT due FROM credit_debts d WHERE d.ticket=pos_sales.id));")?;
        Ok(())
    }).await.unwrap();
    let book = list(&app).await;
    assert_eq!(
        book["aging"],
        json!({"current":400,"week":300,"month":200,"older":100})
    );
    assert_eq!(book["overdue"], 600);
    call(&app, "/sales", draft(1, 0, 5, &day), 409).await;
    ok(&app, "/credit", pay(600, 5)).await;
    assert_eq!(list(&app).await["overdue"], 0);
    ok(&app, "/sales", draft(1, 0, 8, &day)).await;
}

#[tokio::test]
async fn invite_is_revocable_not_replayable_and_scrubbed_on_backup() {
    let (dir, db, app) = setup(10).await;
    start(&app, 1000).await;
    let day = list(&app).await["today"].clone();
    ok(&app, "/sales", draft(5, 100, 1, &day)).await;
    let request = json!({"action":"invite","id":1,"version":2,"requestId":"wallet-invite"});
    let invite = ok(&app, "/credit", request.clone()).await;
    call(&app, "/credit", request, 409).await;
    assert_eq!(invite["code"].as_str().unwrap().len(), 12);
    assert_eq!(detail(&app).await["account"]["invitePending"], true);
    let path = dir.path().join("test.sqlite");
    let saved = dir.path().join("safe.sqlite");
    crate::db::backup(&path, &saved).unwrap();
    let journal: String = db
        .read
        .run(|c| {
            Ok(c.query_row(
                "SELECT result FROM pos_requests WHERE request_id='wallet-invite'",
                [],
                |r| r.get(0),
            )?)
        })
        .await
        .unwrap();
    assert!(!journal.contains(invite["code"].as_str().unwrap()));
    let clean = Connection::open(&saved).unwrap();
    assert_eq!(
        clean
            .query_row(
                "SELECT balance FROM credit_accounts WHERE invite IS NULL AND expires IS NULL",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        400
    );
    let revoked = ok(
        &app,
        "/credit",
        json!({"action":"unlink","id":1,"version":3}),
    )
    .await;
    assert_eq!(revoked["account"]["invitePending"], false);
    assert_eq!(revoked["account"]["balance"], 400);
    clean
        .execute("UPDATE credit_accounts SET balance=1", [])
        .unwrap();
    assert!(crate::db::verify(&saved).is_err());
}

#[tokio::test]
async fn paper_ledger_only_creates_receivables_and_cash_arrives_on_payment() {
    let (dir, db, owner) = setup(48).await;
    let day = list(&owner).await["today"].clone();
    let mut req = json!({"requestId":"old-book-page-44","action":"create","name":"Pepe","limit":1500,
        "opening":{"amount":1501,"note":"Libreta azul, hoja 44","due":day}});
    call(&owner, "/credit", req.clone(), 400).await;
    assert_eq!(list(&owner).await["accounts"], json!([]));
    req["opening"]["amount"] = json!(1200);
    let account = ok(&owner, "/credit", req.clone()).await;
    assert_eq!(account, ok(&owner, "/credit", req).await);
    assert_eq!(account["account"]["version"], 2);
    assert_eq!(account["events"][0]["kind"], "Apertura");
    assert_eq!(account["events"][0]["ticket"], -1);
    let book = list(&owner).await;
    assert_eq!(book["chargedToday"], 0);
    assert_eq!(book["paidToday"], 0);
    assert_eq!(book["balance"], 1200);
    assert_eq!(cash(&owner).await, 0);
    assert_eq!(ok(&owner, "/history", json!({})).await["sales"], json!([]));
    let staff = employee(&db, "cashier", "cajero", &["sell", "credit"]);
    assert_eq!(detail(&staff).await["events"][0]["note"], "");
    let mut p = pay(200, 2);
    p["ticket"] = json!(-1);
    let receipt = ok(&staff, "/credit", p).await;
    assert_eq!(receipt["account"]["balance"], 1000);
    assert_eq!(cash(&owner).await, 200);
    ok(&owner,"/credit",json!({"action":"adjust","ticket":-1,"amount":100,"id":1,"version":3,"note":"Corrección de la libreta"})).await;
    assert_eq!(detail(&owner).await["debts"][0]["waived"], 100);
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 48);
    assert_eq!(ok(&owner, "/summary", json!({})).await["total"], 0);
    assert_eq!(report(&db, "/reconcile").await["expected"]["Efectivo"], 200);
    ok(&owner, "/credit", json!({"action":"enable","enabled":true})).await;
    call(&owner, "/sales", draft(7, 0, 4, &day), 409).await;
    ok(&owner, "/sales", draft(6, 0, 4, &day)).await;
    let receipt = ok(&owner, "/credit", pay(1500, 5)).await;
    assert_eq!(receipt["events"][1]["ticket"], -1);
    assert_eq!(receipt["events"][0]["ticket"], 1);
    assert_eq!(list(&owner).await["balance"], 0);
    assert_eq!(cash(&owner).await, 1700);
    assert_eq!(ok(&owner, "/summary", json!({})).await["total"], 600);
    assert_eq!(
        report(&db, "/reconcile").await["expected"]["Efectivo"],
        1700
    );
    for (i, version) in [(0, 7), (1, 8)] {
        let event = receipt["events"][i]["id"].clone();
        assert_eq!(detail(&owner).await["reversible"], event);
        ok(
            &owner,
            "/credit",
            json!({"action":"reverse","event":event,
            "id":1,"version":version,"box":"Caja","shiftId":"shift-001","note":"Corrección"}),
        )
        .await;
    }
    assert!(detail(&owner).await["reversible"].is_null());
    assert_eq!(cash(&owner).await, 200);
    assert_eq!(list(&owner).await["balance"], 1500);
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn v6_upgrade_keeps_ordinary_sales_and_requires_opt_in() {
    let (dir, db, owner) = setup(6).await;
    let paid = ok(&owner, "/sales", sale(2)).await;
    let path = dir.path().join("test.sqlite");
    let legacy = dir.path().join("v6.sqlite");
    crate::db::backup(&path, &legacy).unwrap();
    Connection::open(&legacy)
        .unwrap()
        .execute_batch(crate::db::LEGACY_FIXTURE)
        .unwrap();
    Connection::open(&legacy)
        .unwrap()
        .execute_batch(
            "DROP TABLE credit_events; DROP TABLE credit_debts;
         DROP TABLE credit_accounts; DROP TABLE credit_settings; PRAGMA user_version=6;",
        )
        .unwrap();
    crate::db::verify(&legacy).unwrap();
    let updated = Database::open_existing(&legacy).unwrap();
    let owner = client(&updated, "a", "owner");
    assert_eq!(list(&owner).await["enabled"], false);
    assert_eq!(list(&owner).await["accounts"], json!([]));
    assert_eq!(
        ok(&owner, "/history", json!({"ref":paid["ref"]})).await,
        paid
    );
    assert_eq!(cash(&owner).await, 200);
    assert_eq!(
        report(&db, "/reconcile").await,
        report(&updated, "/reconcile").await
    );
    start(&owner, 500).await;
    let day = list(&owner).await["today"].clone();
    ok(&owner, "/sales", draft(2, 0, 1, &day)).await;
    assert_eq!(cash(&owner).await, 200);
    crate::db::verify(&legacy).unwrap();
}
