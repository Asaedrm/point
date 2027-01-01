use super::*;

const LIST: &str = "platform/catalog";
const REVIEW: &str = "platform/catalog-review";
const CODE: &str = "036000291452";
const GTIN: &str = "00036000291452";

async fn moderator(admin: &Client) -> Client {
    let enrollment = admin.session(&admin.request("login", credentials(), 200).await);
    for path in [LIST, REVIEW] {
        enrollment.request(path, json!({}), 403).await;
    }
    let key = enrollment.begin().await;
    enrollment.finish(&key).await;
    let mut proof = credentials();
    proof["otp"] = json!(code(&key, now_ms() / 30_000 + 1));
    admin.session(&admin.request("login", proof, 200).await)
}

async fn shop(admin: &Client, tenant: &str) -> Client {
    let app = admin.as_portal("app");
    app.session(&app.request("register",
        json!({"tenant":tenant,"login":"prueba","password":PASS,"name":"Negocio","branchName":"Sucursal"}),200).await)
}

fn filter(status: &str) -> Value {
    json!({"status":status,"query":"","page":0})
}

async fn one(admin: &Client, status: &str) -> Value {
    let result = admin.request(LIST, filter(status), 200).await;
    assert_eq!(result["total"], 1);
    assert_eq!(result["counts"][status], 1);
    let item = &result["items"][0];
    assert_eq!(item["gtin"], GTIN);
    assert_eq!(item["status"], status);
    assert_eq!(item["version"].as_str().unwrap().len(), 32);
    assert_eq!(item.as_object().unwrap().len(), 9);
    assert_eq!(item["variants"][0].as_object().unwrap().len(), 4);
    item.clone()
}

async fn contribute(merchant: &Client, name: &str, category: &str) -> Value {
    merchant
        .request(
            "products",
            json!({"code":CODE,"name":name,"category":category,
        "price":5137,"stock":27,"cost":31,"shareCatalog":true,"requestId":uuid::Uuid::new_v4()}),
            200,
        )
        .await
}

async fn withdraw(merchant: &Client, previous: &Value) {
    merchant
        .request(
            "products",
            json!({"id":previous["id"],"version":previous["version"],
        "archived":true,"requestId":uuid::Uuid::new_v4()}),
            200,
        )
        .await;
}

async fn public(merchant: &Client, q: &str) -> Value {
    merchant
        .request("global-catalog", json!({"query":q}), 200)
        .await["products"]
        .clone()
}

#[tokio::test]
async fn moderation_rejects_wrong_audiences_and_malformed_input() {
    let (_dir, db, admin) = setup().await;
    let ordinary = shop(&admin, "mercado").await;
    for path in [LIST, REVIEW] {
        admin
            .session(&json!({"session":LEGACY}))
            .request(path, json!({}), 403)
            .await;
    }
    let operator = moderator(&admin).await;
    for path in [LIST, REVIEW] {
        admin.request(path, json!({}), 401).await;
        ordinary.request(path, json!({}), 403).await;
        ordinary
            .as_portal("admin")
            .request(path, json!({}), 403)
            .await;
        operator
            .as_portal("app")
            .request(path, json!({}), 403)
            .await;
        operator
            .request(&format!("{path}?q=private"), json!({}), 400)
            .await;
        operator
            .request(path, json!({"body":"a".repeat(4200)}), 400)
            .await;
    }
    for body in [
        json!({"status":"pending","page":0,"query":"","tenant":"shop"}),
        json!({"status":"pending","page":-1,"query":""}),
        json!({"status":"pending","page":0,"query":"x".repeat(101)}),
        json!({"status":"pending","page":0,"query":"\u{202e}"}),
        filter("invalid"),
    ] {
        operator.request(LIST, body, 400).await;
    }
    contribute(&ordinary, "Agua mineral", "Bebidas").await;
    let row = one(&operator, "pending").await;
    let version = &row["version"];
    for mut body in [
        json!({"action":"reject","reason":"   "}),
        json!({"action":"reject","reason":"interna","name":"No permitido"}),
        json!({"action":"reject","reason":"no\npermitido"}),
        json!({"action":"reject","reason":"x".repeat(301)}),
        json!({"action":"approve","name":"Agua mineral","category":"Lácteos"}),
        json!({"action":"correct","name":"Agua mineral"}),
        json!({"action":"correct","name":"Persona 55 1234 5678","category":"Bebidas"}),
        json!({"action":"correct","name":"Agua","category":"https://example.com"}),
        json!({"action":"correct","name":"Agua","category":"Bebidas","stock":999}),
        json!({"action":"correct","name":"Agua","category":"Bebidas","code":"75004699"}),
        json!({"action":"force","name":"Agua","category":"Bebidas"}),
    ] {
        body["version"] = version.clone();
        body["gtin"] = json!(GTIN);
        operator.request(REVIEW, body, 400).await;
    }
    assert_eq!(one(&operator, "pending").await, row);
    db.write
        .run(|c| {
            c.execute(
                "DELETE FROM staff_totp WHERE tenant='platform' AND user_id='admin'",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    operator.request(LIST, filter("pending"), 401).await;
}

#[tokio::test]
async fn moderation_corrects_public_labels_only_and_invalidates_new_disagreements() {
    let (_dir, db, admin) = setup().await;
    let operator = moderator(&admin).await;
    let a = shop(&admin, "localuno").await;
    let b = shop(&admin, "localdos").await;
    let c = shop(&admin, "localtres").await;
    let original = contribute(&a, "Café Moka 500 ml", "Bebidas").await;
    let first = one(&operator, "pending").await;
    assert_eq!(first["decision"], Value::Null);
    let correct = json!({"action":"correct","gtin":GTIN,"version":first["version"],
        "name":"Mocaccino 500 ml","category":"Cafés","reason":"Etiqueta verificada"});
    assert_eq!(
        operator.request(REVIEW, correct.clone(), 200).await,
        json!({"status":"pending"})
    );
    operator.request(REVIEW, correct, 409).await;
    assert_eq!(public(&b, CODE).await, json!([]));
    let pending = one(&operator, "pending").await;
    assert_eq!(pending["decision"]["action"], "correct");
    assert_eq!(pending["decision"]["reason"], "Etiqueta verificada");
    assert_eq!(pending["name"], "Mocaccino 500 ml");
    assert_eq!(pending["category"], "Cafés");
    assert_eq!(pending["businesses"], 1);
    assert_eq!(pending["variants"][0]["name"], "Café Moka 500 ml");
    let second = contribute(&b, "Cafe Moka 0.5 L", "Bebidas").await;
    let visible = one(&operator, "published").await;
    assert_eq!(visible["businesses"], 2);
    assert_ne!(visible["version"], pending["version"]);
    let expected = json!([{"code":CODE,"name":"Mocaccino 500 ml","category":"Cafés"}]);
    assert_eq!(public(&c, "Mocaccino").await, expected);
    assert_eq!(public(&c, GTIN).await, expected);
    assert_eq!(public(&c, "cafe").await, json!([]));
    for term in ["Mocaccino", "cafe", "Bebidas", CODE] {
        let results = operator
            .request(
                LIST,
                json!({"status":"published","page":0,"query":term}),
                200,
            )
            .await;
        assert_eq!(results["total"], 1);
    }
    let third = contribute(&c, "Café Moka 600 ml", "Bebidas").await;
    let disagreement = one(&operator, "conflict").await;
    assert_eq!(disagreement["decision"], Value::Null);
    assert_eq!(disagreement["businesses"], 3);
    assert_eq!(public(&c, CODE).await, json!([]));
    let mut approve = json!({"action":"approve","gtin":GTIN,"version":visible["version"],
        "name":"Café Moka 600 ml","category":"Bebidas"});
    operator.request(REVIEW, approve.clone(), 409).await;
    approve["version"] = disagreement["version"].clone();
    assert_eq!(
        operator.request(REVIEW, approve, 200).await,
        json!({"status":"published"})
    );
    assert_eq!(public(&c, CODE).await[0]["name"], "Café Moka 600 ml");
    withdraw(&c, &third).await;
    let auto = one(&operator, "published").await;
    assert_eq!(auto["decision"], Value::Null);
    assert_eq!(public(&c, CODE).await[0]["name"], original["name"]);
    withdraw(&b, &second).await;
    assert_eq!(public(&c, CODE).await, json!([]));
    let pending = one(&operator, "pending").await;
    withdraw(&a, &original).await;
    operator
        .request(
            REVIEW,
            json!({"gtin":GTIN,"version":pending["version"],"action":"reject","reason":"Retirado"}),
            409,
        )
        .await;
    assert_eq!(
        operator.request(LIST, filter("pending"), 200).await["total"],
        0
    );
    db.read.run(|c| {
        let audits:i64=c.query_row("SELECT count(*) FROM audit_log WHERE action IN ('catalog.approve','catalog.correct')
            AND tenant='platform' AND user_id='admin' AND at>0 AND entity=?",[GTIN],|r|r.get(0))?;
        assert_eq!(audits,2);
        assert!(!c.prepare("SELECT 1 FROM pos_products WHERE name='Mocaccino 500 ml' OR category='Cafés'")?.exists([])?);
        Ok(())
    }).await.unwrap();
}

#[tokio::test]
async fn moderation_rejection_survives_withdrawal_and_can_be_reconsidered() {
    let (_dir, _db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "abarrotes").await;
    let b = shop(&admin, "plastico").await;
    let x = contribute(&a, "Agua 1 L", "Bebidas").await;
    let y = contribute(&b, "Agua 1 L", "Pasillo norte").await;
    let item = one(&op, "conflict").await;
    assert_eq!(item["variants"].as_array().unwrap().len(), 2);
    op.request(
        REVIEW,
        json!({"action":"correct","version":item["version"],"gtin":GTIN,
        "name":"Agua natural 1 L","category":"Bebidas"}),
        200,
    )
    .await;
    let current = one(&op, "published").await;
    assert_eq!(public(&b, CODE).await[0]["name"], "Agua natural 1 L");
    let reject = json!({"action":"reject","version":current["version"],"gtin":GTIN,"reason":"Código retirado"});
    assert_eq!(
        op.request(REVIEW, reject, 200).await,
        json!({"status":"rejected"})
    );
    assert_eq!(public(&a, CODE).await, json!([]));
    withdraw(&a, &x).await;
    withdraw(&b, &y).await;
    assert_eq!(op.request(LIST, filter("rejected"), 200).await["total"], 0);
    let c = shop(&admin, "mercado").await;
    let d = shop(&admin, "miscelanea").await;
    contribute(&c, "Agua natural", "Bebidas").await;
    contribute(&d, "Agua natural", "Bebidas").await;
    let retained = one(&op, "rejected").await;
    assert_eq!(retained["decision"]["action"], "reject");
    assert_eq!(retained["variants"][0]["businesses"], 2);
    assert_eq!(public(&a, CODE).await, json!([]));
    let approve = json!({"action":"approve","version":retained["version"],"gtin":GTIN,
        "name":"Agua natural","category":"Bebidas"});
    assert_eq!(
        op.request(REVIEW, approve, 200).await["status"],
        "published"
    );
    assert_eq!(
        public(&b, CODE).await,
        json!([{"name":"Agua natural","category":"Bebidas","code":CODE}])
    );
}

#[test]
fn moderation_migrates_only_consented_votes_in_preexisting_database() {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;
        CREATE TABLE pos_products(id INTEGER PRIMARY KEY,code TEXT,name TEXT,category TEXT,unit TEXT,archived INTEGER);
        INSERT INTO pos_products VALUES
            (1,'036000291452','Agua','Bebidas',NULL,0),
            (2,'036000291452','Agua','Privada',NULL,0),
            (3,'036000291452','Sin consentimiento','Bebidas',NULL,0);").unwrap();
    c.execute_batch(include_str!("global_catalog.sql")).unwrap();
    c.execute_batch("INSERT INTO global_catalog_votes VALUES
           ('00036000291452','a',1,'agua','bebidas'), ('00036000291452','b',2,'agua','privada');
        INSERT INTO global_catalog VALUES ('00036000291452',1,'agua',0);
        CREATE VIEW global_catalog_consensus AS SELECT * FROM global_catalog;
        CREATE TRIGGER global_catalog_added AFTER INSERT ON global_catalog_votes BEGIN SELECT 1; END;
        CREATE TRIGGER global_catalog_removed AFTER DELETE ON global_catalog_votes BEGIN SELECT 1; END;").unwrap();
    c.execute_batch(include_str!("catalog_moderation.sql"))
        .unwrap();
    let counts = || {
        c.query_row(
            "SELECT (SELECT count(*) FROM pos_products),(SELECT count(*) FROM global_catalog),
            businesses,status FROM global_catalog_queue",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .unwrap()
    };
    assert_eq!(counts(), (3, 0, 2, "conflict".into()));
    c.execute("DELETE FROM pos_products WHERE id=2", [])
        .unwrap();
    assert_eq!(counts(), (2, 0, 1, "pending".into()));
    c.execute("UPDATE pos_products SET name='Retirado' WHERE id=1", [])
        .unwrap();
    assert!(
        !c.prepare("SELECT 1 FROM global_catalog_queue")
            .unwrap()
            .exists([])
            .unwrap()
    );
}

#[tokio::test]
async fn moderation_is_paged_and_does_not_leak_tenant_fields() {
    let (_dir, _db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "privada").await;
    for i in 1..=21 {
        let prefix = format!("75000000{i:04}");
        let sum = prefix
            .bytes()
            .enumerate()
            .map(|(index, d)| u32::from(d - b'0') * if index % 2 == 0 { 1 } else { 3 })
            .sum::<u32>();
        let code = format!("{prefix}{}", (10 - sum % 10) % 10);
        a.request(
            "products",
            json!({"code":code,"name":format!("Galletas {i} g"),
          "category":"Botanas","price":87513,"stock":9991,"cost":74132,"shareCatalog":true,
          "requestId":uuid::Uuid::new_v4()}),
            200,
        )
        .await;
    }
    let first = op.request(LIST, filter("pending"), 200).await;
    assert_eq!(first["total"], 21);
    assert_eq!(first["items"].as_array().unwrap().len(), 20);
    let mut next = filter("pending");
    next["page"] = json!(1);
    let last = op.request(LIST, next, 200).await;
    assert_eq!(last["items"].as_array().unwrap().len(), 1);
    assert_eq!(last["items"][0]["name"], "Galletas 21 g");
    let mut query = filter("pending");
    query["query"] = json!("Galletas 2 g");
    let result = op.request(LIST, query, 200).await;
    assert_eq!(result["total"], 1);
    assert_eq!(result["counts"]["pending"], 21);
    assert_eq!(result["items"][0]["name"], "Galletas 2 g");
    for private in [
        "privada", "tenant", "stock", "cost", "price", "branch", "user", "actor", "image",
    ] {
        assert!(!first.to_string().contains(private));
    }
}
