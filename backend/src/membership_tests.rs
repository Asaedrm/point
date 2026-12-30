use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

fn client(db: &Database, tenant: &str, role: &str) -> Router {
    let scope = Scope {
        permissions: None,
        tenant: tenant.into(),
        branch: "A".into(),
        role: role.into(),
        user: "admin".into(),
    };
    routes()
        .merge(crate::inventory::routes())
        .layer(Extension(scope))
        .with_state(db.clone())
}
async fn send(app: &Router, path: &str, data: Value) -> (u16, Value) {
    let request = if data.is_null() {
        Request::get(path).body(Body::empty())
    } else {
        Request::post(path)
            .header("Content-Type", "application/json")
            .body(Body::from(data.to_string()))
    }
    .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status().as_u16();
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or_default())
}
async fn call(app: &Router, path: &str, data: Value, expected: u16) -> Value {
    let (status, v) = send(app, path, data).await;
    assert_eq!(status, expected, "{path} {v}");
    v
}
fn campaign() -> Value {
    json!({"code":"MAYO","plan":"*","kind":"months","benefit":2,"starts":now_ms()-1000,"ends":now_ms()+3600000,"maxUses":1,"version":0,"active":true})
}
#[tokio::test]
async fn last_coupon_is_atomic_across_stores_and_retries() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    let admin = client(&db, "platform", "owner");
    let a = client(&db, "a", "owner");
    let b = client(&db, "b", "owner");
    let manager = client(&db, "platform", "manager");
    call(&manager, "/coupons", Value::Null, 403).await;
    call(&a, "/coupons/save", campaign(), 403).await;
    call(&admin, "/coupons/save", campaign(), 200).await;
    call(&admin, "/coupons/save", campaign(), 409).await;
    let mut v = json!({"plan":"Plus","code":" mayo "});
    call(&manager, "/subscription/quote", v.clone(), 403).await;
    for shop in [&a, &b] {
        let preview = call(shop, "/subscription/quote", v.clone(), 200).await;
        assert_eq!(preview["due"], 0);
        assert_eq!(preview["months"], 2);
    }
    v["requestId"] = json!(Uuid::new_v4());
    v["due"] = json!(1);
    v["months"] = json!(2);
    call(&a, "/subscription/activate", v.clone(), 409).await;
    v["due"] = json!(0);
    let (one, two) = tokio::join!(
        send(&a, "/subscription/activate", v.clone()),
        send(&b, "/subscription/activate", v.clone())
    );
    let (winner, first) = if one.0 == 200 {
        assert_eq!(two.0, 409);
        (&a, one.1)
    } else {
        assert_eq!((one.0, two.0), (409, 200));
        (&b, two.1)
    };
    assert_eq!(
        call(winner, "/subscription/activate", v.clone(), 200).await,
        first
    );
    assert_eq!(first["plan"], "Plus");
    v["requestId"] = json!(Uuid::new_v4());
    call(winner, "/subscription/activate", v.clone(), 409).await;
    let mut edit = campaign();
    edit["version"] = json!(1);
    edit["maxUses"] = json!(2);
    call(&admin, "/coupons/save", edit.clone(), 200).await;
    call(&admin, "/coupons/save", edit, 409).await;
    assert_eq!(
        call(&admin, "/coupons", Value::Null, 200).await["coupons"][0]["used"],
        1
    );
    call(winner, "/subscription/activate", v, 409).await;
    call(
        winner,
        "/branch-comparison?days=365&offsetMinutes=-360",
        Value::Null,
        200,
    )
    .await;
    let cancelled = call(winner, "/subscription/cancel", json!({}), 200).await;
    assert_eq!(cancelled["plan"], "Plus");
    assert_eq!(cancelled["nextPlan"], "Esencial");
    assert_eq!(cancelled["until"], first["until"]);
    call(
        winner,
        "/branch-comparison?days=30&offsetMinutes=-360",
        Value::Null,
        200,
    )
    .await;
}
#[tokio::test]
async fn windows_prices_and_calendar_months_are_authoritative() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    let admin = client(&db, "platform", "owner");
    let owner = client(&db, "shop", "owner");
    for (code, kind, value, due) in [
        ("AHORRA", "percent", 25, 5925),
        ("FIJO", "amount", 1999, 5901),
        ("CADUCO", "months", 3, -1),
        ("FUTURO", "months", 2, -1),
        ("PAUSA", "percent", 50, -1),
    ] {
        let mut v = campaign();
        v["plan"] = json!("Pro");
        v["code"] = json!(code);
        v["kind"] = json!(kind);
        v["benefit"] = json!(value);
        match code {
            "CADUCO" => v["ends"] = json!(now_ms()),
            "FUTURO" => v["starts"] = json!(now_ms() + 100000),
            "PAUSA" => v["active"] = json!(false),
            _ => (),
        }
        call(&admin, "/coupons/save", v, 200).await;
        let q = call(
            &owner,
            "/subscription/quote",
            json!({"plan":"Pro","code":code}),
            if due < 0 { 409 } else { 200 },
        )
        .await;
        if due >= 0 {
            assert_eq!(q["due"], due)
        }
        call(
            &owner,
            "/subscription/quote",
            json!({"plan":"Plus","code":code}),
            409,
        )
        .await;
    }
    db.read
        .run(|c| {
            let s = Scope {
                permissions: None,
                tenant: "a".into(),
                branch: "A".into(),
                user: "u".into(),
                role: "owner".into(),
            };
            let q = offer(c, &s, "Pro", "", 1706659200123)?; // 31 Jan 2024 UTC
            assert_eq!(q["until"], 1709164800123i64);
            Ok(())
        })
        .await
        .unwrap()
}

#[tokio::test]
async fn inventory_uses_all_tickets_and_subtracts_partial_refunds_in_local_time() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
    db.write.run(|c|{
        c.execute_batch(r#"INSERT INTO trial_subscriptions VALUES('a','Pro',9999999999999);
            WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<600)
            INSERT INTO pos_sales(tenant,branch,ref,at,body,total) SELECT 'a','A','ref'||n,unixepoch('now','start of day','-1 day','+5 hours')*1000,
            '{"lines":[{"id":1,"qty":2}]}',500 FROM numbers;
            INSERT INTO pos_sales(tenant,branch,ref,at,body,total) VALUES ('a','B','outside',unixepoch()*1000,'{"lines":[{"id":1,"qty":10}]}',500);
            UPDATE pos_sales SET body='{"lines":[{"id":1,"qty":2,"refundedQty":1}]}' WHERE ref='ref1';
            UPDATE pos_sales SET body='{"lines":[{"id":1,"qty":2,"refundedQty":2}]}' WHERE ref='ref2';"#)?;
        Ok(())
    }).await.unwrap();
    let m = client(&db, "a", "manager");
    let path = "/inventory-insights?days=30&offsetMinutes=-360";
    let q = call(&m, path, Value::Null, 200).await;
    let weekday = ((now_ms() / 86400000 - 2) + 3) % 7;
    assert_eq!(
        q["rows"],
        json!([{"id":1,"qty":1197,"hour":23,"weekday":weekday}])
    );
    call(
        &m,
        "/inventory-insights?days=365&offsetMinutes=0",
        Value::Null,
        403,
    )
    .await;
    call(
        &m,
        "/inventory-insights?days=90&offsetMinutes=0",
        Value::Null,
        200,
    )
    .await;
    call(&client(&db, "a", "cashier"), path, Value::Null, 403).await;
    db.write
        .run(|c| {
            c.execute("UPDATE trial_subscriptions SET until_ms=0", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let q = call(&m, path, Value::Null, 200).await;
    assert_eq!(q["rows"], json!([{"id":1,"qty":1197}]));
    call(
        &m,
        "/inventory-insights?days=90&offsetMinutes=0",
        Value::Null,
        403,
    )
    .await;
}
