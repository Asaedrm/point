use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

fn client(db: &Database, tenant: &str, role: &str) -> Router {
    let scope = Scope {
        tenant: tenant.into(),
        branch: "main".into(),
        role: role.into(),
        user: "admin".into(),
    };
    routes()
        .merge(crate::membership::routes())
        .layer(Extension(scope))
        .with_state(db.clone())
}

async fn call(app: &Router, path: &str, data: Value, status: u16) -> Value {
    let request = Request::post(path)
        .header("Content-Type", "application/json")
        .body(Body::from(data.to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let got = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    assert_eq!(status, got, "{path} {body}");
    body
}

async fn fixture(dir: &tempfile::TempDir) -> Database {
    let db = Database::open(&dir.path().join("cases.sqlite")).unwrap();
    db.write.run(|c|{
        for tenant in ["platform","cafe","vivero"] {
            c.execute("INSERT INTO branches(tenant,id,name) VALUES(?,'main',?)",[tenant,tenant])?;
            c.execute("INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES(?,'admin','main','private-login','personal','owner','secret-token')",[tenant])?;
        }
        Ok(())
    }).await.unwrap();
    db
}
fn issue() -> Value {
    json!({"branch":"main","requestId":Uuid::new_v4(),"category":"stock","priority":"blocked",
        "subject":"Faltan productos","message":"La caja no muestra el inventario."})
}

#[tokio::test]
async fn tenants_cannot_access_another_case_or_internal_notes() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let operator = client(&db, "platform", "owner");
    let cafe = client(&db, "cafe", "owner");
    let other = client(&db, "vivero", "owner");
    let manager = client(&db, "platform", "manager");
    call(&manager, "/support/cases", json!({}), 403).await;
    call(&operator, "/support/create", issue(), 403).await;
    let mut card = issue();
    card["message"] = json!("dato 4444 0000 8888 1111");
    call(&cafe, "/support/create", card, 400).await;
    let mut foreign = issue();
    foreign["branch"] = json!("foreign");
    call(&cafe, "/support/create", foreign, 404).await;
    let mut report = issue();
    let case = call(&cafe, "/support/create", report.clone(), 200).await;
    assert_eq!(
        case,
        call(&cafe, "/support/create", report.clone(), 200).await
    );
    report["subject"] = json!("Cambiar título");
    call(&cafe, "/support/create", report, 409).await;
    assert_eq!(
        1,
        call(&operator, "/support/cases", json!({}), 200).await["rows"]
            .as_array()
            .unwrap()
            .len()
    );
    assert!(
        call(&other, "/support/cases", json!({}), 200).await["rows"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    call(&other, "/support/cases", json!({"tenant":"cafe"}), 403).await;
    call(&other, "/support/thread", case.clone(), 404).await;
    let mut message = json!({"id":case["id"],"version":1,"requestId":Uuid::new_v4(),"message":"Diagnóstico interno","state":"open","internal":true});
    call(&cafe, "/support/reply", message.clone(), 403).await;
    call(&operator, "/support/reply", message.clone(), 200).await;
    assert_eq!(
        2,
        call(&operator, "/support/thread", case.clone(), 200).await["messages"]
            .as_array()
            .unwrap()
            .len()
    );
    let customer = call(&cafe, "/support/thread", case.clone(), 200).await;
    assert_eq!(1, customer["case"]["version"]);
    assert!(!customer.to_string().contains("interno"));
    message["internal"] = json!(false);
    message["message"] = json!("Revisa tus productos.");
    message["requestId"] = json!(Uuid::new_v4());
    call(&other, "/support/reply", message.clone(), 404).await;
    message["state"] = json!("resolved");
    call(&cafe, "/support/reply", message.clone(), 403).await;
    call(&operator, "/support/reply", message.clone(), 200).await;
    call(&operator, "/support/reply", message.clone(), 200).await;
    assert_eq!(
        "resolved",
        call(&cafe, "/support/thread", case.clone(), 200).await["case"]["state"]
    );
    message["requestId"] = json!(Uuid::new_v4());
    message["state"] = json!("open");
    call(&cafe, "/support/reply", message.clone(), 409).await;
    message["version"] = json!(2);
    call(&cafe, "/support/reply", message, 200).await;
    assert_eq!(
        "open",
        call(&operator, "/support/thread", case, 200).await["case"]["state"]
    );
}

#[tokio::test]
async fn only_the_operator_can_diagnose_and_inspections_are_audited() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let operator = client(&db, "platform", "owner");
    let cafe = client(&db, "cafe", "owner");
    let manager = client(&db, "platform", "manager");
    let body = json!({"tenant":"cafe","reason":"contact"});
    for blocked in [&cafe, &manager] {
        call(blocked, "/support/businesses", json!({}), 403).await;
        call(blocked, "/support/inspect", body.clone(), 403).await;
        call(blocked, "/coupons/history", json!({"code":"MAYO"}), 403).await;
    }
    call(
        &operator,
        "/support/inspect",
        json!({"tenant":"cafe","reason":""}),
        400,
    )
    .await;
    let rows = call(
        &operator,
        "/support/businesses",
        json!({"search":"afe"}),
        200,
    )
    .await;
    assert_eq!(1, rows["rows"].as_array().unwrap().len());
    let data = call(&operator, "/support/inspect", body, 200).await;
    assert_eq!(1, data["staff"]);
    assert_eq!("cafe", data["branches"][0]["name"]);
    assert_eq!(false, data["branches"][0]["published"]);
    for secret in ["personal", "secret-token", "private-login", "vivero"] {
        assert!(!data.to_string().contains(secret));
    }
    db.read.run(|c| {
        assert!(c.prepare("SELECT 1 FROM audit_log WHERE tenant='platform' AND action='support.inspect' AND entity='cafe/contact'")?.exists([])?);
        Ok(())
    }).await.unwrap();
    let code = json!({"code":"PRUEBA","plan":"*","kind":"months","benefit":1,"starts":now_ms()-1000,"ends":now_ms()+3600000,"maxUses":10,"version":0,"active":true});
    call(&operator, "/coupons/save", code, 200).await;
    call(
        &cafe,
        "/subscription/activate",
        json!({"requestId":Uuid::new_v4(),"code":"PRUEBA","plan":"Plus","months":1,"due":0}),
        200,
    )
    .await;
    let history = call(&operator, "/coupons/history", json!({"code":"prueba"}), 200).await;
    assert_eq!("cafe", history["rows"][0]["tenant"]);
    assert_eq!(0, history["rows"][0]["due"]);
}

#[tokio::test]
async fn oversized_text_throttles_and_active_case_limit_are_enforced() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let cafe = client(&db, "cafe", "owner");
    let mut oversized = issue();
    oversized["message"] = json!(format!("{}{}", " ".repeat(1650), "Solicitud válida"));
    call(&cafe, "/support/create", oversized, 400).await;
    for _ in 0..8 {
        call(&cafe, "/support/create", issue(), 200).await;
    }
    call(&cafe, "/support/create", issue(), 429).await;
    db.write.run(|c|{
        c.execute("UPDATE support_messages SET at=0",[])?;
        for i in 0..18 {
            c.execute("INSERT INTO support_cases VALUES(?,'cafe','main','stock','Inventario','normal',?,1,1,1)",
              params![format!("{i:032}"),if i==0{"resolved"}else{"open"}])?;
        }
        Ok(())
    }).await.unwrap();
    call(&cafe, "/support/create", issue(), 429).await;
    call(
        &cafe,
        "/support/reply",
        json!({"id":"0".repeat(32),"version":1,"requestId":Uuid::new_v4(),
        "message":"El problema continúa","state":"open"}),
        429,
    )
    .await;
    let entries = call(&cafe, "/support/cases", json!({}), 200).await;
    assert_eq!(true, entries["more"]);
    assert_eq!(25, entries["rows"].as_array().unwrap().len());
    let page = call(&cafe, "/support/cases", json!({"offset":25}), 200).await;
    assert_eq!(false, page["more"]);
    assert_eq!("resolved", page["rows"][0]["state"]);
}
