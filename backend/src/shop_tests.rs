use super::{Traffic, TrafficKind, host};
use crate::{
    auth::{Scope, now_ms},
    commerce,
    db::Database,
    market, membership,
};
use axum::{
    Extension, Router,
    body::{Body, to_bytes},
    http::Request,
    routing::post,
};
use rusqlite::params;
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

#[path = "platform_tests.rs"]
mod platform;

fn client(db: &Database, tenant: &str, branch: &str, role: &str) -> Router {
    let scope = Scope {
        permissions: None,
        tenant: tenant.into(),
        branch: branch.into(),
        user: "admin".into(),
        role: role.into(),
    };
    host::routes()
        .merge(commerce::routes())
        .merge(membership::routes())
        .merge(crate::sales::routes())
        .route("/store-domain", post(host::resolve))
        .route("/store", post(market::store))
        .route("/store-event", post(super::event))
        .route("/track", post(market::track))
        .route("/place", post(market::place))
        .layer(Extension(scope))
        .with_state(db.clone())
}
async fn setup() -> (tempfile::TempDir, Database, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    db.write.run(|c|{
        c.execute_batch(r#"
        INSERT INTO branches(tenant,id,name) VALUES('a','north','Centro'),('a','south','Sur'),('b','north','Centro');
        INSERT INTO business_profiles(tenant,branch,business_name,address) VALUES('a','north','Café Piñón','Dirección secreta');
        INSERT INTO pos_products(tenant,branch,name,category,code,barcode,stock,price,cost,min,image) VALUES
        ('a','north','Pan','Alimentos','PAN','PAN',3,1200,500,0,''),
        ('a','south','Arroz','Alimentos','AR','AR',8,3400,2200,1,''),
        ('b','north','Jugo','Alimentos','JU','JU',1,100,40,1,'');
        INSERT INTO branch_settings VALUES
        ('a','north',1,'{"version":1,"open":true,"pickup":"Barra","visible":[1],"hidden":[]}'),
        ('a','south',1,'{"version":1,"open":true,"pickup":"Barra","visible":[2],"hidden":[]}'),
        ('b','north',1,'{"version":1,"open":true,"pickup":"Barra","visible":[3],"hidden":[]}');
        "#)?;
        Ok(())
    }).await.unwrap();
    let owner = client(&db, "a", "north", "owner");
    (dir, db, owner)
}
async fn send(app: &Router, path: &str, v: Value) -> (u16, Value) {
    let req = if v.is_null() {
        Request::get(path).body(Body::empty())
    } else {
        Request::post(path)
            .header("Content-Type", "application/json")
            .body(Body::from(v.to_string()))
    }
    .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status().as_u16();
    let bytes = to_bytes(res.into_body(), 2 * 1024 * 1024).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}
async fn call(app: &Router, path: &str, v: Value, expected: u16) -> Value {
    let (status, body) = send(app, path, v).await;
    assert_eq!(status, expected, "{path} {body}");
    body
}
async fn activate(app: &Router, plan: &str) -> Value {
    call(
        app,
        "/subscription/activate",
        json!({"plan":plan,"code":"","months":1,
        "due":if plan=="Plus"{14900}else{7900},"requestId":Uuid::new_v4()}),
        200,
    )
    .await
}
fn edit(slug: &str, version: i64) -> Value {
    json!({"slug":slug,"version":version,"profile":{"color":"#00a1F2","description":"Pan fresco","hours":"9 a 15"}})
}
fn draft(code: &Value, id: &str) -> Value {
    json!({"code":code,"id":id,"channel":"Tienda en línea","lines":[{"id":1,"qty":1,"price":1200}]})
}
fn action(kind: &str, slug: &str) -> Value {
    json!({"action":kind,"slug":slug,"reason":"Validación de plataforma"})
}

#[test]
fn labels_protect_service_names_even_with_accents_and_spoofing() {
    assert_eq!(host::normalize(" Café y Piñón, #1 "), "cafeypinon1");
    for text in [
        "Súper Admin",
        "LOGIN",
        "www",
        "C0brar10",
        "Wallet-Oficial",
        "apí",
        "caja",
        "MercadoPago",
        "seguridad",
    ] {
        assert!(host::protected(&host::normalize(text)), "{text}");
    }
    for raw in [
        "www.test",
        "a",
        "xn--foo",
        "a-1",
        "https://web",
        "ADMIN",
        "abc-xyz",
        "a.b",
        " café ",
    ] {
        assert!(!host::dns(raw));
    }
    assert!(host::dns("centro-abcdef12"));
}
#[test]
fn traffic_is_per_tenant_and_tracking_has_a_separate_budget() {
    let t = Traffic::default();
    for _ in 0..120 {
        t.charge("a".into(), TrafficKind::Order, 100).unwrap();
    }
    assert_eq!(
        t.charge("a".into(), TrafficKind::Order, 100),
        Err(market::Error::Limited)
    );
    t.charge("b".into(), TrafficKind::Order, 100).unwrap();
    t.charge("a".into(), TrafficKind::Track, 100).unwrap();
    t.charge("a".into(), TrafficKind::Order, 101).unwrap();
}
#[tokio::test]
async fn paid_period_survives_cancel_and_downgrade_and_alias_reactivates() {
    let (_dir, db, owner) = setup().await;
    for plan in ["Esencial", "Pro"] {
        if plan == "Pro" {
            activate(&owner, plan).await;
        }
        assert_eq!(call(&owner, "/shop", Value::Null, 200).await["plan"], plan);
        call(&owner, "/publish", json!({}), 403).await;
        call(&owner, "/shop/save", edit("pan", 0), 403).await;
        call(&owner, "/shop/stats", json!({"days":30}), 403).await;
    }
    let paid = activate(&owner, "Plus").await;
    let publication = call(&owner, "/publish", json!({}), 200).await;
    assert_eq!(publication["slug"], "cafepinon");
    let code = &publication["code"];
    let save = call(&owner, "/shop/save", edit("cafepinon", 0), 200).await;
    let previous = draft(code, &"a".repeat(32));
    call(&owner, "/place", previous.clone(), 200).await;
    let cancelled = call(&owner, "/subscription/cancel", json!({}), 200).await;
    assert_eq!(cancelled["plan"], "Plus");
    assert_eq!(cancelled["until"], paid["until"]);
    assert_eq!(cancelled["cancelAtEnd"], true);
    let lower = activate(&owner, "Pro").await;
    assert_eq!(lower["plan"], "Plus");
    assert_eq!(lower["nextPlan"], "Pro");
    assert_eq!(lower["until"], paid["until"]);
    assert_eq!(
        call(&owner, "/store", publication.clone(), 200).await["open"],
        true
    );
    db.write
        .run(|c| {
            c.execute(
                "UPDATE trial_subscriptions SET until_ms=? WHERE tenant='a'",
                [now_ms() - 1],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        call(&owner, "/subscription", Value::Null, 200).await["plan"],
        "Pro"
    );
    let domain = json!({"slug":"cafepinon"});
    for (status, redirect) in [("grace", false), ("expired", true)] {
        if redirect {
            db.write
                .run(|c| {
                    c.execute(
                        "UPDATE trial_subscriptions SET until_ms=until_ms-?",
                        [host::DAY * 30],
                    )?;
                    Ok(())
                })
                .await
                .unwrap();
        }
        let link = call(&owner, "/store-domain", domain.clone(), 200).await;
        assert_eq!(link["code"], *code);
        assert_eq!(link["status"], status);
        assert_eq!(link["redirect"], redirect);
        let closed = call(&owner, "/store", publication.clone(), 200).await;
        assert_eq!(closed["products"], json!([]));
        assert!(closed.get("profile").is_none());
        assert_eq!(closed["pickup"], "");
        let mut new = draft(code, &"b".repeat(32));
        call(&owner, "/place", new.clone(), 403).await;
        new["channel"] = json!("WhatsApp");
        call(&owner, "/place", new, 403).await;
        call(&owner, "/store-event", json!({"code":code}), 403).await;
        call(&owner, "/place", previous.clone(), 200).await;
        assert_eq!(
            call(&owner, "/track", previous.clone(), 200).await["status"],
            "Nuevo"
        );
    }
    for status in ["En preparación", "Listo"] {
        call(
            &owner,
            "/order-status",
            json!({"id":previous["id"],"status":status}),
            200,
        )
        .await;
    }
    assert_eq!(
        call(&owner, "/track", previous, 200).await["status"],
        "Listo"
    );
    activate(&owner, "Plus").await;
    let restored = call(&owner, "/store", publication, 200).await;
    assert_eq!(restored["status"], "active");
    assert_eq!(restored["profile"], save["profile"]);
    assert_eq!(restored["products"][0]["stock"], 2);
    assert_eq!(
        call(&owner, "/store-domain", domain, 200).await["redirect"],
        false
    );
}

#[tokio::test]
async fn alias_ownership_is_atomic_even_after_rename_and_expiry() {
    let (_dir, db, a) = setup().await;
    let b = client(&db, "b", "north", "owner");
    activate(&a, "Plus").await;
    activate(&b, "Plus").await;
    let name = json!({"slug":" El Trébol "});
    let check = call(&a, "/shop/check", name.clone(), 200).await;
    assert_eq!(check["slug"], "eltrebol");
    assert_eq!(check["available"], true);
    let (x, y) = tokio::join!(
        send(&a, "/shop/save", edit("El trébol", 0)),
        send(&b, "/shop/save", edit("eltrebol", 0))
    );
    let (winner, other, saved) = if x.0 == 200 {
        assert_eq!(y.0, 409);
        (&a, &b, x.1)
    } else {
        assert_eq!((x.0, y.0), (409, 200));
        (&b, &a, y.1)
    };
    assert_eq!(saved["status"], "unpublished");
    assert_eq!(
        call(winner, "/store", json!({"code":saved["code"]}), 200).await["open"],
        false
    );
    let publication = call(winner, "/publish", json!({}), 200).await;
    assert_eq!(publication["code"], saved["code"]);
    call(winner, "/shop/save", edit("otra", 0), 409).await;
    let renamed = call(winner, "/shop/save", edit("Nueva Tienda", 1), 200).await;
    assert!(renamed["renameAfter"].as_i64().unwrap() > now_ms());
    call(winner, "/shop/save", edit("otra", 2), 409).await;
    let old = call(winner, "/store-domain", json!({"slug":"eltrebol"}), 200).await;
    assert_eq!(old["code"], saved["code"]);
    assert_eq!(old["slug"], "nuevatienda");
    assert_eq!(
        call(other, "/shop/check", name, 200).await["available"],
        false
    );
    call(other, "/shop/save", edit("eltrebol", 0), 409).await;
    call(other, "/shop/save", edit("nuevatienda", 0), 409).await;
    for reserved in [
        "wallet",
        "API",
        "c0brar10",
        "adMin",
        "soporte",
        "seguridad",
        "www",
    ] {
        call(other, "/shop/save", edit(reserved, 0), 409).await;
    }
}

#[tokio::test]
async fn public_profile_is_opt_in_versioned_and_isolated_by_branch() {
    let (_dir, db, a) = setup().await;
    let south = client(&db, "a", "south", "owner");
    let manager = client(&db, "a", "north", "manager");
    let cashier = client(&db, "a", "north", "cashier");
    activate(&a, "Plus").await;
    call(&cashier, "/shop", Value::Null, 403).await;
    call(&manager, "/shop/save", edit("norte", 0), 403).await;
    for (key, value) in [
        ("color", "url(bad)"),
        ("description", "<script>"),
        ("contact", &"x".repeat(121)),
        ("cover", "data:image/svg+xml;base64,YQ=="),
        ("logo", "data:image/jpeg;base64,AAAA"),
    ] {
        let mut bad = edit("norte", 0);
        bad["profile"][key] = json!(value);
        call(&a, "/shop/save", bad, 400).await;
    }
    let first = call(&a, "/shop/save", edit("norte", 0), 200).await;
    let publication = call(&manager, "/publish", json!({}), 200).await;
    let other = call(&south, "/publish", json!({}), 200).await;
    assert_ne!(publication["code"], other["code"]);
    let view = call(&a, "/store", publication.clone(), 200).await;
    assert_eq!(view["profile"], first["profile"]);
    assert!(!view.to_string().contains("Dirección secreta"));
    assert_eq!(view["profile"]["location"], "");
    let request = json!({"code":publication["code"],"profileVersion":view["profileVersion"]});
    assert!(
        call(&a, "/store", request.clone(), 200)
            .await
            .get("profile")
            .is_none()
    );
    let mut update = edit("norte", 1);
    update["profile"]["location"] = json!("Local 12");
    call(&a, "/shop/save", update, 200).await;
    assert_eq!(
        call(&a, "/store", request, 200).await["profile"]["location"],
        "Local 12"
    );
    assert_eq!(
        call(&a, "/store", other, 200).await["profile"]["location"],
        ""
    );
}

#[tokio::test]
async fn daily_counts_compare_periods_and_scanner_commits_only_once() {
    let (_dir, db, owner) = setup().await;
    let south = client(&db, "a", "south", "owner");
    let manager = client(&db, "a", "north", "manager");
    activate(&owner, "Plus").await;
    let north = call(&owner, "/publish", json!({}), 200).await;
    let branch = call(&south, "/publish", json!({}), 200).await;
    let code = north["code"].clone();
    // Commit notifications follow the HTTP result. Drain that publication
    // before checking that analytics-only writes never wake POS clients.
    db.write.metric(|_| Ok(())).await.unwrap();
    let sequence = *db.changes.borrow();
    call(&owner, "/store-event", json!({"code":code}), 200).await;
    call(
        &owner,
        "/store-event",
        json!({"code":code,"productId":1}),
        200,
    )
    .await;
    call(
        &owner,
        "/store-event",
        json!({"code":code,"productId":2}),
        403,
    )
    .await;
    call(
        &owner,
        "/store-event",
        json!({"code":code,"productId":3}),
        403,
    )
    .await;
    call(&owner, "/store-event", json!({"code":branch["code"]}), 200).await;
    assert_eq!(*db.changes.borrow(), sequence);
    let old_code = code.as_str().unwrap().to_owned();
    db.write
        .run(move |c| {
            c.execute(
                "INSERT INTO shop_daily(code,day,visits) VALUES(?,?,?)",
                params![old_code, now_ms() / host::DAY - 10, 9],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let id = "a".repeat(32);
    for _ in 0..2 {
        call(&owner, "/place", draft(&code, &id), 200).await;
    }
    for status in ["En preparación", "Listo"] {
        call(
            &owner,
            "/order-status",
            json!({"id":id,"status":status}),
            200,
        )
        .await;
    }
    call(
        &owner,
        "/tills",
        json!({"box":"Caja","action":"open","amount":500,"requestId":"abrircaja1"}),
        200,
    )
    .await;
    let mut sale = json!({"box":"Caja","shiftId":"abrircaja1","requestId":"venta001","orderId":id,"payments":{"Efectivo":1200},"received":1200,
        "lines":[{"id":1,"qty":1,"price":1200}],"pickupScans":[{"code":"JU","qty":1}]});
    call(&owner, "/sales", sale.clone(), 409).await;
    let days = json!({"days":7});
    assert_eq!(
        call(&owner, "/shop/stats", days.clone(), 200).await["current"]["completed"],
        0
    );
    sale["pickupScans"] = json!([{"code":"PAN","qty":1}]);
    for _ in 0..2 {
        call(&owner, "/sales", sale.clone(), 200).await;
    }
    let stats = call(&owner, "/shop/stats", days.clone(), 200).await;
    assert_eq!(
        stats["current"],
        json!({"visits":1,"orders":1,"completed":1,"sales":1200})
    );
    assert_eq!(stats["previous"]["visits"], 9);
    assert_eq!(stats["products"], json!([{"id":1,"name":"Pan","views":1}]));
    assert_eq!(stats["branches"].as_array().unwrap().len(), 2);
    assert_eq!(
        call(&manager, "/shop/stats", days, 200).await["branches"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    call(&owner, "/shop/stats", json!({"days":180}), 400).await;
}

#[tokio::test]
async fn only_platform_moderates_aliases_and_every_change_is_audited() {
    let (_dir, db, owner) = setup().await;
    let platform = client(&db, "platform", "control", "owner");
    activate(&owner, "Plus").await;
    let shop = call(&owner, "/publish", json!({}), 200).await;
    call(&owner, "/shops/list", json!({}), 403).await;
    call(&owner, "/shops/manage", action("suspend", "cafepinon"), 403).await;
    call(
        &platform,
        "/shops/manage",
        action("reserve", "cafepinon"),
        409,
    )
    .await;
    call(&platform, "/shops/manage", action("release", "wallet"), 400).await;
    call(
        &platform,
        "/shops/manage",
        action("reserve", "milocal"),
        200,
    )
    .await;
    call(&owner, "/shop/save", edit("milocal", 0), 409).await;
    let data = call(&platform, "/shops/list", json!({"search":"CAFEPINON"}), 200).await;
    assert_eq!(data["total"], 1);
    assert_eq!(data["rows"][0]["tenant"], "a");
    assert_eq!(data["summary"]["active"], 1);
    assert_eq!(data["customReserved"], json!(["milocal"]));
    call(
        &platform,
        "/shops/manage",
        action("release", "milocal"),
        200,
    )
    .await;
    call(&owner, "/shop/save", edit("milocal", 0), 200).await;
    call(
        &platform,
        "/shops/manage",
        action("suspend", "cafepinon"),
        200,
    )
    .await;
    let suspended = call(&owner, "/store", shop.clone(), 200).await;
    assert_eq!(suspended["status"], "suspended");
    assert!(suspended.get("profile").is_none());
    call(&owner, "/publish", json!({}), 403).await;
    call(&owner, "/place", draft(&shop["code"], &"c".repeat(32)), 403).await;
    let data = call(&platform, "/shops/list", json!({"search":"cafepinon"}), 200).await;
    assert_eq!(data["rows"][0]["slug"], "milocal");
    assert_eq!(data["summary"]["active"], 0);
    assert_eq!(data["audit"].as_array().unwrap().len(), 3);
    assert_eq!(data["audit"][0]["action"], "suspend");
    call(&platform, "/shops/manage", action("resume", "milocal"), 200).await;
    assert_eq!(call(&owner, "/store", shop, 200).await["status"], "active");
}

#[tokio::test]
async fn migrating_a_published_alias_keeps_order_tracking_without_double_counting() {
    let (dir, db, owner) = setup().await;
    activate(&owner, "Plus").await;
    let shop = call(&owner, "/publish", json!({}), 200).await;
    let order = draft(&shop["code"], &"a".repeat(32));
    call(&owner, "/place", order.clone(), 200).await;
    db.write.run(|c|{
        c.execute_batch("DROP TRIGGER shop_claim; DROP TRIGGER shop_claim_guard; DROP TRIGGER shop_rename_guard;
        DROP TRIGGER shop_online_order; DROP TRIGGER shop_online_delivery;
        DROP TABLE shop_aliases; DROP TABLE shop_profiles; DROP TABLE shop_product_views; DROP TABLE shop_daily;")?;
        Ok(())
    }).await.unwrap();
    for _ in 0..2 {
        let reopened = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let upgraded = client(&reopened, "a", "north", "owner");
        let link = call(&upgraded, "/store-domain", json!({"slug":"cafepinon"}), 200).await;
        assert_eq!(link["code"], shop["code"]);
        assert_eq!(link["status"], "active");
        assert_eq!(
            call(&upgraded, "/track", order.clone(), 200).await["status"],
            "Nuevo"
        );
        assert_eq!(
            call(&upgraded, "/shop/stats", json!({"days":30}), 200).await["current"]["orders"],
            1
        );
    }
}

#[tokio::test]
async fn counter_pickups_share_public_stock_and_replay_after_restart() {
    let (dir, db, owner) = setup().await;
    activate(&owner, "Plus").await;
    let shop = call(&owner, "/publish", json!({}), 200).await;
    let counter = |id: char| {
        json!({"id":id.to_string().repeat(32),"channel":"Tienda en línea",
               "lines":[{"id":1,"qty":3,"price":1200}]})
    };
    let first = counter('a');
    let second = counter('b');
    let (a, b) = tokio::join!(
        send(&owner, "/orders", first.clone()),
        send(&owner, "/orders", second.clone())
    );
    let (winner, saved) = match (a.0, b.0) {
        (200, 409) => (first, a.1),
        (409, 200) => (second, b.1),
        codes => panic!("unexpected counter results {codes:?}"),
    };
    let public = draft(&shop["code"], &"c".repeat(32));
    assert_eq!(
        call(&owner, "/place", public.clone(), 200).await["changed"],
        true
    );
    assert_eq!(
        call(&owner, "/shop/stats", json!({"days":7}), 200).await["current"]["orders"],
        1
    );
    drop(owner);
    drop(db);
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    let owner = client(&db, "a", "north", "owner");
    // A retry after losing the original reply must not extend a hold.
    db.write
        .run(|c| {
            assert_eq!(c.execute("UPDATE pickup_holds SET expires=1", [])?, 1);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(call(&owner, "/orders", winner, 200).await, saved);
    assert_eq!(
        call(&owner, "/place", public.clone(), 200).await["id"],
        public["id"]
    );
    // A delayed acceptance of the expired order must respect newer holds.
    let delayed = json!({"id":saved["id"],"status":"En preparación"});
    call(&owner, "/order-status", delayed.clone(), 409).await;
    call(&owner, "/orders", counter('d'), 409).await;
    call(
        &owner,
        "/order-status",
        json!({"id":public["id"],"status":"Cancelado"}),
        200,
    )
    .await;
    call(&owner, "/order-status", delayed, 200).await;
    call(&owner, "/orders", counter('d'), 409).await;
    call(
        &owner,
        "/order-status",
        json!({"id":saved["id"],"status":"Cancelado"}),
        200,
    )
    .await;
    call(&owner, "/orders", counter('d'), 200).await;
}

#[tokio::test]
async fn unreconciled_lan_allows_replays_but_blocks_new_counter_pickups() {
    let (_dir, db, owner) = setup().await;
    activate(&owner, "Plus").await;
    let mut order = json!({"id":"a".repeat(32),"channel":"Tienda en línea",
                           "lines":[{"id":1,"qty":1,"price":1200}]});
    let saved = call(&owner, "/orders", order.clone(), 200).await;
    db.write
        .run(|c| {
            c.execute(
                "INSERT INTO pos_lan(session,tenant,branch,actor,proof,box,opened,deadline,business_day)
                 VALUES('session','a','north','admin',X'00','Caja',0,1,'2025-01-01')",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(call(&owner, "/orders", order.clone(), 200).await, saved);
    order["id"] = json!("b".repeat(32));
    call(&owner, "/orders", order, 409).await;
}

#[tokio::test]
async fn public_catalog_omits_measured_and_unscannable_items_even_with_stale_settings() {
    let (_dir, db, owner) = setup().await;
    activate(&owner, "Plus").await;
    let rice = call(
        &owner,
        "/products",
        json!({"name":"Arroz","category":"Granos","code":"AR","unit":"kg",
        "stock":3000,"price":4500,"cost":2300,"requestId":"create-rice"}),
        200,
    )
    .await;
    let bag = call(
        &owner,
        "/products",
        json!({"name":"Bolsa","category":"Accesorios","stock":4,
        "price":100,"cost":10,"requestId":"create-bag"}),
        200,
    )
    .await;
    let visible = json!([1, rice["id"], bag["id"]]);
    let projected = db.write.run(move|c| {
        c.execute("UPDATE branch_settings SET settings=json_set(settings,'$.visible',json(?)) WHERE tenant='a' AND branch='north'",[visible.to_string()])?;
        Ok(serde_json::from_str::<Value>(&commerce::project(c,"a","north")?)?)
    }).await.unwrap();
    assert_eq!(projected["products"].as_array().unwrap().len(), 1);
    assert_eq!(projected["products"][0]["id"], 1);
    let mut order = json!({"id":Uuid::new_v4().simple().to_string(),"channel":"Tienda en línea",
        "lines":[{"id":rice["id"],"qty":250,"price":4500,"unit":"kg"}]});
    call(&owner, "/orders", order.clone(), 409).await;
    order["channel"] = json!("WhatsApp");
    let saved = call(&owner, "/orders", order, 200).await;
    assert_eq!(saved["lines"][0]["unit"], "kg");
    assert!(saved["lines"][0].get("cost").is_none());
}
