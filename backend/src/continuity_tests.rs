use super::*;

const DEVICE: &str = "12345678123456781234567812345678";
const OTHER: &str = "87654321876543218765432187654321";
fn external(method: &str, code: &str) -> Value {
    let mut t = sale(2);
    t["payments"] = json!({(method):200});
    t["external"] = json!({"reference":code,"verified":true});
    t
}
async fn account(owner: &Router, name: &str) -> Value {
    ok(
        owner,
        "/credit",
        json!({"action":"create","name":name,"limit":1000}),
    )
    .await["account"]
        .clone()
}
async fn detail(owner: &Router) -> Value {
    ok(owner, "/credit-list", json!({"id":1})).await
}
fn reserve(today: &Value, account: i64, device: &str) -> Value {
    json!({"action":"reserve","account":account,"version":1,"amount":800,"box":"Caja",
        "shiftId":"shift-001","device":device,"due":today})
}
fn spend(res: &Value, seq: i64, n: i64) -> Value {
    let mut v = sale(n);
    v["payments"] = json!({"Efectivo":0});
    v["received"] = json!(0);
    v["credit"] = json!({"id":1,"due":res["reservation"]["due"],"reservation":res["id"],
        "device":DEVICE,"seq":seq,"createdAt":res["now"]});
    v
}

#[tokio::test]
async fn upgrade_v8_and_restore_preserve_both_counters_and_unsettled_offline_credit() {
    let (dir, _, owner) = setup(50).await;
    let first = ok(&owner, "/sales", sale(2)).await;
    ok(&owner, "/credit", json!({"action":"enable","enabled":true})).await;
    account(&owner, "Marta").await;
    account(&owner, "Manuel").await;
    let old = dir.path().join("v8.sqlite");
    crate::db::backup(&dir.path().join("test.sqlite"), &old).unwrap();
    {
        let c = rusqlite::Connection::open(&old).unwrap();
        let (v9, _) = crate::db::LEGACY_FIXTURE
            .split_once("DROP TABLE counter_settings")
            .unwrap();
        c.execute_batch(v9).unwrap();
        c.pragma_update(None, "user_version", 8).unwrap();
    }
    crate::db::verify(&old).unwrap();
    let upgraded = Database::open(&old).unwrap();
    let app = client(&upgraded, "a", "owner");
    assert_eq!(
        ok(&app, "/history", json!({})).await["sales"][0]["ref"],
        first["ref"]
    );
    assert_eq!(
        ok(&app, "/cash-list", json!({})).await["summary"]["sold"],
        200
    );
    let today = detail(&app).await["today"].clone();
    let mut a = reserve(&today, 1, DEVICE);
    let mut b = reserve(&today, 2, OTHER);
    a["requestId"] = json!("reserve-1");
    b["requestId"] = json!("reserve-2");
    let grant = ok(&app, "/continuity", a).await;
    let mut sale = spend(&grant, 1, 2);
    sale["requestId"] = json!("provisional-01");
    let ticket = ok(&app, "/sales", sale.clone()).await;
    let copy = dir.path().join("restore.sqlite");
    crate::db::backup(&old, &copy).unwrap();
    let restored = Database::open(&copy).unwrap();
    let reopened = client(&restored, "a", "owner");
    call(&reopened, "/continuity", b, 409).await;
    assert_eq!(ok(&reopened, "/sales", sale).await, ticket);
    assert_eq!(detail(&reopened).await["account"]["reserved"], 600);
    ok(&reopened, "/sales", spend(&grant, 2, 3)).await;
    assert_eq!(detail(&reopened).await["account"]["balance"], 500);
    assert_eq!(ok(&reopened, "/summary", json!({})).await["units"], 43);
    crate::db::verify(&copy).unwrap();
    restored
        .write
        .run(|c| {
            c.execute("UPDATE credit_reservations SET remaining=remaining+1", [])?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(crate::db::verify(&copy).is_err());
}

#[tokio::test]
async fn grant_expires_without_releasing_late_receipts_and_fences_other_devices() {
    let (_dir, db, owner) = setup(30).await;
    ok(&owner, "/credit", json!({"action":"enable","enabled":true})).await;
    account(&owner, "Luz").await;
    account(&owner, "Eloísa").await;
    let today = detail(&owner).await["today"].clone();
    let a = reserve(&today, 1, DEVICE);
    let b = reserve(&today, 2, OTHER);
    let post = |v: Value| {
        let app = owner.clone();
        async move {
            let mut data = v;
            data["requestId"] = json!(Uuid::new_v4().simple().to_string());
            app.oneshot(
                Request::post("/continuity")
                    .header("Content-Type", "application/json")
                    .body(Body::from(data.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
            .as_u16()
        }
    };
    let (left, right) = tokio::join!(post(a), post(b));
    assert!(matches!((left, right), (200, 409) | (409, 200)));
    let grant =
        ok(&owner, "/continuity-list", json!({"device":DEVICE})).await["reservations"][0].clone();
    let (secret, other, second) = if left == 200 {
        (DEVICE, OTHER, 2)
    } else {
        (OTHER, DEVICE, 1)
    };
    let start = now_ms() - 5 * 60 * 60 * 1000;
    db.write
        .run(move |c| {
            c.execute(
                "UPDATE credit_reservations SET created=?,expires=?",
                params![start, start + 4 * 60 * 60 * 1000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    call(&owner, "/continuity", reserve(&today, second, other), 409).await;
    let mut offline = spend(
        &json!({"id":grant["id"],"reservation":grant,"now":now_ms()}),
        1,
        2,
    );
    offline["credit"]["id"] = grant["account"].clone();
    offline["credit"]["device"] = json!(secret);
    call(&owner, "/sales", offline.clone(), 409).await;
    offline["credit"]["createdAt"] = json!(start + 100);
    ok(&owner, "/sales", offline).await;
    ok(
        &owner,
        "/continuity",
        json!({"action":"release","id":grant["id"],"next":2,"device":secret}),
    )
    .await;
    ok(&owner, "/continuity", reserve(&today, second, other)).await;
}

#[tokio::test]
async fn external_deposits_are_verified_unique_and_reconciled_only_once() {
    let (dir, db, owner) = setup(20).await;
    let clerk = employee(&db, "cashier", "juan", &["sell"]);
    let other = employee(&db, "cashier", "paco", &["sell"]);
    let finance = employee(&db, "manager", "rosa", &["finance"]);
    let mut transfer = external("Transferencia", "000-ABC");
    transfer["requestId"] = json!("transfer-prueba-01");
    transfer["external"]["verified"] = json!(false);
    call(&clerk, "/sales", transfer.clone(), 400).await;
    transfer["external"]["verified"] = json!(true);
    let (a, b) = tokio::join!(
        ok(&clerk, "/sales", transfer.clone()),
        ok(&clerk, "/sales", transfer)
    );
    assert_eq!(a, b);
    assert_eq!(a["external"]["method"], "Transferencia");
    let lookup = json!({"attempt":"transfer-prueba-01"});
    assert_eq!(
        ok(&other, "/continuity-list", lookup.clone()).await["found"],
        false
    );
    assert_eq!(ok(&clerk, "/continuity-list", lookup).await["result"], a);
    call(&other, "/sales", external("Tarjeta", "000-abc"), 409).await;
    call(&other, "/sales", external("Efectivo", "folio123"), 400).await;
    let card = ok(&other, "/sales", external("Tarjeta", "FOLIO-123")).await;
    assert_eq!(
        ok(&clerk, "/continuity-list", json!({})).await["external"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 16);
    assert_eq!(
        ok(&owner, "/registers", json!({})).await["boxes"][0]["cash"],
        0
    );
    let rows = json!([{"method":"Transferencia","reference":"000-abc","amount":200},
        {"method":"Tarjeta","reference":"FOLIO-123","amount":200}]);
    let mut batch = json!({"requestId":"match-prueba-001","action":"match","rows":rows});
    call(&clerk, "/continuity", batch.clone(), 403).await;
    batch["rows"][1]["amount"] = json!(201);
    assert_eq!(
        ok(&finance, "/continuity-list", batch.clone()).await["errors"][0]["row"],
        2
    );
    call(&finance, "/continuity", batch.clone(), 409).await;
    batch["rows"] = rows;
    let preview = ok(&finance, "/continuity-list", batch.clone()).await;
    assert_eq!(preview["tickets"], json!([a["id"], card["id"]]));
    assert_eq!(preview["total"], 400);
    let (first, second) = tokio::join!(
        ok(&finance, "/continuity", batch.clone()),
        ok(&finance, "/continuity", batch.clone())
    );
    assert_eq!(first, second);
    assert_eq!(first["count"], 2);
    batch["requestId"] = json!("match-prueba-002");
    call(&finance, "/continuity", batch, 409).await;
    ok(
        &owner,
        "/refunds",
        json!({"box":"Caja","shiftId":"shift-001","ref":card["ref"],"lines":[{"id":1,"qty":1}]}),
    )
    .await;
    let report = ok(&owner, "/continuity-list", json!({})).await;
    assert_eq!(report["external"][0]["refunded"], 100);
    assert!(report["external"][0]["matchedAt"].is_number());
    assert_eq!(
        ok(&owner, "/cash-list", json!({})).await["summary"]["cash"],
        0
    );
    assert_eq!(
        ok(&client(&db, "b", "owner"), "/continuity-list", json!({})).await["external"],
        json!([])
    );
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn credit_reservations_protect_limit_open_shift_and_device_until_reconciled() {
    let (dir, db, owner) = setup(70).await;
    ok(&owner, "/credit", json!({"action":"enable","enabled":true})).await;
    account(&owner, "Ana").await;
    account(&owner, "Lupita").await;
    let today = detail(&owner).await["today"].clone();
    let mut grant = reserve(&today, 1, DEVICE);
    grant["requestId"] = json!("reserva-caja-001");
    let clerk = employee(&db, "cashier", "ana", &["credit", "sell"]);
    call(&clerk, "/continuity", grant.clone(), 403).await;
    let res = ok(&owner, "/continuity", grant.clone()).await;
    assert_eq!(res, ok(&owner, "/continuity", grant).await);
    assert_eq!(res["reservation"]["next"], 1);
    assert!(!res.to_string().contains(DEVICE));
    call(&owner, "/continuity", reserve(&today, 2, OTHER), 409).await;
    let listed = ok(&owner, "/continuity-list", json!({"device":OTHER})).await;
    assert_eq!(listed["reservations"][0]["mine"], false);
    assert!(!listed.to_string().contains(DEVICE));
    let mut v = reserve(&today, 2, DEVICE);
    ok(
        &owner,
        "/tills",
        json!({"action":"open","shiftId":"shift-002","box":"Otra","amount":0}),
    )
    .await;
    v["shiftId"] = json!("shift-002");
    v["box"] = json!("Otra");
    call(&owner, "/continuity", v, 409).await;
    let cut = json!({"action":"count","box":"Caja","shiftId":"shift-001","pieces":{"500":1}});
    call(&owner, "/cash", cut.clone(), 409).await;
    let mut online = sale(3);
    online["payments"] = json!({"Efectivo":0});
    online["received"] = json!(0);
    online["credit"] = json!({"id":1,"version":2,"due":today});
    online["box"] = json!("Otra");
    online["shiftId"] = json!("shift-002");
    call(&clerk, "/sales", online.clone(), 409).await;
    online["lines"][0]["qty"] = json!(2);
    ok(&clerk, "/sales", online).await;
    call(
        &owner,
        "/credit",
        json!({"action":"update","name":"Ana","limit":999,"id":1,"version":3,"blocked":false}),
        409,
    )
    .await;
    let mut wrong = spend(&res, 1, 3);
    wrong["credit"]["device"] = json!(OTHER);
    call(&owner, "/sales", wrong, 409).await;
    call(&owner, "/sales", spend(&res, 2, 3), 409).await;
    let mut expired = spend(&res, 1, 3);
    expired["credit"]["createdAt"] = res["reservation"]["expires"].clone();
    call(&owner, "/sales", expired, 409).await;
    let mut first = spend(&res, 1, 3);
    first["requestId"] = json!("offline-folio-1");
    let ticket = ok(&owner, "/sales", first.clone()).await;
    assert_eq!(ticket["credit"]["provisional"], "R1-1");
    for _ in 0..100 {
        assert_eq!(ok(&owner, "/sales", first.clone()).await, ticket);
    }
    call(&owner, "/sales", spend(&res, 1, 3), 409).await;
    call(&owner, "/sales", spend(&res, 2, 6), 409).await;
    let result = detail(&owner).await;
    assert_eq!(result["account"]["reserved"], 500);
    assert_eq!(result["account"]["balance"], 500);
    let mut release = json!({"action":"release","id":res["id"],"next":1,"device":DEVICE});
    call(&owner, "/continuity", release.clone(), 409).await;
    let second = ok(&owner, "/sales", spend(&res, 2, 4)).await;
    assert_eq!(second["credit"]["provisional"], "R1-2");
    release["next"] = json!(3);
    ok(&owner, "/continuity", release).await;
    call(&owner, "/sales", spend(&res, 3, 1), 409).await;
    let after = detail(&owner).await;
    assert_eq!(after["account"]["balance"], 900);
    assert_eq!(after["account"]["reserved"], 0);
    assert_eq!(ok(&owner, "/summary", json!({})).await["units"], 61);
    assert_eq!(ok(&owner, "/cash", cut).await["difference"], 0);
    crate::db::verify(&dir.path().join("test.sqlite")).unwrap();
}

#[tokio::test]
async fn reminders_are_opt_in_silenced_by_cases_and_never_repeat_or_survive_payment() {
    let (_dir, db, owner) = setup(10).await;
    let today = ok(&owner, "/credit-list", json!({})).await["today"].clone();
    ok(
        &owner,
        "/credit",
        json!({"action":"create","name":"Juan","limit":1000,
        "opening":{"amount":800,"note":"libreta","due":today}}),
    )
    .await;
    let mut message =
        json!({"account":1,"action":"remind","version":2,"message":"Hola, ¿revisamos tu cuenta?"});
    call(&owner, "/continuity", message.clone(), 409).await;
    let consent = json!({"account":1,"action":"consent","version":2,"enabled":true,"startHour":0,"endHour":24});
    let mut invalid = consent.clone();
    invalid["endHour"] = json!(0);
    call(&owner, "/continuity", invalid, 400).await;
    let clerk = employee(&db, "cashier", "ana", &["credit", "sell"]);
    call(&clerk, "/continuity", consent.clone(), 403).await;
    ok(&owner, "/continuity", consent).await;
    assert_eq!(detail(&owner).await["canRemind"], true);
    db.write
        .run(|c| {
            c.execute(
                "UPDATE credit_contact SET start_hour=(strftime('%H','now','localtime')+12)%24,
            end_hour=(strftime('%H','now','localtime')+12)%24+1",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    message["version"] = json!(3);
    call(&owner, "/continuity", message.clone(), 409).await;
    assert_eq!(
        detail(&owner).await["reminderReason"],
        "Fuera del horario autorizado."
    );
    db.write
        .run(|c| {
            c.execute("UPDATE credit_contact SET start_hour=0,end_hour=24", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let complaint = json!({"account":1,"action":"dispute","question":"¿Falta un abono?","ticket":-1,"version":3});
    call(
        &client(&db, "b", "owner"),
        "/continuity",
        complaint.clone(),
        404,
    )
    .await;
    let case = ok(&owner, "/continuity", complaint).await;
    assert_eq!(detail(&owner).await["cases"][0]["visibleInWallet"], false);
    assert_eq!(detail(&owner).await["canRemind"], false);
    let limited = detail(&clerk).await;
    assert!(limited.get("cases").is_none());
    assert!(limited["account"].get("consent").is_none());
    message["version"] = json!(4);
    call(&owner, "/continuity", message.clone(), 409).await;
    ok(
        &owner,
        "/continuity",
        json!({"account":1,"action":"resolve","answer":"Ya quedó registrado",
        "version":4,"id":case["id"]}),
    )
    .await;
    message["version"] = json!(5);
    message["requestId"] = json!("aviso-cliente-01");
    let result = ok(&owner, "/continuity", message.clone()).await;
    assert_eq!(ok(&owner, "/continuity", message.clone()).await, result);
    message["requestId"] = json!("aviso-cliente-02");
    message["version"] = json!(6);
    call(&owner, "/continuity", message.clone(), 409).await;
    ok(
        &clerk,
        "/credit",
        json!({"action":"pay","id":1,"version":6,"box":"Caja","shiftId":"shift-001","amount":800}),
    )
    .await;
    let after = detail(&owner).await;
    assert_eq!(after["reminderReason"], "Cuenta liquidada.");
    message["version"] = json!(7);
    call(&owner, "/continuity", message, 409).await;
}
