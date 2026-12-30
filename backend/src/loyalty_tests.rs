use super::*;
use sha2::{Digest, Sha256};

const OTHER: &str = "PW122222222222222222222";
const GRANT: &str = "ffffffffffffffffffffffffffffffff";

async fn api(app: &Router, who: i64, mut v: Value, status: u16) -> Value {
    v["session"] = json!(who.to_string().repeat(64));
    send(app, "/v1/loyalty", v, status).await
}

async fn send(app: &Router, path: &str, data: Value, status: u16) -> Value {
    let res = app
        .clone()
        .oneshot(
            Request::post(path)
                .header("content-type", "application/json")
                .body(Body::from(data.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let actual = res.status();
    let body = to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
    assert_eq!(
        actual.as_u16(),
        status,
        "{path}: {:?} {:?}",
        data["action"],
        body
    );
    serde_json::from_slice(&body).unwrap()
}

async fn fixture() -> (tempfile::TempDir, Database, Router, Router, Value) {
    let (dir, db, sales) = setup(20).await;
    db.write.run(|c|{
        c.execute_batch(r#"
            INSERT INTO branch_settings VALUES ('shop','a',1,'{"version":1,"open":true,"pickup":"Barra","visible":[1,2],"hidden":[]}');
            INSERT INTO op_documents(tenant,branch,kind,id,at,body) VALUES('shop','a','reward-rule',1,1,'{"active":true,"step":100,"threshold":2,"gift":1}');
            "#)?;
        c.execute("INSERT INTO trial_subscriptions VALUES ('shop','Plus',?)",[now_ms()+86_400_000])?;
        for u in 1..=3{
            c.execute("INSERT INTO wallet_accounts(id,phone,name,code,pin_hash) VALUES(?,?,?,?,?)",
            params![u,format!("52551234567{u}"),format!("Persona {u}"),format!("PW1{}",u.to_string().repeat(20)),"fixture"])?;
            let secret:[u8;32]=Sha256::digest(u.to_string().repeat(64)).into();
            c.execute("INSERT INTO wallet_sessions(digest,account,expires) VALUES(?,?,?)",params![secret,u,now_ms()+86_400_000])?;
        }
        Ok(())
    }).await.unwrap();
    let commerce = crate::commerce::routes()
        .merge(crate::operations::routes())
        .layer(Extension(Scope {
            tenant: "shop".into(),
            branch: "a".into(),
            role: "owner".into(),
            user: "owner".into(),
            permissions: None,
        }))
        .with_state(db.clone());
    let app = sales
        .merge(commerce)
        .merge(crate::wallet::routes().with_state(db.clone()));
    let linked = send(&app, "/resolve", json!({"value":"5512345671"}), 200).await;
    let mut purchase = sale(3);
    purchase["walletToken"] = linked["token"].clone();
    let receipt = ok(&app, "/sales", purchase).await;
    let other = crate::commerce::routes()
        .layer(Extension(Scope {
            tenant: "shop".into(),
            branch: "b".into(),
            role: "owner".into(),
            user: "owner".into(),
            permissions: None,
        }))
        .with_state(db.clone());
    (dir, db, app, other, receipt)
}
async fn accepted(app: &Router) {
    let state = api(app, 1, json!({"action":"list"}), 200).await;
    let grant = json!({"action":"grant","id":GRANT,"scope":state["shops"][0]["scope"],"label":"Mi sobrina","buyer":OTHER,"limit":300,"points":2,"days":1});
    api(app, 1, grant.clone(), 200).await;
    api(app, 1, grant, 200).await;
    api(
        app,
        2,
        json!({"action":"pass","id":GRANT,"kind":"purchase"}),
        409,
    )
    .await;
    api(app, 2, json!({"action":"accept","id":GRANT}), 200).await;
}
async fn qr(app: &Router, kind: &str) -> Value {
    let pass = api(app, 2, json!({"action":"pass","id":GRANT,"kind":kind}), 200).await;
    json!({"value":pass["code"]})
}
#[tokio::test]
async fn revoked_after_scan_fails_and_no_other_history_leaks() {
    let (_dir, db, app, other, _) = fixture().await;
    accepted(&app).await;
    let state = api(&app, 2, json!({"action":"list"}), 200).await;
    assert!(state["grants"][0]["label"].is_null());
    assert_eq!(state["shops"], json!([]));
    let value = qr(&app, "purchase").await;
    assert!(send(&other, "/resolve", value.clone(), 200).await.is_null());
    let link = send(&app, "/resolve", value.clone(), 200).await;
    assert_eq!(link["delegated"], "purchase");
    assert!(send(&app, "/resolve", value, 200).await.is_null());
    send(&app, "/balance", json!({"token":link["token"]}), 409).await;
    let mut too_much = sale(4);
    too_much["walletToken"] = link["token"].clone();
    call(&app, "/sales", too_much, 409).await;
    let mut approved = sale(2);
    approved["walletToken"] = link["token"].clone();
    approved["requestId"] = json!("delegated-001");
    let receipt = ok(&app, "/sales", approved.clone()).await;
    assert_eq!(receipt, ok(&app, "/sales", approved.clone()).await);
    approved["requestId"] = json!("delegated-002");
    call(&app, "/sales", approved.clone(), 409).await;
    let value = qr(&app, "purchase").await;
    let all = send(&app, "/resolve", value, 200).await;
    let mut blocked = sale(1);
    blocked["walletToken"] = all["token"].clone();
    api(&app, 1, json!({"action":"revoke","id":GRANT}), 200).await;
    call(&app, "/sales", blocked, 409).await;
    api(
        &app,
        2,
        json!({"action":"pass","id":GRANT,"kind":"purchase"}),
        409,
    )
    .await;
    api(&app, 3, json!({"action":"history","id":GRANT}), 404).await;
    let delegated = send(&app, "/v1/read", json!({"session":"2".repeat(64)}), 200).await;
    assert_eq!(delegated["tickets"], json!([]));
    let owner = send(&app, "/v1/read", json!({"session":"1".repeat(64)}), 200).await;
    assert_eq!(owner["tickets"].as_array().unwrap().len(), 2);
    db.read
        .run(|c| {
            assert_eq!(
                c.query_row("SELECT balance FROM wallet_scopes", [], |r| r
                    .get::<_, i64>(0))?,
                5
            );
            Ok(())
        })
        .await
        .unwrap();
    ok(&app,"/refunds",json!({"ref":receipt["ref"],"box":"Caja","shiftId":"shift-001","expectedCredited":0,"lines":[{"id":1,"qty":1}]})).await;
    db.read
        .run(|c| {
            assert_eq!(
                c.query_row("SELECT balance FROM wallet_scopes", [], |r| r
                    .get::<_, i64>(0))?,
                4
            );
            Ok(())
        })
        .await
        .unwrap();
    let private = api(&app, 2, json!({"action":"history","id":GRANT}), 200).await;
    assert_eq!(private["uses"][0]["refunded"], 100);
    assert_eq!(private["uses"].as_array().unwrap().len(), 1);
}
#[tokio::test]
async fn expired_or_wrong_kind_pass_fails_and_gift_is_capped() {
    let (_dir, db, app, _, _) = fixture().await;
    accepted(&app).await;
    let first = qr(&app, "purchase").await;
    let code = qr(&app, "gift").await;
    assert!(send(&app, "/resolve", first, 200).await.is_null());
    let link = send(&app, "/resolve", code, 200).await;
    let token = link["token"].as_str().unwrap().to_owned();
    let mut deferred = sale(2);
    deferred["walletToken"] = json!(token);
    deferred["deposit"] = json!(20);
    deferred["due"] = json!("2099-01-01");
    call(&app, "/layaways", deferred.clone(), 409).await;
    deferred["action"] = json!("hold");
    call(&app, "/paused", deferred, 409).await;
    let mut sale = sale(1);
    sale["walletToken"] = json!(token);
    call(&app, "/sales", sale, 409).await;
    assert_eq!(
        send(&app, "/balance", json!({"token":token}), 200).await["points"],
        2
    );
    let redemption = json!({"requestId":"canje-autorizado","token":token,"productId":1,"points":2,"ruleVersion":"legacy"});
    let gift = ok(&app, "/gifts", redemption.clone()).await;
    assert_eq!(gift["balance"], 0);
    assert_eq!(gift, ok(&app, "/gifts", redemption).await);
    api(
        &app,
        2,
        json!({"action":"pass","id":GRANT,"kind":"gift"}),
        409,
    )
    .await;
    let code = qr(&app, "purchase").await;
    db.write
        .run(|c| {
            c.execute("UPDATE wallet_authorizations SET expires=1", [])?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(send(&app, "/resolve", code, 200).await.is_null());
}
#[tokio::test]
async fn shared_reorder_requires_consent_and_only_reserves_once() {
    let (_dir, db, app, _, receipt) = fixture().await;
    ok(&app,"/products",json!({"name":"Galletas","price":150,"stock":4,"code":"GAL","cost":50,"category":"Alimentos"})).await;
    send(&app, "/publish", json!({}), 200).await;
    let repeat = json!({"action":"repeat","ticket":receipt["ref"]});
    api(&app, 2, repeat.clone(), 404).await;
    let b = api(&app, 1, repeat.clone(), 200).await;
    assert_eq!(api(&app, 1, repeat, 200).await["key"], b["key"]);
    let review = json!({"action":"review","key":b["key"]});
    api(&app, 2, review.clone(), 404).await;
    let mut submit = json!({"key":b["key"],"action":"share","lines":[{"source":1,"id":1,"qty":3,"price":100,"approved":false}]});
    api(&app, 1, submit.clone(), 200).await;
    db.write
        .run(|c| {
            c.execute("UPDATE pos_products SET stock=0 WHERE id=1", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let fresh = api(&app, 2, review.clone(), 200).await;
    assert_eq!(fresh["products"].as_array().unwrap().len(), 1);
    submit["action"] = json!("checkout");
    submit["window"] = fresh["windows"][0].clone();
    submit["pickup"] = json!("Barra");
    api(&app, 2, submit.clone(), 409).await;
    submit["lines"][0]["id"] = json!(2);
    submit["lines"][0]["price"] = json!(150);
    api(&app, 2, submit.clone(), 409).await;
    submit["lines"][0]["approved"] = json!(true);
    submit["lines"][0]["price"] = json!(100);
    api(&app, 2, submit.clone(), 409).await;
    submit["lines"][0]["price"] = json!(150);
    let (a, b) = tokio::join!(
        api(&app, 2, submit.clone(), 200),
        api(&app, 2, submit.clone(), 200)
    );
    assert_eq!(a, b);
    assert_eq!(a["order"]["lines"][0]["price"], 150);
    assert!(a["order"]["repeated"].as_bool().unwrap());
    assert_eq!(
        api(&app, 2, review, 200).await["order"]["id"],
        a["order"]["id"]
    );
    api(&app, 1, submit, 404).await;
    assert_eq!(
        api(&app, 2, json!({"action":"orders"}), 200).await["entries"][0]["total"],
        450
    );
    db.read
        .run(|c| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM orders", [], |r| r.get::<_, i64>(0))?,
                1
            );
            assert_eq!(
                c.query_row("SELECT sum(qty) FROM pickup_holds", [], |r| r
                    .get::<_, i64>(0))?,
                3
            );
            Ok(())
        })
        .await
        .unwrap();
    let id = &a["order"]["id"];
    for stage in ["En preparación", "Listo"] {
        send(&app, "/order-status", json!({"id":id,"status":stage}), 200).await;
    }
    let read = json!({"session":"2".repeat(64)});
    assert_eq!(
        send(&app, "/v1/read", read.clone(), 200).await["tickets"],
        json!([])
    );
    let mut checkout = json!({"box":"Caja","shiftId":"shift-001","orderId":id,
        "lines":[{"id":2,"qty":3,"price":150}],"payments":{"Efectivo":450},"received":450,
        "pickupScans":[{"code":"GAL","qty":3}]});
    checkout["walletToken"] =
        send(&app, "/resolve", json!({"value":"5512345671"}), 200).await["token"].clone();
    call(&app, "/sales", checkout.clone(), 409).await;
    checkout.as_object_mut().unwrap().remove("walletToken");
    let paid = ok(&app, "/sales", checkout).await;
    assert_eq!(paid["walletLinked"], true);
    assert_eq!(
        send(&app, "/v1/read", read.clone(), 200).await["tickets"][0]["ref"],
        paid["ref"]
    );
    ok(&app,"/refunds",json!({"ref":paid["ref"],"box":"Caja","shiftId":"shift-001","expectedCredited":0,"lines":[{"id":2,"qty":2}]})).await;
    assert_eq!(
        send(&app, "/v1/read", read, 200).await["tickets"][0]["credited"],
        300
    );
    db.read
        .run(|c| {
            assert_eq!(
                c.query_row(
                    "SELECT balance FROM wallet_scopes WHERE account=2",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                1
            );
            Ok(())
        })
        .await
        .unwrap();
}
