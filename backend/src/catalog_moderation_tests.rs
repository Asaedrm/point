use super::*;

const PREVIEW: &str = "platform/catalog-preview";
const LIST: &str = "platform/catalog";
const REVIEW: &str = "platform/catalog-review";
const CODE: &str = "036000291452";
const GTIN: &str = "00036000291452";

async fn moderator(admin: &Client) -> Client {
    let enrollment = admin.session(&admin.request("login", credentials(), 200).await);
    for path in [LIST, PREVIEW, REVIEW] {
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
    for path in [LIST, PREVIEW, REVIEW] {
        admin
            .session(&json!({"session":LEGACY}))
            .request(path, json!({}), 403)
            .await;
    }
    let operator = moderator(&admin).await;
    for path in [LIST, PREVIEW, REVIEW] {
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
        json!({"status":"pending","page":0,"query":"x".repeat(151)}),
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
        json!({"status":"pending","updated":0,"deferred":0})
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
        json!({"status":"published","updated":0,"deferred":0})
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
        json!({"status":"rejected","updated":0,"deferred":0})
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
        CREATE TABLE pos_products(id INTEGER PRIMARY KEY,code TEXT,name TEXT,category TEXT,unit TEXT,archived INTEGER,tenant TEXT,branch TEXT);
        INSERT INTO pos_products VALUES
            (1,'036000291452','Agua','Bebidas',NULL,0,'a','a'),
            (2,'036000291452','Agua','Privada',NULL,0,'b','b'),
            (3,'036000291452','Sin consentimiento','Bebidas',NULL,0,'c','c');").unwrap();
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

async fn linked(shop: &Client) -> Value {
    shop.request("catalog", json!({"code":CODE}), 200).await["products"][0].clone()
}

fn fix(row: &Value, source: &str, target: &str) -> Value {
    json!({"action":"correct","gtin":GTIN,"version":row["version"],"sourceName":source,
        "name":target,"category":"Refrescos","reason":"Revisión de etiqueta"})
}

async fn apply_fix(op: &Client, body: Value, status: &str, updated: usize, deferred: usize) {
    let preview = json!({"updated":updated,"deferred":deferred});
    assert_eq!(op.request(PREVIEW, body.clone(), 200).await, preview);
    assert_eq!(op.request(PREVIEW, body.clone(), 200).await, preview);
    assert_eq!(
        op.request(REVIEW, body.clone(), 200).await,
        json!({"status":status,"updated":updated,"deferred":deferred})
    );
    op.request(PREVIEW, body, 409).await;
}

#[tokio::test]
async fn moderation_pending_activates_once_and_preserves_consensus_after_a_canonical_contribution()
{
    let (_dir, db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "votanteuno").await;
    let b = shop(&admin, "votantedos").await;
    let c = shop(&admin, "votantetres").await;
    let original = "Refrescco de limón 500 ml";
    let target = "Refresco de limón 500 ml";
    let first = contribute(&a, original, "Bebidas").await;
    let pending = one(&op, "pending").await;
    for invalid in [
        json!("Producto no propuesto 500 ml"),
        json!(null),
        json!(""),
    ] {
        let mut body = fix(&pending, original, target);
        body["sourceName"] = invalid;
        for path in [PREVIEW, REVIEW] {
            op.request(path, body.clone(), 400).await;
        }
    }
    apply_fix(&op, fix(&pending, original, target), "pending", 0, 0).await;
    assert_eq!(linked(&a).await["name"], original);
    let second = json!({"code":CODE,"name":original,"category":"Bebidas","price":5137,
        "stock":27,"cost":31,"shareCatalog":true,"requestId":"second-vote"});
    let saved = b.request("products", second.clone(), 200).await;
    assert_eq!(saved["name"], target);
    assert_eq!(b.request("products", second, 200).await, saved);
    let updated = linked(&a).await;
    assert_eq!(updated["version"], first["version"].as_i64().unwrap() + 1);
    assert_eq!(updated["name"], target);
    for key in [
        "code", "category", "price", "stock", "cost", "image", "min", "archived",
    ] {
        assert_eq!(updated[key], first[key]);
    }
    let item = one(&op, "published").await;
    assert_eq!(
        item["variants"],
        json!([{"name":original,"code":CODE,"category":"Bebidas","businesses":2}])
    );
    a.request(
        "products",
        json!({"id":first["id"],"version":first["version"],"name":"Cambio obsoleto",
        "requestId":"old-version"}),
        409,
    )
    .await;
    let canonical = contribute(&c, "Refresco de limon 0.5 L", "refrescos").await;
    assert_eq!(canonical["name"], target);
    let with_target = one(&op, "published").await;
    assert_eq!(with_target["businesses"], 3);
    assert_eq!(with_target["decision"]["action"], "correct");
    assert_eq!(with_target["variants"].as_array().unwrap().len(), 2);
    assert_eq!(linked(&a).await, updated);
    db.read.run(|conn|{
        let audits:i64=conn.query_row(
            "SELECT count(*) FROM audit_log a JOIN pos_products p ON p.id=CAST(a.entity AS INTEGER)
             AND a.branch=p.branch AND a.tenant=p.tenant
             WHERE action='pos/catalog-name' AND user_id='catalog' AND role='system'",[],|r|r.get(0))?;
        assert_eq!(audits,3);
        Ok(())
    }).await.unwrap();
    withdraw(&a, &updated).await;
    assert_eq!(one(&op, "published").await["businesses"], 2);
    withdraw(&b, &saved).await;
    assert_eq!(one(&op, "pending").await["businesses"], 1);
    assert_eq!(public(&c, CODE).await, json!([]));
}

#[tokio::test]
async fn moderation_only_changes_confirmed_spelling_on_matching_linked_presentations() {
    let (_dir, _db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "pequena").await;
    let b = shop(&admin, "grande").await;
    let c = shop(&admin, "formato").await;
    let d = shop(&admin, "privado").await;
    let e = shop(&admin, "parecida").await;
    let source = "Coca Colla 500ml";
    let target = "Coca-Cola 0,5 L";
    contribute(&a, source, "Bebidas").await;
    contribute(&b, "Coca Cola 600 ml", "Bebidas").await;
    contribute(&c, "Coca Cola 500 ml", "Bebidas").await;
    contribute(&e, "Coca Colaa 500ml", "Bebidas").await;
    d.request(
        "products",
        json!({"name":source,"code":CODE,"category":"Bebidas",
        "price":100,"requestId":"private-store"}),
        200,
    )
    .await;
    let row = one(&op, "conflict").await;
    assert_eq!(row["businesses"], 4);
    let mut old_client = fix(&row, source, target);
    old_client.as_object_mut().unwrap().remove("sourceName");
    apply_fix(&op, old_client, "published", 0, 0).await;
    assert_eq!(linked(&a).await["name"], source);
    let item = one(&op, "published").await;
    let approve = json!({"action":"approve","gtin":GTIN,"version":item["version"],
        "name":"Coca Cola 500 ml","category":"Bebidas"});
    apply_fix(&op, approve, "published", 0, 0).await;
    let item = one(&op, "published").await;
    apply_fix(&op, fix(&item, source, target), "published", 2, 0).await;
    assert_eq!(linked(&b).await["name"], "Coca Cola 600 ml");
    assert_eq!(linked(&a).await["name"], target);
    assert_eq!(linked(&c).await["name"], target);
    assert_eq!(linked(&d).await["name"], source);
    assert_eq!(linked(&e).await["name"], "Coca Colaa 500ml");
    let row = one(&op, "published").await;
    let next = "Coca-Cola 500 ml";
    apply_fix(&op, fix(&row, target, next), "published", 2, 0).await;
    let prior = linked(&a).await;
    a.request(
        "products",
        json!({"id":prior["id"],"version":prior["version"],
        "name":"Marca propia","requestId":"manual-edit"}),
        200,
    )
    .await;
    let conflict = one(&op, "conflict").await;
    assert_eq!(conflict["businesses"], 3);
    apply_fix(
        &op,
        fix(&conflict, "Coca Cola 500 ml", target),
        "published",
        1,
        0,
    )
    .await;
    assert_eq!(linked(&a).await["name"], "Marca propia");
    let f = shop(&admin, "otratalla").await;
    contribute(&f, "Coca Cola 750 ml", "Refrescos").await;
    assert_eq!(one(&op, "conflict").await["decision"], Value::Null);
    assert_eq!(public(&f, CODE).await, json!([]));
}

async fn open_till(s: &Client) {
    s.request(
        "tills",
        json!({"box":"Caja","shiftId":"shift-001","action":"open",
        "amount":500,"requestId":"till-open-001"}),
        200,
    )
    .await;
}

#[tokio::test]
async fn moderation_defers_lan_and_rechecks_after_session_without_mutating_tickets() {
    let (_dir, db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "sucursal").await;
    let b = shop(&admin, "vecino").await;
    let source = "Café tostaddo 250 g";
    let target = "Café tostado 250 g";
    let p = contribute(&a, source, "Abarrotes").await;
    contribute(&b, source, "Abarrotes").await;
    open_till(&a).await;
    let sale = json!({"box":"Caja","shiftId":"shift-001","lines":[{"id":p["id"],"qty":1,"price":5137}],
        "payments":{"Efectivo":5137},"received":5137,"requestId":"sale-before-rename"});
    let ticket = a.request("sales", sale.clone(), 200).await;
    assert_eq!(ticket["lines"][0]["name"], source);
    db.write
        .run(|conn| {
            conn.execute(
                "INSERT INTO trial_subscriptions VALUES ('sucursal','Plus',?)",
                [now_ms() + 86_400_000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let mut session = json!({"box":"Caja","shiftId":"shift-001","session":"11".repeat(16),
        "secret":"ee".repeat(16),"count":0});
    a.request("lan/open", session.clone(), 200).await;
    let before = linked(&a).await;
    apply_fix(
        &op,
        fix(&one(&op, "published").await, source, target),
        "published",
        1,
        1,
    )
    .await;
    assert_eq!(linked(&a).await, before);
    assert_eq!(linked(&b).await["name"], target);
    for _ in 0..2 {
        a.request("lan/close", session.clone(), 200).await;
    }
    let after = linked(&a).await;
    assert_eq!(after["name"], target);
    assert_eq!(after["version"], before["version"].as_i64().unwrap() + 1);
    assert_eq!(a.request("sales", sale, 200).await, ticket);
    session["session"] = json!("22".repeat(16));
    a.request("lan/open", session.clone(), 200).await;
    apply_fix(
        &op,
        fix(&one(&op, "published").await, target, "Café tostado 0.25 kg"),
        "published",
        1,
        1,
    )
    .await;
    let reject = json!({"action":"reject","gtin":GTIN,"version":one(&op,"published").await["version"],"reason":"Retirar"});
    apply_fix(&op, reject, "rejected", 0, 0).await;
    a.request("lan/close", session, 200).await;
    assert_eq!(linked(&a).await, after);
    assert_eq!(public(&b, CODE).await, json!([]));
}

#[tokio::test]
async fn catalog_product_names_allow_150_utf16_units_for_search_moderation_and_checkout() {
    let (_dir, _db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "nombrelargo").await;
    let b = shop(&admin, "otrocomercio").await;
    // 38 words including stop words. Such queries use the normalized name index.
    let name = format!("{}500 ml", "Agua de ".repeat(18));
    assert_eq!(name.encode_utf16().count(), 150);
    let item = contribute(&a, &name, "Bebidas").await;
    contribute(&b, &name, "Bebidas").await;
    assert_eq!(public(&a, &name).await[0]["name"], name);
    assert_eq!(public(&a, &name.replacen(" de ", " ", 1)).await, json!([]));
    let listing = op
        .request(
            LIST,
            json!({"status":"published","page":0,"query":name}),
            200,
        )
        .await;
    assert_eq!(listing["total"], 1);
    let review = json!({"gtin":GTIN,"version":listing["items"][0]["version"],
        "action":"approve","name":name,"category":"Bebidas"});
    apply_fix(&op, review, "published", 0, 0).await;
    for (field, value) in [
        ("name", format!("{}🍊", "x".repeat(149))),
        ("category", "x".repeat(101)),
        ("code", "1".repeat(101)),
    ] {
        let mut body = json!({"name":"Otro","code":"local","category":"Local","price":100,"requestId":uuid::Uuid::new_v4()});
        body[field] = json!(value);
        a.request("products", body, 400).await;
    }
    open_till(&a).await;
    let ticket = a
        .request(
            "sales",
            json!({"box":"Caja","shiftId":"shift-001",
        "lines":[{"id":item["id"],"qty":1,"price":5137}],
        "payments":{"Efectivo":5137},"received":5137,"requestId":"sale-long-label"}),
            200,
        )
        .await;
    assert_eq!(ticket["lines"][0]["name"], name);
}

#[test]
fn moderation_upgrades_existing_decisions_without_retroactive_shop_mutations() {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;
        CREATE TABLE pos_products(id INTEGER PRIMARY KEY,code TEXT,name TEXT,category TEXT,unit TEXT,archived INTEGER,tenant TEXT,branch TEXT);
        INSERT INTO pos_products VALUES
            (1,'036000291452','Aguaa 1 L','Bebidas',NULL,0,'a','a'),
            (2,'036000291452','Aguaa 1 L','Bebidas',NULL,0,'b','b'),
            (3,'036000291452','Agua 1 L','Refrescos',NULL,0,'c','c');").unwrap();
    c.execute_batch(include_str!("global_catalog.sql")).unwrap();
    // The schema in staging already has an active moderated public projection.
    c.execute_batch("CREATE TABLE global_catalog_queue(gtin TEXT PRIMARY KEY,version TEXT,status TEXT,businesses INTEGER,product INTEGER,name_key TEXT);
        CREATE TABLE global_catalog_decisions(gtin TEXT PRIMARY KEY,action TEXT,name TEXT,category TEXT,name_key TEXT,actor TEXT,at INTEGER,reason TEXT);
        CREATE TABLE global_catalog_basis(gtin TEXT REFERENCES global_catalog_decisions(gtin) ON DELETE CASCADE,
            name_key TEXT,category_key TEXT,PRIMARY KEY(gtin,name_key,category_key));
        CREATE VIEW global_catalog_refresh AS SELECT gtin FROM global_catalog_queue;
        CREATE TRIGGER global_catalog_rebuild INSTEAD OF INSERT ON global_catalog_refresh BEGIN SELECT 1; END;
        CREATE TRIGGER global_catalog_withdraw AFTER UPDATE OF name ON pos_products BEGIN SELECT 1; END;
        INSERT INTO global_catalog_votes VALUES
            ('00036000291452','a',1,'aguaa#1000#ml','bebidas'),('00036000291452','b',2,'aguaa#1000#ml','bebidas');
        INSERT INTO global_catalog_queue VALUES ('00036000291452','old-version','published',2,1,'agua#1000#ml');
        INSERT INTO global_catalog_decisions VALUES ('00036000291452','correct','Agua 1 L','Refrescos','agua#1000#ml','admin',123,'Etiqueta');
        INSERT INTO global_catalog_basis VALUES ('00036000291452','aguaa#1000#ml','bebidas');
        INSERT INTO global_catalog VALUES ('00036000291452',1,'agua#1000#ml',1);").unwrap();
    c.execute_batch(include_str!("catalog_moderation.sql"))
        .unwrap();
    crate::sales::restore_catalog_targets(&c).unwrap();
    assert!(
        c.prepare(
            "SELECT 1 FROM global_catalog_queue q JOIN global_catalog_propagation p USING(gtin)
        WHERE q.version='old-version' AND q.status='published' AND p.source_name IS NULL
        AND p.published_once=1 AND p.category_key='refrescos'"
        )
        .unwrap()
        .exists([])
        .unwrap()
    );
    c.execute(
        "INSERT INTO global_catalog_votes VALUES (?,'c',3,'agua#1000#ml','refrescos')",
        [GTIN],
    )
    .unwrap();
    assert!(
        c.prepare(
            "SELECT 1 FROM global_catalog_queue q JOIN global_catalog_decisions d USING(gtin)
        WHERE q.status='published' AND q.businesses=3 AND d.at=123 AND d.action='correct'"
        )
        .unwrap()
        .exists([])
        .unwrap()
    );
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM pos_products WHERE name='Aguaa 1 L'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
}

#[tokio::test]
async fn moderation_approval_normalizes_an_equivalent_label_without_fabricating_a_vote() {
    let (_dir, _db, admin) = setup().await;
    let op = moderator(&admin).await;
    let a = shop(&admin, "cafeteria").await;
    let b = shop(&admin, "comedor").await;
    contribute(&a, "Cafe 0.250 kg", "Café").await;
    contribute(&b, "Café 250 g", "Café").await;
    let agreed = one(&op, "published").await;
    apply_fix(
        &op,
        json!({"action":"approve","gtin":GTIN,"version":agreed["version"],
        "name":"Café 250 g","category":"Café"}),
        "published",
        1,
        0,
    )
    .await;
    assert_eq!(linked(&a).await["name"], "Café 250 g");
    let after = one(&op, "published").await;
    assert_eq!(after["businesses"], 2);
    assert_eq!(after["variants"], agreed["variants"]);
    assert_eq!(after["decision"]["action"], "approve");
    // Changing the barcode withdraws this exact link even when the old
    // spelling is now identical to the approved commercial name.
    let p = linked(&a).await;
    a.request(
        "products",
        json!({"id":p["id"],"version":p["version"],"code":"75004699",
        "requestId":"manual-code-change"}),
        200,
    )
    .await;
    assert_eq!(one(&op, "pending").await["businesses"], 1);
    assert_eq!(public(&b, CODE).await, json!([]));
}
