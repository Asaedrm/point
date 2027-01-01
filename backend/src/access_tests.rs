use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use tower::ServiceExt;

const KEY: &str = "service-test";
const PASSWORD: &str = "un ejemplo largo para la prueba";

#[path = "counter_access_tests.rs"]
mod counter_access_tests;
struct Client {
    router: Router,
    session: String,
    branch: String,
}

impl Client {
    fn new(path: &Path) -> Self {
        Self {
            router: app(Database::open(path).unwrap(), KEY),
            session: String::new(),
            branch: String::new(),
        }
    }
    fn with_session(&self, session: &str) -> Self {
        Self {
            router: self.router.clone(),
            session: session.into(),
            branch: String::new(),
        }
    }
    async fn call(&self, path: &str, body: Value, status: u16) -> Value {
        self.request(path, body, status, false).await
    }
    async fn mobile(&self, action: &str, body: Value, status: u16) -> Value {
        self.request(&format!("/v1/pos/{action}"), body, status, true)
            .await
    }
    async fn resume(&self, device: &Value, status: u16) -> Value {
        self.mobile(
            "device-session",
            json!({"deviceToken":device["deviceToken"]}),
            status,
        )
        .await
    }
    async fn request(&self, path: &str, body: Value, status: u16, mobile: bool) -> Value {
        let mut req = if body.is_null() {
            Request::get(path)
        } else {
            Request::post(path)
        };
        if mobile {
            req = req.header("x-point-client", "flutter");
            if path.ends_with("/login") {
                req = req.header("x-point-remember", "1");
            }
        }
        if !self.session.is_empty() {
            req = req.header("x-point-session", &self.session);
        }
        if !self.branch.is_empty() {
            req = req.header("x-point-branch", &self.branch);
        }
        let req = req
            .header("Authorization", format!("Bearer {KEY}"))
            .header("Content-Type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.router.clone().oneshot(req).await.unwrap();
        let code = response.status();
        let bytes = to_bytes(response.into_body(), 5 * 1024 * 1024)
            .await
            .unwrap();
        assert_eq!(code, status, "{path}: {}", String::from_utf8_lossy(&bytes));
        serde_json::from_slice(&bytes).unwrap()
    }
    async fn pos(&self, action: &str, body: Value, status: u16) -> Value {
        self.call(&format!("/v1/pos/{action}"), body, status).await
    }
    async fn register(&mut self, tenant: &str) -> String {
        let result=self.pos("register",json!({"tenant":tenant,"login":"ana","name":"Ana","password":PASSWORD,"branchName":"Centro"}),200).await;
        self.session = result["session"].as_str().unwrap().to_owned();
        result["scope"]["branch"].as_str().unwrap().to_owned()
    }
    async fn plus(&self) -> Value {
        self.pos(
            "subscription/activate",
            json!({
                "plan":"Plus","code":"","months":1,"due":14900,"requestId":uuid::Uuid::new_v4()
            }),
            200,
        )
        .await
    }
}

#[tokio::test]
async fn mobile_access_is_separate_from_sessions_and_does_not_extend_device_lifetime() {
    use sha2::{Digest, Sha256};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mobile.sqlite");
    let mut owner = Client::new(&path);
    owner.register("movil").await;
    let credentials = json!({"tenant":"movil","login":"ana","password":PASSWORD});
    let regular = owner.pos("login", credentials.clone(), 200).await;
    assert!(regular.get("deviceToken").is_none());
    assert!(regular.get("deviceExpires").is_none());
    let start = auth::now_ms();
    let saved = owner.mobile("login", credentials.clone(), 200).await;
    let token = saved["deviceToken"].as_str().unwrap();
    assert_eq!(token.len(), 64);
    assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(saved["deviceToken"], saved["session"]);
    let lifetime = 30 * 24 * 60 * 60 * 1000;
    let expiry = saved["deviceExpires"].as_i64().unwrap();
    assert!((start..=auth::now_ms()).contains(&(expiry - lifetime)));
    let db = rusqlite::Connection::open(&path).unwrap();
    let digest: [u8; 32] = Sha256::digest(token).into();
    let session_digest: [u8; 32] = Sha256::digest(saved["session"].as_str().unwrap()).into();
    assert!(
        db.prepare("SELECT 1 FROM staff_devices WHERE digest=? AND session_digest=? AND expires=?")
            .unwrap()
            .exists(rusqlite::params![digest, session_digest, expiry])
            .unwrap()
    );
    let audit = owner.pos("audit", Value::Null, 200).await.to_string();
    assert!(!audit.contains(token));
    owner.with_session(token).pos("me", Value::Null, 401).await;
    owner
        .pos("device-session", json!({"deviceToken":token}), 403)
        .await;
    owner
        .mobile(
            "device-session",
            json!({"deviceToken":saved["session"]}),
            401,
        )
        .await;
    let previous = owner.with_session(saved["session"].as_str().unwrap());
    previous.pos("me", Value::Null, 200).await;
    let renewed = owner.resume(&saved, 200).await;
    assert_eq!(renewed["scope"], saved["scope"]);
    assert!(renewed.get("deviceToken").is_none());
    assert_ne!(renewed["session"], saved["session"]);
    let issued_at = renewed["expires"].as_i64().unwrap() - 12 * 60 * 60 * 1000;
    assert!((start..=auth::now_ms()).contains(&issued_at));
    previous.pos("me", Value::Null, 401).await;
    owner.pos("me", Value::Null, 200).await;

    // Session pruning and process restarts must preserve the independent credential.
    db.execute(
        "UPDATE staff_sessions SET expires=0 WHERE digest=(SELECT session_digest FROM staff_devices)",
        [],
    )
    .unwrap();
    let reopened = Client::new(&path);
    let current = reopened.resume(&saved, 200).await;
    assert_eq!(
        db.query_row("SELECT expires FROM staff_devices", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        expiry
    );
    let other = reopened.mobile("login", credentials, 200).await;
    reopened
        .with_session(current["session"].as_str().unwrap())
        .pos("logout", json!({}), 200)
        .await;
    reopened.resume(&saved, 401).await;
    reopened.resume(&other, 200).await;
    db.execute("UPDATE staff_devices SET expires=0", [])
        .unwrap();
    reopened.resume(&other, 401).await;
}

#[tokio::test]
async fn existing_v2_databases_get_an_empty_bounded_device_registry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    for schema in [
        include_str!("schema.sql"),
        include_str!("auth.sql"),
        include_str!("sales.sql"),
        include_str!("operations.sql"),
        include_str!("wallet.sql"),
    ] {
        db.execute_batch(schema).unwrap();
    }
    db.execute(
        "INSERT INTO pos_products(tenant,branch,name,code,barcode,category,image,stock,price,cost,min)
         VALUES ('legacy','centro','Pan','00123','00123','','',12,390,200,0)",
        [],
    )
    .unwrap();
    db.pragma_update(None, "user_version", 2).unwrap();
    db::backup(&path, &dir.path().join("legacy-backup.sqlite")).unwrap();
    let mut client = Client::new(&path);
    let legacy: (String, i64, i64, Option<String>) = db
        .query_row(
            "SELECT code,stock,price,unit FROM pos_products WHERE tenant='legacy'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(legacy, ("00123".into(), 12, 390, None));
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        11
    );
    client.register("tienda").await;
    let count = || {
        db.query_row("SELECT count(*) FROM staff_devices", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert_eq!(count(), 0);
    let base = auth::now_ms() + 60_000;
    for i in 0..8 {
        db.execute(
            "INSERT INTO staff_devices(digest,tenant,user_id,expires)
             SELECT randomblob(32),tenant,id,? FROM staff",
            [base + i],
        )
        .unwrap();
    }
    let latest = client
        .mobile(
            "login",
            json!({"tenant":"tienda","login":"ana","password":PASSWORD}),
            200,
        )
        .await;
    assert_eq!(count(), 8);
    assert!(
        !db.prepare("SELECT 1 FROM staff_devices WHERE expires=?")
            .unwrap()
            .exists([base])
            .unwrap()
    );
    client.resume(&latest, 200).await;
}

#[tokio::test]
async fn roles_revocation_tenant_isolation_and_audit_cursor() {
    let dir = tempfile::tempdir().unwrap();
    let mut owner = Client::new(&dir.path().join("access.sqlite"));
    owner.pos("catalog", json!({}), 401).await;
    let home = owner.register("centro").await;
    let branch = owner.pos("branches", json!({"name":"Norte"}), 200).await;
    let mut other = owner.with_session("");
    other.branch = other.register("otra").await;
    other.branch = home.clone();
    other.pos("me", Value::Null, 403).await;
    let mut input = json!({"name":"Leo","login":"leo","password":PASSWORD,"active":true,"branch":home,"role":"cashier"});
    let member = owner.pos("staff", input.clone(), 200).await;
    let login = owner
        .mobile(
            "login",
            json!({"tenant":"centro","login":"leo","password":PASSWORD}),
            200,
        )
        .await;
    let mut cashier = owner.with_session(login["session"].as_str().unwrap());
    for path in ["staff", "audit", "overview", "finance", "business"] {
        cashier.pos(path, Value::Null, 403).await;
    }
    cashier
        .pos("business", json!({"mapConsent":false,"version":1}), 403)
        .await;
    cashier
        .pos("products", json!({"requestId":"cashier-try"}), 403)
        .await;
    cashier.pos("catalog", json!({}), 200).await;
    let recovery = cashier
        .pos(
            "recovery-key",
            json!({"action":"generate","password":PASSWORD}),
            200,
        )
        .await;
    cashier.branch = branch["id"].as_str().unwrap().to_owned();
    cashier.pos("catalog", json!({}), 403).await;
    cashier.branch.clear();
    input["id"] = member["id"].clone();
    input["version"] = json!(1);
    input.as_object_mut().unwrap().remove("password");
    input["role"] = json!("manager");
    owner.pos("staff", input.clone(), 200).await;
    owner.resume(&login, 401).await;
    let promoted = owner
        .mobile(
            "login",
            json!({"tenant":"centro","login":"leo","password":PASSWORD}),
            200,
        )
        .await;
    input["version"] = json!(2);
    input["active"] = json!(false);
    owner.pos("staff", input.clone(), 200).await;
    owner.pos("staff", input.clone(), 409).await;
    owner.resume(&promoted, 401).await;
    cashier.pos("catalog", json!({}), 401).await;
    input["version"] = json!(3);
    input["active"] = json!(true);
    owner.pos("staff", input, 200).await;
    owner
        .call(
            "/v1/identity/reset-key",
            json!({"tenant":"centro","login":"leo","password":PASSWORD,
                "recoveryKey":recovery["recoveryKey"]}),
            401,
        )
        .await;
    let audit = owner.pos("audit", Value::Null, 200).await;
    assert!(
        audit["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["action"] == "staff.disable")
    );
    let next = owner
        .pos(
            &format!("audit?after={}", audit["cursor"]),
            Value::Null,
            200,
        )
        .await;
    assert_eq!(next["events"], json!([]));
    let profile = owner.pos("me", Value::Null, 200).await;
    assert_eq!(profile["branches"].as_array().unwrap().len(), 2);
    owner.pos("logout", json!({}), 200).await;
    owner.pos("me", Value::Null, 401).await;
}

#[tokio::test]
async fn map_consent_is_explicit_versioned_and_separate_from_gps() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("map.sqlite");
    let mut owner = Client::new(&path);
    owner.register("papeleria").await;
    let db = rusqlite::Connection::open(&path).unwrap();
    db.pragma_update(None, "foreign_keys", true).unwrap();
    let gps_consent = || {
        db.query_row("SELECT consent_at FROM business_profiles", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let count = || {
        db.query_row("SELECT count(*) FROM business_map_consent", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let profile = json!({"businessName":"Papelería","address":"Privada 1","latitude":19.42,
        "longitude":-99.13,"consent":true});
    owner.pos("business", profile, 200).await;
    let original = owner.pos("business", Value::Null, 200).await;
    let timestamp = gps_consent();
    assert_eq!(count(), 0);
    assert_eq!(original["map"]["current"], false);
    assert!(original["map"]["stateCode"].is_null());
    let notice = &original["map"]["notice"];
    let mut grant = json!({"version":1,"mapConsent":true,"stateCode":"09","notice":notice});
    for invalid in ["", "1", "00", "1a", "33", "99", "090"] {
        let mut body = grant.clone();
        body["stateCode"] = json!(invalid);
        owner.pos("business", body, 400).await;
    }
    for key in ["url", "controller"] {
        let mut body = grant.clone();
        body["notice"][key] = json!("otro");
        owner.pos("business", body, 400).await;
    }
    owner
        .pos(
            "business",
            json!({"version":1,"mapConsent":true,"stateCode":"09"}),
            400,
        )
        .await;
    owner
        .pos(
            "business",
            json!({"version":1,"mapConsent":false,"stateCode":"09"}),
            400,
        )
        .await;
    assert_eq!(count(), 0);
    assert_eq!(
        owner.pos("business", grant.clone(), 200).await["version"],
        2
    );
    let active = owner.pos("business", Value::Null, 200).await;
    assert_eq!(active["map"]["stateCode"], "09");
    assert_eq!(active["map"]["current"], true);
    assert_eq!(active["latitude"], original["latitude"]);
    assert_eq!(active["longitude"], original["longitude"]);
    assert_eq!(gps_consent(), timestamp);
    let mut branch = owner.with_session(&owner.session);
    branch.branch = owner.pos("branches", json!({"name":"Norte"}), 200).await["id"]
        .as_str()
        .unwrap()
        .into();
    assert!(branch.pos("business", Value::Null, 200).await["map"]["stateCode"].is_null());
    branch
        .pos("business", json!({"version":2,"mapConsent":false}), 409)
        .await;

    // A legacy update can remove the private GPS point without altering the opt-in.
    owner
        .mobile(
            "business",
            json!({"businessName":"Papelería","address":"Privada 2","version":2}),
            200,
        )
        .await;
    assert_eq!(
        owner.pos("business", Value::Null, 200).await["map"],
        active["map"]
    );
    db.execute(
        "UPDATE business_map_consent SET notice_url='https://example.invalid/old'",
        [],
    )
    .unwrap();
    let old = owner.pos("business", Value::Null, 200).await;
    assert_eq!(old["map"]["current"], false);
    assert_eq!(old["map"]["stateCode"], "09");
    owner
        .pos("business", json!({"version":3,"mapConsent":false}), 200)
        .await;
    assert_eq!(count(), 0);
    owner.pos("business", grant.clone(), 409).await;
    grant["version"] = json!(4);
    owner.pos("business", grant, 200).await;
    assert_eq!(count(), 1);
    db.execute("DELETE FROM business_profiles", []).unwrap();
    assert_eq!(count(), 0);
    let audit = owner.pos("audit", Value::Null, 200).await.to_string();
    assert!(audit.contains("business.map.grant") && audit.contains("business.map.revoke"));
    assert!(!audit.contains("example.invalid") && !audit.contains("Privada"));
}

#[tokio::test]
async fn migration_keeps_legacy_orders_and_uses_versioned_settings() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("migration.sqlite");
    {
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute_batch(include_str!("schema.sql")).unwrap();
        c.execute_batch(
            r#"PRAGMA user_version=1;
            INSERT INTO stores VALUES ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',x'01','{}');
            INSERT INTO orders(code,body,fingerprint) VALUES ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                '{"id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","status":"Nuevo"}',x'01');"#,
        )
        .unwrap();
    }
    let mut pos = Client::new(&path);
    let order = pos
        .call(
            "/v1/track",
            json!({"code":"a".repeat(32),"id":"b".repeat(32)}),
            200,
        )
        .await;
    assert_eq!(order["status"], "Nuevo");
    pos.register("prueba").await;
    pos.plus().await;
    let update = json!({"pickup":"Módulo B","open":true,"hidden":[],"version":0});
    pos.pos("settings", update.clone(), 200).await;
    pos.pos("settings", update, 409).await;
    assert_eq!(pos.pos("settings", Value::Null, 200).await["version"], 1);
}

#[tokio::test]
async fn settings_retries_are_scoped_and_never_reapply_or_expose_the_key() {
    let dir = tempfile::tempdir().unwrap();
    let mut pos = Client::new(&dir.path().join("settings.sqlite"));
    pos.register("ajustes").await;
    pos.plus().await;
    let update = json!({"requestId":"settings-001","version":0,"open":true,
        "pickup":"Mostrador","hidden":[12],"receiptNote":"Gracias"});
    let mut invalid = update.clone();
    invalid["requestId"] = json!("corta");
    pos.pos("settings", invalid, 400).await;

    let (saved, retry) = tokio::join!(
        pos.pos("settings", update.clone(), 200),
        pos.pos("settings", update.clone(), 200)
    );
    assert_eq!(saved, retry);
    assert_eq!(saved["version"], 1);
    assert!(saved.get("requestId").is_none());
    assert_eq!(pos.pos("settings", Value::Null, 200).await, saved);

    let mut edited = update.clone();
    edited["version"] = json!(1);
    edited["open"] = json!(false);
    pos.pos("settings", edited.clone(), 409).await;
    pos.pos("products", json!({"requestId":"settings-001"}), 409)
        .await;
    edited["requestId"] = json!("settings-002");
    let latest = pos.pos("settings", edited, 200).await;
    assert_eq!(latest["version"], 2);
    assert_eq!(pos.pos("settings", update.clone(), 200).await, saved);
    assert_eq!(pos.pos("settings", Value::Null, 200).await, latest);
    let audit = pos.pos("audit", Value::Null, 200).await;
    assert_eq!(
        audit["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|event| event["action"] == "settings.save")
            .count(),
        2
    );

    let other = pos.pos("branches", json!({"name":"Sur"}), 200).await;
    pos.branch = other["id"].as_str().unwrap().to_owned();
    assert_eq!(pos.pos("settings", update, 200).await, saved);
}

#[tokio::test]
async fn orders_require_atomic_checkout_and_concurrent_tills_share_inventory() {
    let dir = tempfile::tempdir().unwrap();
    let mut pos = Client::new(&dir.path().join("order.sqlite"));
    pos.register("caja").await;
    pos.plus().await;
    let product=pos.pos("products",json!({"requestId":"new-product","name":"Café","code":"12345","category":"Bebidas","stock":2,"price":3500,"cost":800}),200).await;
    let id = &product["id"];
    pos.pos(
        "settings",
        json!({"pickup":"Caja","open":true,"hidden":[],"version":0}),
        200,
    )
    .await;
    let store = pos.pos("publish", json!({}), 200).await;
    let catalog = pos.call("/v1/store", store.clone(), 200).await;
    assert_eq!(catalog["products"][0]["id"], *id);
    assert!(catalog["products"][0].get("cost").is_none());
    let folio = "f".repeat(32);
    let lines = json!([{"id":id,"qty":1,"price":3500}]);
    let order = json!({"code":store["code"],"id":folio,"lines":lines,"channel":"WhatsApp"});
    pos.call("/v1/place", order.clone(), 200).await;
    pos.pos("order-status", json!({"id":folio,"status":"Listo"}), 409)
        .await;
    for status in ["En preparación", "Listo"] {
        pos.pos("order-status", json!({"id":folio,"status":status}), 200)
            .await;
    }
    let sale = json!({"box":"Caja","shiftId":"open-001","requestId":"order-001","orderId":folio,"lines":lines,"payments":{"Efectivo":3500},"received":3500});
    pos.pos("sales", sale.clone(), 409).await;
    assert_eq!(
        pos.call("/v1/track", order.clone(), 200).await["status"],
        "Listo"
    );
    pos.pos(
        "tills",
        json!({"action":"open","box":"Caja","amount":5000,"requestId":"open-001"}),
        200,
    )
    .await;
    let first = pos.pos("sales", sale.clone(), 200).await;
    assert_eq!(first, pos.pos("sales", sale, 200).await);
    assert_eq!(
        pos.call("/v1/track", order, 200).await["status"],
        "Entregado"
    );
    assert_eq!(
        pos.call("/v1/store", store.clone(), 200).await["products"][0]["stock"],
        1
    );
    let other = pos
        .pos(
            "login",
            json!({"tenant":"caja","login":"ana","password":PASSWORD}),
            200,
        )
        .await;
    let second = pos.with_session(other["session"].as_str().unwrap());
    let purchase = |key: &str| json!({"box":"Caja","shiftId":"open-001","requestId":key,"lines":lines,"payments":{"Efectivo":3500},"received":3500});
    let (r1, r2) = tokio::join!(
        pos.pos_status(purchase("order-002")),
        second.pos_status(purchase("order-003"))
    );
    assert!(matches!((r1, r2), (200, 409) | (409, 200)));
    assert_eq!(pos.pos("summary", json!({}), 200).await["total"], 7000);
    assert_eq!(
        pos.call("/v1/store", store, 200).await["products"],
        json!([])
    );
}

impl Client {
    async fn pos_status(&self, body: Value) -> u16 {
        self.router
            .clone()
            .oneshot(
                Request::post("/v1/pos/sales")
                    .header("Authorization", format!("Bearer {KEY}"))
                    .header("Content-Type", "application/json")
                    .header("x-point-session", &self.session)
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
            .as_u16()
    }
}

#[tokio::test]
async fn backup_discards_sessions_and_password_change_revokes_other_devices() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("sessions.sqlite");
    let copy = dir.path().join("snapshot.sqlite");
    let mut owner = Client::new(&source);
    owner.register("punto").await;
    let account = json!({"tenant":"punto","login":"ana","password":PASSWORD});
    let device = owner.mobile("login", account.clone(), 200).await;
    let other = owner.with_session(device["session"].as_str().unwrap());
    let buyer = owner
        .call(
            "/v1/login",
            json!({"phone":"5512349876","name":"Luz","pin":"483792"}),
            200,
        )
        .await;
    let read = json!({"session":buyer["session"]});
    db::backup(&source, &copy).unwrap();
    let restored = Client::new(&copy).with_session(&owner.session);
    restored.pos("me", Value::Null, 401).await;
    restored.resume(&device, 401).await;
    restored.call("/v1/read", read.clone(), 401).await;
    owner.call("/v1/read", read, 200).await;
    other.pos("me", Value::Null, 200).await;
    let new = "frase diferente de al menos 15";
    owner
        .pos(
            "password",
            json!({"oldPassword":PASSWORD,"password":new}),
            200,
        )
        .await;
    other.pos("me", Value::Null, 401).await;
    owner.resume(&device, 401).await;
    owner.pos("me", Value::Null, 401).await;
    owner.pos("login", account, 401).await;
    owner
        .pos(
            "login",
            json!({"tenant":"punto","login":"ana","password":new}),
            200,
        )
        .await;
}

#[tokio::test]
async fn staff_order_repricing_never_leaks_cost_or_changes_quantity() {
    let dir = tempfile::tempdir().unwrap();
    let mut pos = Client::new(&dir.path().join("manual.sqlite"));
    pos.register("tienda").await;
    let product=pos.pos("products",json!({"requestId":"product01","name":"Té","category":"Bebidas","code":"TE01","price":3000,"stock":5,"cost":500}),200).await;
    let id = product["id"].clone();
    let mut order = json!({"id":"e".repeat(32),"lines":[{"id":id,"qty":2,"price":3000}]});
    let saved = pos.pos("orders", order.clone(), 200).await;
    assert_eq!(saved["channel"], "WhatsApp");
    assert_eq!(pos.pos("orders", order.clone(), 200).await, saved);
    pos.pos(
        "products",
        json!({"id":id,"requestId":"update01","price":3200,"version":product["version"]}),
        200,
    )
    .await;
    let prepare = json!({"id":order["id"],"status":"En preparación"});
    pos.pos("order-status", prepare.clone(), 409).await;
    pos.pos("orders/reprice", order.clone(), 409).await;
    order["lines"][0]["price"] = json!(3200);
    let reviewed = pos.pos("orders/reprice", order.clone(), 200).await;
    assert_eq!(reviewed["lines"][0]["price"], 3200);
    assert!(reviewed["lines"][0].get("cost").is_none());
    order["lines"][0]["qty"] = json!(1);
    pos.pos("orders/reprice", order, 400).await;
    assert_eq!(
        pos.pos("orders", Value::Null, 200).await["orders"],
        json!([reviewed])
    );
    pos.pos("order-status", prepare.clone(), 200).await;
    pos.pos(
        "stock",
        json!({"id":id,"requestId":"out-stock","action":"out","qty":5,"reason":"Retiro"}),
        200,
    )
    .await;
    pos.pos("order-status", prepare.clone(), 200).await;
    pos.pos(
        "order-status",
        json!({"id":prepare["id"],"status":"Listo"}),
        409,
    )
    .await;
    assert_eq!(
        pos.pos("orders", Value::Null, 200).await["orders"][0]["status"],
        "En preparación"
    );
    pos.pos(
        "order-status",
        json!({"id":prepare["id"],"status":"Cancelado"}),
        200,
    )
    .await;
}

#[tokio::test]
async fn service_metrics_contain_only_aggregate_data() {
    let dir = tempfile::tempdir().unwrap();
    let client = Client::new(&dir.path().join("status.sqlite"));
    client.pos("staff", Value::Null, 401).await;
    let req = |path: &str| {
        Request::get(path)
            .header("Authorization", format!("Bearer {KEY}"))
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        client
            .router
            .clone()
            .oneshot(req("/health"))
            .await
            .unwrap()
            .status(),
        204
    );
    let response = client.router.oneshot(req("/metrics")).await.unwrap();
    let data =
        String::from_utf8(to_bytes(response.into_body(), 2048).await.unwrap().to_vec()).unwrap();
    assert!(data.contains("point_http_requests_total{result=\"rejected\"} 1"));
    assert!(!data.contains(KEY));
    assert!(!data.contains("staff"));
}

#[tokio::test]
async fn live_versions_follow_commits_and_enforce_scope() {
    let dir = tempfile::tempdir().unwrap();
    let mut ana = Client::new(&dir.path().join("live.sqlite"));
    let branch = ana.register("centro").await;
    ana.plus().await;
    let mut other = ana.with_session("");
    let foreign = other.register("otra").await;
    let watches = json!([
        {"kind":"app","session":ana.session},
        {"kind":"pos","session":ana.session,"branch":branch},
        {"kind":"pos","session":other.session},
        {"kind":"pos","session":ana.session,"branch":foreign},
        {"kind":"wallet","session":ana.session},
        {"kind":"admin","session":ana.session}
    ]);
    let path = "/v1/live/versions";
    let before = ana.call(path, watches.clone(), 200).await;
    assert!(before[0].is_string() && before[1].is_string() && before[2].is_string());
    assert!(before[3].is_null() && before[4].is_null() && before[5].is_null());
    let cursor = ana.call("/v1/live/wait", json!(0), 200).await;
    ana.pos(
        "settings",
        json!({"version":0,"open":true,"pickup":"Centro","hidden":[],"receiptNote":""}),
        200,
    )
    .await;
    assert_ne!(cursor, ana.call("/v1/live/wait", cursor.clone(), 200).await);
    let after = ana.call(path, watches.clone(), 200).await;
    assert_ne!(before[0], after[0]);
    assert_ne!(before[1], after[1]);
    assert_eq!(before[2], after[2]);
    ana.pos("logout", json!({}), 200).await;
    let closed = other.call(path, watches, 200).await;
    assert!(closed[0].is_null() && closed[1].is_null());
}

#[tokio::test]
async fn recovery_key_is_private_single_use_and_independent_of_email_and_devices() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("keys.sqlite");
    let mut client = Client::new(&path);
    client.register("tienda").await;
    let credentials = json!({"tenant":"tienda","login":"ana","password":PASSWORD});
    let saved = client.mobile("login", credentials.clone(), 200).await;
    let generate = json!({"action":"generate","password":PASSWORD});
    let key = "recovery-key";
    let reset = "/v1/identity/reset-key";
    let new_password = "otra contraseña de prueba segura";
    let request = |secret: &Value| {
        json!({"tenant":"tienda","login":"ana",
        "password":new_password,"recoveryKey":secret})
    };
    client
        .with_session("")
        .pos(key, generate.clone(), 401)
        .await;
    client
        .pos(
            key,
            json!({"action":"generate","password":"incorrecta"}),
            401,
        )
        .await;
    assert_eq!(
        client.pos("me", Value::Null, 200).await["recoveryKey"],
        false
    );
    let first = client.pos(key, generate.clone(), 200).await;
    let secret = client.pos(key, generate, 200).await["recoveryKey"].clone();
    assert_eq!(secret.as_str().unwrap().len(), 35);
    let profile = client.pos("me", Value::Null, 200).await;
    assert_eq!(profile["recoveryKey"], true);
    assert_eq!(profile["verified"], false);
    let audit = client.pos("audit", Value::Null, 200).await.to_string();
    assert!(!audit.contains(secret.as_str().unwrap()));
    let backup = dir.path().join("copy.sqlite");
    db::backup(&path, &backup).unwrap();
    let copy = rusqlite::Connection::open(&backup).unwrap();
    assert!(
        !copy
            .prepare("SELECT 1 FROM staff_recovery_keys")
            .unwrap()
            .exists([])
            .unwrap()
    );
    let db = rusqlite::Connection::open(&path).unwrap();
    let digest: Vec<u8> = db
        .query_row("SELECT digest FROM staff_recovery_keys", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        digest,
        security::recovery_digest(secret.as_str().unwrap()).unwrap()
    );
    client
        .call(reset, request(&first["recoveryKey"]), 401)
        .await;
    let mut invalid = request(&secret);
    invalid["password"] = json!("corta");
    client.call(reset, invalid, 400).await;
    let mut other = Client::new(&path);
    other.register("otra").await;
    let mut wrong = request(&secret);
    wrong["tenant"] = json!("otra");
    other.call(reset, wrong, 401).await;

    let formatted = json!(secret.as_str().unwrap().replace('-', "").to_uppercase());
    let success = other.call(reset, request(&formatted), 200).await;
    assert!(success["notificationEmail"].is_null() && success["session"].is_null());
    other.call(reset, request(&secret), 401).await;
    client.pos("me", Value::Null, 401).await;
    client.resume(&saved, 401).await;
    client.pos("login", credentials, 401).await;
    let login = client
        .pos(
            "login",
            json!({"tenant":"tienda","login":"ana","password":new_password}),
            200,
        )
        .await;
    let restored = client.with_session(login["session"].as_str().unwrap());
    assert_eq!(
        restored.pos("me", Value::Null, 200).await["recoveryKey"],
        false
    );
    other.pos("me", Value::Null, 200).await;
}

#[tokio::test]
async fn recovery_key_revocation_and_password_change_are_final() {
    let dir = tempfile::tempdir().unwrap();
    let mut client = Client::new(&dir.path().join("revoke.sqlite"));
    client.register("centro").await;
    let manage = |action| json!({"action":action,"password":PASSWORD});
    let request = |value: Value| {
        json!({"tenant":"centro","login":"ana",
        "password":"otra contraseña de prueba","recoveryKey":value["recoveryKey"]})
    };
    let first = client.pos("recovery-key", manage("generate"), 200).await;
    client.pos("recovery-key", manage("revoke"), 200).await;
    client
        .call("/v1/identity/reset-key", request(first), 401)
        .await;
    let second = client.pos("recovery-key", manage("generate"), 200).await;
    client
        .pos(
            "password",
            json!({"oldPassword":PASSWORD,"password":"contraseña nueva de ana"}),
            200,
        )
        .await;
    client
        .call("/v1/identity/reset-key", request(second), 401)
        .await;
}

#[tokio::test]
async fn recovery_requires_both_verified_contacts_and_same_provider_subject() {
    let dir = tempfile::tempdir().unwrap();
    let mut client = Client::new(&dir.path().join("identity.sqlite"));
    client.register("tienda").await;
    let target = json!({"app":"pos","tenant":"tienda","login":"ana"});
    let contact = json!({"email":"ana@example.test","phone":"525500001234"});
    let contacts = "/v1/identity/contacts";
    let social = "/v1/identity/social";
    let proof =
        json!({"target":target,"email":contact["email"],"provider":"google","subject":"one"});
    client.call(social, proof.clone(), 401).await;
    let link = json!({"action":"link","target":target,"contact":contact,"secret":PASSWORD});
    client.call(contacts, link.clone(), 200).await;
    client.call(contacts, link, 409).await;
    let recovery = client
        .pos(
            "recovery-key",
            json!({"action":"generate","password":PASSWORD}),
            200,
        )
        .await;
    let login = client.call(social, proof.clone(), 200).await;
    assert!(login.get("deviceToken").is_none());
    let device = client
        .mobile(
            "login",
            json!({"tenant":"tienda","login":"ana","password":PASSWORD}),
            200,
        )
        .await;
    let mut mismatch = proof;
    mismatch["subject"] = json!("two");
    client.call(social, mismatch, 401).await;
    let mut reset = json!({"action":"reset","target":target,"contact":contact,"secret":"otra contraseña de prueba"});
    reset["contact"]["phone"] = json!("525500004321");
    client.call(contacts, reset.clone(), 401).await;
    client.pos("me", Value::Null, 200).await;
    reset["contact"] = contact;
    client.call(contacts, reset, 200).await;
    client
        .call(
            "/v1/identity/reset-key",
            json!({"tenant":"tienda","login":"ana",
        "password":PASSWORD,"recoveryKey":recovery["recoveryKey"]}),
            401,
        )
        .await;
    client.pos("me", Value::Null, 401).await;
    client.resume(&device, 401).await;
    client
        .with_session(login["session"].as_str().unwrap())
        .pos("me", Value::Null, 401)
        .await;
}

#[tokio::test]
async fn wallet_reset_revokes_passkeys_and_preserves_account() {
    let dir = tempfile::tempdir().unwrap();
    let c = Client::new(&dir.path().join("keys.sqlite"));
    let contact = json!({"phone":"525500001111","email":"cliente@example.test"});
    let target = json!({"app":"wallet","phone":contact["phone"]});
    let buyer = c
        .call(
            "/v1/identity/signup",
            json!({"app":"wallet","contact":contact,
        "data":{"phone":contact["phone"],"pin":"719283","name":"Cliente"}}),
            200,
        )
        .await;
    assert_eq!(buyer["profile"]["verified"], true);
    let key = "/v1/identity/key";
    let add = json!({"op":"add","session":buyer["session"],"id":"id","public":"key","handle":"handle","counter":0});
    c.call(key, add.clone(), 200).await;
    c.call(key, add, 409).await;
    let login = json!({"op":"login","id":"id","public":"key","previous":0,"counter":1});
    let signed = c.call(key, login.clone(), 200).await;
    c.call(key, login, 401).await;
    assert_eq!(signed["profile"]["code"], buyer["profile"]["code"]);
    c.call(
        "/v1/identity/contacts",
        json!({"action":"reset","contact":contact,"target":target,"secret":"962437"}),
        200,
    )
    .await;
    c.call("/v1/read", json!({"session":signed["session"]}), 401)
        .await;
    c.call(key, json!({"op":"get","id":"id"}), 401).await;
    let result = c
        .call(
            "/v1/login",
            json!({"phone":contact["phone"],"pin":"962437"}),
            200,
        )
        .await;
    assert_eq!(result["profile"]["code"], buyer["profile"]["code"]);
}

#[tokio::test]
async fn storefront_domains_holds_and_scanned_pickups_are_branch_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let mut pos = Client::new(&dir.path().join("shops.sqlite"));
    pos.register("veracruzana").await;
    pos.plus().await;
    let first=pos.pos("products",json!({"requestId":"create001","name":"Café","code":"0123456789012","category":"Bebidas","stock":2,"price":3500,"cost":800}),200).await;
    let second=pos.pos("products",json!({"requestId":"create002","name":"Té","code":"TE","category":"Bebidas","stock":1,"price":2500,"cost":500}),200).await;
    let hidden=pos.pos("products",json!({"requestId":"create003","name":"Interno","code":"OTRO","category":"Bebidas","stock":4,"price":2500,"cost":500}),200).await;
    pos.pos(
        "settings",
        json!({"pickup":"Sucursal centro","open":true,"hidden":[hidden["id"]],"version":0}),
        200,
    )
    .await;
    let store = pos.pos("publish", json!({}), 200).await;
    assert_eq!(store["slug"], "centro");
    assert_eq!(pos.pos("publish", json!({}), 200).await, store);
    assert_eq!(
        pos.call("/v1/store-domain", json!({"slug":"centro"}), 200)
            .await["code"],
        store["code"]
    );
    pos.call("/v1/store-domain", json!({"slug":"centro.example"}), 400)
        .await;
    let mut alt = pos.with_session("");
    alt.register("nuevo").await;
    alt.plus().await;
    let other = alt.pos("publish", json!({}), 200).await;
    assert!(other["slug"].as_str().unwrap().starts_with("centro-"));
    assert_ne!(other["code"], store["code"]);
    assert_eq!(
        pos.call("/v1/store", store.clone(), 200).await["products"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let lines =
        json!([{"id":first["id"],"qty":2,"price":3500},{"id":second["id"],"qty":1,"price":2500}]);
    let draft =
        json!({"code":store["code"],"id":"a".repeat(32),"lines":lines,"channel":"Tienda en línea"});
    let mut retry = draft.clone();
    retry["id"] = json!("b".repeat(32));
    let (a, b) = tokio::join!(
        pos.call("/v1/place", draft.clone(), 200),
        pos.call("/v1/place", retry.clone(), 200)
    );
    assert_ne!(a["changed"], b["changed"]);
    let accepted = if a["changed"] == true { retry } else { draft };
    let id = accepted["id"].clone();
    assert_eq!(pos.call("/v1/place", accepted.clone(), 200).await["id"], id);
    assert_eq!(
        pos.call("/v1/store", store.clone(), 200).await["products"],
        json!([])
    );
    alt.pos(
        "order-status",
        json!({"id":id,"status":"En preparación"}),
        409,
    )
    .await;
    for status in ["En preparación", "Listo"] {
        pos.pos("order-status", json!({"id":id,"status":status}), 200)
            .await;
    }
    pos.pos(
        "tills",
        json!({"requestId":"till0001","box":"Caja","action":"open","amount":0}),
        200,
    )
    .await;
    let mut sale = json!({"box":"Caja","shiftId":"till0001","requestId":"pickup001","lines":lines,"payments":{"Efectivo":9500},"received":9500});
    pos.pos("sales", sale.clone(), 409).await; // Cannot sell a confirmed pickup to another shopper.
    sale["orderId"] = id;
    pos.pos("sales", sale.clone(), 409).await;
    for bad in [
        json!([{"code":"123456789012","qty":2}]),
        json!([{"code":"123456789012","qty":1},{"code":"TE","qty":1}]),
        json!([{"code":"0123456789012","qty":2},{"code":"123456789012","qty":1}]),
        json!([{"code":"OTRO","qty":2},{"code":"TE","qty":1}]),
    ] {
        sale["pickupScans"] = bad;
        pos.pos("sales", sale.clone(), 409).await;
    }
    assert_eq!(
        pos.call("/v1/track", accepted.clone(), 200).await["status"],
        "Listo"
    );
    sale["pickupScans"] = json!([{"code":"TE","qty":1},{"code":"123456789012","qty":2}]);
    sale["received"] = json!(2);
    pos.pos("sales", sale.clone(), 400).await;
    assert_eq!(
        pos.pos("snapshot", Value::Null, 200).await["branch"]["products"][0]["pickupHeld"],
        2
    );
    sale["received"] = json!(9500);
    let sold = pos.pos("sales", sale.clone(), 200).await;
    assert_eq!(pos.pos("sales", sale, 200).await, sold);
    let tracked = pos.call("/v1/track", accepted, 200).await;
    assert_eq!(tracked["status"], "Entregado");
    assert!(!tracked.to_string().contains("123456789012"));
    let snapshot = pos.pos("snapshot", Value::Null, 200).await;
    assert_eq!(snapshot["branch"]["products"][0]["pickupHeld"], 0);
    assert_eq!(snapshot["branch"]["products"][0]["stock"], 0);
    assert_eq!(snapshot["branch"]["sales"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn pending_pickup_expires_but_confirmed_reservations_survive_upgrades_until_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pickup.sqlite");
    let mut pos = Client::new(&path);
    pos.register("papeleria").await;
    pos.plus().await;
    let pencil = pos
        .pos(
            "products",
            json!({
                "requestId":"pencils01", "name":"Lápiz", "code":"P2H",
                "category":"Papelería", "stock":1, "price":1300, "cost":500
            }),
            200,
        )
        .await;
    pos.pos(
        "settings",
        json!({"pickup":"Tienda", "open":true, "hidden":[], "version":0}),
        200,
    )
    .await;
    let store = pos.pos("publish", json!({}), 200).await;
    let id = "f".repeat(32);
    let order = json!({"code":store["code"], "id":id, "channel":"Tienda en línea",
                       "lines":[{"id":pencil["id"],"qty":1,"price":1300}]});
    pos.call("/v1/place", order.clone(), 200).await;
    let db = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(
        db.execute(
            "UPDATE pickup_holds SET expires=1 WHERE expires IS NOT NULL",
            []
        )
        .unwrap(),
        1
    );
    assert_eq!(
        pos.call("/v1/store", store.clone(), 200).await["products"][0]["stock"],
        1
    );
    pos.pos(
        "order-status",
        json!({"id":id,"status":"En preparación"}),
        200,
    )
    .await;
    pos.pos(
        "stock",
        json!({"id":pencil["id"], "requestId":"remove01", "action":"out",
                             "qty":1, "reason":"Retiro"}),
        409,
    )
    .await;
    // Simulate an installation that already had accepted orders before holds.
    assert_eq!(
        db.execute("DELETE FROM pickup_holds WHERE expires IS NULL", [])
            .unwrap(),
        1
    );
    let reopened = Client::new(&path).with_session(&pos.session);
    assert_eq!(
        reopened.call("/v1/store", store.clone(), 200).await["products"],
        json!([])
    );
    for _ in 0..2 {
        reopened
            .pos("order-status", json!({"id":id,"status":"Cancelado"}), 200)
            .await;
    }
    let after = Client::new(&path);
    assert_eq!(
        after.call("/v1/store", store, 200).await["products"][0]["stock"],
        1
    );
    assert_eq!(
        after.call("/v1/track", order, 200).await["status"],
        "Cancelado"
    );
}

#[tokio::test]
async fn store_selection_preserves_existing_publications_and_requires_opt_in_for_new_products() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("selection.sqlite");
    let mut pos = Client::new(&path);
    pos.register("fruteria").await;
    pos.plus().await;
    let product = |code: &str, qty: i64| {
        json!({"requestId":format!("item-{code}"),"name":code,
        "code":code,"category":"Fruta","stock":qty,"price":2300,"cost":1200})
    };
    let apple = pos.pos("products", product("Manzana", 2), 200).await;
    let peach = pos.pos("products", product("Durazno", 0), 200).await;
    let pear = pos.pos("products", product("Pera", 3), 200).await;
    let settings = json!({"pickup":"Mostrador","open":true,"hidden":[pear["id"]],"version":0});
    pos.pos("settings", settings.clone(), 200).await;
    let shop = pos.pos("publish", json!({}), 200).await;
    // Simulate the old schema where the only saved list contained exclusions.
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute(
            "UPDATE branch_settings SET settings=json_remove(settings,'$.visible')",
            [],
        )
        .unwrap();
    let reopened = Client::new(&path).with_session(&pos.session);
    let plum = reopened.pos("products", product("Ciruela", 5), 200).await;
    let saved = reopened.pos("settings", Value::Null, 200).await;
    assert_eq!(saved["visible"], json!([apple["id"], peach["id"]]));
    reopened.pos("stock", json!({"id":peach["id"],"requestId":"restock01","action":"in","qty":2,"reason":"Reposición"}),200).await;
    let mut legacy = settings.clone();
    legacy["version"] = json!(1);
    legacy["receiptNote"] = json!("Gracias");
    reopened.pos("settings", legacy, 200).await;
    assert_eq!(reopened.pos("publish", json!({}), 200).await, shop);
    let public = reopened.call("/v1/store", shop.clone(), 200).await;
    assert_eq!(public["products"].as_array().unwrap().len(), 2);
    assert_eq!(public["products"][0]["id"], apple["id"]);
    assert_eq!(public["products"][1]["id"], peach["id"]);
    let mut other = reopened.with_session("");
    other.register("otro").await;
    let foreign = other.pos("products", product("Papaya", 3), 200).await;
    let mut next = settings;
    next["version"] = json!(2);
    for invalid in [
        json!([foreign["id"]]),
        json!([plum["id"], plum["id"]]),
        json!([pear["id"]]),
    ] {
        next["visible"] = invalid;
        reopened.pos("settings", next.clone(), 409).await;
    }
    next["visible"] = json!([plum["id"]]);
    reopened.pos("settings", next, 200).await;
    let selected = reopened.call("/v1/store", shop, 200).await;
    assert_eq!(selected["products"].as_array().unwrap().len(), 1);
    assert_eq!(selected["products"][0]["id"], plum["id"]);
}

#[tokio::test]
async fn settings_without_plus_allow_receipt_note_but_cannot_start_store() {
    let dir = tempfile::tempdir().unwrap();
    let mut owner = Client::new(&dir.path().join("non-plus.sqlite"));
    owner.register("prueba").await;
    let mut settings =
        json!({"pickup":"Caja","open":false,"hidden":[],"version":0,"receiptNote":"Gracias"});
    owner.pos("settings", settings.clone(), 200).await;
    settings["version"] = json!(1);
    settings["open"] = json!(true);
    owner.pos("settings", settings.clone(), 403).await;
    owner.pos("publish", json!({}), 403).await;
    owner.plus().await;
    owner.pos("settings", settings, 200).await;
}

#[path = "permission_tests.rs"]
mod permission_tests;

#[tokio::test]
async fn global_catalog_requires_consent_independent_agreement_and_prices_permission() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Client::new(&dir.path().join("global.sqlite"));
    let find = |q: &str| json!({"query":q});
    let empty = json!({"products":[]});
    a.pos("global-catalog", find("cafe"), 401).await;
    let home = a.register("cafeteria").await;
    a.pos("global-catalog", find("ca"), 400).await;
    a.pos("global-catalog", find(&"x".repeat(101)), 400).await;
    a.pos("staff",json!({"name":"Leo","login":"leo","password":PASSWORD,"active":true,"branch":home,"role":"cashier"}),200).await;
    let login = a
        .pos(
            "login",
            json!({"tenant":"cafeteria","login":"leo","password":PASSWORD}),
            200,
        )
        .await;
    a.with_session(login["session"].as_str().unwrap())
        .pos("global-catalog", find("cafe"), 403)
        .await;
    let mut b = a.with_session("");
    b.register("tiendita").await;
    let mut c = a.with_session("");
    c.register("abarrotes").await;
    let product = json!({"name":"Café-Moka 500 ml","code":"036000291452","category":"Bebidas","price":2010,"stock":10,"cost":1015,
        "shareCatalog":true,"requestId":"catalog-0001"});
    let saved = a.pos("products", product.clone(), 200).await;
    assert_eq!(a.pos("products", product.clone(), 200).await, saved);
    let mut branch = a.with_session(&a.session);
    branch.branch = a.pos("branches", json!({"name":"Norte"}), 200).await["id"]
        .as_str()
        .unwrap()
        .into();
    branch.pos("products", product.clone(), 200).await;
    assert_eq!(b.pos("global-catalog", find("cafe"), 200).await, empty);

    let mut alias = product.clone();
    alias["code"] = json!("0036000291452");
    alias["name"] = json!("Cafe moka 0,5 L");
    alias["price"] = json!(700);
    let saved_b = b.pos("products", alias, 200).await;
    let expected = json!({"products":[{"name":"Café-Moka 500 ml","code":"036000291452","category":"Bebidas"}]});
    for q in [
        "Café",
        "cafemoka",
        "MOka de 500",
        "500ml",
        "0.5L",
        "036000291452",
        "0036000291452",
        "00036000291452",
    ] {
        assert_eq!(
            c.mobile("global-catalog", find(q), 200).await,
            expected,
            "{q}"
        );
    }
    for q in [
        "600 ml",
        "5000 ml",
        "500 g",
        "1500",
        "0360002",
        "%cafe_zzz%",
    ] {
        assert_eq!(c.pos("global-catalog", find(q), 200).await, empty, "{q}");
    }
    // The contact/price fields and a merchant-specific category are not public.
    for (merchant, category) in [(&a, "Bebidas"), (&b, "Pasillo norte")] {
        let mut another = product.clone();
        another["requestId"] = json!("catalog-0002");
        another["code"] = json!("75004699");
        another["name"] = json!("Agua 350 ml");
        another["category"] = json!(category);
        merchant.pos("products", another, 200).await;
    }
    assert_eq!(
        c.pos("global-catalog", find("agua"), 200).await,
        json!({"products":[{"name":"Agua 350 ml","code":"75004699","category":"Otros"}]})
    );
    // A commercial edit preserves consent. A contradictory presentation hides
    // the proposal until that contribution is withdrawn.
    a.pos("products",json!({"id":saved["id"],"version":saved["version"],"price":2990,"requestId":"catalog-price"}),200).await;
    assert_eq!(c.pos("global-catalog", find("cafe"), 200).await, expected);
    let mut conflict = product;
    conflict["name"] = json!("Café Moka 600 ml");
    let bad = c.pos("products", conflict, 200).await;
    assert_eq!(a.pos("global-catalog", find("cafe"), 200).await, empty);
    c.pos("products",json!({"id":bad["id"],"version":bad["version"],"archived":true,"requestId":"catalog-archive"}),200).await;
    assert_eq!(a.pos("global-catalog", find("cafe"), 200).await, expected);
    b.pos("products",json!({"id":saved_b["id"],"version":saved_b["version"],"name":"Otra presentación","shareCatalog":true,"requestId":"catalog-edit"}),200).await;
    assert_eq!(a.pos("global-catalog", find("cafe"), 200).await, empty);
}

#[tokio::test]
async fn global_catalog_ignores_local_only_records_without_blocking_inventory() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Client::new(&dir.path().join("private.sqlite"));
    a.register("privada").await;
    let mut b = a.with_session("");
    b.register("privadados").await;
    let internal = "2000000000015"; // valid check digit, generated namespace
    for m in [&a, &b] {
        for (code, mut fields) in [
            (internal, json!({"shareCatalog":true})),
            ("75004699", json!({})),
            ("75007614", json!({"shareCatalog":"true"})),
            ("036000291452", json!({"shareCatalog":true,"unit":"kg"})),
            (
                "75009809",
                json!({"shareCatalog":true,"name":"Marca 55-33-444-555"}),
            ),
            ("SKU-A", json!({"shareCatalog":true})),
            ("75009800", json!({"shareCatalog":true})),
        ] {
            fields["code"] = json!(code);
            if fields["name"].is_null() {
                fields["name"] = json!("Marca local");
            }
            fields["category"] = json!("Bebidas");
            fields["price"] = json!(100);
            fields["requestId"] = json!(uuid::Uuid::new_v4());
            let row = m.pos("products", fields, 200).await;
            assert_eq!(row["code"], code);
        }
    }
    assert_eq!(
        a.pos("global-catalog", json!({"query":"marca"}), 200).await,
        json!({"products":[]})
    );
}
