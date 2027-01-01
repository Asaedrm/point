// All writes run in a Database worker savepoint, including stock movements,
// receipts, drawer totals, audit records and the idempotent response.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
};
use axum::{Extension, Json, Router, extract::State, routing::post};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;

type Result<T> = std::result::Result<T, Error>;
type Action = fn(&Connection, &Scope, &Value) -> Result<Value>;
const MAX: i64 = (1 << 53) - 1;
const QTY: i64 = 999_999;
const PRICE: i64 = 99_999_999_999;
const METHODS: [&str; 4] = ["Efectivo", "Tarjeta", "Transferencia", "NFC"];

#[path = "cash.rs"]
pub(crate) mod cash;
#[path = "channels.rs"]
pub(crate) mod channels;
#[path = "continuity.rs"]
mod continuity;
#[path = "counter.rs"]
pub(crate) mod counter;
#[path = "credit.rs"]
mod credit;
#[path = "deposits.rs"]
mod deposits;
#[path = "global_catalog.rs"]
mod global_catalog;
#[path = "lan.rs"]
pub mod lan;
#[path = "point_sales.rs"]
pub(crate) mod point_sales;
#[path = "providers.rs"]
pub(crate) mod providers;
#[path = "retail.rs"]
pub(crate) mod retail;
#[path = "supply.rs"]
pub(crate) mod supply;

pub(crate) use global_catalog::propagation::restore_catalog_targets;

pub fn routes() -> Router<Database> {
    let mut app = lan::routes()
        .merge(providers::routes())
        .merge(channels::routes())
        .merge(global_catalog::moderation::routes())
        .route("/revalidate", post(counter::revalidate))
        .route("/drawer", post(counter::drawer));
    let writes: &[(&'static str, Action)] = &[
        ("/products", global_catalog::product_with_consent),
        ("/stock", stock),
        ("/counts", count),
        ("/transfers", transfer),
        ("/lots", lot),
        ("/promotions", promotion),
        ("/tills", till),
        ("/sales", checkout),
        ("/credit", credit::write),
        ("/continuity", continuity::write),
        ("/retail", retail::write),
        ("/card-settlement", point_sales::reconcile),
        ("/supply", supply::write),
        ("/counter", counter::write),
        ("/cash", cash::write),
        ("/refunds", refund),
        ("/approvals", approval),
        ("/paused", paused),
    ];
    for &(path, op) in writes {
        app = app.route(
            path,
            post(
                move |State(db): State<Database>,
                      Extension(s): Extension<Scope>,
                      headers: axum::http::HeaderMap,
                      Json(body): Json<Value>| async move {
                    let session = crate::auth::session_key(&headers).ok();
                    db.write
                        .run(move |conn| {
                            execute(conn, &s, path, op, &body, session).map(|mut out| {
                                if !s.can("finance") {
                                    hide_costs(&mut out)
                                }
                                out
                            })
                        })
                        .await
                        .map(Json)
                },
            ),
        );
    }
    let reads: &[(&str, Action)] = &[
        ("/catalog", catalog),
        ("/global-catalog", global_catalog::search),
        ("/credit-list", credit::read),
        ("/continuity-list", continuity::read),
        ("/retail-list", retail::read),
        ("/card-list", point_sales::list),
        ("/supply-list", supply::read),
        ("/counter-list", counter::read),
        ("/cash-list", cash::read),
        ("/history", history),
        ("/export", export),
        ("/summary", summary),
        ("/movements", movements),
        ("/registers", registers),
        ("/quote", quote_request),
        ("/stocktake", stocktake),
        ("/pending", pending),
    ];
    for &(path, op) in reads {
        app = app.route(
            path,
            post(
                move |State(db): State<Database>,
                      Extension(s): Extension<Scope>,
                      Json(body): Json<Value>| async move {
                    db.read
                        .run(move |conn| {
                            let tx = conn.unchecked_transaction()?;
                            let mut result = op(&tx, &s, &body)?;
                            if !s.can("finance") {
                                hide_costs(&mut result)
                            }
                            tx.commit()?;
                            Ok(result)
                        })
                        .await
                        .map(Json)
                },
            ),
        );
    }
    app
}

fn execute(
    c: &Connection,
    s: &Scope,
    action: &str,
    op: Action,
    v: &Value,
    session: Option<[u8; 32]>,
) -> Result<Value> {
    // Authorization, replay and execution must all see exactly the same operation.
    if v["action"].as_str().is_some_and(|x| x.trim() != x) {
        return Err(Error::Invalid);
    }
    let key = text(&v["requestId"], 100)?;
    if key.len() < 8
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(Error::Invalid);
    }
    let digest: [u8; 32] =
        Sha256::digest(serde_json::to_vec(&json!([action, s.scope_digest(), v]))?).into();
    if let Some((original,reply))=c.prepare_cached(
        "SELECT digest,result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=?"
    )?.query_row(params![s.tenant,s.branch,s.user,key],|r| Ok((r.get::<_,Vec<u8>>(0)?,r.get::<_,String>(1)?))).optional()? {
        if original!=digest {return Err(Error::Conflict)}
        // A legacy cashier could refund another seller's ticket. Even a replay
        // of that exact request must observe the current receipt boundary.
        if !s.can("branchSales") && matches!(action, "/refunds" | "/approvals") {
            receipt(c, s, text(&v["ref"], 35)?)?;
        }
        let reply: Value = serde_json::from_str(&reply)?;
        // Invitation codes are displayed once. An interrupted issuance needs
        // a fresh account version and a new key, invalidating the old code.
        if action=="/credit" && v["action"]=="invite" {
            return Err(Error::Conflict);
        }
        // Older resume responses may contain a Wallet token belonging to a
        // cart created by someone else. Never replay an unattributed one.
        if action == "/paused" && v["action"] == "resume" && !s.can("branchSales")
            && reply["sellerId"] != s.user
        {
            let hold = id(&v["id"])?;
            if !c.prepare_cached("SELECT 1 FROM pos_requests WHERE tenant=? AND branch=? AND actor=?
                AND action='/paused' AND result->>'$.id'=? AND json_type(result,'$.box')='text'
                AND json_type(result,'$.at')='integer'")?.exists(params![s.tenant,s.branch,s.user,hold])? {
                return Err(Error::NotFound);
            }
        }
        return Ok(reply)
    }
    if action != "/lan/sale" {
        lan::guard(c, &s.tenant, &s.branch)?;
    }
    counter::authorize(c, s, session, action, v)?;
    let result = op(c, s, v)?;
    let id = result["id"]
        .as_i64()
        .map(|n| n.to_string())
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    // Account commands audit the specific action and branch or account id.
    if action != "/credit" {
        s.audit(c, &format!("pos{action}"), &id)?;
    }
    let journal = if action == "/credit" && v["action"] == "invite" {
        json!({"id":id,"action":"invite"}).to_string()
    } else {
        result.to_string()
    };
    c.prepare_cached("INSERT INTO pos_requests VALUES(?,?,?,?,?,?,?,?)")?
        .execute(params![
            s.tenant,
            s.branch,
            s.user,
            key,
            action,
            digest,
            journal,
            now_ms()
        ])?;
    Ok(result)
}
fn text(v: &Value, max: usize) -> Result<&str> {
    v.as_str()
        .map(str::trim)
        .filter(|t| {
            !t.is_empty() && t.encode_utf16().count() <= max && !t.chars().any(char::is_control)
        })
        .ok_or(Error::Invalid)
}
fn number(v: &Value, min: i64, max: i64) -> Result<i64> {
    v.as_i64()
        .filter(|x| (min..=max).contains(x))
        .ok_or(Error::Invalid)
}
fn id(v: &Value) -> Result<i64> {
    number(v, 1, MAX)
}
fn quantity(v: &Value) -> Result<i64> {
    number(v, 1, QTY)
}
fn lines(v: &Value) -> Result<&[Value]> {
    let items = v
        .as_array()
        .filter(|xs| (1..=500).contains(&xs.len()))
        .ok_or(Error::Invalid)?;
    let mut seen = HashSet::new();
    for item in items {
        if !seen.insert(id(&item["id"])?) {
            return Err(Error::Invalid);
        }
        quantity(&item["qty"])?;
    }
    Ok(items)
}
// Quantities are whole pieces, grams or millilitres. Prices and costs are
// integer cents per piece, kg or litre. Round once after extending the line.
pub(crate) fn line_amount(price: i64, qty: i64, unit: Option<&str>) -> Result<i64> {
    let extended = i128::from(price) * i128::from(qty);
    let cents = match unit {
        None => extended,
        Some("kg" | "L") => (extended + 500) / 1000,
        _ => return Err(Error::Invalid),
    };
    if !(0..=i128::from(MAX)).contains(&cents) {
        return Err(Error::Invalid);
    }
    Ok(cents as i64)
}
pub(crate) fn with_unit(mut doc: Value, unit: Option<String>) -> Value {
    if let Some(unit) = unit {
        doc["unit"] = Value::String(unit);
    }
    doc
}
fn amount(items: &[Value]) -> Result<i64> {
    let mut total = 0;
    for line in items {
        let n = retail::extended(line, quantity(&line["qty"])?)?;
        if n == 0 || n > MAX - total {
            return Err(Error::Invalid);
        }
        total += n;
    }
    Ok(total)
}
fn day(c: &Connection) -> Result<String> {
    Ok(c.prepare_cached("SELECT date('now','localtime')")?
        .query_row([], |r| r.get(0))?)
}
fn valid_day(c: &Connection, d: &str) -> Result<()> {
    if d.len() != 10
        || !c
            .prepare_cached("SELECT 1 WHERE date(?1,'+0 days')=?1")?
            .exists([d])?
    {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn check(changed: usize) -> Result<()> {
    if changed == 1 {
        Ok(())
    } else {
        Err(Error::Conflict)
    }
}
pub(crate) fn barcode(code: &str) -> &str {
    if code.len() == 13 && code.starts_with('0') && code.bytes().all(|c| c.is_ascii_digit()) {
        &code[1..]
    } else {
        code
    }
}
fn product_row(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(with_unit(
        json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"code":r.get::<_,String>(2)?,
        "category":r.get::<_,String>(3)?,"stock":r.get::<_,i64>(4)?,"price":r.get::<_,i64>(5)?,
        "cost":r.get::<_,i64>(6)?,"min":r.get::<_,i64>(7)?,"image":r.get::<_,String>(8)?,
        "archived":r.get::<_,bool>(9)?,"version":r.get::<_,i64>(10)?}),
        r.get(11)?,
    ))
}
fn product(c: &Connection, s: &Scope, p: i64) -> Result<Value> {
    c.prepare_cached("SELECT id,name,code,category,stock,price,cost,min,image,archived,version,unit FROM pos_products WHERE tenant=? AND branch=? AND id=?")?
        .query_row(params![s.tenant,s.branch,p],product_row).optional()?.ok_or(Error::NotFound)
}
fn active(c: &Connection, s: &Scope, p: i64) -> Result<Value> {
    let value = product(c, s, p)?;
    if value["archived"] == true {
        return Err(Error::Conflict);
    }
    Ok(value)
}
fn untracked(c: &Connection, s: &Scope, p: i64) -> Result<i64> {
    Ok(c.prepare_cached("SELECT stock - coalesce((SELECT sum(qty) FROM pos_lots WHERE product=?3 AND tenant=?1 AND branch=?2),0)
        FROM pos_products WHERE tenant=?1 AND branch=?2 AND id=?3")?.query_row(params![s.tenant,s.branch,p],|r|r.get(0))?)
}
fn movement(
    c: &Connection,
    s: &Scope,
    p: i64,
    delta: i64,
    reason: &str,
    lot_id: Option<i64>,
) -> Result<()> {
    check(c.prepare_cached(
        "UPDATE pos_products SET stock=stock+?1,version=version+1 WHERE tenant=?2 AND branch=?3 AND id=?4 AND stock+?1 BETWEEN 0 AND 999999"
    )?.execute(params![delta,s.tenant,s.branch,p])?)?;
    if delta < 0 {
        crate::shops::check_stock(c, p, 0)?;
    }
    c.prepare_cached("INSERT INTO pos_movements(tenant,branch,product,at,qty,stock,reason,actor,cost,lot)
        SELECT tenant,branch,id,?1,?2,stock,?3,?4,coalesce((SELECT cost FROM pos_lots WHERE id=?5 AND tenant=?6 AND branch=?7),cost),?5
        FROM pos_products WHERE tenant=?6 AND branch=?7 AND id=?8")?.execute(
            params![now_ms(),delta,reason,s.user,lot_id,s.tenant,s.branch,p])?;
    Ok(())
}
pub fn receive_stock(
    c: &Connection,
    s: &Scope,
    p: i64,
    qty: i64,
    cost: i64,
    reason: &str,
) -> Result<()> {
    if !(1..=QTY).contains(&qty) || !(0..=PRICE).contains(&cost) {
        return Err(Error::Invalid);
    }
    if terminal_held(c, p)? && product(c, s, p)?["cost"] != cost {
        return Err(Error::Conflict);
    }
    check(
        c.prepare_cached(
            "UPDATE pos_products SET cost=? WHERE tenant=? AND branch=? AND id=? AND archived=0",
        )?
        .execute(params![cost, s.tenant, s.branch, p])?,
    )?;
    movement(c, s, p, qty, reason, None)
}
fn product_write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("prices")?;
    let existing = if v.get("id").is_some() {
        Some(product(c, s, id(&v["id"])?)?)
    } else {
        None
    };
    // An employee allowed to edit sale prices may not see or overwrite
    // acquisition costs. Legacy clients send zero for a redacted cost.
    if !s.can("finance") && v.get("cost").is_some_and(|cost| cost != 0) {
        return Err(Error::Forbidden);
    }
    let mut data = existing
        .clone()
        .unwrap_or_else(|| json!({"min":0,"image":"","code":"","archived":false,"cost":0}));
    for field in [
        "code", "name", "price", "cost", "category", "image", "min", "archived", "unit",
    ] {
        if let Some(value) = v.get(field)
            && (field != "cost" || s.can("finance"))
        {
            data[field] = value.clone()
        }
    }
    let name = text(&data["name"], crate::catalog::PRODUCT_NAME_MAX)?;
    let unit = match data.get("unit") {
        None => None,
        Some(v) => Some(
            v.as_str()
                .filter(|u| matches!(*u, "kg" | "L"))
                .ok_or(Error::Invalid)?,
        ),
    };
    let code = data["code"].as_str().ok_or(Error::Invalid)?.trim();
    if code.encode_utf16().count() > 100 || code.chars().any(char::is_control) {
        return Err(Error::Invalid);
    }
    // Preserve the unique UPC/EAN index. Control characters are forbidden
    // in typed/scanned codes, so this key can never alias a real barcode.
    let key = if code.is_empty() {
        format!("\x1f{}", Uuid::new_v4().simple())
    } else {
        barcode(code).to_owned()
    };
    let cat = text(&data["category"], 100)?;
    let min = number(&data["min"], 0, QTY)?;
    let image = data["image"]
        .as_str()
        .filter(|x| {
            x.len() <= 100
                && x.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
        .ok_or(Error::Invalid)?;
    let price = number(&data["price"], 1, PRICE)?;
    let cost = number(&data["cost"], 0, PRICE)?;
    let archived = data["archived"].as_bool().ok_or(Error::Invalid)?;
    let prior = v.get("id").map(id).transpose()?.unwrap_or(0);
    if c.prepare_cached(
        "SELECT 1 FROM pos_products WHERE tenant=?1 AND branch=?2 AND barcode=?3 AND id<>?4
         UNION ALL SELECT 1 FROM retail_codes WHERE tenant=?1 AND branch=?2 AND barcode=?3",
    )?
    .exists(params![s.tenant, s.branch, key, prior])?
        || retail::reserved_label(c, &s.tenant, &s.branch, &key)?
    {
        return Err(Error::Conflict);
    }
    let p = if let Some(old) = existing {
        // Existing stock, historical lines and open layaways share one scale.
        if data["unit"] != old["unit"]
            || ((data["price"] != old["price"] || data["cost"] != old["cost"])
                && terminal_held(c, prior)?)
        {
            return Err(Error::Conflict);
        }
        if code.is_empty()
            && old["code"] != ""
            && c.prepare_cached(
                "SELECT 1 FROM orders o JOIN branch_publications b ON o.code=b.code,
                json_each(o.body,'$.lines') l WHERE b.tenant=? AND b.branch=?
                AND o.status NOT IN ('Entregado','Cancelado')
                AND o.body->>'channel'='Tienda en línea' AND l.value->>'id'=?",
            )?
            .exists(params![s.tenant, s.branch, prior])?
        {
            return Err(Error::Conflict);
        }
        if archived
            && c.prepare_cached(
                "SELECT 1 FROM inventory_holds WHERE product=? AND expires IS NULL",
            )?
            .exists([prior])?
        {
            return Err(Error::Conflict);
        }
        if v.get("stock").is_some() && v["stock"] != old["stock"] {
            return Err(Error::Invalid);
        }
        let version = id(&v["version"])?;
        check(c.prepare_cached(
            "UPDATE pos_products SET name=?,code=?,barcode=?,category=?,price=?,cost=?,min=?,image=?,archived=?,version=version+1
             WHERE tenant=? AND branch=? AND id=? AND version=?"
        )?.execute(params![name,code,key,cat,price,cost,min,image,archived,s.tenant,s.branch,prior,version])?)?;
        prior
    } else {
        c.prepare_cached(
            "INSERT INTO pos_products(tenant,branch,name,code,barcode,category,price,cost,min,image,archived,unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
        )?.execute(params![s.tenant,s.branch,name,code,key,cat,price,cost,min,image,archived,unit])?;
        let p = c.last_insert_rowid();
        if let Some(stock) = v.get("stock") {
            let initial = number(stock, 0, QTY)?;
            if initial > 0 {
                s.require("inventory")?;
                movement(c, s, p, initial, "Stock inicial", None)?;
            }
        }
        p
    };
    if !code.is_empty() && !archived {
        c.prepare_cached("UPDATE counter_requests SET resolved=? WHERE tenant=? AND branch=? AND barcode=? AND resolved IS NULL")?
            .execute(params![now_ms(),s.tenant,s.branch,key])?;
    }
    product(c, s, p)
}
fn stock(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("inventory")?;
    let p = id(&v["id"])?;
    let old = active(c, s, p)?;
    let reason = text(&v["reason"], 160)?;
    let qty = quantity(&v["qty"])?;
    let mut lot = None;
    let delta = match v["action"].as_str() {
        Some("in") => qty,
        Some("out") | Some("waste") => {
            if let Some(l) = v.get("lotId") {
                if v["action"] != "waste" {
                    return Err(Error::Invalid);
                }
                lot = Some(id(l)?);
                check(c.prepare_cached("UPDATE pos_lots SET qty=qty-?1 WHERE tenant=?2 AND branch=?3 AND product=?4 AND id=?5 AND qty>=?1")?
                    .execute(params![qty,s.tenant,s.branch,p,lot])?)?;
            } else if qty > untracked(c, s, p)? {
                return Err(Error::Conflict);
            }
            -qty
        }
        _ => return Err(Error::Invalid),
    };
    if let Some(version) = v.get("version")
        && version != &old["version"]
    {
        return Err(Error::Conflict);
    }
    let msg = if v["action"] == "waste" {
        format!("Merma · {reason}")
    } else {
        reason.to_owned()
    };
    movement(c, s, p, delta, &msg, lot)?;
    if v["action"] == "waste" {
        c.execute(
            "UPDATE pos_movements SET waste=1 WHERE tenant=? AND branch=? AND id=?",
            params![s.tenant, s.branch, c.last_insert_rowid()],
        )?;
    }
    product(c, s, p)
}
fn transfer(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require_owner()?;
    let target = text(&v["destination"], 100)?;
    lan::guard(c, &s.tenant, target)?;
    let p = id(&v["id"])?;
    let qty = quantity(&v["qty"])?;
    let source = active(c, s, p)?;
    if source["code"] == ""
        || target == s.branch
        || !c
            .prepare_cached("SELECT 1 FROM branches WHERE tenant=? AND id=?")?
            .exists(params![s.tenant, target])?
    {
        return Err(Error::Invalid);
    }
    let code = barcode(text(&source["code"], 100)?);
    if qty > untracked(c, s, p)?
        || c.prepare_cached("SELECT 1 FROM retail_codes WHERE tenant=? AND branch=? AND barcode=?")?
            .exists(params![s.tenant, target, code])?
        || retail::reserved_label(c, &s.tenant, target, code)?
    {
        return Err(Error::Conflict);
    }
    let dest:i64=c.prepare_cached("INSERT INTO pos_products(tenant,branch,name,code,barcode,category,price,cost,min,image,unit)
        SELECT tenant,?1,name,code,barcode,category,price,cost,min,image,unit FROM pos_products WHERE tenant=?2 AND branch=?3 AND id=?4
        ON CONFLICT(tenant,branch,barcode) DO UPDATE SET archived=0 WHERE unit IS excluded.unit RETURNING id")?
        .query_row(params![target,s.tenant,s.branch,p],|r|r.get(0)).optional()?.ok_or(Error::Conflict)?;
    let mut other = s.clone();
    other.branch = target.to_owned();
    movement(c, s, p, -qty, &format!("Hacia {target}"), None)?;
    movement(c, &other, dest, qty, &format!("Desde {}", s.branch), None)?;
    c.prepare_cached(
        "UPDATE counter_requests SET resolved=? WHERE tenant=? AND branch=?
        AND barcode=(SELECT barcode FROM pos_products WHERE id=?) AND resolved IS NULL",
    )?
    .execute(params![now_ms(), s.tenant, target, dest])?;
    other.audit(c, "pos/transfer-in", &dest.to_string())?;
    Ok(json!({"id":p,"destination":target,"productId":dest,"qty":qty}))
}
fn lot(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("inventory")?;
    let p = id(&v["productId"])?;
    let code = text(&v["code"], 80)?.to_uppercase();
    let expiry = text(&v["expiry"], 10)?;
    valid_day(c, expiry)?;
    let qty = quantity(&v["qty"])?;
    active(c, s, p)?;
    if qty > untracked(c, s, p)? {
        return Err(Error::Conflict);
    }
    check(
        c.prepare_cached(
            "INSERT INTO pos_lots(tenant,branch,product,code,expiry,qty,cost)
        SELECT tenant,branch,id,?,?,?,cost FROM pos_products WHERE tenant=? AND branch=? AND id=?
        ON CONFLICT(tenant,branch,product,code) DO NOTHING",
        )?
        .execute(params![code, expiry, qty, s.tenant, s.branch, p])?,
    )?;
    let lot_id = c.last_insert_rowid();
    crate::shops::check_stock(c, p, 0)?;
    c.execute(
        "UPDATE pos_products SET version=version+1 WHERE tenant=? AND branch=? AND id=?",
        params![s.tenant, s.branch, p],
    )?;
    Ok(json!({"id":lot_id,"productId":p,"code":code,"expiry":expiry,"qty":qty}))
}
fn terminal_held(c: &Connection, product: i64) -> Result<bool> {
    Ok(
        c.prepare_cached("SELECT 1 FROM terminal_holds WHERE product=?")?
            .exists([product])?,
    )
}

fn promotion(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("promotions")?;
    let p = id(&v["productId"])?;
    active(c, s, p)?;
    let name = text(&v["name"], 100)?;
    let min = quantity(&v["min"])?;
    let percent = number(&v["percent"], 1, 99)?;
    let start = text(&v["start"], 10)?;
    let end = text(&v["end"], 10)?;
    valid_day(c, start)?;
    valid_day(c, end)?;
    if end < start {
        return Err(Error::Invalid);
    }
    let enabled = v["active"].as_bool().ok_or(Error::Invalid)?;
    if terminal_held(c, p)? {
        return Err(Error::Conflict);
    }
    let promo = if let Some(value) = v.get("id") {
        let entry = id(value)?;
        if c.prepare_cached(
            "SELECT 1 FROM pos_promotions m JOIN terminal_holds h ON h.product=m.product
             WHERE m.tenant=? AND m.branch=? AND m.id=?",
        )?
        .exists(params![s.tenant, s.branch, entry])?
        {
            return Err(Error::Conflict);
        }
        check(c.execute("UPDATE pos_promotions SET product=?,name=?,min=?,percent=?,start=?,end=?,active=? WHERE tenant=? AND branch=? AND id=?",
            params![p,name,min,percent,start,end,enabled,s.tenant,s.branch,entry])?)?;
        entry
    } else {
        c.execute("INSERT INTO pos_promotions(tenant,branch,product,name,min,percent,start,end,active) VALUES(?,?,?,?,?,?,?,?,?)",
            params![s.tenant,s.branch,p,name,min,percent,start,end,enabled])?;
        c.last_insert_rowid()
    };
    Ok(
        json!({"id":promo,"productId":p,"name":name,"min":min,"percent":percent,"start":start,"end":end,"active":enabled}),
    )
}

fn count(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("inventory")?;
    match v["action"].as_str() {
        Some("save") => {
            let input = v["lines"]
                .as_array()
                .filter(|a| (1..=500).contains(&a.len()))
                .ok_or(Error::Invalid)?;
            let mut seen = HashSet::new();
            for line in input {
                let p = id(&line["id"])?;
                if !seen.insert(p) {
                    return Err(Error::Invalid);
                }
                let qty = number(&line["qty"], 0, QTY)?;
                let version = id(&line["version"])?;
                check(c.prepare_cached("INSERT INTO pos_counts(tenant,branch,product,version,expected,qty,code)
                    SELECT tenant,branch,id,version,stock,?1,code FROM pos_products
                    WHERE tenant=?2 AND branch=?3 AND id=?4 AND version=?5 AND archived=0
                    ON CONFLICT(tenant,branch,product) DO UPDATE SET version=excluded.version,expected=excluded.expected,
                    qty=excluded.qty,code=excluded.code")?.execute(params![qty,s.tenant,s.branch,p,version])?)?;
            }
            if c.prepare_cached(
                "SELECT 1 FROM pos_counts WHERE tenant=? AND branch=? LIMIT 1 OFFSET 500",
            )?
            .exists(params![s.tenant, s.branch])?
            {
                return Err(Error::Full);
            }
            stocktake(c, s, v)
        }
        Some("remove") => {
            check(c.execute(
                "DELETE FROM pos_counts WHERE tenant=? AND branch=? AND product=?",
                params![s.tenant, s.branch, id(&v["id"])?],
            )?)?;
            stocktake(c, s, v)
        }
        Some("discard" | "apply") => {
            let mut adjusted = 0;
            if v["action"] == "apply" {
                let current = stocktake(c, s, v)?;
                let rows = current["lines"].as_array().ok_or(Error::Internal)?;
                if rows.is_empty() {
                    return Err(Error::Conflict);
                }
                for row in rows {
                    if row["stale"] == true || row["qty"].as_i64() < row["floor"].as_i64() {
                        return Err(Error::Conflict);
                    }
                    let delta = number(&row["qty"], 0, QTY)? - number(&row["expected"], 0, QTY)?;
                    if delta != 0 {
                        movement(c, s, id(&row["id"])?, delta, "Conteo físico", None)?;
                        adjusted += 1;
                    }
                }
            }
            c.execute(
                "DELETE FROM pos_counts WHERE tenant=? AND branch=?",
                params![s.tenant, s.branch],
            )?;
            Ok(json!({"adjustments":adjusted}))
        }
        _ => Err(Error::Invalid),
    }
}
fn stocktake(c: &Connection, s: &Scope, _: &Value) -> Result<Value> {
    s.require("inventory")?;
    let mut stmt=c.prepare_cached("SELECT t.product,t.version,t.expected,t.qty,t.code,p.name,p.version<>t.version OR p.archived,
            (SELECT coalesce(sum(qty),0) FROM pos_lots WHERE tenant=t.tenant AND branch=t.branch AND product=t.product), p.unit
        FROM pos_counts t JOIN pos_products p ON p.id=t.product AND p.tenant=t.tenant AND p.branch=t.branch
        WHERE t.tenant=? AND t.branch=? ORDER BY t.product")?;
    let rows=stmt.query_map(params![s.tenant,s.branch],|r|Ok(with_unit(json!({"id":r.get::<_,i64>(0)?,"version":r.get::<_,i64>(1)?,
        "expected":r.get::<_,i64>(2)?,"qty":r.get::<_,i64>(3)?,"code":r.get::<_,String>(4)?,"name":r.get::<_,String>(5)?,
        "stale":r.get::<_,bool>(6)?,"floor":r.get::<_,i64>(7)?}),r.get(8)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"lines":rows}))
}
// Called only after replay lookup. A missing or stale shift is a conflict for
// reconciliation, never permission to attach a queued write to today's till.
pub(crate) fn require_shift(c: &Connection, s: &Scope, name: &str, v: &Value) -> Result<()> {
    let shift = v["shiftId"].as_str().ok_or(Error::Conflict)?;
    if !c.prepare_cached(
        "SELECT 1 FROM pos_shifts WHERE tenant=? AND branch=? AND name=? AND shift_id=? AND cut_id IS NULL"
    )?.exists(params![s.tenant, s.branch, name, shift])? {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn till(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("tills")?;
    let name = text(&v["box"], 100)?;
    match v["action"].as_str() {
        Some("create" | "open") => {
            let open = v["action"] == "open";
            let float = if open {
                number(&v["amount"], 0, MAX)?
            } else {
                0
            };
            check(c.prepare_cached("INSERT INTO pos_tills(tenant,branch,name,open,float,cash) VALUES(?,?,?,?,?,0)
                ON CONFLICT(tenant,branch,name) DO UPDATE SET open=1,float=excluded.float,cash=0 WHERE open=0 AND excluded.open=1")?
                .execute(params![s.tenant,s.branch,name,open,float])?)?;
            let mut result = json!({"name":name,"open":open,"float":float,"cash":0});
            if open {
                // A client can queue an opening and its first sales offline.
                let shift = v
                    .get("shiftId")
                    .unwrap_or(&v["requestId"])
                    .as_str()
                    .filter(|id| {
                        (8..=100).contains(&id.len())
                            && id
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                    })
                    .ok_or(Error::Invalid)?;
                check(
                    c.prepare_cached(
                        "INSERT INTO pos_shifts(tenant,branch,name,shift_id) VALUES(?,?,?,?)
                     ON CONFLICT DO NOTHING",
                    )?
                    .execute(params![s.tenant, s.branch, name, shift])?,
                )?;
                result["shiftId"] = json!(shift);
            }
            Ok(result)
        }
        Some("close") => {
            require_shift(c, s, name, v)?;
            // Legacy aggregate close cannot replace an existing first count.
            if s.role != "owner" || cash::pending(c, s, name)?.is_some() || counter::shared(c, s)? {
                return Err(Error::Conflict);
            }
            let count = number(&v["amount"], 0, MAX)?;
            close_till(c, s, v, name, count)
        }
        _ => Err(Error::Invalid),
    }
}
fn close_till(c: &Connection, s: &Scope, v: &Value, name: &str, count: i64) -> Result<Value> {
    continuity::guard(c, s, Some(name))?;
    let expected: i64 = c
        .prepare_cached(
            "SELECT float+cash FROM pos_tills WHERE tenant=? AND branch=? AND name=? AND open=1",
        )?
        .query_row(params![s.tenant, s.branch, name], |r| r.get(0))
        .optional()?
        .ok_or(Error::Conflict)?;
    if count - expected > MAX {
        return Err(Error::Invalid);
    }
    let at = now_ms();
    c.execute(
        "INSERT INTO pos_cuts(tenant,branch,name,at,expected,count,actor) VALUES(?,?,?,?,?,?,?)",
        params![s.tenant, s.branch, name, at, expected, count, s.user],
    )?;
    let cut = c.last_insert_rowid();
    check(c.execute(
        "UPDATE pos_shifts SET cut_id=? WHERE tenant=? AND branch=? AND name=? AND cut_id IS NULL",
        params![cut, s.tenant, s.branch, name],
    )?)?;
    c.execute(
        "UPDATE pos_tills SET open=0,float=0,cash=0 WHERE tenant=? AND branch=? AND name=?",
        params![s.tenant, s.branch, name],
    )?;
    c.execute(
        "UPDATE pos_approvals SET status='Vencida' WHERE tenant=? AND branch=? AND box=?
                 AND status IN ('Pendiente','Aprobada')",
        params![s.tenant, s.branch, name],
    )?;
    Ok(
        json!({"id":cut,"name":name,"at":at,"shiftId":v["shiftId"],"open":false,"count":count,"expected":expected,"difference":count-expected}),
    )
}
pub fn apply_cash(c: &Connection, s: &Scope, name: &str, amount: i64) -> Result<()> {
    if !(-MAX..=MAX).contains(&amount) {
        return Err(Error::Invalid);
    }
    check(
        c.prepare_cached(
            "UPDATE pos_tills SET cash=cash+?1 WHERE tenant=?2 AND branch=?3 AND name=?4 AND open=1
        AND abs(cash+?1)<=?5 AND abs(float+cash+?1)<=?5",
        )?
        .execute(params![amount, s.tenant, s.branch, name, MAX])?,
    )
}
fn registers(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let mut stmt = c.prepare_cached(
        "SELECT name, open,float,cash,shift_id FROM pos_tills
        LEFT JOIN (SELECT tenant,branch,name,shift_id FROM pos_shifts WHERE cut_id IS NULL) USING(tenant,branch,name)
        WHERE tenant=? AND branch=? ORDER BY name",
    )?;
    let tills = stmt
        .query_map(params![s.tenant, s.branch], |r| {
            let mut result = json!({"name":r.get::<_,String>(0)?,"open":r.get::<_,bool>(1)?});
            if result["open"] == true {
                result["shiftId"] = json!(r.get::<_, String>(4)?);
            }
            if s.role == "owner" {
                result["float"] = json!(r.get::<_, i64>(2)?);
                result["cash"] = json!(r.get::<_, i64>(3)?);
            }
            Ok(result)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut result = json!({"boxes":tills});
    if s.can("tills") {
        let mut stmt=c.prepare_cached("SELECT id,name,at,expected,count,actor FROM pos_cuts WHERE tenant=? AND branch=? AND id<? AND (? OR actor=?) ORDER BY id DESC LIMIT 100")?;
        let cuts=stmt.query_map(params![s.tenant,s.branch,before(v)?,s.role=="owner",s.user],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,
            "at":r.get::<_,i64>(2)?,"expected":r.get::<_,i64>(3)?,"count":r.get::<_,i64>(4)?,"actor":r.get::<_,String>(5)?})))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        result["cuts"] = json!(cuts);
    }
    Ok(result)
}

pub(crate) fn quote_request(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    check_available(c, checkout_quote(c, s, &v["lines"])?)
}
// Only apply this to fresh offers. A pickup order or terminal settlement
// may already own the reservation being checked.
fn check_available(c: &Connection, result: Value) -> Result<Value> {
    for line in lines(&result["lines"])? {
        crate::shops::check_stock(c, id(&line["id"])?, quantity(&line["qty"])?)?;
    }
    Ok(result)
}
pub(crate) fn checkout_quote(c: &Connection, s: &Scope, input: &Value) -> Result<Value> {
    s.require("sell")?;
    let mut result = price_cart(c, s, input, None, &day(c)?, CartMode::Checkout)?;
    if !s.can("finance") {
        hide_costs(&mut result)
    }
    Ok(result)
}
pub fn available_quote(c: &Connection, s: &Scope, input: &Value) -> Result<Value> {
    check_available(c, quote(c, s, input)?)
}
pub fn quote(c: &Connection, s: &Scope, input: &Value) -> Result<Value> {
    let mut result = cart(c, s, input, None)?;
    if !s.can("finance") {
        hide_costs(&mut result)
    }
    Ok(result)
}
pub fn reserve(c: &Connection, s: &Scope, input: &Value, due: &str) -> Result<Value> {
    valid_day(c, due)?;
    if due < day(c)?.as_str() {
        return Err(Error::Invalid);
    }
    cart(c, s, input, Some((due, "Apartado")))
}
// Existing orders were agreed before today's price rules. New quotes,
// exchanges and reservations must honor the margin and cannot take deposits.
#[derive(Clone, Copy, PartialEq)]
enum CartMode {
    Checkout,
    ExistingOrder,
    Standard,
    Lan,
}
pub(crate) fn check_existing_order(c: &Connection, s: &Scope, input: &Value) -> Result<()> {
    price_cart(c, s, input, None, &day(c)?, CartMode::ExistingOrder).map(|_| ())
}
fn cart(c: &Connection, s: &Scope, input: &Value, take: Option<(&str, &str)>) -> Result<Value> {
    price_cart(c, s, input, take, &day(c)?, CartMode::Standard)
}
// Select sellable lots first by expiry, then use unlabelled inventory.
fn price_cart(
    c: &Connection,
    s: &Scope,
    input: &Value,
    take: Option<(&str, &str)>,
    today: &str,
    mode: CartMode,
) -> Result<Value> {
    let direct_sale = mode == CartMode::Checkout;
    let date = take.map(|x| x.0).unwrap_or(today);
    let mut result = Vec::new();
    let mut promos = c.prepare_cached(
        "SELECT name,percent FROM pos_promotions WHERE tenant=?1 AND branch=?2 AND product=?3
        AND active=1 AND min<=?4 AND start<=?5 AND end>=?5 ORDER BY percent DESC,id DESC LIMIT 1",
    )?;
    let mut lots=c.prepare_cached("SELECT id,qty,expiry FROM pos_lots WHERE tenant=? AND branch=? AND product=? AND expiry>=? AND qty>0 ORDER BY expiry,id")?;
    for item in lines(input)? {
        let p = id(&item["id"])?;
        let qty = quantity(&item["qty"])?;
        let product = active(c, s, p)?;
        // Require an explicit scale on measured carts. A piece-only client
        // must not charge a kilogram price for each gram, even offline.
        if item["unit"] != product["unit"] {
            return Err(Error::Conflict);
        }
        let base = number(&product["price"], 1, PRICE)?;
        let promo = promos
            .query_row(params![s.tenant, s.branch, p, qty, today], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()?;
        let mut line =
            json!({"id":p,"name":product["name"],"price":base,"cost":product["cost"],"qty":qty});
        if let Some(unit) = product.get("unit") {
            line["unit"] = unit.clone();
        }
        if let Some((name, percent)) = promo {
            let price = ((base * (100 - percent) + 50) / 100).max(1);
            if price < base {
                line["price"] = json!(price);
                line["promotion"] = json!(name);
                line["regularPrice"] = json!(base);
            }
        }
        let config = retail::settings(c, p)?;
        retail::price(item, &mut line, config.as_ref(), direct_sale)?;
        if let Some(manual) = item.get("manualDiscount") {
            if !direct_sale {
                return Err(Error::Invalid);
            }
            s.require("discounts")?;
            let percent = number(manual, 1, 99)?;
            let current = number(&line["price"], 1, PRICE)?;
            let reduced = ((current * (100 - percent) + 50) / 100).max(1);
            line["price"] = json!(reduced);
            line["manualDiscount"] = json!(percent);
            let label = format!("Descuento manual {percent} %");
            line["promotion"] = match line["promotion"].as_str() {
                Some(name) => json!(format!("{name} · {label}")),
                None => json!(label),
            };
            if reduced < base {
                line["regularPrice"] = json!(base);
            }
        }
        if mode != CartMode::ExistingOrder
            && let Some(config) = config
        {
            if mode == CartMode::Lan || (!direct_sale && config["deposit"] != 0) {
                return Err(Error::Conflict);
            }
            retail::floor(&line, &config)?;
            if config["deposit"] != 0 {
                line["containerDeposit"] = config["deposit"].clone();
            }
        }
        if (take.is_some() || item.get("price").is_some()) && item["price"] != line["price"] {
            return Err(Error::Conflict);
        }
        let mut allocations = Vec::new();
        let mut remaining = qty;
        {
            let mut rows = lots.query(params![s.tenant, s.branch, p, date])?;
            while remaining > 0
                && let Some(row) = rows.next()?
            {
                let part = row.get::<_, i64>(1)?.min(remaining);
                allocations.push(
                    json!({"id":row.get::<_,i64>(0)?,"qty":part,"expiry":row.get::<_,String>(2)?}),
                );
                remaining -= part;
            }
        }
        if remaining > 0 && remaining > untracked(c, s, p)? {
            return Err(Error::Conflict);
        }
        if let Some((_, reason)) = take {
            for a in &allocations {
                check(c.prepare_cached("UPDATE pos_lots SET qty=qty-? WHERE tenant=? AND branch=? AND product=? AND id=?")?
                    .execute(params![quantity(&a["qty"])?,s.tenant,s.branch,p,id(&a["id"])?])?)?;
            }
            movement(c, s, p, -qty, reason, None)?;
            line["allocations"] = json!(allocations);
        }
        result.push(line);
    }
    Ok(json!({"total":amount(&result)?,"lines":result}))
}
fn restock(
    c: &Connection,
    s: &Scope,
    line: &Value,
    mut skip: i64,
    qty: i64,
    reason: &str,
) -> Result<()> {
    let p = id(&line["id"])?;
    let mut remaining = qty;
    if let Some(allocations) = line["allocations"].as_array() {
        for a in allocations {
            let part = quantity(&a["qty"])?;
            let n = (part - skip).clamp(0, remaining);
            if n > 0 {
                check(c.prepare_cached("UPDATE pos_lots SET qty=qty+? WHERE tenant=? AND branch=? AND product=? AND id=?")?
                    .execute(params![n,s.tenant,s.branch,p,id(&a["id"])?])?)?;
                remaining -= n;
            }
            skip = (skip - part).max(0);
            if remaining == 0 {
                break;
            }
        }
    }
    c.prepare_cached("UPDATE pos_products SET archived=0 WHERE tenant=? AND branch=? AND id=?")?
        .execute(params![s.tenant, s.branch, p])?;
    movement(c, s, p, qty, reason, None)
}
pub fn restore(c: &Connection, s: &Scope, input: &Value) -> Result<()> {
    for line in lines(input)? {
        restock(
            c,
            s,
            line,
            0,
            quantity(&line["qty"])?,
            "Cancelación de apartado",
        )?;
    }
    Ok(())
}

fn hide_costs(v: &mut Value) {
    if let Some(obj) = v.as_object_mut() {
        obj.remove("cost");
        obj.remove("minMargin");
        obj.remove("allocations");
        for child in obj.values_mut() {
            hide_costs(child)
        }
    } else if let Some(a) = v.as_array_mut() {
        for child in a {
            hide_costs(child)
        }
    }
}
fn valid_payments(parts: &Value, total: i64, received: i64) -> Result<&str> {
    let obj = parts
        .as_object()
        .filter(|p| !p.is_empty())
        .ok_or(Error::Invalid)?;
    let mut paid = 0;
    for (key, part) in obj {
        if !METHODS.contains(&key.as_str()) {
            return Err(Error::Invalid);
        }
        paid += id(part)?;
    }
    if paid != total || received < total || (received > total && !obj.contains_key("Efectivo")) {
        return Err(Error::Invalid);
    }
    Ok(if obj.len() > 1 {
        "Mixto"
    } else {
        obj.keys().next().ok_or(Error::Invalid)?
    })
}
fn allocate(balance: &mut Value, mut total: i64) -> Result<Value> {
    let mut result = json!({});
    for key in METHODS {
        let available = balance[key].as_i64().unwrap_or(0);
        let take = available.min(total);
        if take > 0 {
            result[key] = json!(take);
            if take == available {
                balance.as_object_mut().ok_or(Error::Internal)?.remove(key);
            } else {
                balance[key] = json!(available - take)
            }
            total -= take;
        }
    }
    if total != 0 {
        return Err(Error::Conflict);
    }
    Ok(result)
}
fn wallet_token(v: &Value) -> Result<Option<&str>> {
    v.get("walletToken")
        .map(|value| {
            let t = text(value, 32)?;
            if !crate::catalog::valid_id(t) {
                return Err(Error::Invalid);
            }
            Ok(t)
        })
        .transpose()
}
fn wallet_delivery(c: &Connection, s: &Scope, sale: &Value, token: &str) -> Result<()> {
    let mut ticket = sale.clone();
    ticket["shop"] = json!(
        c.prepare_cached("SELECT name FROM branches WHERE tenant=? AND id=?")?
            .query_row(params![s.tenant, s.branch], |r| r.get::<_, String>(0))?
    );
    ticket["returned"] = json!(sale.get("returned").is_some());
    ticket["credited"] = json!(sale["credited"].as_i64().unwrap_or(0));
    let mut clean = Vec::new();
    for line in lines(&sale["lines"])? {
        let mut item = json!({"name":line["name"],"qty":line["qty"],"price":line["price"]});
        for k in [
            "regularPrice",
            "warrantyDays",
            "warrantyTerms",
            "warrantyUntil",
            "warrantyDate",
            "unit",
        ] {
            if let Some(value) = line.get(k) {
                item[k] = value.clone()
            }
        }
        if item.get("warrantyDays").is_some() {
            item["activeQty"] = json!(left(line)?);
        }
        clean.push(item);
    }
    ticket["lines"] = json!(clean);
    let fields = ticket.as_object_mut().ok_or(Error::Internal)?;
    fields.remove("refunds");
    fields.remove("sellerId");
    crate::wallet::deliver_for_merchant(c, &s.merchant(c)?, token, ticket)?;
    Ok(())
}
fn save_sale(
    c: &Connection,
    s: &Scope,
    mut sale: Value,
    token: Option<&str>,
    offline_ref: Option<&Value>,
) -> Result<Value> {
    // Only internal callers construct sale. LAN supplies a validated timestamp.
    let at = sale["at"].as_i64().unwrap_or_else(now_ms);
    // A receipt printed offline must still resolve after the server assigns the
    // numeric folio. A reference never authorizes a refund on its own.
    let reference = match offline_ref {
        Some(value) => {
            let raw = value.as_str().ok_or(Error::Invalid)?;
            if raw.len() != 35
                || !raw.starts_with("PT1")
                || !raw[3..].bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(Error::Invalid);
            }
            raw.to_ascii_uppercase()
        }
        None => format!(
            "PT1{}",
            Uuid::new_v4().simple().to_string().to_ascii_uppercase()
        ),
    };
    let total = amount(lines(&sale["lines"])?)?;
    let method = if let Some(credit) = sale.get("credit") {
        let initial = number(&sale["received"], 0, total - 1)?;
        if sale["payments"] != json!({"Efectivo":initial})
            || credit["original"] != total - initial
            || token.is_some()
        {
            return Err(Error::Invalid);
        }
        "Fiado".to_owned()
    } else {
        let received = id(&sale["received"])?;
        valid_payments(&sale["payments"], total, received)?.to_owned()
    };
    sale["method"] = json!(method);
    sale["at"] = json!(at);
    sale["total"] = json!(total);
    sale["ref"] = json!(reference);
    sale["sellerId"] = json!(s.user);
    // Report the same business-local time on the first receipt and on
    // subsequent history reads, including sales made on a remote device.
    let (ticket, local_at): (i64, String) = c.prepare_cached(
        "INSERT INTO pos_sales(tenant,branch,ref,at,body,total,seller) VALUES(?,?,?,?,'{}',?,?)
         ON CONFLICT(ref) DO NOTHING RETURNING id,strftime('%Y-%m-%dT%H:%M:%S',at/1000,'unixepoch','localtime')",
    )?
    .query_row(params![s.tenant, s.branch, reference, at, total, s.user], |r| Ok((r.get(0)?,r.get(1)?)))
    .optional()?.ok_or(Error::Conflict)?;
    sale["id"] = json!(ticket);
    cash::record_sale(c, s, &sale)?;
    crate::operations::stamp(c, s, &mut sale)?;
    retail::update_net(c, &sale)?;
    sale["walletLinked"] = json!(token.is_some());
    if let Some(t) = token {
        wallet_delivery(c, s, &sale, t)?;
        c.execute(
            "INSERT INTO pos_wallet_links VALUES(?,?,?,?)",
            params![s.tenant, s.branch, ticket, t],
        )?;
    }
    persist(c, s, &sale)?;
    sale["localAt"] = json!(local_at);
    Ok(sale)
}
fn persist(c: &Connection, s: &Scope, sale: &Value) -> Result<()> {
    check(
        c.prepare_cached(
            "UPDATE pos_sales SET body=?,credited=? WHERE tenant=? AND branch=? AND id=?",
        )?
        .execute(params![
            sale.to_string(),
            sale["credited"].as_i64().unwrap_or(0),
            s.tenant,
            s.branch,
            id(&sale["id"])?
        ])?,
    )
}
pub fn finish_layaway(
    c: &Connection,
    s: &Scope,
    box_name: &str,
    document: &Value,
    layaway_id: i64,
    paid: i64,
    offline_ref: Option<&Value>,
) -> Result<Value> {
    s.require("sell")?;
    let input = &document["lines"];
    let total = amount(lines(input)?)?;
    if paid < 1 || paid >= total {
        return Err(Error::Invalid);
    }
    save_sale(
        c,
        s,
        json!({"box":box_name,"lines":input,"received":total,"payments":{"Efectivo":total},"layawayId":layaway_id,"deposit":paid}),
        document["walletToken"].as_str(),
        offline_ref,
    )
}
fn checkout(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("sell")?;
    let name = text(&v["box"], 100)?;
    require_shift(c, s, name, v)?;
    let token = wallet_token(v)?;
    let external = v.get("external").is_some();
    if external
        && ["credit", "paymentRef", "orderId"]
            .iter()
            .any(|k| v.get(k).is_some())
    {
        return Err(Error::Invalid);
    }
    if v.get("credit").is_some()
        && (token.is_some() || v.get("orderId").is_some() || v.get("paymentRef").is_some())
    {
        return Err(Error::Invalid);
    }
    // Release only this order's units before allocating stock. The encompassing
    // savepoint restores the hold and order on any checkout failure.
    if let Some(order) = v.get("orderId") {
        s.require("orders")?;
        crate::auth::fulfill_order(c, s, text(order, 32)?, &v["lines"], &v["pickupScans"])?;
    }
    // Consume a verified Point authorization before allocating its own held
    // units. The same savepoint restores the attempt on ANY later error, even
    // a duplicate offline folio or a failure updating Wallet.
    let point = v["paymentRef"]
        .as_str()
        .is_some_and(|value| value.starts_with("MP-"));
    if point {
        if v.get("orderId").is_some() {
            return Err(Error::Conflict);
        }
        crate::terminal::settle(c, s, v, amount(lines(&v["lines"])?)?)?;
    }
    let today = day(c)?;
    let draft = price_cart(
        c,
        s,
        &v["lines"],
        Some((&today, "Venta")),
        &today,
        if v.get("orderId").is_some() {
            CartMode::ExistingOrder
        } else {
            CartMode::Checkout
        },
    )?;
    let containers = retail::prepare(c, s, v, &draft)?;
    if lines(&draft["lines"])?
        .iter()
        .any(|l| l.get("pack").is_some())
        && (token.is_some()
            || v.get("paymentRef").is_some()
            || v["credit"].get("reservation").is_some())
    {
        return Err(Error::Invalid);
    }
    if v.get("credit").is_some() {
        return credit::checkout(c, s, v, &draft);
    }
    let total = id(&draft["total"])?;
    let received = id(&v["received"])?;
    let method = valid_payments(&v["payments"], total, received)?;
    let evidence = if external {
        Some(deposits::evidence(c, s, v, method)?)
    } else {
        None
    };
    if std::env::var("POINT_RELEASE").as_deref() == Ok("1")
        && evidence.is_none()
        && v["payments"]["Efectivo"] != total
        && !(point && (crate::terminal::pilot(s) || crate::terminal::live()))
    {
        return Err(Error::Forbidden);
    }
    if !point {
        crate::terminal::settle(c, s, v, total)?;
    }
    let mut data =
        json!({"box":name,"lines":draft["lines"],"payments":v["payments"],"received":received});
    if let Some(order) = v.get("orderId") {
        let key = text(order, 32)?;
        data["orderId"] = json!(key);
    }
    if let Some(reference) = v.get("paymentRef") {
        let value = text(reference, 100)?;
        if reference != value {
            return Err(Error::Invalid);
        }
        data["paymentRef"] = json!(value);
    }
    apply_cash(c, s, name, v["payments"]["Efectivo"].as_i64().unwrap_or(0))?;
    if let Some(proof) = evidence {
        data["external"] = proof;
    }
    if let Some(values) = containers {
        data["containers"] = values["containers"].clone();
        data["depositTotal"] = values["depositTotal"].clone();
    }
    let pickup = match data["orderId"].as_str() {
        Some(order) => crate::wallet::pickup_token(c, &s.merchant(c)?, order)?,
        None => None,
    };
    if pickup.is_some() && token.is_some() {
        return Err(Error::Conflict);
    }
    let ticket = save_sale(c, s, data, pickup.as_deref().or(token), v.get("ref"))?;
    point_sales::attach(c, s, &ticket)?;
    retail::register(c, s, v, &ticket)?;
    if external {
        deposits::register(c, s, &ticket)?;
    }
    Ok(ticket)
}
// Resolve legacy receipts through the private link table without disclosing
// any token. Use the same projection for history, QR lookup and snapshot.
pub(crate) const RECEIPT_SELECT: &str = "SELECT json_set(t.body,'$.sellerId',t.seller,
         '$.localAt',strftime('%Y-%m-%dT%H:%M:%S',t.at/1000,'unixepoch','localtime'),
         '$.walletLinked',json(iif(w.ticket IS NULL,'false','true')))
         FROM pos_sales t LEFT JOIN pos_wallet_links w ON w.tenant=t.tenant AND w.branch=t.branch AND w.ticket=t.id
         WHERE t.tenant=?1 AND t.branch=?2";
fn receipt(c: &Connection, s: &Scope, reference: &str) -> Result<Value> {
    let raw: String = c
        .prepare_cached(&format!(
            "{RECEIPT_SELECT} AND t.ref=? AND (? OR t.seller=?)"
        ))?
        .query_row(
            params![
                s.tenant,
                s.branch,
                reference.to_ascii_uppercase(),
                s.can("branchSales"),
                s.user
            ],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(serde_json::from_str(&raw)?)
}
fn left(line: &Value) -> Result<i64> {
    Ok(quantity(&line["qty"])? - line["refundedQty"].as_i64().unwrap_or(0))
}
fn refund(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("sell")?;
    let name = text(&v["box"], 100)?;
    let mut sale = receipt(c, s, text(&v["ref"], 35)?)?;
    if (sale.get("external").is_some()
        || sale["paymentRef"]
            .as_str()
            .is_some_and(|p| p.starts_with("MP-")))
        && v.get("replacement").is_some()
    {
        return Err(Error::Conflict);
    }
    require_shift(c, s, name, v)?;
    let ticket = id(&sale["id"])?;
    if sale.get("returned").is_some() {
        return Err(Error::Conflict);
    }
    // A different till may already have refunded part of this receipt.
    // Older offline queues omit the precondition. Exact retries are replayed
    // by execute() before comparing the current balance.
    if let Some(expected) = v.get("expectedCredited")
        && number(expected, 0, MAX)? != sale["credited"].as_i64().unwrap_or(0)
    {
        return Err(Error::Conflict);
    }
    if !s.can("refunds") {
        check(c.prepare_cached("UPDATE pos_approvals SET status='Usada' WHERE tenant=? AND branch=? AND actor=? AND box=? AND ticket=? AND status='Aprobada'")?
            .execute(params![s.tenant,s.branch,s.user,name,ticket])?)?;
    }
    let wallet: Option<String> = c
        .prepare_cached(
            "SELECT token FROM pos_wallet_links WHERE tenant=? AND branch=? AND ticket=?",
        )?
        .query_row(params![s.tenant, s.branch, ticket], |r| r.get(0))
        .optional()?;
    // Quote and allocate replacements before restocking the returned units.
    let next = v
        .get("replacement")
        .map(|items| cart(c, s, items, Some((&day(c)?, "Cambio"))))
        .transpose()?;
    let mut returned = vec![];
    let mut total = 0;
    for item in lines(&v["lines"])? {
        let qty = quantity(&item["qty"])?;
        let line = sale["lines"]
            .as_array_mut()
            .ok_or(Error::Internal)?
            .iter_mut()
            .find(|x| x["id"] == item["id"])
            .ok_or(Error::Invalid)?;
        let remaining = left(line)?;
        if qty > remaining || item["unit"] != line["unit"] {
            return Err(Error::Conflict);
        }
        // Price successive partial returns as differences of rounded balances
        // so their sum equals the original receipt, including half-cent cases.
        let price = number(&line["price"], 1, PRICE)?;
        let unit = line["unit"].as_str();
        let after = retail::extended(line, remaining - qty)?;
        let credit = retail::extended(line, remaining)? - after;
        if credit == 0 || (after == 0 && remaining != qty) {
            return Err(Error::Invalid);
        }
        total += credit;
        let mut refunded = json!({"id":item["id"],"name":line["name"],"qty":qty,"price":price,"cost":line["cost"]});
        if let Some(unit) = unit {
            refunded["unit"] = json!(unit);
            refunded["total"] = json!(credit);
        }
        if line.get("pack").is_some() {
            refunded["total"] = json!(credit);
        }
        let skip = line["refundedQty"].as_i64().unwrap_or(0);
        restock(c, s, line, skip, qty, &format!("Devolución #{ticket}"))?;
        line["refundedQty"] = json!(skip + qty);
        returned.push(refunded);
    }
    let mut balance = sale["payments"].clone();
    if let Some(prior) = sale["refunds"].as_array() {
        for r in prior {
            for method in METHODS {
                if let Some(p) = r["payments"][method].as_i64() {
                    balance[method] = json!(id(&balance[method])? - p)
                }
            }
        }
    }
    let at = now_ms();
    let (reduction, waived) = if sale.get("credit").is_some() {
        credit::refund(c, s, v, &mut sale, total, at)?
    } else {
        (0, 0)
    };
    let credit = allocate(&mut balance, total - reduction)?;
    apply_cash(c, s, name, -credit["Efectivo"].as_i64().unwrap_or(0))?;
    let mut event = json!({"at":at,"box":name,"lines":returned,"total":total,"payments":credit});
    point_sales::refund(c, s, &sale, &mut event)?;
    cash::flow(c, s, at, name, -total, 0, 0)?;
    if sale.get("credit").is_some() {
        event["creditReduction"] = json!(reduction);
        event["waivedReduction"] = json!(waived);
    }
    let mut result = json!({});
    if let Some(next) = next {
        let new_total = id(&next["total"])?;
        let diff = new_total - total;
        let mut payment = credit;
        if sale["method"] != "Mixto" {
            payment = json!({(text(&sale["method"],30)?):new_total});
        } else if diff < 0 {
            allocate(&mut payment, -diff)?;
        } else if diff > 0 {
            payment["Efectivo"] = json!(payment["Efectivo"].as_i64().unwrap_or(0) + diff);
        }
        apply_cash(c, s, name, payment["Efectivo"].as_i64().unwrap_or(0))?;
        let replacement = save_sale(
            c,
            s,
            json!({"box":name,"lines":next["lines"],"payments":payment,
            "received":new_total,"exchangeOf":ticket,"allowance":total}),
            wallet.as_deref(),
            v.get("replacementRef"),
        )?;
        event["replacement"] = replacement["id"].clone();
        event["difference"] = json!(diff);
        result["replacement"] = replacement;
    }
    if sale.get("refunds").is_none() {
        sale["refunds"] = json!([])
    }
    sale["refunds"]
        .as_array_mut()
        .ok_or(Error::Internal)?
        .push(event.clone());
    let credited = sale["credited"].as_i64().unwrap_or(0) + total;
    sale["credited"] = json!(credited);
    if credited == id(&sale["total"])? {
        sale["returned"] = json!(at)
    }
    persist(c, s, &sale)?;
    // Any other approval was issued against the old remaining balance.
    c.execute(
        "UPDATE pos_approvals SET status='Rechazada' WHERE tenant=? AND branch=? AND ticket=?
         AND status IN ('Pendiente','Aprobada')",
        params![s.tenant, s.branch, ticket],
    )?;
    crate::operations::returned(c, s, &sale)?;
    retail::update_net(c, &sale)?;
    if let Some(token) = wallet {
        wallet_delivery(c, s, &sale, &token)?;
    }
    result["id"] = json!(ticket);
    result["refund"] = event;
    result["sale"] = sale;
    Ok(result)
}
fn approval(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    match v["action"].as_str() {
        Some("request") => {
            s.require("sell")?;
            if s.can("refunds") {
                return Err(Error::Forbidden);
            }
            let name = text(&v["box"], 100)?;
            let sale = receipt(c, s, text(&v["ref"], 35)?)?;
            if sale.get("returned").is_some() {
                return Err(Error::Conflict);
            }
            let ticket = id(&sale["id"])?;
            require_shift(c, s, name, v)?;
            apply_cash(c, s, name, 0)?;
            check(c.execute("INSERT INTO pos_approvals(tenant,branch,actor,box,ticket,at,status) VALUES(?,?,?,?,?,?,'Pendiente') ON CONFLICT DO NOTHING",
                params![s.tenant,s.branch,s.user,name,ticket,now_ms()])?)?;
            Ok(json!({"id":c.last_insert_rowid(),"ticket":ticket,"status":"Pendiente"}))
        }
        Some("approve" | "reject") => {
            s.require_owner()?;
            let entry = id(&v["id"])?;
            let status = if v["action"] == "approve" {
                "Aprobada"
            } else {
                "Rechazada"
            };
            check(c.execute("UPDATE pos_approvals SET status=? WHERE tenant=? AND branch=? AND id=? AND status='Pendiente'",
                params![status,s.tenant,s.branch,entry])?)?;
            Ok(json!({"id":entry,"status":status}))
        }
        _ => Err(Error::Invalid),
    }
}
pub fn reserve_gift(c: &Connection, s: &Scope, input: &Value) -> Result<Value> {
    cart(c, s, input, Some((&day(c)?, "Canje de puntos")))
}
fn paused(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("sell")?;
    let action = text(&v["action"], 10)?;
    if action == "hold" {
        let name = text(&v["box"], 100)?;
        let quote = checkout_quote(c, s, &v["lines"])?;
        let token = wallet_token(v)?;
        if let Some(link) = token {
            crate::wallet::require_personal_link(c, &s.merchant(c)?, link)?;
        }
        if !c
            .prepare_cached("SELECT 1 FROM pos_tills WHERE tenant=? AND branch=? AND name=?")?
            .exists(params![s.tenant, s.branch, name])?
        {
            return Err(Error::NotFound);
        }
        let at = now_ms();
        c.execute(
            "INSERT INTO pos_paused(tenant,branch,box,at,lines,wallet,seller) VALUES(?,?,?,?,?,?,?)",
            params![
                s.tenant,
                s.branch,
                name,
                at,
                quote["lines"].to_string(),
                token,
                s.user
            ],
        )?;
        return Ok(
            json!({"id":c.last_insert_rowid(),"box":name,"at":at,"lines":quote["lines"],"sellerId":s.user}),
        );
    }
    let entry = id(&v["id"])?;
    let (raw, token, seller): (String, Option<String>, Option<String>) = c
        .prepare_cached("SELECT lines,wallet,seller FROM pos_paused WHERE tenant=? AND branch=? AND id=? AND (? OR seller=?)")?
        .query_row(params![s.tenant, s.branch, entry, s.can("branchSales"),s.user], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()?
        .ok_or(Error::NotFound)?;
    let mut result = json!({"id":entry});
    match action {
        "discard" => {}
        "resume" => {
            result["sellerId"] = json!(seller);
            let mut input: Value = serde_json::from_str(&raw)?;
            for line in input.as_array_mut().ok_or(Error::Internal)? {
                let fields = line.as_object_mut().ok_or(Error::Internal)?;
                fields.remove("price");
                if !s.can("discounts") {
                    fields.remove("manualDiscount");
                }
            }
            let draft = checkout_quote(c, s, &input)?;
            result["lines"] = draft["lines"].clone();
            result["total"] = draft["total"].clone();
            if let Some(wallet) = token {
                result["walletToken"] = json!(wallet)
            }
        }
        _ => return Err(Error::Invalid),
    }
    check(c.execute(
        "DELETE FROM pos_paused WHERE tenant=? AND branch=? AND id=?",
        params![s.tenant, s.branch, entry],
    )?)?;
    Ok(result)
}
fn before(v: &Value) -> Result<i64> {
    v.get("before").map(id).unwrap_or(Ok(MAX))
}
fn after(v: &Value) -> Result<i64> {
    v.get("after").map(|n| number(n, 0, MAX)).unwrap_or(Ok(0))
}
fn docs(c: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(sql)?;
    let mut rows = stmt.query(params)?;
    let mut out = vec![];
    let mut bytes = 0;
    while let Some(row) = rows.next()? {
        let raw: String = row.get(0)?;
        bytes += raw.len();
        if bytes > 2 * 1024 * 1024 && !out.is_empty() {
            break;
        }
        out.push(serde_json::from_str(&raw)?);
    }
    Ok(out)
}
fn pending(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let paused = if s.can("sell") {
        docs(
            c,
            "SELECT json_object('id',id,'at',at,'box',box,'lines',json(lines),'sellerId',seller) FROM pos_paused
             WHERE tenant=? AND branch=? AND id<? AND (? OR seller=?) ORDER BY id DESC LIMIT 100",
            params![s.tenant, s.branch, before(v)?, s.can("branchSales"), s.user],
        )?
    } else {
        vec![]
    };
    let approvals=docs(c,"SELECT json_object('id',id,'ticket',ticket,'at',at,'box',box,'actor',actor,'status',status)
        FROM pos_approvals a WHERE tenant=?1 AND branch=?2 AND id<?3 AND (actor=?4 OR ?5)
          AND (?6 OR EXISTS(SELECT 1 FROM pos_sales t WHERE t.tenant=a.tenant AND t.branch=a.branch
              AND t.id=a.ticket AND t.seller=?4)) ORDER BY id DESC LIMIT 100",
        params![s.tenant,s.branch,before(v)?,s.user,s.role=="owner",s.can("branchSales")])?;
    Ok(json!({"paused":paused,"approvals":approvals}))
}
fn catalog(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let archived = s.can("prices") || s.can("inventory");
    let mut products = if let Some(p) = v.get("id") {
        vec![product(c, s, id(p)?)?]
    } else if let Some(code) = v.get("code") {
        vec![c.prepare_cached("SELECT id,name,code,category,stock,price,cost,min,image,archived,version,unit FROM pos_products
                WHERE tenant=?1 AND branch=?2 AND ((barcode=?3 AND code<>'') OR
                id=(SELECT product FROM retail_codes WHERE tenant=?1 AND branch=?2 AND barcode=?3))")?.query_row(params![s.tenant,s.branch,barcode(text(code,100)?)],product_row)
            .optional()?.ok_or(Error::NotFound)?]
    } else {
        let mut stmt=c.prepare_cached("SELECT id,name,code,category,stock,price,cost,min,image,archived,version,unit FROM pos_products
            WHERE tenant=? AND branch=? AND id>? AND (? OR archived=0) ORDER BY id LIMIT 500")?;
        stmt.query_map(
            params![s.tenant, s.branch, after(v)?, archived],
            product_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };
    if products.is_empty() {
        return Ok(json!({"products":[],"lots":[],"promotions":[]}));
    }
    let start = id(&products[0]["id"])?;
    let end = id(&products.last().ok_or(Error::Internal)?["id"])?;
    let mut available=c.prepare_cached(
        "SELECT coalesce(sum(qty),0)+coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=?3 AND expires IS NULL),0)
         FROM pos_lots WHERE tenant=?1 AND branch=?2 AND product=?3 AND expiry<?4")?;
    let today = day(c)?;
    for product in &mut products {
        if let Some(settings) = retail::settings(c, id(&product["id"])?)? {
            product["retail"] = settings;
        }
        if product["archived"] == true && !archived {
            return Err(Error::NotFound);
        }
        let unavailable: i64 = available.query_row(
            params![s.tenant, s.branch, id(&product["id"])?, today],
            |r| r.get(0),
        )?;
        product["available"] = json!((number(&product["stock"], 0, QTY)? - unavailable).max(0));
    }
    let lots = if !s.can("inventory") {
        vec![]
    } else {
        docs(c,"SELECT json_object('id',id,'productId',product,'code',code,'qty',qty,'expiry',expiry,'cost',cost)
            FROM pos_lots WHERE tenant=? AND branch=? AND product BETWEEN ? AND ? AND id>? AND qty>0 ORDER BY id LIMIT 500",
            params![s.tenant,s.branch,start,end,v.get("afterLot").map(id).transpose()?.unwrap_or(0)])?
    };
    let promotions=docs(c,"SELECT json_object('id',id,'productId',product,'name',name,'min',min,'percent',percent,'start',start,'end',end,
            'active',json(CASE active WHEN 1 THEN 'true' ELSE 'false' END)) FROM pos_promotions
            WHERE tenant=? AND branch=? AND product BETWEEN ? AND ? AND id>? ORDER BY id LIMIT 500",
            params![s.tenant,s.branch,start,end,v.get("afterPromotion").map(id).transpose()?.unwrap_or(0)])?;
    Ok(json!({"products":products,"lots":lots,"promotions":promotions,"after":end}))
}
// Sale-related inventory entries must follow the same visibility boundary
// in both the movement log and the initial branch snapshot.
pub(crate) const MOVEMENT_ACCESS: &str =
    "(? OR m.actor=? OR (m.reason NOT IN ('Venta','Cambio','Apartado','Cancelación de apartado')
     AND m.reason NOT LIKE 'Devolución #%'))";

fn movements(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("inventory")?;
    let changes=docs(c,&format!("SELECT json_patch(json_object('id',m.id,'productId',m.product,'name',p.name,'qty',m.qty,'at',m.at,'actor',m.actor,
        'stock',m.stock,'reason',m.reason,'cost',m.cost,'lotId',m.lot,'waste',m.waste), json_object('unit',p.unit))
        FROM pos_movements m JOIN pos_products p ON p.tenant=m.tenant AND p.branch=m.branch AND p.id=m.product
        WHERE m.tenant=? AND m.branch=? AND m.id>? AND {MOVEMENT_ACCESS} ORDER BY m.id LIMIT 500"),
        params![s.tenant,s.branch,after(v)?,s.can("branchSales"),s.user])?;
    Ok(json!({"changes":changes,"after":changes.last().map(|x|&x["id"])}))
}
fn history(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    if let Some(reference) = v.get("ref") {
        return receipt(c, s, text(reference, 35)?);
    }
    // Keep both branches indexable even for a seller with very few tickets.
    let sales = if s.can("branchSales") {
        docs(
            c,
            &format!("{RECEIPT_SELECT} AND t.id<? ORDER BY t.id DESC LIMIT 100"),
            params![s.tenant, s.branch, before(v)?],
        )?
    } else {
        docs(
            c,
            &format!("{RECEIPT_SELECT} AND t.seller=? AND t.id<? ORDER BY t.id DESC LIMIT 100"),
            params![s.tenant, s.branch, s.user, before(v)?],
        )?
    };
    let mut page = json!({"sales":sales,"before":sales.last().map(|x|&x["id"])});
    if v["export"] == true {
        s.require("export")?;
        let version: i64 = c
            .prepare_cached(
                "SELECT coalesce(max(seq),0) FROM audit_log WHERE tenant=? AND branch=?",
            )?
            .query_row(params![s.tenant, s.branch], |r| r.get(0))?;
        if v.get("before").is_some() && v["version"].as_i64() != Some(version) {
            return Err(Error::Conflict);
        }
        page["version"] = json!(version);
    }
    Ok(page)
}
fn summary(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require_reports()?;
    let from = v
        .get("from")
        .map(|n| number(n, 0, MAX))
        .transpose()?
        .unwrap_or(0);
    let to = v.get("to").map(id).transpose()?.unwrap_or(MAX);
    if to <= from {
        return Err(Error::Invalid);
    }
    let (gross,credited,n):(i64,i64,i64)=c.prepare_cached("SELECT coalesce(sum(total),0),coalesce(sum(credited),0),count(*) FILTER(WHERE total>credited)
        FROM pos_sales WHERE tenant=? AND branch=? AND at>=? AND at<?")?
        .query_row(params![s.tenant,s.branch,from,to],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    if gross > MAX {
        return Err(Error::Invalid);
    }
    let net = gross - credited;
    let (units, grams, milliliters, low): (i64, i64, i64, i64) = c
        .prepare_cached(
            "SELECT coalesce(sum(p.stock) FILTER(WHERE p.unit IS NULL),0),
             coalesce(sum(p.stock) FILTER(WHERE p.unit='kg'),0),
             coalesce(sum(p.stock) FILTER(WHERE p.unit='L'),0),
             count(*) FILTER(WHERE p.stock-coalesce(
               (SELECT sum(l.qty) FROM pos_lots l
                WHERE l.tenant=p.tenant AND l.branch=p.branch AND l.product=p.id AND l.expiry<date('now','localtime')),0)
                -coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)<=p.min)
             FROM pos_products p WHERE p.tenant=? AND p.branch=? AND p.archived=0",
        )?
        .query_row(params![s.tenant, s.branch], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    Ok(
        json!({"gross":gross,"credited":credited,"total":net,"count":n,"average":if n==0{0}else{(net+n/2)/n},
            "units":units,"grams":grams,"milliliters":milliliters,"low":low}),
    )
}

// Every page is generated from a single read snapshot. Refuse to combine
// pages across different revisions of the branch.
fn export(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("export")?;
    if v["kind"] == "inventory" && !(s.can("inventory") || s.can("prices")) {
        return Err(Error::Forbidden);
    }
    let costs = s.can("finance");
    let cursor = after(v)?;
    let limit = v
        .get("limit")
        .map(|n| number(n, 1, 500))
        .transpose()?
        .unwrap_or(100);
    let version: i64 = c
        .prepare_cached("SELECT coalesce(max(seq),0) FROM audit_log WHERE tenant=? AND branch=?")?
        .query_row(params![s.tenant, s.branch], |r| r.get(0))?;
    if cursor > 0 && v["version"].as_i64() != Some(version) {
        return Err(Error::Conflict);
    }
    let (header,sql)=match v["kind"].as_str(){
        Some("inventory")=>(
            if costs {"Código,Producto,Categoría,Costo,Precio,Stock,Mínimo"} else {"Código,Producto,Categoría,Precio,Stock,Mínimo"},
            "SELECT id,code,name,category,cost,price,stock,min,unit FROM pos_products WHERE tenant=? AND branch=? AND id>? AND archived=0 ORDER BY id LIMIT ?"
        ),
        Some("sales")=>(
            "Ticket,Fecha,Caja,Medio,Total original,Devuelto,Neto,Estado,Efectivo neto,Tarjeta neto,Transferencia neto,NFC neto",
            "SELECT id,datetime(at/1000,'unixepoch','localtime'),json_extract(body,'$.box'),json_extract(body,'$.method'),total,credited,
             json_extract(body,'$.payments'),json_extract(body,'$.exchangeOf'),
             EXISTS(SELECT 1 FROM json_each(body,'$.refunds') WHERE json_extract(value,'$.replacement') IS NOT NULL),
             body->>'$.credit.outstanding',body->>'$.credit.waived',
             CASE WHEN body->>'$.method'='Fiado' THEN
               coalesce((SELECT sum(value->>'$.creditReduction') FROM json_each(body,'$.refunds')),0) ELSE 0 END
             FROM pos_sales WHERE tenant=? AND branch=? AND id>? AND (? OR seller=?) ORDER BY id LIMIT ?"
        ),
        _=>return Err(Error::Invalid)
    };
    let mut stmt = c.prepare_cached(sql)?;
    let mut rows = if v["kind"] == "sales" {
        stmt.query(params![
            s.tenant,
            s.branch,
            cursor,
            s.can("branchSales"),
            s.user,
            limit + 1
        ])?
    } else {
        stmt.query(params![s.tenant, s.branch, cursor, limit + 1])?
    };
    let mut csv = if cursor == 0 {
        format!("\u{feff}{header}\r\n")
    } else {
        String::new()
    };
    let mut count = 0;
    let mut last = 0;
    let mut next = None;
    while let Some(row) = rows.next()? {
        if count == limit {
            next = Some(last);
            break;
        }
        last = row.get::<_, i64>(0)?;
        let fields = if v["kind"] == "inventory" {
            let unit: Option<String> = row.get(8)?;
            let display = |n: i64| match &unit {
                None => n.to_string(),
                Some(unit) => format!("{}.{:03} {unit}", n / 1000, n % 1000),
            };
            let mut cells = vec![row.get(1)?, row.get(2)?, row.get(3)?];
            if costs {
                cells.push(pesos(row.get(4)?));
            }
            cells.extend([
                pesos(row.get(5)?),
                display(row.get(6)?),
                display(row.get(7)?),
            ]);
            cells
        } else {
            let total: i64 = row.get(4)?;
            let credited: i64 = row.get(5)?;
            let mut payments: Value = serde_json::from_str(&row.get::<_, String>(6)?)?;
            allocate(&mut payments, credited - row.get::<_, i64>(11)?)?;
            let pending = row.get::<_, Option<i64>>(9)?.unwrap_or(0);
            let waived = row.get::<_, Option<i64>>(10)?.unwrap_or(0);
            let status = match (
                row.get::<_, bool>(8)?,
                total == credited,
                credited > 0,
                row.get::<_, Option<i64>>(7)?,
            ) {
                _ if pending > 0 || waived > 0 => format!(
                    "Fiado pendiente {} / condonado {}",
                    pesos(pending),
                    pesos(waived)
                ),
                (true, true, _, _) => "Con cambio".to_owned(),
                (true, false, _, _) => "Cambio parcial".to_owned(),
                (_, true, _, _) => "Devuelto".to_owned(),
                (_, _, true, _) => "Devolución parcial".to_owned(),
                (_, _, _, Some(old)) => format!("Cambio #{old}"),
                _ => "Pagado".to_owned(),
            };
            let mut cells = vec![
                last.to_string(),
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                pesos(total),
                pesos(credited),
                pesos(total - credited),
                status,
            ];
            cells.extend(METHODS.map(|m| pesos(payments[m].as_i64().unwrap_or(0))));
            cells
        };
        for (index, field) in fields.iter().enumerate() {
            if index > 0 {
                csv.push(',')
            }
            csv.push('"');
            if field
                .trim_start_matches(|ch: char| {
                    ch.is_whitespace() || ch == '\u{feff}' || ch.is_control()
                })
                .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
            {
                csv.push('\'');
            }
            csv.push_str(&field.replace('"', "\"\""));
            csv.push('"');
        }
        csv.push_str("\r\n");
        count += 1;
    }
    Ok(json!({"csv":csv,"rows":count,"after":next,"version":version}))
}
fn pesos(cents: i64) -> String {
    format!("{}.{:02}", cents / 100, cents % 100)
}

#[cfg(test)]
#[path = "sales_tests.rs"]
mod tests;
