use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

fn client(db: &Database, tenant: &str, role: &str) -> Router {
    client_as(db, tenant, role, "admin")
}

fn client_as(db: &Database, tenant: &str, role: &str, user: &str) -> Router {
    let scope = Scope {
        permissions: None,
        tenant: tenant.into(),
        branch: "main".into(),
        role: role.into(),
        user: user.into(),
    };
    routes()
        .merge(crate::membership::routes())
        .layer(Extension(scope))
        .with_state(db.clone())
}

async fn call(app: &Router, path: &str, data: Value, status: u16) -> Value {
    let request = if data.is_null() {
        Request::get(path)
    } else {
        Request::post(path)
    }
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

#[tokio::test]
async fn triage_is_private_versioned_idempotent_and_audited() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let operator = client(&db, "platform", "owner");
    let manager = client(&db, "platform", "manager");
    let cafe = client(&db, "cafe", "owner");
    let case = call(&cafe, "/support/create", issue(), 200).await;
    let claim = json!({"id":case["id"],"version":1,"revision":0,"action":"claim","requestId":Uuid::new_v4()});
    let before = call(&cafe, "/support/thread", case.clone(), 200).await;
    for unauthorized in [&manager, &cafe] {
        call(unauthorized, "/support/triage", claim.clone(), 403).await;
        call(unauthorized, "/support/cases", json!({"state":"mine"}), 403).await;
    }
    let pending = call(
        &operator,
        "/support/cases",
        json!({"state":"unassigned"}),
        200,
    )
    .await;
    assert_eq!(1, pending["counts"]["unassigned"]);
    assert_eq!(0, pending["rows"][0]["routing"]["revision"]);
    call(&operator, "/support/triage", claim.clone(), 200).await;
    call(&operator, "/support/triage", claim.clone(), 200).await;
    let mine = call(&operator, "/support/cases", json!({"state":"mine"}), 200).await;
    assert_eq!(1, mine["counts"]["mine"]);
    assert_eq!("mine", mine["rows"][0]["routing"]["status"]);
    let mut escalation = claim;
    escalation["action"] = json!("escalate");
    call(&operator, "/support/triage", escalation.clone(), 409).await;
    escalation["requestId"] = json!(Uuid::new_v4());
    call(&operator, "/support/triage", escalation.clone(), 409).await;
    escalation["revision"] = json!(1);
    call(&operator, "/support/triage", escalation, 200).await;
    let escalated = call(
        &operator,
        "/support/cases",
        json!({"state":"escalated"}),
        200,
    )
    .await;
    assert_eq!(1, escalated["counts"]["escalated"]);
    assert_eq!("escalated", escalated["rows"][0]["routing"]["status"]);
    assert!(escalated["rows"][0]["firstReply"].is_null());
    let owner = call(&cafe, "/support/cases", json!({}), 200).await;
    assert!(owner.get("counts").is_none());
    assert!(owner["rows"][0].get("routing").is_none());
    assert_eq!(
        before,
        call(&cafe, "/support/thread", case.clone(), 200).await
    );
    call(
        &operator,
        "/support/triage",
        json!({"id":case["id"],"version":1,
        "revision":2,"action":"release","requestId":Uuid::new_v4()}),
        200,
    )
    .await;
    call(
        &operator,
        "/support/reply",
        json!({"id":case["id"],"version":1,
        "requestId":Uuid::new_v4(),"message":"Ya está disponible.","state":"resolved"}),
        200,
    )
    .await;
    for version in [1, 2] {
        call(
            &operator,
            "/support/triage",
            json!({"id":case["id"],"version":version,
            "revision":3,"action":"claim","requestId":Uuid::new_v4()}),
            409,
        )
        .await;
    }
    db.read.run(|c| {
        let n: i64=c.query_row("SELECT count(*) FROM audit_log WHERE tenant='platform' AND action IN ('support.claim','support.release','support.escalate')",[],|r|r.get(0))?;
        assert_eq!(3,n);
        Ok(())
    }).await.unwrap();
}

#[tokio::test]
async fn deadlines_follow_first_public_response_and_search_stays_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let operator = client(&db, "platform", "owner");
    let cafe = client(&db, "cafe", "owner");
    let other = client(&db, "vivero", "owner");
    let mut report = issue();
    report["category"] = json!("invalid");
    call(&cafe, "/support/create", report.clone(), 400).await;
    report["category"] = json!("bulk");
    let case = call(&cafe, "/support/create", report, 200).await;
    db.write
        .run(|c| {
            c.execute("UPDATE support_cases SET created=created-3700000", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let mut labels = issue();
    labels["category"] = json!("labels");
    labels["priority"] = json!("normal");
    labels["subject"] = json!("No imprime el nombre");
    call(&other, "/support/create", labels, 200).await;
    call(
        &operator,
        "/support/reply",
        json!({"id":case["id"],"version":1,"internal":true,
        "requestId":Uuid::new_v4(),"message":"Revisar etiquetas","state":"open"}),
        200,
    )
    .await;
    let late = call(
        &operator,
        "/support/cases",
        json!({"category":"bulk","state":"overdue","priority":"blocked","search":"FALTAN"}),
        200,
    )
    .await;
    assert_eq!(1, late["counts"]["overdue"]);
    assert_eq!(2, late["counts"]["open"]);
    let row = &late["rows"][0];
    assert!(row["firstReply"].is_null());
    assert_eq!(true, row["overdue"]);
    assert_eq!(row["created"].as_i64().unwrap() + 3600000, row["due"]);
    let regular = call(
        &operator,
        "/support/cases",
        json!({"search":"imprime","tenant":"vivero","priority":"normal"}),
        200,
    )
    .await;
    let row = &regular["rows"][0];
    assert_eq!(row["created"].as_i64().unwrap() + 86400000, row["due"]);
    assert_eq!(0, regular["counts"]["overdue"]);
    for search in ["imprime", "vivero", "etiquetas", "%"] {
        assert_eq!(
            json!([]),
            call(&cafe, "/support/cases", json!({"search":search}), 200).await["rows"]
        );
    }
    call(
        &operator,
        "/support/reply",
        json!({"id":case["id"],"version":1,
        "requestId":Uuid::new_v4(),"message":"Comprueba el catálogo.","state":"resolved"}),
        200,
    )
    .await;
    let resolved = call(&cafe, "/support/thread", case.clone(), 200).await;
    assert_eq!(
        resolved["case"]["firstReply"],
        resolved["messages"][1]["at"]
    );
    call(
        &cafe,
        "/support/reply",
        json!({"id":case["id"],"version":2,
        "requestId":Uuid::new_v4(),"message":"Continúa el error","state":"open"}),
        200,
    )
    .await;
    let reopened = call(&operator, "/support/thread", case, 200).await;
    assert_eq!(
        resolved["case"]["firstReply"],
        reopened["case"]["firstReply"]
    );
    assert_eq!(false, reopened["case"]["overdue"]);
    assert_eq!(
        0,
        call(&operator, "/support/cases", json!({}), 200).await["counts"]["overdue"]
    );
}

const AGENT_A: &str = "11111111111111111111111111111111";
const AGENT_B: &str = "22222222222222222222222222222222";

#[test]
fn dedicated_accounts_need_the_complete_pair_and_owner_role() {
    let list = format!("shop/{AGENT_A}, platform/{AGENT_B}");
    assert!(listed_agent(&list, "shop", AGENT_A));
    assert!(listed_agent(&list, "platform", AGENT_B));
    for (tenant, user) in [
        ("shop", AGENT_B),
        ("plat", AGENT_B),
        ("platform", &AGENT_B[..31]),
        ("platform", "admin"),
    ] {
        assert!(!listed_agent(&list, tenant, user));
    }
    for invalid in [
        format!("platform/{AGENT_B}2"),
        format!("platform/prefix/{AGENT_B}"),
        format!("otherplatform/{AGENT_B}"),
    ] {
        assert!(!listed_agent(&invalid, "platform", AGENT_B));
    }
    let invalid = "g".repeat(32);
    assert!(!listed_agent(
        &format!("platform/{invalid}"),
        "platform",
        &invalid
    ));
    let mut scope = Scope {
        permissions: None,
        tenant: "platform".into(),
        role: "owner".into(),
        user: AGENT_A.into(),
        branch: "main".into(),
    };
    assert!(reserved(&scope.tenant, &scope.user));
    assert!(!can_support(&scope));
    assert!(!platform(&scope));
    scope.role = "manager".into();
    assert!(!can_support(&scope));
    scope.role = "owner".into();
    scope.tenant = "other".into();
    assert!(!can_support(&scope));
}

#[tokio::test]
async fn retired_agents_are_excluded_and_open_assignments_recovered_once() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let agent = client_as(&db, "platform", "owner", AGENT_A);
    let admin = client(&db, "platform", "owner");
    let merchant = client(&db, "cafe", "owner");
    let case = call(&merchant, "/support/create", issue(), 200).await;
    db.write.run(|c| {
        c.execute("INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES('platform',?,'main','support','staff','owner','secret-token')",[AGENT_A])?;
        let old=Scope{permissions:None,tenant:"platform".into(),role:"owner".into(),user:AGENT_A.into(),branch:"main".into()};
        assert!(matches!(crate::auth::issue(c,old),Err(Error::Forbidden)));
        c.execute("INSERT INTO support_routing SELECT id,1,1,'platform',?,'legacy','claim',created FROM support_cases",[AGENT_A])?;
        recover_assignments(c)?;
        recover_assignments(c)?;
        assert_eq!(2,c.query_row("SELECT count(*) FROM support_routing",[],|r|r.get::<_,i64>(0))?);
        assert_eq!(1,c.query_row("SELECT count(*) FROM audit_log WHERE action='support.reassign'",[],|r|r.get::<_,i64>(0))?);
        Ok(())
    }).await.unwrap();
    for path in ["/support/businesses", "/support/cases"] {
        call(&agent, path, json!({}), 403).await;
    }
    call(&agent, "/support/create", issue(), 403).await;
    call(
        &agent,
        "/support/inspect",
        json!({"tenant":"cafe","reason":"incident"}),
        403,
    )
    .await;
    call(&agent, "/support/thread", case.clone(), 403).await;
    call(&agent, "/coupons", Value::Null, 403).await;
    call(&agent, "/coupons/history", json!({"code":"TEST"}), 403).await;
    let done = call(&admin, "/support/thread", case.clone(), 200).await;
    assert_eq!("mine", done["case"]["routing"]["status"]);
    assert_eq!(1, done["case"]["version"]);
    assert_eq!(2, done["case"]["routing"]["revision"]);
    let reply = json!({"id":case["id"],"version":1,"requestId":Uuid::new_v4(),"message":"Ya se solucionó.","state":"resolved"});
    call(&agent, "/support/reply", reply.clone(), 403).await;
    call(&admin, "/support/reply", reply, 200).await;
}

#[tokio::test]
async fn employees_are_scoped_by_author_and_current_branch_and_have_personal_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let ana = client_as(&db, "cafe", "cashier", "ana");
    let another = client_as(&db, "cafe", "manager", "pepe");
    let owner = client(&db, "cafe", "owner");
    let admin = client(&db, "platform", "owner");
    let moved = routes()
        .layer(Extension(Scope {
            permissions: None,
            tenant: "cafe".into(),
            branch: "north".into(),
            role: "cashier".into(),
            user: "ana".into(),
        }))
        .with_state(db.clone());
    db.write.run(|c|{
        c.execute("INSERT INTO branches(tenant,id,name) VALUES('cafe','north','Norte')",[])?;
        c.execute("INSERT INTO support_cases VALUES(?,'cafe','main','stock','Histórico','normal','open',1,1,1)",["a".repeat(32)])?;
        Ok(())
    }).await.unwrap();
    let mut wrong = issue();
    wrong["branch"] = json!("north");
    call(&ana, "/support/create", wrong, 403).await;
    let opened = call(&ana, "/support/create", issue(), 200).await;
    let own = call(&ana, "/support/cases", json!({}), 200).await;
    assert_eq!(1, own["rows"].as_array().unwrap().len());
    assert_eq!(opened["id"], own["rows"][0]["id"]);
    let all = call(&owner, "/support/cases", json!({}), 200).await;
    assert_eq!(2, all["rows"].as_array().unwrap().len());
    call(&ana, "/support/thread", json!({"id":"a".repeat(32)}), 404).await;
    let reply = json!({"id":opened["id"],"version":1,"requestId":Uuid::new_v4(),"state":"open","message":"Revisa el inventario."});
    call(&admin, "/support/reply", reply, 200).await;
    for outsider in [&another, &moved] {
        assert_eq!(
            json!([]),
            call(outsider, "/support/cases", json!({}), 200).await["rows"]
        );
        call(outsider, "/support/thread", opened.clone(), 404).await;
        call(
            outsider,
            "/support/reply",
            json!({"id":opened["id"],"version":2,"requestId":Uuid::new_v4(),
            "state":"open","message":"No funciona"}),
            404,
        )
        .await;
        assert_eq!(
            0,
            call(outsider, "/support/cases", json!({"countOnly":true}), 200).await["unread"]
        );
    }
    for p in [&owner, &ana] {
        let badge = call(p, "/support/cases", json!({"countOnly":true}), 200).await;
        assert_eq!(json!({"unread":1}), badge);
        let read = call(p, "/support/thread", opened.clone(), 200).await;
        assert_eq!(0, read["unread"]);
        assert_eq!(2, read["messages"].as_array().unwrap().len());
    }
    call(&ana,"/support/reply",json!({"id":opened["id"],"version":2,"state":"open","requestId":Uuid::new_v4(),"message":"Ya funciona"}),200).await;
    assert_eq!(
        3,
        call(&owner, "/support/thread", opened, 200).await["case"]["version"]
    );
}

#[tokio::test]
async fn wallet_only_authorized_buyer_and_platform_can_converse() {
    use sha2::{Digest, Sha256};
    let dir = tempfile::tempdir().unwrap();
    let db = fixture(&dir).await;
    let admin = client(&db, "platform", "owner");
    let merchant = client(&db, "cafe", "owner");
    let wallet = crate::wallet::routes().with_state(db.clone());
    let session = "a".repeat(64);
    let other = "b".repeat(64);
    db.write.run(|c|{
        for (id,ch) in [(1,"a"),(2,"b"),(3,"c")] {
            c.execute("INSERT INTO wallet_accounts(id,phone,code,name,pin_hash) VALUES(?,? ,?,'Privado','hash')",
                params![id,format!("52123456789{id}"),format!("PW{id}")])?;
            c.execute("INSERT INTO wallet_sessions(account,digest,expires) VALUES(?,?,?)",
                params![id,Sha256::digest(ch.repeat(64)).to_vec(),if id==3{0}else{now_ms()+90_000}])?;
        }
        Ok(())
    }).await.unwrap();
    call(
        &wallet,
        "/v1/support/cases",
        json!({"session":"c".repeat(64)}),
        401,
    )
    .await;
    let merchant_case = call(&merchant, "/support/create", issue(), 200).await;
    let create = json!({"session":session,"requestId":Uuid::new_v4(),"priority":"normal","category":"wallet",
        "subject":"No veo mi comprobante","message":"No aparece mi última compra."});
    let new = call(&wallet, "/v1/support/create", create.clone(), 200).await;
    assert_eq!(
        new,
        call(&wallet, "/v1/support/create", create.clone(), 200).await
    );
    let mut forged = create.clone();
    forged["account"] = json!(2);
    call(&wallet, "/v1/support/create", forged, 422).await;
    let id = &new["id"];
    let mut changed = create;
    changed["message"] = json!("Otro mensaje, mismo intento.");
    call(&wallet, "/v1/support/create", changed, 409).await;
    let mine = json!({"session":session,"id":id});
    let other_req = json!({"session":other,"id":id});
    call(&wallet, "/v1/support/thread", other_req, 404).await;
    call(
        &wallet,
        "/v1/support/thread",
        json!({"session":session,"id":merchant_case["id"]}),
        404,
    )
    .await;
    call(&merchant, "/support/thread", new.clone(), 404).await;
    call(
        &merchant,
        "/support/cases",
        json!({"channel":"wallet"}),
        403,
    )
    .await;
    let inbox = call(&admin, "/support/cases", json!({}), 200).await;
    assert_eq!(2, inbox["counts"]["open"]);
    for channel in ["wallet", "merchant"] {
        let filtered = call(&admin, "/support/cases", json!({"channel":channel}), 200).await;
        assert_eq!(1, filtered["counts"]["open"]);
        assert_eq!(1, filtered["rows"].as_array().unwrap().len());
        assert_eq!(channel, filtered["rows"][0]["channel"]);
        for private in ["Privado", "52123456", "account", "session"] {
            assert!(!filtered.to_string().contains(private));
        }
    }
    let claim = json!({"id":id,"requestId":Uuid::new_v4(),"action":"claim","revision":0,"version":1,"channel":"wallet"});
    call(&admin, "/support/triage", claim, 200).await;
    let note = json!({"id":id,"requestId":Uuid::new_v4(),"state":"open","internal":true,"channel":"wallet",
        "version":1,"message":"Nota confidencial"});
    call(&admin, "/support/reply", note, 200).await;
    let badge = json!({"session":session,"countOnly":true});
    assert_eq!(
        0,
        call(&wallet, "/v1/support/cases", badge.clone(), 200).await["unread"]
    );
    let before = call(&wallet, "/v1/support/thread", mine.clone(), 200).await;
    assert_eq!(1, before["case"]["version"]);
    assert_eq!(1, before["messages"].as_array().unwrap().len());
    assert!(before["case"]["firstReply"].is_null());
    assert!(before["case"].get("routing").is_none());
    let mut reply = json!({"id":id,"requestId":Uuid::new_v4(),"state":"resolved","version":1,
        "message":"Revisa los comprobantes de ayer.","channel":"merchant"});
    call(&admin, "/support/reply", reply.clone(), 404).await;
    reply["channel"] = json!("wallet");
    call(&admin, "/support/reply", reply.clone(), 200).await;
    call(&admin, "/support/reply", reply, 200).await;
    assert_eq!(
        1,
        call(&wallet, "/v1/support/cases", badge.clone(), 200).await["unread"]
    );
    assert_eq!(
        0,
        call(&merchant, "/support/cases", json!({"countOnly":true}), 200).await["unread"]
    );
    let other_list = call(&wallet, "/v1/support/cases", json!({"session":other}), 200).await;
    assert_eq!(json!([]), other_list["rows"]);
    assert_eq!(0, other_list["unread"]);
    let read = call(&wallet, "/v1/support/thread", mine.clone(), 200).await;
    assert_eq!(2, read["messages"].as_array().unwrap().len());
    assert_eq!(2, read["messages"][1]["seq"]);
    assert_eq!("resolved", read["case"]["state"]);
    assert_eq!(0, read["unread"]);
    assert!(!read.to_string().contains("confidencial"));
    let mut reopen = json!({"id":id,"requestId":Uuid::new_v4(),"state":"open","message":"No lo encuentro.",
        "version":2,"session":other});
    call(&wallet, "/v1/support/reply", reopen.clone(), 404).await;
    reopen["session"] = json!(session);
    reopen["internal"] = json!(true);
    call(&wallet, "/v1/support/reply", reopen.clone(), 403).await;
    reopen["internal"] = json!(false);
    call(&wallet, "/v1/support/reply", reopen.clone(), 200).await;
    call(&wallet, "/v1/support/reply", reopen, 200).await;
    let result = call(&admin, "/support/thread", new, 200).await;
    assert_eq!("open", result["case"]["state"]);
    assert_eq!(4, result["messages"].as_array().unwrap().len());
    assert_eq!(read["case"]["firstReply"], result["case"]["firstReply"]);
    db.write
        .run(|c| {
            c.execute("DELETE FROM wallet_sessions", [])?;
            Ok(())
        })
        .await
        .unwrap();
    call(&wallet, "/v1/support/thread", mine, 401).await;
    call(&wallet, "/v1/support/cases", badge, 401).await;
}
