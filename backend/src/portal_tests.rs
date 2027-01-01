use super::*;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

const PASS: &str = "solo una cuenta de ensayo local";
const LEGACY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

struct Client {
    app: Router,
    session: String,
    portal: &'static str,
}

impl Client {
    fn as_portal(&self, portal: &'static str) -> Self {
        Self {
            app: self.app.clone(),
            session: self.session.clone(),
            portal,
        }
    }

    fn session(&self, login: &Value) -> Self {
        Self {
            app: self.app.clone(),
            session: login["session"].as_str().unwrap().into(),
            portal: self.portal,
        }
    }

    async fn request(&self, path: &str, body: Value, expected: u16) -> Value {
        let route = if path.starts_with('/') {
            path.to_owned()
        } else {
            format!("/v1/pos/{path}")
        };
        let mut req = if body.is_null() {
            Request::get(route)
        } else {
            Request::post(route)
        };
        if !self.portal.is_empty() {
            req = req.header("X-Point-Portal", self.portal);
        }
        if !self.session.is_empty() {
            req = req.header("X-Point-Session", &self.session);
        }
        let req = req
            .header("Authorization", "Bearer test")
            .header("Content-Type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), expected, "{path}");
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
    }

    async fn versions(&self) -> Value {
        self.request(
            "/v1/live/versions",
            json!([
                {"kind":"admin","session":self.session},
                {"kind":"pos","session":self.session},
                {"kind":"app","session":self.session}
            ]),
            200,
        )
        .await
    }
    async fn begin(&self) -> Vec<u8> {
        let pair = self
            .request("two-factor", json!({"action":"begin","password":PASS}), 200)
            .await;
        BASE32_NOPAD
            .decode(pair["secret"].as_str().unwrap().as_bytes())
            .unwrap()
    }
    async fn finish(&self, key: &[u8]) -> Value {
        let result = self
            .request(
                "two-factor",
                json!({"action":"enable","password":PASS,
            "otp":code(key,now_ms()/30_000)}),
                200,
            )
            .await;
        assert_eq!(result["recoveryCodes"].as_array().unwrap().len(), 8);
        result["recoveryCodes"].clone()
    }
}

async fn setup() -> (tempfile::TempDir, Database, Client) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("portals.sqlite")).unwrap();
    let hash = auth::hash_password(PASS.into()).await.unwrap();
    db.write.run(move|c|{
        c.execute_batch("INSERT INTO branches(tenant,id,name) VALUES ('platform','a','Sede'),('shop','b','Centro');")?;
        c.execute("INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES
            ('platform','admin','a','titular','Titular','owner',?1),
            ('platform','11111111111111111111111111111111','a','agente','Agente','owner',?1),
            ('shop','admin','b','titular','Titular','owner',?1)",[hash])?;
        c.execute("INSERT INTO staff_sessions VALUES(?,'platform','admin',?)",
            params![&Sha256::digest(LEGACY.as_bytes())[..],now_ms()+60_000])?;
        Ok(())
    }).await.unwrap();
    let app = crate::app(db.clone(), "test");
    (
        dir,
        db,
        Client {
            app,
            session: String::new(),
            portal: "admin",
        },
    )
}

fn credentials() -> Value {
    json!({"tenant":"platform","login":"titular","password":PASS})
}

#[tokio::test]
async fn login_audiences_cannot_cross_http_live_or_alternate_identity_flows() {
    let (_dir, _db, admin) = setup().await;
    let app = admin.as_portal("app");
    let mut merchant = credentials();
    merchant["tenant"] = json!("shop");
    admin.request("login", merchant.clone(), 403).await;
    app.request("login", credentials(), 403).await;
    let agent = json!({"tenant":"platform","login":"agente","password":PASS});
    for client in [&app, &admin] {
        client.request("login", agent.clone(), 403).await;
        let old = client.session(&json!({"session":LEGACY}));
        old.request("me", Value::Null, 403).await;
        assert_eq!(old.versions().await, json!([null, null, null]));
    }
    let ordinary = app.session(&app.request("login", merchant, 200).await);
    ordinary.as_portal("").request("me", Value::Null, 200).await;
    ordinary
        .as_portal("admin")
        .request("me", Value::Null, 403)
        .await;
    ordinary.request("platform/summary", Value::Null, 403).await;
    ordinary
        .request("platform/membership-sales", Value::Null, 403)
        .await;
    ordinary
        .request("platform/membership-sales", json!({"payments":[]}), 403)
        .await;
    let watch = ordinary.versions().await;
    assert!(watch[0].is_null() && watch[1].is_string() && watch[2].is_string());
    let target = json!({"app":"pos","tenant":"platform","login":"titular"});
    app.request(
        "/v1/identity/social",
        json!({"target":target,"provider":"google","email":"test@example.invalid","subject":"x"}),
        403,
    )
    .await;
    for action in ["reset", "link"] {
        app.request(
            "/v1/identity/contacts",
            json!({"target":target,"action":action,"secret":PASS,
            "contact":{"email":"test@example.invalid","phone":""}}),
            403,
        )
        .await;
    }
    admin
        .request(
            "register",
            json!({"tenant":"test","login":"ana","password":PASS,"name":"Ana","branchName":"A"}),
            403,
        )
        .await;
}

#[tokio::test]
async fn recovery_key_requires_a_fresh_factor_and_preserves_it_after_reset() {
    let (_dir, db, admin) = setup().await;
    let app = admin.as_portal("app");
    let login = json!({"tenant":"shop","login":"titular","password":PASS});
    let owner = app.session(&app.request("login", login.clone(), 200).await);
    let secret = owner.begin().await;
    owner
        .request(
            "two-factor",
            json!({"action":"enable","password":PASS,
        "otp":code(&secret,now_ms()/30_000)}),
            200,
        )
        .await;
    // Simulate the next time windows without sleeping.
    let advance = || {
        db.write.run(|c| {
            c.execute("UPDATE staff_totp SET last_step=last_step-2", [])?;
            Ok(())
        })
    };
    advance().await.unwrap();
    let mut auth = login.clone();
    auth["otp"] = json!(code(&secret, now_ms() / 30_000));
    let owner = app.session(&app.request("login", auth.clone(), 200).await);
    let mut manage = json!({"action":"generate","password":PASS});
    owner.request("recovery-key", manage.clone(), 401).await;
    manage["otp"] = auth["otp"].clone();
    owner.request("recovery-key", manage.clone(), 401).await;
    advance().await.unwrap();
    manage["otp"] = json!(code(&secret, now_ms() / 30_000));
    let key = owner.request("recovery-key", manage.clone(), 200).await;
    manage["action"] = json!("revoke");
    owner.request("recovery-key", manage, 401).await;
    let new_password = "una contraseña nueva para el negocio";
    app.request(
        "/v1/identity/reset-key",
        json!({"tenant":"shop","login":"titular",
        "password":new_password,"recoveryKey":key["recoveryKey"]}),
        200,
    )
    .await;
    owner.request("me", Value::Null, 401).await;
    let next = json!({"tenant":"shop","login":"titular","password":new_password});
    assert_eq!(
        app.request("login", next, 200).await,
        json!({"twoFactorRequired":true})
    );
}

#[tokio::test]
async fn enrollment_and_recovery_require_fresh_proofs_and_revoke_old_sessions() {
    let (dir, db, admin) = setup().await;
    let start = admin.request("login", credentials(), 200).await;
    assert_eq!(start["enrollmentRequired"], true);
    let setup = admin.session(&start);
    let me = setup.request("me", Value::Null, 200).await;
    assert!(me["enrollmentRequired"] == true && me["twoFactor"] == false);
    assert!(me.get("recoveryKey").is_none());
    setup
        .request(
            "recovery-key",
            json!({"action":"generate","password":PASS}),
            403,
        )
        .await;
    for path in [
        "subscription",
        "platform/summary",
        "platform/membership-sales",
        "overview",
    ] {
        setup.request(path, Value::Null, 403).await;
    }
    assert_eq!(setup.versions().await, json!([null, null, null]));
    let key = setup.begin().await;
    let codes = setup.finish(&key).await;
    admin
        .as_portal("app")
        .request(
            "/v1/identity/reset-key",
            json!({"tenant":"platform",
        "login":"titular","password":PASS,"recoveryKey":codes[0]}),
            401,
        )
        .await;
    setup.request("me", Value::Null, 401).await;
    assert_eq!(
        admin.request("login", credentials(), 200).await,
        json!({"twoFactorRequired":true})
    );
    let mut input = credentials();
    input["otp"] = json!(code(&key, now_ms() / 30_000 + 1));
    let login = admin.request("login", input.clone(), 200).await;
    assert_eq!(login["enrollmentRequired"], false);
    let owner = admin.session(&login);
    admin.request("login", input, 401).await;
    owner.as_portal("app").request("me", Value::Null, 403).await;
    owner
        .as_portal("")
        .request("platform/summary", Value::Null, 403)
        .await;
    owner.request("platform/summary", Value::Null, 200).await;
    let receipt = json!({"payments":[{
        "reference":"paid-1","tenant":"shop","plan":"Plus","day":"2024-02-29",
        "gross":14900,"refunded":1200
    }]});
    assert_eq!(
        owner
            .request("platform/membership-sales", receipt, 200)
            .await["inserted"],
        1
    );
    let sales = owner
        .request("platform/membership-sales", Value::Null, 200)
        .await;
    assert_eq!(sales["sales"][0]["refunded"], 1200);
    owner.request("overview", Value::Null, 403).await;
    owner
        .request(
            "two-factor",
            json!({"action":"disable","password":PASS}),
            403,
        )
        .await;
    let watch = owner.versions().await;
    assert!(watch[0].is_string() && watch[1].is_null() && watch[2].is_null());
    let mut recover = credentials();
    recover["recoveryCode"] = codes[0].clone();
    let reset = admin.session(&admin.request("login", recover.clone(), 200).await);
    owner.request("me", Value::Null, 401).await;
    admin.request("login", recover.clone(), 401).await;
    reset.request("subscription", Value::Null, 403).await;
    assert_eq!(
        reset.request("me", Value::Null, 200).await["twoFactor"],
        false
    );
    let next = reset.begin().await;
    let backup = dir.path().join("backup.sqlite");
    crate::db::backup(&dir.path().join("portals.sqlite"), &backup).unwrap();
    let copy = Connection::open(backup).unwrap();
    for table in [
        "staff_sessions",
        "staff_admin_sessions",
        "admin_recovery_codes",
    ] {
        assert!(
            !copy
                .prepare(&format!("SELECT 1 FROM {table}"))
                .unwrap()
                .exists([])
                .unwrap()
        );
    }
    assert!(
        copy.prepare("SELECT 1 FROM staff_totp WHERE enabled=1")
            .unwrap()
            .exists([])
            .unwrap()
    );
    reset
        .request(
            "two-factor",
            json!({"action":"enable","password":PASS,"otp":"bad"}),
            401,
        )
        .await;
    db.read
        .run(|c| {
            let retained: i64 = c.query_row(
                "SELECT count(*) FROM admin_recovery_codes WHERE length(digest)=32",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(retained, 7);
            assert!(
                c.prepare("SELECT 1 FROM staff_totp WHERE enabled=1")?
                    .exists([])?
            );
            Ok(())
        })
        .await
        .unwrap();
    let replacement = reset.finish(&next).await;
    assert!(replacement != codes);
    recover["recoveryCode"] = codes[1].clone();
    admin.request("login", recover, 401).await;
    let mut fresh = credentials();
    fresh["otp"] = json!(code(&next, now_ms() / 30_000 + 1));
    let renewed = admin.session(&admin.request("login", fresh, 200).await);
    renewed.request("subscription", Value::Null, 200).await;
    renewed.request("logout", json!({}), 200).await;
    assert_eq!(renewed.versions().await, json!([null, null, null]));
}

#[tokio::test]
async fn regenerating_codes_needs_a_new_otp_and_ends_every_session() {
    let (_dir, db, admin) = setup().await;
    let setup = admin.session(&admin.request("login", credentials(), 200).await);
    let key = setup.begin().await;
    let old = setup.finish(&key).await;
    // Simulate an earlier enrollment without racing the wall-clock boundary.
    db.write
        .run(|c| {
            c.execute("UPDATE staff_totp SET last_step=last_step-1", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let mut login = credentials();
    login["otp"] = json!(code(&key, now_ms() / 30_000));
    let owner = admin.session(&admin.request("login", login.clone(), 200).await);
    let mut regenerate = json!({"action":"regenerate","password":PASS,"otp":login["otp"]});
    owner.request("two-factor", regenerate.clone(), 401).await;
    regenerate["otp"] = json!(code(&key, now_ms() / 30_000 + 1));
    let result = owner.request("two-factor", regenerate, 200).await;
    let codes = &result["recoveryCodes"];
    assert!(codes.as_array().unwrap().len() == 8 && *codes != old);
    owner.request("me", Value::Null, 401).await;
    let mut recover = credentials();
    recover["recoveryCode"] = old[0].clone();
    admin.request("login", recover.clone(), 401).await;
    recover["recoveryCode"] = codes[0].clone();
    let setup = admin.request("login", recover, 200).await;
    assert_eq!(setup["enrollmentRequired"], true);
}

#[path = "catalog_moderation_tests.rs"]
mod catalog_moderation_tests;
