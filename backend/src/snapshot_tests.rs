use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

struct Fixture {
    db: Database,
    _dir: tempfile::TempDir,
}

impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("snap.sqlite")).unwrap();
        db.write.run(|c|{
            c.execute_batch(r#"
            INSERT INTO branches(tenant,id,name) VALUES ('a','1','Centro'),('a','2','Norte'),('b','1','Other tenant');
            INSERT INTO staff(tenant,id,branch,login,name,role,hash) VALUES ('a','cash','1','clerk','Ada','cashier','secret-hash');
            INSERT INTO audit_log VALUES(1,'a','1','cash','cashier',123,'pos/paused','12'),(2,'a','2','actor','owner',124,'outside','private'),(3,'b','1','other','owner',125,'outside','private');
            INSERT INTO pos_products(tenant,branch,code,name,barcode,category,image,stock,price,cost,min)
              VALUES ('a','1','111','Fruta','111','A','',7,100,55,1),('a','2','111','Otro','111','B','',5,80,30,0),('b','1','111','Private','111','C','',100,200,80,50);
            INSERT INTO pos_lots(tenant,branch,product,code,expiry,qty,cost) VALUES ('a','1',1,'old','2000-01-01',2,39);
            INSERT INTO pos_promotions(tenant,branch,product,name,min,percent,start,end,active) VALUES ('a','1',1,'Oferta',3,5,'2000-01-01','2099-01-01',1);
            INSERT INTO pos_counts VALUES('a','1',1,1,7,6,'111');
            INSERT INTO pos_tills VALUES ('a','1','Caja 1',1,500,400);
            INSERT INTO pos_shifts VALUES ('a','1','Caja 1','shift-001',NULL);
            INSERT INTO pos_paused(tenant,branch,box,at,lines,wallet) VALUES('a','1','Caja 1',1,'[{"id":1,"qty":1,"name":"Fruta","cost":55,"price":100}]','secret-link');
            INSERT INTO pos_sales(tenant,branch,at,ref,body,total) VALUES
             ('a','1',2,'ref','{"id":1,"at":2,"box":"Caja 1","ref":"ref","lines":[{"id":1,"cost":55,"price":100,"qty":2}],"refunds":[{"total":100,"lines":[{"id":1,"cost":55,"qty":1}]}],"total":200}',200);
            UPDATE pos_sales SET seller='cash' WHERE id=1;
            INSERT INTO pos_wallet_links VALUES('a','1',1,'secret-link');
            INSERT INTO pos_approvals(tenant,branch,actor,box,ticket,at,status) VALUES
              ('a','1','cash','Caja 1',1,456,'Pendiente'),('a','1','another','Caja 1',1,456,'Aprobada');
            INSERT INTO op_documents(tenant,branch,kind,id,at,body) VALUES
              ('a','1','suppliers',1,1,'{"id":1,"name":"Distribuidor","phone":"555secret"}'),
              ('a','1','purchases',1,1,'{"id":1,"supplierId":1,"supplier":"Distribuidor","status":"Pendiente"}'),
              ('a','1','layaways',1,1,'{"id":1,"status":"Activo","walletToken":"secret-reservation","lines":[{"id":1,"cost":55}]}'),
              ('a','1','quotes',1,1,'{"id":1,"until":"2099-01-01","lines":[]}'),
              ('a','1','favorites',1,1,'{"id":1,"active":true}'),
              ('a','1','policies',1,1,'{"id":1,"productId":1,"terms":"Garantía","days":30}'),
              ('a','2','policies',1,1,'{"id":1,"productId":1,"terms":"private","days":40}');
            INSERT INTO branch_settings VALUES('a','1',2,'{"version":2,"open":true,"pickup":"Tienda","hidden":[]}');
            INSERT INTO stores VALUES('test',x'01','{}');
            INSERT INTO branch_publications VALUES('test','a','1');
            INSERT INTO shop_domains VALUES('test','tiendacentro');
            INSERT INTO shop_profiles(code,published) VALUES('test',1);
            INSERT INTO orders(code,body,fingerprint) VALUES('test','{"id":"public-order","lines":[{"id":1,"qty":2,"price":100}],"status":"Nuevo","at":123,"channel":"WhatsApp"}',x'00');
            "#)?;
            Ok(())
        }).await.unwrap();
        Self { db, _dir: dir }
    }
    async fn snapshot(&self, role: &str, branch: &str, path: &str) -> Value {
        let s = Scope {
            permissions: None,
            tenant: "a".into(),
            branch: branch.into(),
            user: "cash".into(),
            role: role.into(),
        };
        let router = routes()
            .merge(crate::operations::routes())
            .layer(Extension(s))
            .with_state(self.db.clone());
        let resp = router
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), 200);
        serde_json::from_slice(&to_bytes(resp.into_body(), 16 * 1024 * 1024).await.unwrap())
            .unwrap()
    }
}

#[tokio::test]
async fn branch_snapshot_follows_cursor_and_maps_remote_ids() {
    let fixture = Fixture::new().await;
    let doc = fixture.snapshot("owner", "1", "/snapshot").await;
    assert_eq!(doc["cursor"], 4);
    let b = &doc["branch"];
    assert_eq!(b["name"], "Centro");
    assert_eq!(b["demo"], 0);
    assert_eq!(b["remoteId"], "1");
    assert_eq!(b["products"].as_array().unwrap().len(), 1);
    assert_eq!(b["products"][0]["version"], 1);
    assert_eq!(b["stocktake"][0]["expected"], 7);
    assert_eq!(b["boxes"][0]["open"], true);
    assert_eq!(b["boxes"][0]["shiftId"], "shift-001");
    assert_eq!(b["promotions"][0]["active"], true);
    assert_eq!(b["favorites"], json!([1]));
    assert_eq!(b["policies"][0]["terms"], "Garantía");
    assert_eq!(b["operations"]["orders"][0]["supplierId"], 1);
    assert_eq!(b["sales"][0]["walletLinked"], true);
    assert_eq!(b["refunds"]["1"][0]["total"], 100);
    assert_eq!(b["references"]["1"], "ref");
    assert_eq!(b["customerOrders"][0]["externalId"], "public-order");
    assert_eq!(b["customerOrders"][0]["total"], 200);
    assert_eq!(b["storefront"]["published"], true);
    assert_eq!(b["storefront"]["version"], 2);
    assert!(b["quotes"][0]["until"].is_number());
    assert_eq!(doc["requests"].as_array().unwrap().len(), 2);
    assert_eq!(doc["audit"].as_array().unwrap().len(), 2);
    let raw = doc.to_string();
    assert!(
        !raw.contains("secret-link")
            && !raw.contains("secret-reservation")
            && !raw.contains("secret-hash")
    );
    assert!(!raw.contains("private"));
    assert_eq!(
        fixture.snapshot("owner", "1", "/snapshot?after=4").await,
        json!({"cursor":4})
    );
    let north = fixture.snapshot("owner", "2", "/snapshot?after=4").await;
    assert_eq!(north["cursor"], 2);
    assert_eq!(north["branch"]["boxes"][0]["name"], "Caja 01");
    assert_eq!(north["branch"]["boxes"][0]["open"], false);
}

#[tokio::test]
async fn cashier_can_compute_stock_without_secrets_or_financials() {
    let fixture = Fixture::new().await;
    let doc = fixture.snapshot("cashier", "1", "/snapshot").await;
    assert_eq!(doc["requests"].as_array().unwrap().len(), 1);
    assert_eq!(doc["requests"][0]["actorId"], "cash");
    assert_eq!(doc["requests"][0]["actor"], "Ada");
    assert_eq!(doc["audit"], json!([]));
    assert_eq!(doc["branch"]["lots"][0]["qty"], 2);
    assert_eq!(doc["branch"]["stocktake"], json!([]));
    assert_eq!(doc["branch"]["operations"]["suppliers"], json!([]));
    let raw = doc.to_string();
    for field in [
        "secret",
        "private",
        "Distribuidor",
        "\"cost\":",
        "\"float\":",
        "\"cash\":",
        "walletToken",
    ] {
        assert!(!raw.contains(field), "Unexpected field {field}");
    }
}

#[tokio::test]
async fn complete_inventory_and_open_approvals_survive_history_limit() {
    let fixture = Fixture::new().await;
    fixture.db.write.run(|c|{
        c.execute_batch(
            "WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i<502)
             INSERT INTO pos_sales(tenant,branch,at,ref,body,total)
                SELECT 'a','1',i,'sale'||i,json_object('id',i+1,'ref','sale'||i,'at',i),100 FROM numbers;
             WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i<502)
             INSERT INTO pos_products(tenant,branch,code,name,barcode,category,image,stock,price,cost,min)
                SELECT 'a','1','code'||i,'product'||i,'code'||i,'Food','',2,10,4,0 FROM numbers;")?;
        Ok(())
    }).await.unwrap();
    let result = fixture.snapshot("owner", "1", "/snapshot").await;
    assert_eq!(result["branch"]["products"].as_array().unwrap().len(), 503);
    let sales = result["branch"]["sales"].as_array().unwrap();
    assert_eq!(sales.len(), 501);
    assert_eq!(sales.last().unwrap()["id"], 1);
    assert_eq!(result["truncated"], json!(["sales"]));
}

#[tokio::test]
async fn snapshot_deducts_terminal_and_pickup_once_and_scopes_the_operators_own_hold() {
    let fixture = Fixture::new().await;
    fixture.db.write.run(|c|{
        c.execute("INSERT INTO pickup_holds(code,order_id,product,qty,expires) VALUES('test','public-order',1,1,NULL)",[])?;
        for (actor,qty,attempt) in [("cash",1,"a"),("other",2,"b")] {
            c.execute("INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,created,updated,state)
              VALUES('a','1',?1,?2,?3,x'00',?4,?5,?5,'pending')",
              params![actor,attempt.repeat(32),qty*100,json!([{"id":1,"qty":qty,"price":100}]).to_string(),crate::auth::now_ms()])?;
        }
        Ok(())
    }).await.unwrap();
    for (state, held, own) in [
        ("pending", 3, 1),
        ("expired", 0, 0),
        ("approved", 3, 1),
        ("settled", 0, 0),
    ] {
        fixture
            .db
            .write
            .run(move |c| {
                if state == "expired" {
                    c.execute("UPDATE mp_attempts SET created=1", [])?;
                } else {
                    c.execute("UPDATE mp_attempts SET state=?", [state])?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let snapshot = fixture.snapshot("cashier", "1", "/snapshot").await;
        let product = &snapshot["branch"]["products"][0];
        assert_eq!(product["stock"], 7);
        assert_eq!(product["pickupHeld"], 1 + held);
        assert_eq!(product["terminalHeld"], held);
        assert_eq!(product["ownTerminalHeld"], own);
        assert_eq!(snapshot["branch"]["boxes"][0]["shiftId"], "shift-001");
        assert!(!snapshot.to_string().contains(&"a".repeat(32)));
    }
}

#[tokio::test]
async fn byte_limited_history_does_not_truncate_current_balances_or_open_approvals() {
    let fixture = Fixture::new().await;
    fixture.db.write.run(|c|{
        // Thirty-two payloads of 128 KiB plus their metadata already exceed
        // 4 MiB, well before the limit of 500 tickets is reached.
        c.execute_batch(
            "WITH RECURSIVE seq(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM seq WHERE n<33)
             INSERT INTO pos_sales(id,tenant,branch,ref,at,body,total)
               SELECT n,'a','1','bytes-'||n,unixepoch()*1000,
               json_object('id',n,'at',unixepoch()*1000,'ref','bytes-'||n,'box','Caja 1',
                 'total',100,'testPadding',printf('%*s',131072,'x')),100 FROM seq;
             INSERT INTO op_receipts SELECT tenant,branch,at,'Caja 1',100,0,0,0,0 FROM pos_sales WHERE id>=2;
             INSERT INTO op_net_lines SELECT tenant,branch,id,at,1,'Fruta',1,100,55 FROM pos_sales WHERE id>=2;
             UPDATE pos_tills SET cash=cash+3200 WHERE tenant='a' AND branch='1' AND name='Caja 1';")?;
        Ok(())
    }).await.unwrap();
    let report = fixture.snapshot("owner", "1", "/snapshot").await;
    assert_eq!(report["truncated"], json!(["sales"]));
    let tickets = report["branch"]["sales"].as_array().unwrap();
    assert_eq!(tickets.len(), 32);
    assert_eq!(tickets.last().unwrap()["id"], 1);
    assert!(tickets.iter().all(|s| s["id"] != 2));
    assert_eq!(report["branch"]["boxes"][0]["cash"], 3600);
    assert_eq!(
        fixture.snapshot("owner", "1", "/finance").await["revenue"],
        3200
    );
    assert_eq!(
        fixture.snapshot("owner", "1", "/reconcile").await["expected"]["Efectivo"],
        3200
    );
}
