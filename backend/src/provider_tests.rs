use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

fn client(db: &Database, branch: &str, role: &str) -> Router {
    let scope = Scope {
        permissions: None,
        tenant: "provider-fixture".into(),
        branch: branch.into(),
        role: role.into(),
        user: role.into(),
    };
    super::super::routes()
        .layer(Extension(scope))
        .merge(public_routes())
        .with_state(db.clone())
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
        c.execute("INSERT INTO branches(tenant,id,name) VALUES('provider-fixture','a','Centro'),('provider-fixture','b','Norte'),('else','c','Sur')",[])?;
        Ok(())
    }).await.unwrap();
    let owner = client(&db, "a", "owner");
    let p=ok(&owner,"/products",json!({"name":"Pan","price":100,"stock":qty,"code":"0123456789012","cost":40,"category":"Alimentos"})).await;
    assert_eq!(p["id"], 1);
    ok(
        &owner,
        "/tills",
        json!({"box":"Caja","shiftId":"shift-001","action":"open","amount":500}),
    )
    .await;
    (dir, db, owner)
}
fn sale(qty: i64) -> Value {
    json!({"box":"Caja","shiftId":"shift-001","lines":[{"id":1,"qty":qty,"price":100}],"payments":{"Efectivo":qty*100},"received":qty*100})
}

fn receiver() -> Value {
    json!({"name":"PRUEBA TIENDA & CIA","rfc":"AAA010101AAA","zip":"01000","regime":"601","usage":"G03"})
}
#[tokio::test]
async fn services_reserve_before_dispatch_and_collect_once() {
    let (_dir, db, app) = setup(3).await;
    let seller = client(&db, "a", "cashier");
    let fund = json!({"action":"fund","reference":"PRUEBA-UNO","amount":10000,"fee":50});
    let top = json!({"action":"topup","amount":5000,"cash":5000,"reference":"5500001234","box":"Caja","shiftId":"shift-001","confirmed":true,"scenario":"pending","requestId":"sample-attempt-0001"});
    call(&app, "/providers", top.clone(), 409).await;
    call(&seller, "/providers", fund.clone(), 403).await;
    ok(&app, "/providers", fund.clone()).await;
    call(&app, "/providers", fund, 409).await;
    let (a, b) = tokio::join!(
        ok(&seller, "/providers", top.clone()),
        ok(&seller, "/providers", top.clone())
    );
    assert_eq!(a, b);
    assert_eq!(a["item"]["state"], "pending");
    assert!(a["item"].get("debit").is_none());
    let k = &a["item"]["id"];
    let mut dupe = top.clone();
    dupe["requestId"] = json!("another-sample-0000");
    call(&app, "/providers", dupe, 409).await;
    let c = ok(&app, "/providers-list", json!({})).await;
    assert_eq!(c["account"]["reserved"], 4850);
    assert_eq!(c["account"]["available"], 5150);
    let collect = json!({"action":"collect","id":k,"cash":5000,"box":"Caja","shiftId":"shift-001","confirmed":true});
    call(&seller, "/providers", collect.clone(), 409).await;
    let check = json!({"action":"lookup","id":k});
    call(&client(&db, "b", "owner"), "/providers", check.clone(), 404).await;
    let confirmed = ok(&seller, "/providers", check).await;
    assert_eq!(confirmed["item"]["state"], "accepted");
    assert_eq!(confirmed, ok(&seller, "/providers", top).await);
    let (a, b) = tokio::join!(
        ok(&seller, "/providers", collect.clone()),
        ok(&seller, "/providers", collect.clone())
    );
    assert_eq!(a, b);
    assert!(a["item"]["movement"].is_number());
    let bill = json!({"action":"bill","amount":4000,"cash":4500,"reference":"PRUEBA-123","box":"Caja","shiftId":"shift-001","confirmed":true,"scenario":"rejected"});
    assert_eq!(
        ok(&seller, "/providers", bill.clone()).await["item"]["state"],
        "rejected"
    );
    let mut retry = bill;
    retry["scenario"] = json!("ok");
    ok(&seller, "/providers", retry.clone()).await;
    call(&app, "/providers", retry, 409).await;
    let c = ok(&app, "/providers-list", json!({})).await;
    assert_eq!(
        c["account"],
        json!({"funded":10000,"fees":50,"reserved":0,"spent":9050,"collected":5000,"available":950,"toCollect":4500,"failed":1,"margin":-4100})
    );
    assert!(!c.to_string().contains("5500001234"));
    assert_eq!(
        ok(&app, "/registers", json!({})).await["boxes"][0]["cash"],
        5000
    );
    db.read
        .run(|c| {
            verify(c)?;
            Ok(())
        })
        .await
        .unwrap();
}
#[tokio::test]
async fn guest_has_one_claim_and_never_sees_any_other_ticket() {
    let (_dir, db, app) = setup(10).await;
    let t = ok(&app, "/sales", sale(3)).await;
    let issue = json!({"action":"link","ticket":t["id"]});
    let link = ok(&app, "/providers", issue.clone()).await;
    let old = json!({"token":link["token"],"action":"preview"});
    assert_eq!(
        ok(&app, "/self-invoice", old.clone()).await,
        json!({"ticket":t["id"],"amount":300})
    );
    ok(
        &app,
        "/providers",
        json!({"action":"revoke","ticket":t["id"]}),
    )
    .await;
    call(&app, "/self-invoice", old, 404).await;
    let link = ok(&app, "/providers", issue.clone()).await;
    let mut request =
        json!({"action":"invoice","token":link["token"],"receiver":receiver(),"ticket":9999});
    request["requestId"] = json!(Uuid::new_v4().simple().to_string());
    let a = ok(&app, "/self-invoice", request.clone()).await;
    assert_eq!(a["state"], "accepted");
    assert!(
        a["xml"]
            .as_str()
            .unwrap()
            .contains("PRUEBA TIENDA &amp; CIA")
    );
    assert!(
        a["xml"]
            .as_str()
            .unwrap()
            .contains(&format!("ticket=\"{}\"", t["id"]))
    );
    call(&app, "/self-invoice", request.clone(), 404).await;
    request["action"] = json!("lookup");
    assert_eq!(a, ok(&app, "/self-invoice", request.clone()).await);
    request["requestId"] = json!(Uuid::new_v4().simple().to_string());
    call(&app, "/self-invoice", request, 404).await;
    call(&app, "/providers", issue.clone(), 409).await;
    let detail = ok(&app, "/providers-list", json!({"ticket":t["id"]})).await;
    let key = &detail["active"];
    assert!(key.is_number());
    assert_eq!(
        ok(&app, "/providers-list", json!({"download":key})).await["xml"],
        a["xml"]
    );
    call(
        &client(&db, "a", "cashier"),
        "/providers-list",
        json!({"download":key}),
        404,
    )
    .await;
    ok(
        &app,
        "/providers",
        json!({"action":"cancel","ticket":t["id"],"parent":key,"reason":"02"}),
    )
    .await;
    let token = ok(&app, "/providers", issue).await;
    db.write
        .run(|c| {
            c.execute("UPDATE provider_links SET expires=1", [])?;
            verify(c)?;
            Ok(())
        })
        .await
        .unwrap();
    call(
        &app,
        "/self-invoice",
        json!({"action":"preview","token":token["token"]}),
        404,
    )
    .await;
}
#[tokio::test]
async fn invoice_derives_notes_and_installments_from_actual_ledger() {
    let (_dir, db, app) = setup(20).await;
    ok(&app, "/credit", json!({"action":"enable","enabled":true})).await;
    ok(
        &app,
        "/credit",
        json!({"action":"create","name":"Prueba","limit":9000}),
    )
    .await;
    let day = ok(&app, "/credit-list", json!({})).await;
    let mut draft = sale(12);
    draft["payments"] = json!({"Efectivo":100});
    draft["received"] = json!(100);
    draft["credit"] = json!({"id":1,"version":1,"due":day["today"]});
    let t = ok(&app, "/sales", draft).await;
    call(
        &app,
        "/providers",
        json!({"action":"link","ticket":t["id"]}),
        409,
    )
    .await;
    let invoice = json!({"action":"invoice","ticket":t["id"],"receiver":receiver()});
    let doc = ok(&app, "/providers", invoice.clone()).await;
    call(&app, "/providers", invoice, 409).await;
    ok(
        &app,
        "/credit",
        json!({"action":"pay","id":1,"version":2,"amount":500,"box":"Caja","shiftId":"shift-001"}),
    )
    .await;
    ok(&app,"/refunds",json!({"box":"Caja","shiftId":"shift-001","ref":t["ref"],"expectedOutstanding":600,"lines":[{"id":1,"qty":2}]})).await;
    let detail = json!({"ticket":t["id"]});
    let d = ok(&app, "/providers-list", detail.clone()).await;
    let tasks = d["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 3);
    for (task, expected) in tasks.iter().zip([100, 500, 200]) {
        let mut command = task.clone();
        command["ticket"] = t["id"].clone();
        command["amount"] = json!(9001);
        let result = ok(&app, "/providers", command.clone()).await;
        assert_eq!(result["item"]["amount"], expected);
        call(&app, "/providers", command, 409).await;
    }
    let cancel =
        json!({"action":"cancel","ticket":t["id"],"parent":doc["item"]["id"],"reason":"02"});
    call(&app, "/providers", cancel, 409).await;
    assert_eq!(
        ok(&app, "/providers-list", detail).await["tasks"],
        json!([])
    );
    db.read
        .run(|c| {
            verify(c)?;
            Ok(())
        })
        .await
        .unwrap();
}
#[cfg(unix)]
#[test]
fn socket_requires_exact_operation_environment_and_money() {
    use std::{
        io::{BufRead, BufReader, Write},
        os::unix::net::UnixListener,
    };
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("local.sock");
    let server = UnixListener::bind(&path).unwrap();
    let handle = std::thread::spawn(move || {
        for change in [None, Some("amount"), Some("environment"), Some("operation")] {
            let (mut stream, _) = server.accept().unwrap();
            let mut buf = String::new();
            BufReader::new(&mut stream).read_line(&mut buf).unwrap();
            let mut reply: Value = serde_json::from_str(&buf).unwrap();
            reply["state"] = json!("accepted");
            reply["folio"] = json!("PRUEBA-FOLIO1");
            if let Some(k) = change {
                reply[k] = json!("wrong");
            }
            writeln!(stream, "{reply}").unwrap();
        }
    });
    let adapter = Adapter::Socket(path);
    let data = json!({"version":1,"environment":"sandbox","tenant":"fixture","branch":"x","action":"topup","operation":"xyz","amount":1000,"debit":970,"cash":1000});
    assert!(matches!(
        adapter.exchange(&data),
        Some(Decision::Accepted(_))
    ));
    for _ in 0..3 {
        assert!(adapter.exchange(&data).is_none());
    }
    handle.join().unwrap();
    assert!(Adapter::Off.mode().is_err());
}

#[tokio::test]
async fn cancelled_installments_require_review_after_payment_reversal() {
    let (_dir, _db, app) = setup(10).await;
    ok(&app, "/credit", json!({"action":"enable","enabled":true})).await;
    ok(
        &app,
        "/credit",
        json!({"action":"create","name":"Prueba","limit":2000}),
    )
    .await;
    let due = ok(&app, "/credit-list", json!({})).await["today"].clone();
    let mut draft = sale(7);
    draft["received"] = json!(0);
    draft["payments"] = json!({"Efectivo":0});
    draft["credit"] = json!({"id":1,"version":1,"due":due});
    let t = ok(&app, "/sales", draft).await;
    let ticket = &t["id"];
    let doc = ok(
        &app,
        "/providers",
        json!({"action":"invoice","ticket":ticket,"receiver":receiver()}),
    )
    .await;
    let pay = ok(
        &app,
        "/credit",
        json!({"action":"pay","id":1,"version":2,"amount":300,"box":"Caja","shiftId":"shift-001"}),
    )
    .await;
    let event = &pay["events"][0]["id"];
    let payment =
        json!({"action":"installment","ticket":ticket,"event":event,"parent":doc["item"]["id"]});
    let child = ok(&app, "/providers", payment.clone()).await;
    let key = &child["item"]["id"];
    ok(&app,"/credit",json!({"action":"reverse","event":event,"note":"Error de caja","id":1,"version":3,"box":"Caja","shiftId":"shift-001"})).await;
    let query = json!({"ticket":ticket});
    assert_eq!(
        ok(&app, "/providers-list", query.clone()).await["review"],
        json!([key])
    );
    let cancel = json!({"action":"cancel","ticket":ticket,"parent":key,"reason":"02"});
    ok(&app, "/providers", cancel).await;
    assert_eq!(
        ok(&app, "/providers-list", query).await["review"],
        json!([])
    );
    call(&app, "/providers", payment, 409).await;
}

#[tokio::test]
async fn wrong_tenant_and_duplicate_identifiers_cannot_trigger_payments() {
    let (_dir, db, app) = setup(1).await;
    let off = routes()
        .layer(Extension(Scope {
            role: "owner".into(),
            tenant: "".into(),
            branch: "other".into(),
            user: "owner".into(),
            permissions: None,
        }))
        .with_state(db.clone());
    let mut fund = json!({"action":"fund","reference":"PRUEBA-001","amount":10000,"fee":0,"requestId":"fund-replay-key"});
    assert_eq!(
        ok(&off, "/providers-list", json!({})).await,
        json!({"enabled":false})
    );
    call(&off, "/providers", fund.clone(), 403).await;
    let first = ok(&app, "/providers", fund.clone()).await;
    fund["reference"] = json!("PRUEBA-002");
    call(&app, "/providers", fund, 409).await;
    assert_eq!(
        first["item"],
        ok(
            &app,
            "/providers-list",
            json!({"attempt":"fund-replay-key"})
        )
        .await["item"]
    );
    let mut bill = json!({"action":"bill","reference":"PRUEBA-333","amount":2500,"cash":2500,"confirmed":true,"box":"Caja","shiftId":"shift-001"});
    call(&app, "/providers", bill.clone(), 400).await;
    bill["cash"] = json!(3000);
    bill["shiftId"] = json!("wrong-shift");
    call(&app, "/providers", bill, 409).await;
    assert_eq!(
        ok(&app, "/providers-list", json!({})).await["account"]["available"],
        10000
    );
}
