use super::*;

#[tokio::test]
async fn counter_shared_identity_is_bound_to_current_staff_session_branch_and_one_operation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shared.sqlite");
    let mut owner = Client::new(&path);
    let branch = owner.register("mostrador").await;
    let login = json!({"tenant":"mostrador","login":"ana","password":PASSWORD});
    let mobile = owner.mobile("login", login.clone(), 200).await;
    let second = owner.with_session(mobile["session"].as_str().unwrap());
    assert_eq!(
        owner.pos("snapshot", Value::Null, 200).await["branch"]["shared"],
        false
    );
    owner
        .pos(
            "counter",
            json!({"action":"shared","enabled":true,"requestId":"team-enable"}),
            200,
        )
        .await;
    assert_eq!(
        second.pos("snapshot", Value::Null, 200).await["branch"]["shared"],
        true
    );
    owner
        .pos(
            "tills",
            json!({"action":"open","box":"Caja","amount":2000,"requestId":"team-open-01"}),
            200,
        )
        .await;
    let mut draw = json!({"action":"out","amount":200,"box":"Caja","shiftId":"team-open-01",
        "requestId":"team-withdrawal","concept":"Retiro del dueño"});
    let disable = json!({"action":"shared","enabled":false,"requestId":"team-disable"});
    owner.pos("counter", disable.clone(), 403).await;
    let mut malformed = draw.clone();
    malformed["action"] = json!(" out ");
    owner.pos("cash", malformed, 400).await;
    owner
        .pos(
            "credit",
            json!({"action":"invite ","requestId":"team-invite-01"}),
            400,
        )
        .await;
    owner.pos("cash", draw.clone(), 403).await;
    owner
        .pos("revalidate", json!({"password":"fallo de prueba"}), 403)
        .await;
    owner
        .pos(
            "revalidate",
            json!({"password":PASSWORD,"unlock":true}),
            200,
        )
        .await;
    owner.pos("cash", draw.clone(), 403).await;
    let password = json!({"password":PASSWORD});
    owner.pos("revalidate", password.clone(), 200).await;
    second.pos("cash", draw.clone(), 403).await;
    let receipt = owner.pos("cash", draw.clone(), 200).await;
    assert_eq!(owner.pos("cash", draw.clone(), 200).await, receipt);
    draw["requestId"] = json!("team-withdrawal-2");
    owner.pos("cash", draw.clone(), 403).await;
    owner.pos("revalidate", password.clone(), 200).await;
    let copy = dir.path().join("recovery.sqlite");
    db::backup(&path, &copy).unwrap();
    let check = rusqlite::Connection::open(copy).unwrap();
    assert_eq!(
        check
            .query_row("SELECT count(*) FROM counter_confirmations", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let c = rusqlite::Connection::open(&path).unwrap();
    c.execute("UPDATE counter_confirmations SET expires=0", [])
        .unwrap();
    owner.pos("cash", draw.clone(), 403).await;
    owner
        .pos(
            "products",
            json!({"name":"Agua","code":"000074","price":1000,"stock":5,
        "category":"Bebidas","requestId":"team-product"}),
            200,
        )
        .await;
    let discounted = json!({"requestId":"team-discount","box":"Caja","shiftId":"team-open-01",
        "lines":[{"id":1,"qty":1,"manualDiscount":10,"price":900}],"payments":{"Efectivo":900},"received":900});
    owner.pos("sales", discounted.clone(), 403).await;
    owner.pos("revalidate", password.clone(), 200).await;
    let ticket = owner.pos("sales", discounted.clone(), 200).await;
    let lookup = json!({"attempt":"team-discount"});
    assert_eq!(
        owner.pos("counter-list", lookup.clone(), 200).await["result"],
        ticket
    );
    owner.pos("staff",json!({"name":"Luis","login":"luis","password":PASSWORD,"active":true,"branch":branch,"role":"cashier"}),200).await;
    let seller = owner
        .pos(
            "login",
            json!({"tenant":"mostrador","login":"luis","password":PASSWORD}),
            200,
        )
        .await;
    let seller = owner.with_session(seller["session"].as_str().unwrap());
    assert_eq!(
        seller.pos("counter-list", lookup, 200).await["found"],
        false
    );
    seller.pos("counter", disable.clone(), 403).await;
    owner
        .pos(
            "credit",
            json!({"action":"enable","enabled":true,"requestId":"team-enable-credit"}),
            200,
        )
        .await;
    let book = owner.pos("credit-list", json!({}), 200).await;
    let account = owner
        .pos(
            "credit",
            json!({"action":"create","limit":3000,"name":"Juan",
        "requestId":"team-customer"}),
            200,
        )
        .await;
    let fiado = json!({"box":"Caja","shiftId":"team-open-01","requestId":"team-fiado",
        "lines":[{"id":1,"qty":1,"price":1000}],"payments":{"Efectivo":0},"received":0,
        "credit":{"id":account["id"],"due":book["today"],"version":1}});
    owner.pos("sales", fiado.clone(), 403).await;
    owner.pos("revalidate", password.clone(), 200).await;
    let purchase = owner.pos("sales", fiado, 200).await;
    owner
        .pos(
            "drawer",
            json!({"box":"Caja","shiftId":"team-open-01","ticket":purchase["id"]}),
            409,
        )
        .await;
    assert_eq!(
        owner.pos("cash-list", json!({}), 200).await["summary"]["charged"],
        1000
    );
    owner.pos("revalidate", password.clone(), 200).await;
    owner.pos("counter", disable, 200).await;
    assert_eq!(
        owner.pos("snapshot", Value::Null, 200).await["branch"]["shared"],
        false
    );
    assert_eq!(
        c.query_row("SELECT count(*) FROM counter_confirmations", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
