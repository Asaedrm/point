//! Branch-scoped purchasing, reservations, after-sales and financial reporting.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    sales,
};
use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    http::Uri,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

type Result<T> = std::result::Result<T, Error>;
const MAX: i64 = 9_007_199_254_740_991;
const METHODS: [&str; 4] = ["Efectivo", "Tarjeta", "Transferencia", "NFC"];

pub fn routes() -> Router<Database> {
    let mut app = Router::new();
    for route in [
        "/suppliers",
        "/purchases",
        "/expenses",
        "/quotes",
        "/layaways",
        "/reviews",
        "/invoices",
        "/policies",
        "/claims",
        "/reward-rule",
        "/gifts",
        "/favorites",
    ] {
        app = app.route(route, get(read).post(write));
    }
    for route in [
        "/finance",
        "/forecast",
        "/reconcile",
        "/overview",
        "/insights",
    ] {
        app = app.route(route, get(read));
    }
    app
}

fn category(uri: &Uri) -> &str {
    uri.path().rsplit('/').next().unwrap_or_default()
}
pub(crate) fn access(s: &Scope, kind: &str, write: bool) -> Result<()> {
    match kind {
        "overview" => s.require_owner(),
        "suppliers" | "purchases" | "expenses" => s.require("finance"),
        "reviews" | "finance" | "forecast" | "reconcile" | "insights" => s.require_reports(),
        "reward-rule" | "policies" if write => s.require("promotions"),
        "reward-rule" | "policies" | "favorites" if !write => Ok(()),
        "favorites" => s.require("favorites"),
        "claims" if s.can("promotions") => Ok(()),
        "claims" | "invoices" | "gifts" | "quotes" | "layaways" => s.require("sell"),
        _ => Err(Error::Forbidden),
    }
}

// Both the paginated API and the offline projection must apply the same
// ownership predicate *before* pagination. An open layaway has no sale yet.
// ?1 tenant, ?2 branch, ?3 kind, ?4 branchSales, ?5 user.
pub(crate) const DOCUMENT_ACCESS: &str = "(?4 OR ?3 NOT IN ('claims','invoices','layaways')
    OR (?3='layaways' AND json_extract(d.body,'$.ticket') IS NULL AND d.status<>'Liquidado')
    OR EXISTS (SELECT 1 FROM pos_sales AS t WHERE t.tenant=?1 AND t.branch=?2
        AND t.id=json_extract(d.body,'$.ticket') AND t.seller=?5))";

#[derive(serde::Deserialize)]
struct Filters {
    id: Option<i64>,
    before: Option<i64>,
    limit: Option<i64>,
    date: Option<String>,
    from: Option<String>,
    to: Option<String>,
    #[serde(rename = "box")]
    till: Option<String>,
    days: Option<i64>,
    kind: Option<String>,
    period: Option<String>,
    #[serde(rename = "productId")]
    product: Option<i64>,
}
async fn read(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    uri: Uri,
    Query(q): Query<Filters>,
) -> Result<Json<Value>> {
    db.read
        .run(move |conn| {
            let kind = category(&uri);
            access(&s, kind, false)?;
            let tx = conn.unchecked_transaction()?;
            let conn = &*tx;
            let date = local_date(conn, 0)?;
            let day = q.date.as_deref().unwrap_or(&date);
            let result = match kind {
                "finance" => finance(
                    conn,
                    &s,
                    q.from.as_deref().unwrap_or(day),
                    q.to.as_deref().unwrap_or(day),
                )?,
                "forecast" => forecast(conn, &s, q.days.unwrap_or(7))?,
                "reconcile" => {
                    let mut balance = reconcile(conn, &s, day, q.till.as_deref())?;
                    balance["today"] = json!(date);
                    balance["todayEnd"] = json!(midnight(conn, &date, 1)?);
                    balance
                }
                "overview" => overview(conn, &s, &date)?,
                "insights" => insights(conn, &s, &q, &date)?,
                "reward-rule" => rule(conn, &s)?,
                _ => documents(conn, &s, kind, &q)?,
            };
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

fn documents(conn: &Connection, s: &Scope, kind: &str, q: &Filters) -> Result<Value> {
    if let Some(id) = q.id {
        Ok(public_doc(load(conn, s, kind, id)?, s))
    } else {
        let before = q.before.unwrap_or(MAX);
        let limit = q.limit.unwrap_or(50);
        if !(1..=100).contains(&limit) || before <= 0 {
            return Err(Error::Invalid);
        }
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT body FROM op_documents d WHERE tenant=?1 AND branch=?2 AND kind=?3
                        AND {DOCUMENT_ACCESS} AND id<?6 ORDER BY id DESC LIMIT ?7"
        ))?;
        let mut items = vec![];
        let mut rows = stmt.query(params![
            s.tenant,
            s.branch,
            kind,
            s.can("branchSales"),
            s.user,
            before,
            limit
        ])?;
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            let text: String = row.get(0)?;
            bytes += text.len();
            if bytes > 2 * 1024 * 1024 && !items.is_empty() {
                break;
            }
            items.push(public_doc(serde_json::from_str(&text)?, s));
        }
        Ok(json!({"items":items, "before":items.last().map(|doc|&doc["id"])}))
    }
}

async fn write(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    uri: Uri,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    db.write
        .run(move |conn| execute(conn, &s, category(&uri), &data))
        .await
}

fn execute(conn: &Connection, s: &Scope, kind: &str, data: &Value) -> Result<Json<Value>> {
    access(s, kind, true)?;
    let request = text(data, "requestId", 100)?;
    if request.len() < 8
        || !request
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_'))
    {
        return Err(Error::Invalid);
    }
    let hash: [u8; 32] =
        Sha256::digest(serde_json::to_vec(&json!([kind, s.scope_digest(), data]))?).into();
    let prior=conn.prepare_cached("SELECT digest,result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=?")?
            .query_row(params![s.tenant,s.branch,s.user,request], |r| Ok((r.get::<_,Vec<u8>>(0)?, r.get::<_,String>(1)?))).optional()?;
    if let Some((digest, result)) = prior {
        if digest != hash {
            return Err(Error::Conflict);
        }
        let cached: Value = serde_json::from_str(&result)?;
        if !s.can("branchSales")
            && let Some(ticket) = cached["ticket"].as_i64()
        {
            sale(conn, s, ticket)?;
        }
        return Ok(Json(public_doc(cached, s)));
    }
    // LAN fences new writes. A lost receipt for an already committed debit
    // must remain retrievable even if the branch has since opened a shift.
    if matches!(
        kind,
        "purchases" | "layaways" | "gifts" | "policies" | "reward-rule"
    ) {
        sales::lan::guard(conn, &s.tenant, &s.branch)?;
    }
    let doc = match kind {
        "suppliers" => supplier(conn, s, data)?,
        "purchases" => purchase(conn, s, data)?,
        "expenses" => expense(data)?,
        "quotes" => quote(conn, s, data)?,
        "layaways" => layaway(conn, s, data)?,
        "reviews" => review(conn, s, data)?,
        "invoices" => invoice(conn, s, data)?,
        "policies" => policy(conn, s, data)?,
        "claims" => claim(conn, s, data)?,
        "reward-rule" => reward_rule(conn, s, data)?,
        "gifts" => gift(conn, s, data)?,
        "favorites" => favorite(conn, s, data)?,
        _ => return Err(Error::NotFound),
    };
    let result = if kind == "policies" && doc["days"] == 0 {
        // Already issued receipts keep their original warranty terms.
        conn.prepare_cached(
            "DELETE FROM op_documents WHERE tenant=? AND branch=? AND kind='policies' AND id=?",
        )?
        .execute(params![s.tenant, s.branch, positive(&doc, "id")?])?;
        doc
    } else {
        save(conn, s, kind, doc)?
    };
    let id = result["id"].to_string();
    s.audit(conn, kind, &id)?;
    let public = public_doc(result, s);
    conn.prepare_cached("INSERT INTO pos_requests VALUES(?,?,?,?,?,?,?,?)")?
        .execute(params![
            s.tenant,
            s.branch,
            s.user,
            request,
            kind,
            hash,
            public.to_string(),
            now_ms()
        ])?;
    Ok(Json(public))
}

fn public_doc(mut doc: Value, s: &Scope) -> Value {
    if let Some(obj) = doc.as_object_mut() {
        obj.remove("walletToken");
    }
    if let Some(lines) = doc.get_mut("lines").and_then(Value::as_array_mut) {
        for line in lines {
            if let Some(obj) = line.as_object_mut() {
                obj.remove("allocations");
                if !s.can("finance") {
                    obj.remove("cost");
                }
            }
        }
    }
    if !s.can("finance")
        && let Some(obj) = doc.as_object_mut()
    {
        obj.remove("cost");
    }
    doc
}

pub(crate) fn load(conn: &Connection, s: &Scope, kind: &str, id: i64) -> Result<Value> {
    let body: String = conn
        .prepare_cached(&format!(
            "SELECT body FROM op_documents d WHERE tenant=?1 AND branch=?2 AND kind=?3
                AND {DOCUMENT_ACCESS} AND id=?6"
        ))?
        .query_row(
            params![s.tenant, s.branch, kind, s.can("branchSales"), s.user, id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(serde_json::from_str(&body)?)
}

fn next_id(conn: &Connection, s: &Scope, kind: &str) -> Result<i64> {
    Ok(conn
        .prepare_cached(
            "SELECT coalesce(max(id),0)+1 FROM op_documents WHERE tenant=? AND branch=? AND kind=?",
        )?
        .query_row(params![s.tenant, s.branch, kind], |r| r.get(0))?)
}

pub(crate) fn save(conn: &Connection, s: &Scope, kind: &str, mut doc: Value) -> Result<Value> {
    if doc["id"].is_null() {
        doc["id"] = json!(next_id(conn, s, kind)?);
    }
    if doc["at"].is_null() {
        doc["at"] = json!(now_ms());
    }
    let body = serde_json::to_string(&doc)?;
    if body.len() > 512 * 1024
        || (kind == "layaways" && doc["status"] == "Activo" && body.len() > 500 * 1024)
    {
        return Err(Error::Full);
    }
    conn.prepare_cached(
        "INSERT INTO op_documents(tenant,branch,kind,id,at,body) VALUES(?,?,?,?,?,?)
       ON CONFLICT(tenant,branch,kind,id) DO UPDATE SET body=excluded.body, at=excluded.at",
    )?
    .execute(params![
        s.tenant,
        s.branch,
        kind,
        positive(&doc, "id")?,
        positive(&doc, "at")?,
        body
    ])?;
    Ok(doc)
}

fn text<'a>(v: &'a Value, field: &str, max: usize) -> Result<&'a str> {
    v[field]
        .as_str()
        .map(str::trim)
        .filter(|v| {
            !v.is_empty() && v.encode_utf16().count() <= max && !v.chars().any(char::is_control)
        })
        .ok_or(Error::Invalid)
}
fn positive(v: &Value, field: &str) -> Result<i64> {
    v[field]
        .as_i64()
        .filter(|n| (1..=MAX).contains(n))
        .ok_or(Error::Invalid)
}
fn lines(v: &Value) -> Result<&[Value]> {
    v["lines"]
        .as_array()
        .filter(|a| (1..=500).contains(&a.len()))
        .map(Vec::as_slice)
        .ok_or(Error::Invalid)
}
fn money(n: i64) -> Result<i64> {
    if !(-MAX..=MAX).contains(&n) {
        return Err(Error::Invalid);
    }
    Ok(n)
}
fn local_date(conn: &Connection, offset: i64) -> Result<String> {
    Ok(conn.query_row(
        "SELECT date('now','localtime',? || ' days')",
        [offset],
        |r| r.get(0),
    )?)
}
fn midnight(conn: &Connection, date: &str, shift: i64) -> Result<i64> {
    if date.len() != 10 || !date.bytes().all(|c| c.is_ascii_digit() || c == b'-') {
        return Err(Error::Invalid);
    }
    conn.query_row(
        "SELECT CASE WHEN date(?1,'+0 days')=?1 THEN unixepoch(?1,?2||' days','utc') * 1000 END",
        params![date, shift],
        |r| r.get::<_, Option<i64>>(0),
    )?
    .ok_or(Error::Invalid)
}
fn product(conn: &Connection, s: &Scope, id: i64) -> Result<(String, i64, Option<String>)> {
    conn.prepare_cached("SELECT name,cost,unit FROM pos_products WHERE tenant=? AND branch=? AND id=? AND archived=0")?
        .query_row(params![s.tenant,s.branch,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or(Error::NotFound)
}
fn sale(conn: &Connection, s: &Scope, id: i64) -> Result<Value> {
    let raw: String = conn
        .prepare_cached(
            "SELECT body FROM pos_sales WHERE tenant=? AND branch=? AND id=? AND (? OR seller=?)",
        )?
        .query_row(
            params![s.tenant, s.branch, id, s.can("branchSales"), s.user],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(serde_json::from_str(&raw)?)
}

fn supplier(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let name = text(data, "name", 80)?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let phone = data
        .get("phone")
        .map(Value::as_str)
        .unwrap_or(Some(""))
        .ok_or(Error::Invalid)?
        .trim();
    if !phone.is_empty()
        && (phone.len() > 40
            || !(7..=15).contains(&phone.bytes().filter(u8::is_ascii_digit).count())
            || !phone
                .trim_start_matches('+')
                .bytes()
                .all(|ch| ch.is_ascii_digit() || b"() .-".contains(&ch))
            || phone.starts_with("++"))
    {
        return Err(Error::Invalid);
    }
    let mut stmt=conn.prepare_cached("SELECT json_extract(body,'$.name') FROM op_documents WHERE tenant=? AND branch=? AND kind='suppliers'")?;
    let normalized = name.to_lowercase();
    for other in stmt.query_map(params![s.tenant, s.branch], |r| r.get::<_, String>(0))? {
        if other?.to_lowercase() == normalized {
            return Err(Error::Conflict);
        }
    }
    Ok(json!({"name":name,"phone":phone}))
}

pub(crate) fn purchase(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    if data.get("id").is_some() {
        let id = positive(data, "id")?;
        let mut doc = load(conn, s, "purchases", id)?;
        // A whole-order legacy receive would duplicate partial stock and bypass payables.
        if doc["status"] != "Pendiente" || doc.get("version").is_some() {
            return Err(Error::Conflict);
        }
        doc["status"] = match text(data, "action", 10)? {
            "cancel" => json!("Cancelado"),
            "receive" => {
                s.require("inventory")?;
                let reason = format!("Compra #{id}");
                for line in lines(&doc)? {
                    sales::receive_stock(
                        conn,
                        s,
                        positive(line, "id")?,
                        positive(line, "qty")?,
                        positive(line, "cost")?,
                        &reason,
                    )?;
                }
                json!("Recibido")
            }
            _ => return Err(Error::Invalid),
        };
        doc["closed"] = json!(now_ms());
        return Ok(doc);
    }
    s.require("inventory")?;
    let supplier_id = positive(data, "supplierId")?;
    let supplier = load(conn, s, "suppliers", supplier_id)?;
    let mut seen = HashSet::new();
    let mut items = vec![];
    let mut total = 0;
    for line in lines(data)? {
        let id = positive(line, "id")?;
        let qty = positive(line, "qty")?;
        let cost = positive(line, "cost")?;
        if !seen.insert(id) || qty > 999999 || cost > 99_999_999_999 {
            return Err(Error::Invalid);
        }
        let (name, _, unit) = product(conn, s, id)?;
        if line["unit"] != json!(unit) {
            return Err(Error::Conflict);
        }
        total = money(total + sales::line_amount(cost, qty, unit.as_deref())?)?;
        items.push(sales::with_unit(
            json!({"id":id,"name":name,"qty":qty,"cost":cost}),
            unit,
        ));
    }
    Ok(
        json!({"supplierId":supplier_id,"supplier":supplier["name"],"status":"Pendiente","total":total,"lines":items}),
    )
}

pub(crate) fn cash_expense(c: &Connection, s: &Scope, v: &Value, at: i64) -> Result<i64> {
    s.require("finance")?;
    let mut item = expense(v)?;
    item["source"] = json!("Caja");
    item["box"] = v["box"].clone();
    item["shiftId"] = v["shiftId"].clone();
    item["actor"] = json!(s.user);
    item["at"] = json!(at);
    let doc = save(c, s, "expenses", item)?;
    let id = positive(&doc, "id")?;
    s.audit(c, "expenses", &id.to_string())?;
    Ok(id)
}
fn expense(data: &Value) -> Result<Value> {
    let category = text(data, "category", 20)?;
    if !matches!(
        category,
        "Servicios" | "Transporte" | "Renta" | "Nómina" | "Insumos" | "Otros"
    ) {
        return Err(Error::Invalid);
    }
    Ok(
        json!({"category":category,"amount":positive(data,"amount")?,"concept":text(data,"concept",100)?}),
    )
}

fn favorite(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let id = positive(data, "productId")?;
    product(conn, s, id)?;
    let active = data["active"].as_bool().ok_or(Error::Invalid)?;
    Ok(json!({"id":id,"productId":id,"active":active}))
}

fn customer_lines(doc: &mut Value) -> Result<()> {
    for item in doc["lines"].as_array_mut().ok_or(Error::Internal)? {
        item.as_object_mut().ok_or(Error::Internal)?.retain(|k, _| {
            matches!(
                k.as_str(),
                "id" | "name" | "qty" | "price" | "promotion" | "regularPrice" | "unit"
            )
        });
    }
    Ok(())
}
fn quote(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    if data.get("id").is_some() {
        let mut doc = load(conn, s, "quotes", positive(data, "id")?)?;
        if text(data, "action", 8)? != "load"
            || doc["until"].as_str().ok_or(Error::Internal)? < local_date(conn, 0)?.as_str()
        {
            return Err(Error::Conflict);
        }
        let current = sales::available_quote(conn, s, &doc["lines"])?;
        if current["total"] != doc["total"] {
            return Err(Error::Conflict);
        }
        doc["loaded"] = json!(now_ms());
        return Ok(doc);
    }
    let days = positive(data, "days")?;
    if days > 30 {
        return Err(Error::Invalid);
    }
    let mut doc = sales::available_quote(conn, s, &data["lines"])?;
    customer_lines(&mut doc)?;
    doc["until"] = json!(local_date(conn, days)?);
    doc["shop"] = json!(branch_name(conn, s)?);
    Ok(doc)
}
fn branch_name(conn: &Connection, s: &Scope) -> Result<String> {
    conn.query_row(
        "SELECT name FROM branches WHERE tenant=? AND id=?",
        params![s.tenant, s.branch],
        |r| r.get(0),
    )
    .optional()?
    .ok_or(Error::NotFound)
}

fn layaway(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let till = text(data, "box", 100)?;
    let now = now_ms();
    let today = local_date(conn, 0)?;
    let (mut doc, payment, complete) = if data.get("id").is_some() {
        let id = positive(data, "id")?;
        let mut doc = load(conn, s, "layaways", id)?;
        if doc["status"] != "Activo" {
            return Err(Error::Conflict);
        }
        let paid = positive(&doc, "paid")?;
        // A second till can turn a stale partial payment into a settlement
        // or increase the refund after a cancellation was reviewed offline.
        // Commands queued before this field was introduced remain replayable.
        if data.get("expectedPaid").is_some() && positive(data, "expectedPaid")? != paid {
            return Err(Error::Conflict);
        }
        match text(data, "action", 8)? {
            "cancel" => {
                s.require("refunds")?;
                sales::restore(conn, s, &doc["lines"])?;
                doc["status"] = json!("Cancelado");
                (doc, -paid, false)
            }
            "pay" => {
                let amount = positive(data, "amount")?;
                let balance = positive(&doc, "total")? - paid;
                if amount > balance
                    || lines(&doc)?.iter().any(|line| {
                        line["allocations"].as_array().is_some_and(|lots| {
                            lots.iter().any(|lot| {
                                lot["expiry"]
                                    .as_str()
                                    .is_some_and(|expiry| expiry < today.as_str())
                            })
                        })
                    })
                {
                    return Err(Error::Conflict);
                }
                if amount == balance {
                    let ticket =
                        sales::finish_layaway(conn, s, till, &doc, id, paid, data.get("ref"))?;
                    doc["ticket"] = ticket["id"].clone();
                    doc["status"] = json!("Liquidado");
                }
                (doc, amount, amount == balance)
            }
            _ => return Err(Error::Invalid),
        }
    } else {
        let due = text(data, "due", 10)?;
        midnight(conn, due, 0)?;
        let deposit = positive(data, "deposit")?;
        if due < today.as_str() {
            return Err(Error::Invalid);
        }
        let mut doc = sales::reserve(conn, s, &data["lines"], due)?;
        if deposit >= positive(&doc, "total")? {
            return Err(Error::Invalid);
        }
        doc["status"] = json!("Activo");
        doc["paid"] = json!(0);
        doc["due"] = json!(due);
        doc["payments"] = json!([]);
        if data.get("walletToken").is_some() {
            let token = text(data, "walletToken", 64)?;
            if !crate::catalog::valid_id(token) {
                return Err(Error::Invalid);
            }
            crate::wallet::balance_for_merchant(conn, &s.merchant(conn)?, token)?;
            crate::wallet::require_personal_link(conn, &s.merchant(conn)?, token)?;
            doc["walletToken"] = json!(token);
        }
        (doc, deposit, false)
    };
    sales::require_shift(conn, s, till, data)?;
    sales::apply_cash(conn, s, till, payment)?;
    if !complete {
        receipt(conn, s, now, till, [payment, 0, 0, 0], payment < 0)?;
    }
    doc["paid"] = json!(doc["paid"].as_i64().ok_or(Error::Internal)? + payment);
    doc["payments"]
        .as_array_mut()
        .ok_or(Error::Internal)?
        .push(json!({"amount":payment,"box":till,"at":now}));
    if doc["status"] != "Activo" {
        doc.as_object_mut()
            .ok_or(Error::Internal)?
            .remove("walletToken");
    }
    Ok(doc)
}

fn invoice(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let ticket = positive(data, "ticket")?;
    let sale = sale(conn, s, ticket)?;
    let exists=conn.prepare_cached("SELECT 1 FROM op_documents WHERE tenant=? AND branch=? AND kind='invoices' AND json_extract(body,'$.ticket')=?")?
        .exists(params![s.tenant,s.branch,ticket])?;
    if exists {
        return Err(Error::Conflict);
    }
    let total = positive(&sale, "total")?
        - sale["refunds"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| r["total"].as_i64().unwrap_or(0))
            .sum::<i64>();
    if total <= 0
        || sale
            .get("returned")
            .is_some_and(|r| r.as_i64().is_some_and(|t| t > 0) || r.as_bool() == Some(true))
    {
        return Err(Error::Conflict);
    }
    // The receiver form stays on the device and never enters the register.
    Ok(json!({"ticket":ticket,"total":total}))
}
fn policy(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let id = positive(data, "productId")?;
    product(conn, s, id)?;
    if data["days"] == 0 {
        return Ok(json!({"id":id,"productId":id,"days":0}));
    }
    let days = positive(data, "days")?;
    if days > 1095 {
        return Err(Error::Invalid);
    }
    Ok(json!({"id":id,"productId":id,"days":days,"terms":text(data,"terms",160)?}))
}
fn reward_rule(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let step = positive(data, "step")?;
    let threshold = positive(data, "threshold")?;
    let active = data["active"].as_bool().ok_or(Error::Invalid)?;
    let gift = positive(data, "gift")?;
    if step > 99999999 || threshold > 999999 {
        return Err(Error::Invalid);
    }
    if product(conn, s, gift)?.2.is_some() {
        // Reward redemption currently dispenses exactly one piece.
        return Err(Error::Invalid);
    }
    Ok(
        json!({"id":1,"active":active,"step":step,"threshold":threshold,"gift":gift,
        "version": uuid::Uuid::new_v4().simple().to_string()}),
    )
}
fn rule(conn: &Connection, s: &Scope) -> Result<Value> {
    match load(conn, s, "reward-rule", 1) {
        Err(Error::NotFound) => Ok(json!({"active":false})),
        other => other,
    }
}
fn gift(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let rule = rule(conn, s)?;
    if rule["active"] != true {
        return Err(Error::Conflict);
    }
    let id = positive(&rule, "gift")?;
    let points = positive(&rule, "threshold")?;
    // Reconfirm even an A -> B -> A change. Older stored rules have no
    // revision, but an old request with no explicit expectation is unsafe.
    let version = rule["version"].as_str().unwrap_or("legacy");
    if data["productId"] != id || data["points"] != points || data["ruleVersion"] != version {
        return Err(Error::Conflict);
    }
    let (name, cost, _) = product(conn, s, id)?;
    let token = text(data, "token", 64)?;
    let key = uuid::Uuid::new_v4().simple().to_string();
    let balance = crate::wallet::redeem_for_merchant(
        conn,
        &s.merchant(conn)?,
        token,
        &key,
        points,
        &name,
        &branch_name(conn, s)?,
    )?
    .ok_or(Error::Conflict)?;
    let draft = json!([{"id":id,"qty":1}]);
    let current = sales::available_quote(conn, s, &draft)?;
    sales::reserve_gift(conn, s, &current["lines"])?;
    Ok(
        json!({"productId":id,"product":name,"cost":cost,"points":points,"balance":balance,"redemption":key,"ruleVersion":version}),
    )
}

pub(crate) fn receipt(
    conn: &Connection,
    s: &Scope,
    at: i64,
    till: &str,
    parts: [i64; 4],
    refund: bool,
) -> Result<()> {
    sales::cash::flow(conn, s, at, till, 0, parts.iter().sum(), parts[0])?;
    conn.prepare_cached("INSERT INTO op_receipts VALUES(?,?,?,?,?,?,?,?,?)")?
        .execute(params![
            s.tenant, s.branch, at, till, parts[0], parts[1], parts[2], parts[3], refund
        ])?;
    Ok(())
}
fn record_payment(conn: &Connection, s: &Scope, doc: &Value, refund: bool) -> Result<()> {
    let mut parts = [0; 4];
    for (i, method) in METHODS.iter().enumerate() {
        let amount = doc["payments"]
            .get(*method)
            .map(|v| v.as_i64().ok_or(Error::Invalid))
            .transpose()?
            .unwrap_or(0);
        if !(0..=MAX).contains(&amount) {
            return Err(Error::Invalid);
        }
        parts[i] = amount;
    }
    let deferred = if refund {
        doc.get("creditReduction")
    } else {
        doc.get("credit").and_then(|credit| credit.get("original"))
    }
    .and_then(Value::as_i64)
    .unwrap_or(0);
    if parts.iter().sum::<i64>() + deferred != positive(doc, "total")? {
        return Err(Error::Conflict);
    }
    if deferred > 0 && parts == [0; 4] {
        return Ok(());
    }
    if refund {
        parts = parts.map(|p| -p);
    } else {
        let prior = doc["deposit"].as_i64().unwrap_or(0);
        if !(0..=parts[0]).contains(&prior) {
            return Err(Error::Conflict);
        }
        parts[0] -= prior;
    }
    receipt(
        conn,
        s,
        positive(doc, "at")?,
        text(doc, "box", 100)?,
        parts,
        refund,
    )
}

// Use the store's calendar, including offset changes between purchase and
// expiration. Keep the date for display and the inclusive instant for checks.
fn warranty_end(conn: &Connection, at: i64, days: i64) -> Result<(String, i64)> {
    Ok(conn
        .prepare_cached(
            "SELECT end_day,unixepoch(end_day,'+1 day','utc')*1000-1 FROM
             (SELECT date(?1/1000,'unixepoch','localtime',?2||' days') AS end_day)",
        )?
        .query_row(params![at, days], |r| Ok((r.get(0)?, r.get(1)?)))?)
}

// Called within the sales savepoint. Terms and costs are immutable after checkout.
pub fn stamp(conn: &Connection, s: &Scope, sale: &mut Value) -> Result<()> {
    let r = rule(conn, s)?;
    if r["active"] == true && sale.get("credit").is_none() {
        sale["rewardStep"] = r["step"].clone();
    }
    let ticket = positive(sale, "id")?;
    let at = positive(sale, "at")?;
    let mut policies = conn.prepare_cached(
        "SELECT body FROM op_documents WHERE tenant=? AND branch=? AND kind='policies' AND id=?",
    )?;
    let mut insert=conn.prepare_cached(
        "INSERT INTO op_net_lines(tenant,branch,ticket,at,product,name,qty,price,cost) VALUES(?,?,?,?,?,?,?,?,?)")?;
    for line in sale["lines"].as_array_mut().ok_or(Error::Invalid)? {
        let id = positive(line, "id")?;
        let policy: Option<String> = policies
            .query_row(params![s.tenant, s.branch, id], |r| r.get(0))
            .optional()?;
        if let Some(raw) = policy {
            let policy: Value = serde_json::from_str(&raw)?;
            let (date, until) = warranty_end(conn, at, positive(&policy, "days")?)?;
            line["warrantyDays"] = policy["days"].clone();
            line["warrantyTerms"] = policy["terms"].clone();
            line["warrantyUntil"] = json!(until);
            line["warrantyDate"] = json!(date);
        }
        let cost = line["cost"]
            .as_i64()
            .filter(|c| *c >= 0)
            .ok_or(Error::Internal)?;
        let qty = positive(line, "qty")?;
        sales::line_amount(cost, qty, line["unit"].as_str())?;
        insert.execute(params![
            s.tenant,
            s.branch,
            ticket,
            at,
            id,
            text(line, "name", crate::catalog::PRODUCT_NAME_MAX)?,
            qty,
            positive(line, "price")?,
            cost
        ])?;
    }
    record_payment(conn, s, sale, false)
}

// Process only the refund appended by this transaction. Each reversal affects
// original-date revenue, while its actual payment belongs to today's drawer.
pub fn returned(conn: &Connection, s: &Scope, sale: &Value) -> Result<()> {
    let ticket = positive(sale, "id")?;
    let refund = sale["refunds"]
        .as_array()
        .and_then(|a| a.last())
        .ok_or(Error::Internal)?;
    let mut update=conn.prepare_cached(
        "UPDATE op_net_lines SET qty=qty-?1 WHERE tenant=?2 AND branch=?3 AND ticket=?4 AND product=?5 AND qty>=?1 RETURNING qty")?;
    for line in lines(refund)? {
        let product = positive(line, "id")?;
        let remaining: i64 = update
            .query_row(
                params![positive(line, "qty")?, s.tenant, s.branch, ticket, product],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Conflict)?;
        if remaining == 0 {
            conn.prepare_cached(
                "UPDATE op_documents SET body=json_set(body,'$.status','Producto devuelto','$.closed',?)
                 WHERE tenant=? AND branch=? AND kind='claims' AND status='En revisión'
                 AND json_extract(body,'$.ticket')=? AND json_extract(body,'$.productId')=?")?
                .execute(params![now_ms(),s.tenant,s.branch,ticket,product])?;
        }
    }
    record_payment(conn, s, refund, true)
}

fn covered_quantity(conn: &Connection, s: &Scope, ticket: i64, product: i64) -> Result<i64> {
    Ok(conn
        .prepare_cached(
            "SELECT qty FROM op_net_lines WHERE tenant=? AND branch=? AND ticket=? AND product=?",
        )?
        .query_row(params![s.tenant, s.branch, ticket, product], |r| r.get(0))
        .optional()?
        .unwrap_or(0))
}

fn claim(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    if data.get("id").is_some() {
        s.require("promotions")?;
        let mut prior = load(conn, s, "claims", positive(data, "id")?)?;
        if prior["status"] != "En revisión" {
            return Err(Error::Conflict);
        }
        let accept = data["accept"].as_bool().ok_or(Error::Invalid)?;
        if accept
            && covered_quantity(
                conn,
                s,
                positive(&prior, "ticket")?,
                positive(&prior, "productId")?,
            )? == 0
        {
            return Err(Error::Conflict);
        }
        prior["status"] = json!(if accept { "Aceptada" } else { "Rechazada" });
        prior["closed"] = json!(now_ms());
        return Ok(prior);
    }
    s.require("sell")?;
    let ticket = positive(data, "ticket")?;
    let pid = positive(data, "productId")?;
    let reason = text(data, "reason", 50)?;
    if !matches!(
        reason,
        "Falla de funcionamiento"
            | "Defecto de fabricación"
            | "Accesorio faltante"
            | "Producto dañado"
    ) {
        return Err(Error::Invalid);
    }
    let sale = sale(conn, s, ticket)?;
    let item = lines(&sale)?
        .iter()
        .find(|i| i["id"] == pid)
        .ok_or(Error::NotFound)?;
    let days = positive(item, "warrantyDays")?;
    let expires = match item.get("warrantyUntil") {
        Some(_) => positive(item, "warrantyUntil")?,
        None => warranty_end(conn, positive(&sale, "at")?, days)?.1,
    };
    if expires<now_ms() || covered_quantity(conn,s,ticket,pid)?==0 ||
        conn.prepare_cached("SELECT 1 FROM op_documents WHERE tenant=? AND branch=? AND kind='claims' AND status='En revisión'
            AND json_extract(body,'$.ticket')=? AND json_extract(body,'$.productId')=?")?
            .exists(params![s.tenant,s.branch,ticket,pid])? {return Err(Error::Conflict);}
    Ok(
        json!({"ticket":ticket,"productId":pid,"name":item["name"],"reason":reason,"status":"En revisión","expires":expires,"terms":item["warrantyTerms"]}),
    )
}

fn reconcile(conn: &Connection, s: &Scope, date: &str, filter: Option<&str>) -> Result<Value> {
    let start = midnight(conn, date, 0)?;
    let end = midnight(conn, date, 1)?;
    if start > now_ms() {
        return Err(Error::Invalid);
    }
    let till = filter.unwrap_or_default();
    if !till.is_empty()
        && !conn
            .prepare_cached("SELECT 1 FROM pos_tills WHERE tenant=? AND branch=? AND name=?")?
            .exists(params![s.tenant, s.branch, till])?
    {
        return Err(Error::NotFound);
    }
    let (parts,charges,credits)=conn.prepare_cached(
        "SELECT coalesce(sum(cash),0),coalesce(sum(card),0),coalesce(sum(transfer),0),coalesce(sum(nfc),0),
         count(*) FILTER(WHERE refund=0),count(*) FILTER(WHERE refund=1)
         FROM op_receipts WHERE tenant=?1 AND branch=?2 AND at>=?3 AND at<?4 AND (?5='' OR box=?5)")?
        .query_row(params![s.tenant,s.branch,start,end,till],|r|Ok((
            [r.get::<_,i64>(0)?,r.get(1)?,r.get(2)?,r.get(3)?],r.get::<_,i64>(4)?,r.get::<_,i64>(5)?)))?;
    let mut expected = json!({});
    for (method, value) in METHODS.into_iter().zip(parts) {
        expected[method] = json!(money(value)?);
    }
    Ok(json!({"date":date,"box":till,"expected":expected,"charges":charges,"credits":credits}))
}

fn review(conn: &Connection, s: &Scope, data: &Value) -> Result<Value> {
    let date = text(data, "date", 10)?;
    let till = match data.get("box") {
        None => None,
        Some(Value::String(name)) => Some(name.as_str()),
        _ => return Err(Error::Invalid),
    };
    let mut report = reconcile(conn, s, date, till)?;
    // An intervening sale must not silently turn a copied balance into a shortage.
    if data["expected"] != report["expected"] {
        return Err(Error::Conflict);
    }
    let mut actual = json!({});
    let mut difference = json!({});
    for method in METHODS {
        let n = money(data["actual"][method].as_i64().ok_or(Error::Invalid)?)?;
        actual[method] = json!(n);
        difference[method] = json!(money(
            n - report["expected"][method].as_i64().ok_or(Error::Internal)?
        )?);
    }
    report["actual"] = actual;
    report["difference"] = difference;
    Ok(report)
}

fn finance(conn: &Connection, s: &Scope, from: &str, to: &str) -> Result<Value> {
    let start = midnight(conn, from, 0)?;
    let end = midnight(conn, to, 1)?;
    if end <= start || end - start > 367 * 86_400_000 {
        return Err(Error::Invalid);
    }
    let (revenue, cost, count): (i64, i64, i64) = conn
        .prepare_cached(
            "SELECT coalesce(sum(coalesce((SELECT amount FROM retail_net WHERE ticket=n.ticket AND product=n.product),
                CASE WHEN p.unit IS NULL THEN n.price*n.qty ELSE (n.price*n.qty+500)/1000 END)),0),
                coalesce(sum(CASE WHEN p.unit IS NULL THEN n.cost*n.qty ELSE (n.cost*n.qty+500)/1000 END),0),
                count(DISTINCT n.ticket)
             FROM op_net_lines n JOIN pos_products p ON p.id=n.product AND p.tenant=n.tenant AND p.branch=n.branch
             WHERE n.tenant=? AND n.branch=? AND n.at>=? AND n.at<? AND n.qty>0",
        )?
        .query_row(params![s.tenant, s.branch, start, end], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    let (spending,rewards):(i64,i64)=conn.prepare_cached(
        "SELECT coalesce(sum(json_extract(body,'$.amount')) FILTER(WHERE kind='expenses'),0),
         coalesce(sum(json_extract(body,'$.cost')) FILTER(WHERE kind='gifts'),0)
         FROM op_documents WHERE tenant=? AND branch=? AND kind IN ('expenses','gifts') AND at>=? AND at<?")?
        .query_row(params![s.tenant,s.branch,start,end],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let waste:i64=conn.prepare_cached(
        "SELECT coalesce(sum(CASE WHEN p.unit IS NULL THEN -m.qty*m.cost ELSE (-m.qty*m.cost+500)/1000 END),0)
         FROM pos_movements m JOIN pos_products p ON p.id=m.product AND p.tenant=m.tenant AND p.branch=m.branch
         WHERE m.tenant=? AND m.branch=? AND m.waste=1 AND m.at>=? AND m.at<?")?
        .query_row(params![s.tenant,s.branch,start,end],|r|r.get(0))?;
    let profit =
        money(money(revenue)? - money(cost)? - money(spending)? - money(waste)? - money(rewards)?)?;
    let mut stmt=conn.prepare_cached(
        "SELECT n.product,max(n.name),sum(n.qty) AS sold,p.unit
         FROM op_net_lines n JOIN pos_products p ON p.id=n.product AND p.tenant=n.tenant AND p.branch=n.branch
         WHERE n.tenant=? AND n.branch=? AND n.at>=? AND n.at<? AND n.qty>0
         GROUP BY n.product ORDER BY sold / iif(p.unit IS NULL,1,1000.0) DESC,n.product LIMIT 20")?;
    let top = stmt
        .query_map(params![s.tenant, s.branch, start, end], |r| {
            Ok(sales::with_unit(
                json!({"id":r.get::<_,i64>(0)?,
        "name":r.get::<_,String>(1)?,"qty":r.get::<_,i64>(2)?}),
                r.get(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let margin = (revenue > 0).then(|| profit as f64 * 100.0 / revenue as f64);
    Ok(
        json!({"from":from,"to":to,"start":start,"end":end,"count":count,"revenue":revenue,"cost":cost,"spending":spending,"waste":waste,"rewards":rewards,
        "profit":profit,"margin":margin,"top":top}),
    )
}

fn forecast(conn: &Connection, s: &Scope, horizon: i64) -> Result<Value> {
    if !matches!(horizon, 7 | 14 | 30) {
        return Err(Error::Invalid);
    }
    let today = local_date(conn, 0)?;
    let start = midnight(conn, &today, -13)?;
    let end = midnight(conn, &today, 1)?;
    let mut stmt=conn.prepare_cached(
        "WITH sold AS (
           SELECT product,sum(qty) AS units FROM op_net_lines
           WHERE tenant=?1 AND branch=?2 AND at>=?3 AND at<?4 GROUP BY product
         ), pending AS (
           SELECT json_extract(l.value,'$.id') AS product,sum(coalesce(l.value->>'pending',l.value->>'qty')) AS units
           FROM op_documents d,json_each(d.body,'$.lines') l
           WHERE d.tenant=?1 AND d.branch=?2 AND d.kind='purchases' AND d.status='Pendiente' GROUP BY product
         ), base AS (
           SELECT p.id,p.name,p.cost,coalesce(s.units,0) AS sold,coalesce(o.units,0) AS pending,
             max(0,p.stock - coalesce((SELECT sum(qty) FROM pos_lots WHERE tenant=?1 AND branch=?2 AND product=p.id AND expiry<?5),0)
             -coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)) AS stock, p.unit
           FROM pos_products p LEFT JOIN sold s ON s.product=p.id LEFT JOIN pending o ON o.product=p.id
           WHERE p.tenant=?1 AND p.branch=?2 AND p.archived=0
         )
         SELECT *,(sold*?6+13)/14 AS demand,max(0,(sold*?6+13)/14-stock-pending) AS suggested
         FROM base ORDER BY suggested / iif(unit IS NULL,1,1000.0) DESC,sold / iif(unit IS NULL,1,1000.0) DESC,id LIMIT 500")?;
    let items = stmt
        .query_map(
            params![s.tenant, s.branch, start, end, today, horizon],
            |r| {
                Ok(sales::with_unit(
                    json!({
        "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"cost":r.get::<_,i64>(2)?,
        "sold":r.get::<_,i64>(3)?,"pending":r.get::<_,i64>(4)?,"stock":r.get::<_,i64>(5)?,
        "demand":r.get::<_,i64>(7)?,"suggested":r.get::<_,i64>(8)?}),
                    r.get(6)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"days":horizon,"items":items}))
}

fn overview(conn: &Connection, s: &Scope, today: &str) -> Result<Value> {
    let start = midnight(conn, today, 0)?;
    let end = midnight(conn, today, 1)?;
    let week: i64 = conn.query_row(
        "SELECT unixepoch(date(?,'-6 days','weekday 1'),'utc')*1000",
        [today],
        |r| r.get(0),
    )?;
    let month: i64 = conn.query_row(
        "SELECT unixepoch(date(?,'start of month'),'utc')*1000",
        [today],
        |r| r.get(0),
    )?;
    let soon = local_date(conn, 7)?;
    let mut stmt=conn.prepare_cached(
        "WITH totals AS (
          SELECT branch,sum((total-credited)*(at>=?2)) AS day,
            count(*) FILTER(WHERE at>=?2) AS tickets,
            sum((total-credited)*(at>=?3)) AS week,sum((total-credited)*(at>=?4)) AS month
          FROM pos_sales WHERE tenant=?1 AND at>=min(?3,?4) AND at<?5 AND credited<total GROUP BY branch)
        SELECT b.id,b.name,coalesce(t.day,0),coalesce(t.week,0),coalesce(t.month,0),coalesce(t.tickets,0),
          (SELECT count(*) FROM pos_tills WHERE tenant=?1 AND branch=b.id AND open=1),
          (SELECT count(*) FROM pos_lots WHERE tenant=?1 AND branch=b.id AND qty>0 AND expiry<?6),
          (SELECT count(*) FROM pos_lots WHERE tenant=?1 AND branch=b.id AND qty>0 AND expiry BETWEEN ?6 AND ?7),
          (SELECT count(*) FROM op_documents WHERE tenant=?1 AND branch=b.id AND kind='purchases' AND status='Pendiente'),
          (SELECT count(*) FROM op_documents WHERE tenant=?1 AND branch=b.id AND kind='layaways' AND status='Activo'
             AND json_extract(body,'$.due')<=?6),
          (SELECT count(*) FROM pos_products p WHERE p.tenant=?1 AND p.branch=b.id AND archived=0 AND
            stock-coalesce((SELECT sum(qty) FROM pos_lots WHERE tenant=?1 AND branch=b.id AND product=p.id AND expiry<?6),0)
            -coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)<=p.min)
        FROM branches b LEFT JOIN totals t ON t.branch=b.id
        WHERE b.tenant=?1 ORDER BY coalesce(t.day,0) DESC,b.id")?;
    let mut rows = stmt.query(params![s.tenant, start, week, month, end, today, soon])?;
    let mut sums = [0i64; 5];
    let mut branches = vec![];
    while let Some(row) = rows.next()? {
        let mut doc = json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?});
        for (i, k) in [
            "total", "week", "month", "count", "open", "expired", "expiring", "pending", "due",
            "low",
        ]
        .iter()
        .enumerate()
        {
            let n = money(row.get(i + 2)?)?;
            doc[*k] = json!(n);
            if let Some(sum) = sums.get_mut(i) {
                *sum = money(*sum + n)?;
            }
        }
        branches.push(doc);
    }
    Ok(
        json!({"branches":branches,"total":sums[0],"week":sums[1],"month":sums[2],"count":sums[3],"open":sums[4]}),
    )
}

// The client classifies the question. Only an allowlisted subject and typed
// filters arrive here, so the user's free text never becomes a log field.
fn insights(conn: &Connection, s: &Scope, q: &Filters, today: &str) -> Result<Value> {
    let kind = q.kind.as_deref().unwrap_or("dashboard");
    let period = q.period.as_deref().unwrap_or("today");
    let from: String = match period {
        "today" => today.to_string(),
        "yesterday" => local_date(conn, -1)?,
        "week" => conn.query_row("SELECT date(?,'-6 days','weekday 1')", [today], |r| {
            r.get(0)
        })?,
        "month" => conn.query_row("SELECT date(?,'start of month')", [today], |r| r.get(0))?,
        _ => return Err(Error::Invalid),
    };
    let to = if period == "yesterday" { &from } else { today };
    let days = q.days.unwrap_or(if kind == "idle" { 30 } else { 7 });
    if !(1..=60).contains(&days) || q.product.is_some_and(|id| id <= 0) {
        return Err(Error::Invalid);
    }
    match kind {
        "dashboard" => dashboard(conn, s, today, days as usize),
        "finance" | "sales" => finance(conn, s, &from, to),
        "forecast" => forecast(conn, s, days),
        "branches" => {
            s.require_owner()?;
            let start = midnight(conn, &from, 0)?;
            let end = midnight(conn, to, 1)?;
            let mut stmt=conn.prepare_cached(
                "SELECT b.id,b.name,coalesce(sum(t.total-t.credited),0) AS amount
                 FROM branches b LEFT JOIN pos_sales t ON t.tenant=b.tenant AND t.branch=b.id AND t.at>=? AND t.at<?
                 WHERE b.tenant=? GROUP BY b.id ORDER BY amount DESC,b.id")?;
            let mut rows = stmt.query(params![start, end, s.tenant])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"total":money(r.get(2)?)?}));
            }
            Ok(json!({"from":from,"to":to,"branches":out}))
        }
        "expiring" => {
            let soon = local_date(conn, 7)?;
            let mut stmt=conn.prepare_cached(
                "SELECT l.id,l.code,l.expiry,l.qty,p.id,p.name,p.unit
                 FROM pos_lots l JOIN pos_products p ON p.id=l.product AND p.tenant=l.tenant AND p.branch=l.branch
                 WHERE l.tenant=? AND l.branch=? AND l.qty>0 AND l.expiry<=?
                 ORDER BY l.expiry,l.id LIMIT 100")?;
            let items = stmt
                .query_map(params![s.tenant, s.branch, soon], |r| {
                    let expiry: String = r.get(2)?;
                    Ok(sales::with_unit(
                        json!({"id":r.get::<_,i64>(0)?,"code":r.get::<_,String>(1)?,"expiry":expiry,
                    "expired":expiry.as_str()<today,"qty":r.get::<_,i64>(3)?,
                    "productId":r.get::<_,i64>(4)?,"name":r.get::<_,String>(5)?}),
                        r.get(6)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(json!({"items":items,"until":soon}))
        }
        "layaways" | "orders" => outstanding(conn, s, kind),
        "prices" | "idle" | "stock" => inventory_insights(conn, s, kind, today, days, q.product),
        _ => Err(Error::Invalid),
    }
}

fn outstanding(conn: &Connection, s: &Scope, kind: &str) -> Result<Value> {
    let sql = if kind == "orders" {
        "SELECT o.id,json_extract(o.body,'$.channel'),
         (SELECT sum(CASE WHEN value->>'unit' IS NULL THEN (value->>'qty')*(value->>'price')
                 ELSE ((value->>'qty')*(value->>'price')+500)/1000 END) FROM json_each(o.body,'$.lines'))
         FROM orders o JOIN branch_publications b ON b.code=o.code
         WHERE b.tenant=? AND b.branch=? AND o.status NOT IN ('Entregado','Cancelado') ORDER BY o.seq DESC"
    } else {
        "SELECT id,json_extract(body,'$.due'),json_extract(body,'$.total')-json_extract(body,'$.paid')
         FROM op_documents WHERE tenant=? AND branch=? AND kind='layaways' AND status='Activo' ORDER BY 2,id"
    };
    let mut stmt = conn.prepare_cached(sql)?;
    let mut rows = stmt.query(params![s.tenant, s.branch])?;
    let mut count = 0;
    let mut total = 0;
    let mut items = vec![];
    while let Some(r) = rows.next()? {
        let balance = money(r.get(2)?)?;
        count += 1;
        total = money(total + balance)?;
        if items.len() < 20 {
            items.push(if kind == "orders" {
                json!({"id":r.get::<_,String>(0)?,"channel":r.get::<_,String>(1)?,"total":balance})
            } else {
                json!({"id":r.get::<_,i64>(0)?,"due":r.get::<_,String>(1)?,"balance":balance})
            });
        }
    }
    Ok(json!({"count":count,"total":total,"items":items}))
}

fn inventory_insights(
    conn: &Connection,
    s: &Scope,
    kind: &str,
    today: &str,
    days: i64,
    product_id: Option<i64>,
) -> Result<Value> {
    let since = midnight(conn, today, 1 - days)?;
    let mut stmt=conn.prepare_cached(
        "WITH stock AS (
            SELECT p.id,p.name,p.price,p.cost,p.min,max(0,p.stock-coalesce(
              (SELECT sum(l.qty) FROM pos_lots l WHERE l.tenant=?1 AND l.branch=?2 AND l.product=p.id AND l.expiry<?3),0
            )-coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)) AS available, p.unit
            FROM pos_products p WHERE p.tenant=?1 AND p.branch=?2 AND p.archived=0
              AND (?4 IS NULL OR p.id=?4)
        )
        SELECT * FROM stock p WHERE
          (?5='stock' AND (?4 IS NOT NULL OR available<=min))
          OR (?5='prices' AND price<=cost)
          OR (?5='idle' AND available>0 AND NOT EXISTS (
             SELECT 1 FROM op_net_lines i WHERE i.tenant=?1 AND i.branch=?2 AND i.product=p.id AND i.at>=?6 AND i.qty>0))
        ORDER BY CASE ?5 WHEN 'prices' THEN price-cost WHEN 'idle' THEN -available*cost / iif(unit IS NULL,1,1000.0)
            ELSE available / iif(unit IS NULL,1,1000.0) END,id
        LIMIT 100")?;
    let items=stmt.query_map(params![s.tenant,s.branch,today,product_id,kind,since],|r|Ok(sales::with_unit(json!({
        "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"price":r.get::<_,i64>(2)?,
        "cost":r.get::<_,i64>(3)?,"min":r.get::<_,i64>(4)?,"available":r.get::<_,i64>(5)?
    }),r.get(6)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"items":items}))
}

fn comparison(value: i64, prior: i64) -> Result<Value> {
    let pct =
        (prior != 0).then(|| (((value as f64 / prior as f64 - 1.0) * 1000.0 + 0.5).floor()) / 10.0);
    Ok(json!({"value":money(value)?,"prior":money(prior)?,"pct":pct}))
}

fn dashboard(conn: &Connection, s: &Scope, today: &str, days: usize) -> Result<Value> {
    // Day boundaries are computed in the server's local calendar. A fixed
    // 86,400,000 ms step would misattribute receipts at a DST transition.
    let (week,month,previous):(usize,usize,usize)=conn.query_row(
        "SELECT (cast(strftime('%w',?1) AS INTEGER)+6)%7+1,
           cast(strftime('%d',?1) AS INTEGER),cast(strftime('%d',?1,'start of month','-1 day') AS INTEGER)",
        [today],|r| Ok((r.get::<_,u8>(0)? as usize,r.get::<_,u8>(1)? as usize,r.get::<_,u8>(2)? as usize)))?;
    let mut stmt=conn.prepare_cached(
        "WITH RECURSIVE offsets(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM offsets WHERE n+1<?1),
         dates AS (SELECT n,unixepoch(?2,(-n)||' days','utc')*1000 AS start,
            unixepoch(?2,(1-n)||' days','utc')*1000 AS end FROM offsets)
         SELECT d.start,coalesce(sum(t.total-t.credited),0),count(t.id)
         FROM dates d LEFT JOIN pos_sales t ON t.tenant=?3 AND t.branch=?4 AND t.at>=d.start AND t.at<d.end AND t.total>t.credited
         GROUP BY d.n ORDER BY d.n")?;
    let length = (days * 2).max(62) as i64;
    let mut rows = stmt.query(params![length, today, s.tenant, s.branch])?;
    let mut daily = vec![];
    while let Some(r) = rows.next()? {
        daily.push((r.get::<_, i64>(0)?, money(r.get(1)?)?, r.get::<_, i64>(2)?));
    }
    let sum = |offset: usize, n: usize| {
        daily[offset..offset + n]
            .iter()
            .map(|day| day.1)
            .sum::<i64>()
    };
    let avg = |day: usize| {
        let (_, total, count) = daily[day];
        if count == 0 {
            0
        } else {
            (total + count / 2) / count
        }
    };
    let stats = json!({
        "today":comparison(daily[0].1,daily[1].1)?,
        "week":comparison(sum(0,week),sum(7,week))?,
        "month":comparison(sum(0,month),sum(month+previous-month.min(previous),month.min(previous)))?,
        "average":comparison(avg(0),avg(1))?
    });
    let points = (0..days)
        .rev()
        .map(|i| json!({"at":daily[i].0,"now":daily[i].1,"previous":daily[i+days].1}))
        .collect::<Vec<_>>();
    let end = midnight(conn, today, 1)?;
    let mut ranked=conn.prepare_cached(
        "SELECT n.product,p.name,sum(n.qty) AS units,
           sum(coalesce((SELECT amount FROM retail_net WHERE ticket=n.ticket AND product=n.product),
              CASE WHEN p.unit IS NULL THEN n.price*n.qty ELSE (n.price*n.qty+500)/1000 END)),p.unit
         FROM op_net_lines n JOIN pos_products p ON p.id=n.product AND p.tenant=n.tenant AND p.branch=n.branch
         WHERE n.tenant=? AND n.branch=? AND n.at>=? AND n.at<? AND n.qty>0
         GROUP BY n.product ORDER BY units / iif(p.unit IS NULL,1,1000.0) DESC,n.product LIMIT 100")?;
    let mut rows = ranked.query(params![s.tenant, s.branch, daily[days - 1].0, end])?;
    let mut leaders = vec![];
    while let Some(r) = rows.next()? {
        leaders.push(sales::with_unit(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"qty":money(r.get(2)?)?,"value":money(r.get(3)?)?}),r.get(4)?));
    }
    let payments = net_methods(conn, s, daily[0].0, end, daily[0].1)?;
    Ok(
        json!({"date":today,"todayEnd":end,"stats":stats,"points":points,"leaders":leaders,"payments":payments,"count":daily[0].2,"total":daily[0].1}),
    )
}

fn net_methods(conn: &Connection, s: &Scope, start: i64, end: i64, total: i64) -> Result<Value> {
    let mut totals = [0i64; 4];
    let mut stmt=conn.prepare_cached(
        "WITH today AS (
            SELECT body FROM pos_sales WHERE tenant=? AND branch=? AND at>=? AND at<? AND total>credited
         ), events AS (
            SELECT p.key AS method,p.value AS amount FROM today t,json_each(t.body,'$.payments') p
            UNION ALL
            SELECT p.key,-p.value FROM today t,json_each(t.body,'$.refunds') f,json_each(f.value,'$.payments') p
            UNION ALL
            SELECT 'Fiado',(body->>'$.credit.outstanding')+(body->>'$.credit.waived')
              FROM today WHERE body->>'$.method'='Fiado'
         )
         SELECT method,sum(amount) FROM events GROUP BY method")?;
    let mut rows = stmt.query(params![s.tenant, s.branch, start, end])?;
    let mut deferred = 0;
    while let Some(r) = rows.next()? {
        let method: String = r.get(0)?;
        if method == "Fiado" {
            deferred = money(r.get(1)?)?;
            continue;
        }
        let index = METHODS
            .iter()
            .position(|m| *m == method)
            .ok_or(Error::Internal)?;
        totals[index] = money(r.get(1)?)?;
    }
    let mut payments = vec![];
    // Historical sales can lack the payment breakdown. Never report an
    // unexplained difference as a receivable.
    if deferred < 0 || deferred + totals.iter().sum::<i64>() > total {
        return Err(Error::Internal);
    }
    for (method, value) in METHODS.iter().zip(totals) {
        let pct = if total == 0 {
            0.0
        } else {
            value as f64 * 100.0 / total as f64
        };
        payments.push(json!({"method":method,"value":value,"pct":pct}));
    }
    // This is the distribution of net sales, not the drawer reconciliation.
    // Only actual receipts ever enter op_receipts.
    if deferred > 0 {
        payments.push(
            json!({"method":"Fiado","value":deferred,"pct":deferred as f64*100.0/total as f64}),
        );
    }
    Ok(json!(payments))
}

#[cfg(test)]
#[path = "operations_tests.rs"]
mod tests;
