use super::*;

async fn login_employee(owner: &Client, login: &str) -> (Client, Value) {
    let auth = owner
        .mobile(
            "login",
            json!({"tenant":"permisos","login":login,"password":PASSWORD}),
            200,
        )
        .await;
    let client = owner.with_session(auth["session"].as_str().unwrap());
    assert_eq!(
        client.pos("me", Value::Null, 200).await["scope"],
        auth["scope"]
    );
    (client, auth)
}

fn employee(branch: &str, name: &str) -> Value {
    json!({"name":name,"login":name,"password":PASSWORD,"active":true,"branch":branch,"role":"cashier"})
}

fn purchase(product: &Value, request: &str) -> Value {
    json!({"box":"Compartida","shiftId":"open-001","requestId":request,"lines":[{"id":product,"qty":1,"price":3500}],
        "payments":{"Efectivo":3500},"received":3500})
}

#[tokio::test]
async fn two_cashiers_one_till_never_share_tickets_or_linked_documents() {
    let dir = tempfile::tempdir().unwrap();
    let mut owner = Client::new(&dir.path().join("permissions.sqlite"));
    let branch = owner.register("permisos").await;
    let first_id = owner.pos("staff", employee(&branch, "uno"), 200).await["id"].clone();
    let second_id = owner.pos("staff", employee(&branch, "dos"), 200).await["id"].clone();
    let (first, login) = login_employee(&owner, "uno").await;
    let (second, _) = login_employee(&owner, "dos").await;
    assert_eq!(login["scope"]["permissions"], json!(["sell", "orders"]));
    let product=owner.pos("products",json!({"requestId":"new-product","name":"Café","code":"12345","category":"Bebidas","stock":50,"price":3500,"cost":800}),200).await;
    let id = &product["id"];
    owner
        .pos(
            "tills",
            json!({"action":"open","box":"Compartida","amount":100,"requestId":"open-001"}),
            200,
        )
        .await;
    owner.pos("settings",json!({"pickup":"privado","open":false,"hidden":[],"receiptNote":"Gracias","version":0}),200).await;
    owner
        .pos(
            "policies",
            json!({"requestId":"warranty-01","productId":id,"days":5,"terms":"Prueba"}),
            200,
        )
        .await;
    let mut spoof = purchase(id, "venta-uno");
    spoof["sellerId"] = second_id.clone();
    let a = first.pos("sales", spoof, 200).await;
    assert_eq!(a["sellerId"], first_id);
    let order = "f".repeat(32);
    let mut draft = purchase(id, "venta-dos");
    let replay = json!({"id":order,"lines":draft["lines"]});
    second.pos("orders", replay.clone(), 200).await;
    for status in ["En preparación", "Listo"] {
        first
            .pos("order-status", json!({"id":order,"status":status}), 200)
            .await;
    }
    draft["orderId"] = json!(order);
    let b = second.pos("sales", draft, 200).await;
    assert_eq!(b["sellerId"], second_id);
    first.pos("orders", replay.clone(), 404).await;
    assert_eq!(
        second.pos("orders", replay, 200).await["status"],
        "Entregado"
    );
    let invoice = json!({"requestId":"invoice-0001","ticket":b["id"]});
    let claim =
        json!({"requestId":"claim-001","ticket":b["id"],"productId":id,"reason":"Producto dañado"});
    second.pos("invoices", invoice.clone(), 200).await;
    second.pos("claims", claim.clone(), 200).await;
    first.pos("invoices", invoice, 404).await;
    first.pos("claims", claim, 404).await;
    for path in ["claims", "invoices"] {
        assert_eq!(first.pos(path, Value::Null, 200).await["items"], json!([]));
        first.pos(&format!("{path}?id=1"), Value::Null, 404).await;
    }
    for (client, mine, other) in [(&first, &a, &b), (&second, &b, &a)] {
        let changes = client.pos("changes?after=0", Value::Null, 200).await;
        let events = changes["events"].as_array().unwrap();
        assert_eq!(
            events.iter().filter(|e| e["action"] == "pos/sales").count(),
            1
        );
        assert!(events.iter().any(|e| e["action"] == "branch.changed"));
        let branch = &client.pos("snapshot", Value::Null, 200).await["branch"];
        assert_eq!(branch["sales"].as_array().unwrap().len(), 1);
        assert_eq!(branch["sales"][0]["ref"], mine["ref"]);
        assert!(!branch.to_string().contains(other["ref"].as_str().unwrap()));
        assert_eq!(branch["storefront"]["receiptNote"], "Gracias");
        assert_ne!(branch["storefront"]["pickup"], "privado");
        assert!(branch["products"][0].get("cost").is_none());
        assert!(branch["boxes"][0].get("cash").is_none());
        let history = client.pos("history", json!({}), 200).await;
        assert_eq!(history["sales"].as_array().unwrap().len(), 1);
        assert_eq!(history["sales"][0]["ref"], mine["ref"]);
        client
            .pos("history", json!({"ref":other["ref"]}), 404)
            .await;
        client.pos("approvals",json!({"action":"request","ref":other["ref"],"requestId":"approve-001","box":"Compartida"}),404).await;
        client.pos("refunds",json!({"requestId":"refund-001","ref":other["ref"],"box":"Compartida","lines":[{"id":id,"qty":1}]}),404).await;
        client.pos("settings", Value::Null, 403).await;
        client.pos("subscription", Value::Null, 403).await;
        client
            .pos(
                "favorites",
                json!({"productId":id,"active":true,"requestId":"favorite-001"}),
                403,
            )
            .await;
    }
    let snap = first.pos("snapshot", Value::Null, 200).await;
    assert_eq!(snap["branch"]["claims"], json!([]));
    assert_eq!(snap["branch"]["invoices"], json!([]));
    assert_eq!(snap["branch"]["customerOrders"], json!([]));
    assert_eq!(
        second.pos("snapshot", Value::Null, 200).await["branch"]["customerOrders"][0]["ticket"],
        b["id"]
    );
    assert_eq!(
        owner.pos("history", json!({}), 200).await["sales"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn grants_follow_the_employee_across_login_revocation_and_legacy_edits() {
    let dir = tempfile::tempdir().unwrap();
    let mut owner = Client::new(&dir.path().join("roles.sqlite"));
    let branch = owner.register("permisos").await;
    let mut input = employee(&branch, "persona");
    for (keys, status) in [
        (json!(["branchSales"]), 403),
        (json!(["owner"]), 400),
        (json!(["sell", "sell"]), 400),
    ] {
        input["permissions"] = keys;
        owner.pos("staff", input.clone(), status).await;
    }
    let grants = json!(["sell", "discounts", "finance", "export", "favorites"]);
    input["permissions"] = grants.clone();
    let record = owner.pos("staff", input.clone(), 200).await;
    input["id"] = record["id"].clone();
    input["version"] = record["version"].clone();
    input.as_object_mut().unwrap().remove("password");
    let (cashier, login) = login_employee(&owner, "persona").await;
    assert_eq!(login["scope"]["permissions"], grants);
    let staff = owner.pos("staff", Value::Null, 200).await;
    assert_eq!(
        staff["staff"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == record["id"])
            .unwrap()["permissions"],
        grants
    );
    let product=owner.pos("products",json!({"requestId":"un-producto","name":"Café","category":"Bebidas","stock":20,"price":3500,"cost":800}),200).await;
    let id = &product["id"];
    owner
        .pos(
            "tills",
            json!({"action":"open","box":"Compartida","amount":0,"requestId":"open-001"}),
            200,
        )
        .await;
    cashier
        .pos(
            "favorites",
            json!({"productId":id,"active":true,"requestId":"favorite-001"}),
            200,
        )
        .await;
    assert_eq!(
        cashier.pos("snapshot", Value::Null, 200).await["branch"]["products"][0]["cost"],
        800
    );
    cashier.pos("purchases", Value::Null, 200).await;
    for path in [
        "orders",
        "staff",
        "finance",
        "reconcile",
        "business",
        "settings",
        "shop",
        "audit",
        "overview",
    ] {
        cashier.pos(path, Value::Null, 403).await;
    }
    cashier.pos("staff", input.clone(), 403).await;
    cashier.pos("summary", json!({}), 403).await;
    owner.pos("sales", purchase(id, "venta-dueno"), 200).await;
    let mut discounted = purchase(id, "venta-propia");
    discounted["lines"][0]["manualDiscount"] = json!(20);
    discounted["lines"][0]["price"] = json!(2800);
    discounted["payments"]["Efectivo"] = json!(2800);
    let result = cashier.pos("sales", discounted, 200).await;
    assert_eq!(result["total"], 2800);
    let csv = cashier.pos("export", json!({"kind":"sales"}), 200).await;
    assert_eq!(csv["csv"].as_str().unwrap().lines().count(), 2);
    input["permissions"] = json!([]);
    let updated = owner.pos("staff", input.clone(), 200).await;
    cashier.pos("me", Value::Null, 401).await;
    owner.resume(&login, 401).await;
    input["version"] = updated["version"].clone();
    input.as_object_mut().unwrap().remove("permissions");
    input["name"] = json!("Nuevo nombre");
    let legacy = owner.pos("staff", input.clone(), 200).await;
    let (limited, session) = login_employee(&owner, "persona").await;
    assert_eq!(session["scope"]["permissions"], json!([]));
    limited.pos("sales", purchase(id, "no-ventas"), 403).await;
    limited.pos("purchases", Value::Null, 403).await;
    limited
        .pos(
            "favorites",
            json!({"productId":id,"active":true,"requestId":"favorite-002"}),
            403,
        )
        .await;
    let snap = limited.pos("snapshot", Value::Null, 200).await;
    assert_eq!(snap["branch"]["sales"].as_array().unwrap().len(), 1);
    assert!(snap["branch"]["products"][0].get("cost").is_none());
    input["role"] = json!("manager");
    input["version"] = legacy["version"].clone();
    input["permissions"] = json!(["inventory", "tills"]);
    let edit = owner.pos("staff", input.clone(), 200).await;
    let (manager, _) = login_employee(&owner, "persona").await;
    manager
        .pos("history", json!({"ref":result["ref"]}), 200)
        .await;
    assert_eq!(
        manager.pos("history", json!({}), 200).await["sales"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    manager.pos("summary", json!({}), 403).await;
    manager.pos("finance", Value::Null, 403).await;
    manager.pos("sales", purchase(id, "no-ventas-2"), 403).await;
    let branch = &manager.pos("snapshot", Value::Null, 200).await["branch"];
    // The operator can count the drawer, but cannot read the answer first.
    assert!(branch["boxes"][0].get("cash").is_none());
    assert!(branch["products"][0].get("cost").is_none());
    input["version"] = edit["version"].clone();
    input["permissions"] = json!(["branchSales"]);
    owner.pos("staff", input, 200).await;
    manager.pos("me", Value::Null, 401).await;
    let (supervisor, _) = login_employee(&owner, "persona").await;
    assert_eq!(
        supervisor.pos("history", json!({}), 200).await["sales"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    supervisor.pos("finance", Value::Null, 403).await;
    supervisor.pos("staff", Value::Null, 403).await;
}

#[tokio::test]
async fn v3_migration_uses_only_unambiguous_server_records_and_preserves_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v3.sqlite");
    let c = rusqlite::Connection::open(&path).unwrap();
    for ddl in [
        include_str!("schema.sql"),
        include_str!("auth.sql"),
        include_str!("sales.sql"),
        include_str!("operations.sql"),
        include_str!("wallet.sql"),
    ] {
        c.execute_batch(ddl).unwrap();
    }
    c.execute_batch(r#"
        ALTER TABLE pos_products ADD COLUMN unit TEXT CHECK(unit IN ('kg','L'));
        INSERT INTO branches(tenant,id,name) VALUES('t','a','Centro');
        INSERT INTO staff(tenant,id,branch,name,login,hash,role) VALUES('t','u','a','Persona','uno','hash','cashier');
        WITH RECURSIVE seq(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM seq WHERE n<6)
         INSERT INTO pos_sales(tenant,branch,ref,at,body,total) SELECT 't','a','ref'||n,100,json_object('id',n),500 FROM seq;
        INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity) VALUES
          ('t','a','u','cashier',100,'pos/sales','1'), ('t','a','v','owner',100,'pos/refunds','1'),
          ('t','a','m','manager',100,'pos/sales','3'), ('t','a','u','cashier',100,'pos/sales','3'),
          ('x','a','u','cashier',100,'pos/sales','4');
        INSERT INTO pos_requests VALUES
          ('t','a','v','request1','/refunds',x'00','{"id":1,"replacement":{"id":2}}',100),
          ('t','a','z','request2','layaways',x'00','{"ticket":5}',100),
          ('t','a','u','request3','/sales',x'00','{"id":6}',100);
        INSERT INTO pos_paused(tenant,branch,box,at,lines) VALUES ('t','a','A',20,'[]');
        INSERT INTO pos_requests VALUES ('t','a','z','pause','/paused',x'00','{"id":1,"at":20,"box":"A"}',20);
        PRAGMA user_version=3;
    "#).unwrap();
    drop(db::Database::open(&path).unwrap());
    assert_eq!(
        c.query_row("SELECT seller FROM pos_paused", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "z"
    );
    let sellers = c
        .prepare("SELECT seller FROM pos_sales ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get::<_, Option<String>>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(
        sellers,
        vec![
            Some("u".into()),
            Some("v".into()),
            None,
            None,
            Some("z".into()),
            Some("u".into())
        ]
    );
    assert_eq!(
        c.query_row("SELECT sum(total) FROM pos_sales", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        3000
    );
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        11
    );
    drop(db::Database::open(&path).unwrap());
}
