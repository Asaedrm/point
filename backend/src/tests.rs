use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use tower::ServiceExt;

const TOKEN: &str = "test-service-token";
const MERCHANT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1";
const OTHER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-2";
const ID: &str = "0123456789abcdef0123456789abcdef";

fn service() -> (tempfile::TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    (dir, app(db, TOKEN))
}

fn publication(merchant: &str) -> Value {
    json!({"merchant":merchant, "store":{
        "name":"Point", "open":true, "pickup":"Mostrador",
        "products":[
            {"id":1, "name":"Pan", "price":105, "stock":5, "category":"Comida",
             "image":"../secret", "cost":3, "offers":[{"min":2,"percent":10},{"min":2,"percent":5}]},
            {"id":2, "name":"Té", "price":3, "stock":1, "category":"Bebidas", "image":"2.png"}
        ]
    }})
}

fn draft(code: &Value) -> Value {
    json!({"code":code,"id":ID,"channel":"Tienda en línea","lines":[{"id":1,"qty":2,"price":95,"name":"Falso"}]})
}

async fn post(app: &Router, action: &str, body: Value, expected: u16) -> Value {
    let req = Request::post(format!("/v1/{action}"))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), expected, "{action}");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let bytes = to_bytes(response.into_body(), 5 * 1024 * 1024)
        .await
        .unwrap();
    if expected != 200 {
        return Value::Null;
    }
    serde_json::from_slice(&bytes).unwrap()
}

async fn publish(app: &Router, merchant: &str) -> Value {
    post(app, "publish", publication(merchant), 200).await["code"].clone()
}

#[tokio::test]
async fn rejects_missing_credentials_browser_origins_and_large_bodies() {
    let (_dir, app) = service();
    for req in [
        Request::post("/v1/publish"),
        Request::post("/v1/orders").header(header::AUTHORIZATION, "Bearer wrong"),
        Request::post("/v1/place")
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .header(header::ORIGIN, "https://example.org"),
    ] {
        let response = app
            .clone()
            .oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 401);
    }
    post(&app, "store", json!({"code":"x".repeat(262144)}), 413).await;
    post(&app, "orders", json!({"merchant":"bad"}), 400).await;
    post(&app, "store", json!({"code":"bad"}), 400).await;
}

#[tokio::test]
async fn sanitizes_catalog_and_rejects_invalid_republication() {
    let (_dir, app) = service();
    let code = publish(&app, MERCHANT).await;
    assert_eq!(code, publish(&app, MERCHANT).await);
    let mut bad = publication(MERCHANT);
    bad["store"]["products"][1]["id"] = json!(1);
    post(&app, "publish", bad, 400).await;
    let store = post(&app, "store", json!({"code":code}), 200).await;
    let products = &store["products"];
    assert_eq!(products[1]["image"], "2.png");
    assert!(products[0].get("image").is_none());
    assert!(products[0].get("cost").is_none());
    assert!(store.get("merchant").is_none());
}

#[tokio::test]
async fn validates_prices_stock_overflow_and_closed_stores() {
    let (_dir, app) = service();
    let code = publish(&app, MERCHANT).await;
    for lines in [
        json!([]),
        json!([{"id":1,"qty":2,"price":94}]),
        json!([{"id":1,"qty":6,"price":95}]),
        json!([{"id":1,"qty":2,"price":95},{"id":1,"qty":2,"price":95}]),
    ] {
        let mut order = draft(&code);
        order["lines"] = lines;
        assert_eq!(
            post(&app, "place", order, 200).await,
            json!({"changed":true})
        );
    }
    let mut data = publication(MERCHANT);
    data["store"]["products"][1]["price"] = json!(9007199254740991u64);
    post(&app, "publish", data.clone(), 200).await;
    let mut order = draft(&code);
    order["lines"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":2,"qty":1,"price":9007199254740991u64}));
    assert_eq!(
        post(&app, "place", order, 200).await,
        json!({"changed":true})
    );
    data["store"]["open"] = json!(false);
    post(&app, "publish", data, 200).await;
    assert_eq!(
        post(&app, "place", draft(&code), 200).await,
        json!({"changed":true})
    );
    assert_eq!(
        post(&app, "orders", json!({"merchant":MERCHANT}), 200).await,
        json!({"orders":[]})
    );
}

#[tokio::test]
async fn concurrent_retries_commit_once_and_reject_id_reuse() {
    let (_dir, app) = service();
    let code = publish(&app, MERCHANT).await;
    let mut calls = tokio::task::JoinSet::new();
    for _ in 0..16 {
        let app = app.clone();
        let order = draft(&code);
        calls.spawn(async move { post(&app, "place", order, 200).await });
    }
    let accepted = calls.join_next().await.unwrap().unwrap();
    assert_eq!(accepted["lines"][0]["name"], "Pan");
    while let Some(result) = calls.join_next().await {
        assert_eq!(result.unwrap(), accepted);
    }
    let inbox = post(&app, "orders", json!({"merchant":MERCHANT}), 200).await;
    assert_eq!(inbox, json!({"orders":[accepted]}));
    let mut different = draft(&code);
    different["channel"] = json!("WhatsApp");
    post(&app, "place", different, 409).await;
    let mut closed = publication(MERCHANT);
    closed["store"]["open"] = json!(false);
    post(&app, "publish", closed, 200).await;
    assert_eq!(post(&app, "place", draft(&code), 200).await, accepted);
}

#[tokio::test]
async fn isolates_branches_and_terminal_states() {
    let (_dir, app) = service();
    let code = publish(&app, MERCHANT).await;
    let other = publish(&app, OTHER).await;
    post(&app, "place", draft(&code), 200).await;
    assert_eq!(
        post(&app, "track", json!({"code":other,"id":ID}), 200).await,
        Value::Null
    );
    for (merchant, status, result) in [
        (OTHER, "Listo", 409),
        (MERCHANT, "Listo", 200),
        (MERCHANT, "En preparación", 409),
        (MERCHANT, "Entregado", 200),
        (MERCHANT, "Entregado", 200),
        (MERCHANT, "Cancelado", 409),
    ] {
        post(
            &app,
            "order-status",
            json!({"merchant":merchant,"id":ID,"status":status}),
            result,
        )
        .await;
    }
    assert_eq!(
        post(&app, "orders", json!({"merchant":MERCHANT}), 200).await,
        json!({"orders":[]})
    );
    assert_eq!(
        post(&app, "track", json!({"code":code,"id":ID}), 200).await["status"],
        "Entregado"
    );
}

#[tokio::test]
async fn rolls_back_failed_work_and_never_acknowledges_a_failed_commit() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("rollback.sqlite")).unwrap();
    let rejected = db
        .write
        .run(|conn| {
            conn.execute("INSERT INTO stores VALUES ('x', x'01', '{}')", [])?;
            Err::<(), _>(market::Error::Invalid)
        })
        .await;
    assert!(matches!(rejected, Err(market::Error::Invalid)));

    // The insert itself succeeds. The deferred foreign key fails at COMMIT.
    let failed = db
        .write
        .run(|conn| {
            conn.execute_batch("PRAGMA defer_foreign_keys = ON")?;
            conn.execute(
                r#"INSERT INTO orders(code, body, fingerprint)
             VALUES ('x', '{"id":"test","status":"Nuevo"}', x'01')"#,
                [],
            )?;
            Ok(())
        })
        .await;
    assert!(matches!(failed, Err(market::Error::Busy)));
    let empty = db
        .read
        .run(|conn| {
            Ok(!conn
                .prepare("SELECT code FROM stores UNION ALL SELECT code FROM orders")?
                .exists([])?)
        })
        .await;
    assert!(matches!(empty, Ok(true)));
    let router = app(db, TOKEN);
    publish(&router, MERCHANT).await;
}

#[tokio::test]
async fn restores_a_live_backup_without_overwriting_it() {
    let (dir, app1) = service();
    let source = dir.path().join("test.sqlite");
    let target = dir.path().join("backup.sqlite");
    let code = publish(&app1, MERCHANT).await;
    let original = post(&app1, "place", draft(&code), 200).await;
    db::backup(&source, &target).unwrap();
    post(
        &app1,
        "order-status",
        json!({"merchant":MERCHANT,"id":ID,"status":"Listo"}),
        200,
    )
    .await;
    assert!(db::backup(&source, &target).is_err());
    let restored = app(Database::open(&target).unwrap(), TOKEN);
    assert_eq!(
        post(&restored, "track", json!({"code":code,"id":ID}), 200).await,
        original
    );
}
