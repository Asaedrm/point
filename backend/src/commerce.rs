// The authenticated POS obtains its Wallet and storefront identity from its branch.
// A public catalog is projected from the same inventory used by checkout.
use crate::{
    auth::Scope,
    catalog::{Product, Store, valid_id},
    db::Database,
    market::{self, Error},
    wallet,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

type Output = Result<Json<Value>, Error>;

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/resolve", post(resolve))
        .route("/balance", post(balance))
        .route("/publish", post(publish))
        .route("/orders", get(orders).post(manual_order))
        .route("/orders/reprice", post(reprice))
        .route("/order-status", post(update))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Customer {
    value: String,
}
async fn resolve(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(input): Json<Customer>,
) -> Output {
    s.require("sell")?;
    db.write
        .run(move |c| {
            let result = wallet::resolve_for_merchant(c, &s.merchant(c)?, &input.value)?;
            s.audit(c, "wallet.resolve", "")?;
            Ok(Json(result))
        })
        .await
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    token: String,
}
async fn balance(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(input): Json<Link>,
) -> Output {
    s.require("sell")?;
    db.read
        .run(move |c| {
            Ok(Json(wallet::balance_for_merchant(
                c,
                &s.merchant(c)?,
                &input.token,
            )?))
        })
        .await
}

pub(crate) fn project(c: &Connection, tenant: &str, branch: &str) -> Result<String, Error> {
    let (name, settings): (String, String) = c
        .prepare_cached(
            "SELECT b.name,coalesce(s.settings,'{}') FROM branches b LEFT JOIN branch_settings s
         ON s.tenant=b.tenant AND s.branch=b.id WHERE b.tenant=? AND b.id=?",
        )?
        .query_row([tenant, branch], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let config: Value = serde_json::from_str(&settings)?;
    // A local network host can still have unsynchronized sales. Pause the
    // public catalog for that branch until the host reconciles its shift.
    let open = config["open"] == true && !crate::sales::lan::active(c, tenant, branch)?;
    let mut products = vec![];
    if open {
        let mut stmt=c.prepare_cached(
            "SELECT p.id,p.name,p.category,p.image,p.price,
                p.stock-coalesce((SELECT sum(qty) FROM pos_lots l WHERE l.tenant=p.tenant
                AND l.branch=p.branch AND l.product=p.id AND expiry<date('now','localtime')),0)
                -coalesce((SELECT sum(qty) FROM inventory_holds h WHERE h.product=p.id
                  AND (h.expires IS NULL OR h.expires>?4)),0) AS available,
                (SELECT json_group_array(json_object('min',min,'percent',percent))
                FROM pos_promotions m WHERE m.tenant=p.tenant AND m.branch=p.branch AND m.product=p.id
                AND active=1 AND date('now','localtime') BETWEEN start AND end)
             FROM pos_products p WHERE p.tenant=?1 AND p.branch=?2 AND p.archived=0
                AND p.code<>'' AND p.unit IS NULL
                AND NOT EXISTS (SELECT 1 FROM retail_products r WHERE r.product=p.id AND r.body->>'deposit'>0)
                AND (json_type(?3,'$.visible') IS NULL OR p.id IN (SELECT value FROM json_each(?3,'$.visible')))
                AND p.id NOT IN (SELECT value FROM json_each(?3,'$.hidden')) AND available>0
             ORDER BY p.id LIMIT 501")?;
        let mut rows = stmt.query(params![tenant, branch, settings, crate::auth::now_ms()])?;
        while let Some(row) = rows.next()? {
            let unsigned = |index: usize| {
                u64::try_from(row.get::<_, i64>(index)?).map_err(|_| Error::Internal)
            };
            products.push(Product {
                id: unsigned(0)?,
                name: row.get(1)?,
                category: row.get(2)?,
                image: row.get(3)?,
                price: unsigned(4)?,
                stock: unsigned(5)?,
                offers: serde_json::from_str(
                    row.get_ref(6)?.as_str().map_err(|_| Error::Internal)?,
                )?,
            });
        }
    }
    let mut store = Store {
        name,
        open,
        pickup: config["pickup"]
            .as_str()
            .unwrap_or("Mostrador principal")
            .into(),
        products,
    };
    if !store.sanitize() {
        return Err(Error::Invalid);
    }
    Ok(serde_json::to_string(&store)?)
}

pub fn catalog(c: &Connection, code: &str) -> Result<Option<String>, Error> {
    catalog_view(c, code, false, None)
}

pub fn catalog_view(
    c: &Connection,
    code: &str,
    full: bool,
    profile_version: Option<i64>,
) -> Result<Option<String>, Error> {
    // Keep this statement open while projecting. All nested reads then share
    // its SQLite snapshot, including when the caller has no explicit transaction.
    let mut lookup = c.prepare_cached(
        "SELECT p.tenant,p.branch,s.catalog FROM stores s
         LEFT JOIN branch_publications p ON p.code=s.code WHERE s.code=?",
    )?;
    let mut rows = lookup.query([code])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    match row.get::<_, Option<String>>(0)? {
        Some(_) => Ok(Some(crate::shops::public_store(
            c,
            code,
            full,
            profile_version,
        )?)),
        None if cfg!(test)
            || (crate::wallet::demo_enabled()
                && std::env::var("POINT_RELEASE").as_deref() != Ok("1")) =>
        {
            Ok(Some(row.get(2)?))
        }
        None => Ok(None),
    }
}

async fn publish(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    s.require("store")?;
    db.write
        .run(move |c| {
            crate::shops::require_plus(c, &s)?;
            let catalog = project(c, &s.tenant, &s.branch)?;
            let code = bind_store(c, &s, catalog)?;
            let slug = crate::shops::assign(c, &s, &code)?;
            s.audit(c, "store.publish", &code)?;
            Ok(Json(json!({"code":code,"slug":slug})))
        })
        .await
}

async fn orders(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    s.require("orders")?;
    db.read.run(move |c| {
        let mut stmt=c.prepare_cached(
            "SELECT body FROM orders WHERE code=(SELECT code FROM branch_publications WHERE tenant=? AND branch=?)
             AND status NOT IN ('Entregado','Cancelado') ORDER BY seq DESC")?;
        let mut rows=stmt.query([s.tenant,s.branch])?;
        let mut items=vec![];
        while let Some(r)=rows.next()? {
            items.push(serde_json::from_str::<Value>(&r.get::<_,String>(0)?)?);
        }
        Ok(Json(json!({"orders":items})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    id: String,
    status: String,
}

async fn update(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(change): Json<Change>,
) -> Output {
    s.require("orders")?;
    if !valid_id(&change.id)
        || !matches!(
            change.status.as_str(),
            "En preparación" | "Listo" | "Cancelado"
        )
    {
        return Err(Error::Invalid);
    }
    db.write.run(move |c| {
        let changed:Option<(String,String)>=c.query_row(
            "UPDATE orders SET body=json_set(body,'$.status',?1) WHERE id=?2
             AND code=(SELECT code FROM branch_publications WHERE tenant=?3 AND branch=?4)
             AND ((status='Nuevo' AND ?1='En preparación') OR (status='En preparación' AND ?1='Listo')
                OR (status NOT IN ('Cancelado','Entregado') AND ?1='Cancelado')) RETURNING code,body",
            params![change.status,change.id,s.tenant,s.branch], |r| Ok((r.get(0)?,r.get(1)?))).optional()?;
        if let Some((code,body)) = changed {
            // A rejected quote rolls back this transition inside the same savepoint.
            if change.status != "Cancelado" {
                let order: Value = serde_json::from_str(&body)?;
                crate::sales::check_existing_order(c, &s, &order["lines"])?;
                if order["channel"] == "Tienda en línea" {
                    crate::sales::lan::guard(c, &s.tenant, &s.branch)?;
                    crate::shops::hold(c, &code, &change.id, true)?;
                }
            }
            s.audit(c,"order.status",&change.id)?;
        } else if !c.prepare_cached("SELECT 1 FROM orders WHERE id=? AND status=? AND code=(SELECT code FROM branch_publications WHERE tenant=? AND branch=?)")?
            .exists(params![change.id,change.status,s.tenant,s.branch])? {
            return Err(Error::Conflict);
        }
        Ok(Json(json!({"ok":true})))
    }).await
}

pub(crate) fn fulfill_order(
    c: &Connection,
    s: &Scope,
    id: &str,
    lines: &Value,
    scans: &Value,
) -> Result<(), Error> {
    s.require("orders")?;
    if !valid_id(id) {
        return Err(Error::Invalid);
    }
    let (code, body): (String, String) = c
        .prepare_cached(
            "SELECT code,body FROM orders WHERE id=? AND status='Listo' AND
            code=(SELECT code FROM branch_publications WHERE tenant=? AND branch=?)",
        )?
        .query_row(params![id, s.tenant, s.branch], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?
        .ok_or(Error::Conflict)?;
    let order: Value = serde_json::from_str(&body)?;
    let expected = order["lines"].as_array().ok_or(Error::Internal)?;
    let actual = lines.as_array().ok_or(Error::Invalid)?;
    if actual.len() != expected.len()
        || !expected.iter().all(|line| {
            actual.iter().any(|item| {
                ["id", "qty", "price", "unit"]
                    .iter()
                    .all(|k| item[*k] == line[*k])
            })
        })
    {
        return Err(Error::Conflict);
    }
    if order["channel"] == "Tienda en línea" {
        crate::shops::verify(c, s, expected, scans)?;
        s.audit(c, "order.scanned", id)?;
    }
    c.execute(
        "UPDATE orders SET body=json_set(body,'$.status','Entregado') WHERE code=? AND id=?",
        params![code, id],
    )?;
    s.audit(c, "order.delivered", id)
}

pub(crate) fn bind_store(c: &Connection, s: &Scope, catalog: String) -> Result<String, Error> {
    let merchant = market::merchant_key(&s.merchant(c)?)?;
    let code: String = c
        .prepare_cached(
            "INSERT INTO stores(merchant,code,catalog) VALUES(?,?,?)
             ON CONFLICT(merchant) DO UPDATE SET catalog=excluded.catalog RETURNING code",
        )?
        .query_row(
            params![merchant, Uuid::new_v4().simple().to_string(), catalog],
            |r| r.get(0),
        )?;
    c.execute(
        "INSERT INTO branch_publications VALUES(?,?,?) ON CONFLICT(code) DO NOTHING",
        params![code, s.tenant, s.branch],
    )?;
    Ok(code)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OrderInput {
    id: String,
    lines: Value,
    channel: Option<String>,
}

fn public_lines(c: &Connection, s: &Scope, lines: &Value) -> Result<Value, Error> {
    let quoted = crate::sales::quote(c, s, lines)?;
    let lines = quoted["lines"].as_array().ok_or(Error::Internal)?;
    Ok(Value::Array(
        lines
            .iter()
            .map(|l| {
                let mut item = json!({
                    "id":l["id"], "name":l["name"],"qty":l["qty"],"price":l["price"]
                });
                if let Some(unit) = l.get("unit") {
                    item["unit"] = unit.clone();
                }
                item
            })
            .collect(),
    ))
}

// Staff can take a WhatsApp order even when the public storefront is paused.
async fn manual_order(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(data): Json<OrderInput>,
) -> Output {
    s.require("orders")?;
    use sha2::{Digest, Sha256};
    if !valid_id(&data.id) {
        return Err(Error::Invalid);
    }
    let channel = data.channel.as_deref().unwrap_or("WhatsApp");
    if !matches!(channel, "WhatsApp" | "Tienda en línea") {
        return Err(Error::Invalid);
    }
    let channel = channel.to_owned();
    let fingerprint: [u8; 32] = Sha256::digest(serde_json::to_vec(&json!([
        if channel == "WhatsApp" {
            "manual"
        } else {
            "counter-store"
        },
        data.id,
        data.lines
    ]))?)
    .into();
    db.write.run(move |c| {
        let existing:Option<String>=c.query_row("SELECT code FROM branch_publications WHERE tenant=? AND branch=?", [&s.tenant,&s.branch], |r|r.get(0)).optional()?;
        let code=match existing {
            Some(code)=>code,
            None=>bind_store(c,&s,"{}".into())?,
        };
        if let Some((body,original,delivered))=c.query_row("SELECT body,fingerprint,status='Entregado' FROM orders WHERE code=? AND id=?", [&code,&data.id],
            |r| Ok((r.get::<_,String>(0)?,r.get::<_,Vec<u8>>(1)?,r.get::<_,bool>(2)?))).optional()? {
            if delivered && !s.can("branchSales") && !c.prepare_cached(
                "SELECT 1 FROM pos_sales WHERE tenant=? AND branch=? AND seller=? AND json_extract(body,'$.orderId')=?"
            )?.exists(params![s.tenant,s.branch,s.user,data.id])? {
                return Err(Error::NotFound);
            }
            if original!=fingerprint {return Err(Error::Conflict);}
            return Ok(Json(serde_json::from_str(&body)?));
        }
        if channel=="Tienda en línea" {
            crate::shops::require_plus(c,&s)?;
            crate::sales::lan::guard(c, &s.tenant, &s.branch)?;
        }
        let lines=public_lines(c,&s,&data.lines)?;
        if channel=="Tienda en línea" && c.prepare_cached(
            "SELECT 1 FROM json_each(?) l JOIN pos_products p ON p.id=l.value->>'id'
             WHERE p.tenant=? AND p.branch=? AND (p.unit IS NOT NULL OR p.code='')"
        )?.exists(params![lines.to_string(),s.tenant,s.branch])? {
            return Err(Error::Conflict);
        }
        let order=json!({"id":data.id,"at":crate::auth::now_ms(),"channel":channel,"lines":lines,"status":"Nuevo"});
        market::insert_order(c,&code,&order,fingerprint)?;
        s.audit(c,"order.manual",&data.id)?;
        Ok(Json(order))
    }).await
}

// The till submits the exact reviewed prices. Product IDs and quantities cannot change.
async fn reprice(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(input): Json<OrderInput>,
) -> Output {
    s.require("orders")?;
    if !valid_id(&input.id) {
        return Err(Error::Invalid);
    }
    db.write.run(move |c| {
        let (code,raw):(String,String)=c.query_row(
            "SELECT code,body FROM orders WHERE id=? AND status NOT IN ('Entregado','Cancelado')
             AND code=(SELECT code FROM branch_publications WHERE tenant=? AND branch=?)",
            params![input.id,s.tenant,s.branch],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::NotFound)?;
        let mut order:Value=serde_json::from_str(&raw)?;
        let old=order["lines"].as_array().ok_or(Error::Internal)?;
        let submitted=input.lines.as_array().ok_or(Error::Invalid)?;
        if old.len()!=submitted.len() || !old.iter().zip(submitted).all(|(a,b)|a["id"]==b["id"] && a["qty"]==b["qty"] && b["price"].is_i64()) {
            return Err(Error::Invalid);
        }
        let latest=public_lines(c,&s,&input.lines)?;
        // A Wallet checkout was explicitly approved at its quoted prices.
        // The cashier can cancel it, but cannot consent for the customer.
        if order["window"].is_i64() && order["lines"]!=latest { return Err(Error::Conflict); }
        if order["lines"]!=latest {
            order["lines"]=latest;
            let body=order.to_string();
            if c.execute("UPDATE orders SET body=?1 WHERE code=?2 AND id=?3 AND
                (SELECT sum(bytes) FROM orders WHERE code=?2 AND status NOT IN ('Entregado','Cancelado'))-bytes+?4<=4194304",
                params![body,code,input.id,body.len() as i64])?!=1 {return Err(Error::Full);}
            s.audit(c,"order.reprice",&input.id)?;
        }
        Ok(Json(order))
    }).await
}
