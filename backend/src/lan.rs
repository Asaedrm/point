// One online reservation per branch. While the host owns the branch, ordinary
// writes are fenced even if a stale client missed its live update.
use super::{
    Action, CartMode, MAX, Result, amount, apply_cash, check, execute, id, lines, number,
    price_cart, save_sale, text,
};
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    membership,
};
use axum::{Extension, Json, Router, extract::State, routing::post};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn routes() -> Router<Database> {
    let mut app = Router::new();
    let actions: &[(&str, Action)] = &[
        ("/lan/open", open),
        ("/lan/sale", ingest),
        ("/lan/close", close),
    ];
    for &(path, op) in actions {
        app = app.route(
            path,
            post(
                move |State(db): State<Database>,
                      Extension(s): Extension<Scope>,
                      Json(body): Json<Value>| async move {
                    s.require_owner()?;
                    db.write.run(move |c| op(c, &s, &body)).await.map(Json)
                },
            ),
        );
    }
    app
}
pub fn active(c: &Connection, tenant: &str, branch: &str) -> Result<bool> {
    Ok(
        c.prepare_cached("SELECT 1 FROM pos_lan WHERE tenant=? AND branch=? AND closed IS NULL")?
            .exists([tenant, branch])?,
    )
}
pub fn guard(c: &Connection, tenant: &str, branch: &str) -> Result<()> {
    if active(c, tenant, branch)? {
        Err(Error::Conflict)
    } else {
        Ok(())
    }
}
fn hex(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|x| {
            x.len() == 32
                && x.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or(Error::Invalid)
}
struct Shift {
    name: String,
    opened: i64,
    deadline: i64,
    date: String,
    applied: i64,
    closed: bool,
}
fn shift(c: &Connection, s: &Scope, v: &Value) -> Result<Shift> {
    let proof = Sha256::digest(hex(&v["secret"])?.as_bytes());
    c.prepare_cached(
        "SELECT box,opened,deadline,business_day,applied,closed IS NOT NULL FROM pos_lan
        WHERE tenant=? AND branch=? AND actor=? AND session=? AND proof=?",
    )?
    .query_row(
        params![s.tenant, s.branch, s.user, hex(&v["session"])?, &proof[..]],
        |r| {
            Ok(Shift {
                name: r.get(0)?,
                opened: r.get(1)?,
                deadline: r.get(2)?,
                date: r.get(3)?,
                applied: r.get(4)?,
                closed: r.get(5)?,
            })
        },
    )
    .optional()?
    .ok_or(Error::Conflict)
}
fn open(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    super::continuity::guard(c, s, None)?;
    let session = hex(&v["session"])?;
    let proof = Sha256::digest(hex(&v["secret"])?.as_bytes());
    let name = text(&v["box"], 100)?;
    let now = now_ms();
    if !active(c, &s.tenant, &s.branch)? {
        let (plan, until) = membership::current(c, s, now)?;
        if plan != "Plus" {
            return Err(Error::Forbidden);
        }
        // The LAN lock prevents ordinary closes only after it exists. A
        // delayed preparation must not fence a later opening by box name.
        super::require_shift(c, s, name, v)?;
        // Do not fence out the cashier who still has to finish a terminal
        // payment, or export those units to an offline host.
        if c.prepare_cached("SELECT 1 FROM terminal_holds WHERE tenant=? AND branch=?")?
            .exists(params![s.tenant, s.branch])?
        {
            return Err(Error::Conflict);
        }
        let (today,tomorrow):(String,i64)=c.query_row(
            "SELECT date(?1/1000,'unixepoch','localtime'),unixepoch(?1/1000,'unixepoch','localtime','start of day','+1 day','utc')*1000",
            [now],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let deadline = tomorrow.min(until.ok_or(Error::Forbidden)?);
        check(c.execute("INSERT OR IGNORE INTO pos_lan(session,tenant,branch,actor,proof,box,opened,deadline,business_day)
            SELECT ?,tenant,branch,?,?,name,?,?,? FROM pos_tills WHERE tenant=? AND branch=? AND name=? AND open=1",
            params![session,s.user,&proof[..],now,deadline,today,s.tenant,s.branch,name])?)?;
        s.audit(c, "lan.open", session)?;
    } else if v.get("shiftId").is_some() {
        // A v4 host may still be recovering a lost response to an opening
        // accepted before migration. Its durable session+proof must match.
        super::require_shift(c, s, name, v)?;
    }
    // Retrying a lost opening response is safe only before the first upload.
    let lock = shift(c, s, v)?;
    if lock.closed || lock.name != name || lock.applied != 0 {
        return Err(Error::Conflict);
    }
    let mut items = Vec::new();
    let mut bytes = 0;
    let mut stmt=c.prepare_cached("SELECT p.id,p.name,p.code,p.category,p.price,
        max(0,p.stock-COALESCE((SELECT sum(l.qty) FROM pos_lots l WHERE l.tenant=p.tenant AND l.branch=p.branch AND l.product=p.id AND l.expiry<?3),0)
        -coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)),
        (SELECT json_group_array(json_object('min',m.min,'price',max(1,(p.price*(100-m.percent)+50)/100)))
        FROM pos_promotions m WHERE m.tenant=p.tenant AND m.branch=p.branch AND m.product=p.id AND active=1 AND start<=?3 AND end>=?3)
        FROM pos_products p WHERE p.tenant=?1 AND p.branch=?2 AND archived=0 AND p.unit IS NULL
        AND NOT EXISTS (SELECT 1 FROM retail_products r WHERE r.product=p.id)
        ORDER BY p.name,p.id")?;
    let mut rows = stmt.query(params![s.tenant, s.branch, lock.date])?;
    while let Some(r) = rows.next()? {
        let tiers: Value = serde_json::from_str(&r.get::<_, String>(6)?)?;
        let item = json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"code":r.get::<_,String>(2)?,
            "category":r.get::<_,String>(3)?,"price":r.get::<_,i64>(4)?,"stock":r.get::<_,i64>(5)?,"tiers":tiers});
        bytes += item.to_string().len() + 1;
        if bytes > 6 * 1024 * 1024 {
            return Err(Error::Full);
        }
        items.push(item);
    }
    Ok(
        json!({"session":session,"box":name,"shiftId":v["shiftId"],"opened":lock.opened,"deadline":lock.deadline,
        "now":now,"products":items}),
    )
}
fn ingest(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let mut input = v.clone();
    let key = hex(&v["requestId"])?;
    input["requestId"] = json!(format!("lan-{key}"));
    execute(c, s, "/lan/sale", post_sale, &input, None)
}
fn post_sale(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let lock = shift(c, s, v)?;
    let seq = id(&v["seq"])?;
    if lock.closed || seq != lock.applied + 1 {
        return Err(Error::Conflict);
    }
    let at = number(
        &v["at"],
        lock.opened,
        (lock.deadline - 1).min(now_ms() + 60_000),
    )?;
    let source = match v["source"].as_str() {
        Some(x @ ("pc" | "mobile")) => x,
        _ => return Err(Error::Invalid),
    };
    let total = amount(lines(&v["lines"])?)?;
    let received = number(&v["received"], total, MAX)?;
    let draft = price_cart(
        c,
        s,
        &v["lines"],
        Some((&lock.date, "Venta")),
        &lock.date,
        CartMode::Lan,
    )?;
    if draft["total"] != total
        || lines(&draft["lines"])?
            .iter()
            .any(|l| l.get("unit").is_some())
    {
        return Err(Error::Conflict);
    }
    let reference = text(&v["ref"], 35)?;
    let data = json!({"box":lock.name,"lines":draft["lines"],"at":at,"payments":{"Efectivo":total},
        "received":received,"lanSource":source,"lanSession":v["session"],"lanSeq":seq});
    apply_cash(c, s, &lock.name, total)?;
    let sale = save_sale(c, s, data, None, Some(&v["ref"]))?;
    check(c.execute(
        "UPDATE pos_lan SET applied=? WHERE session=?",
        params![seq, hex(&v["session"])?],
    )?)?;
    Ok(json!({"id":sale["id"],"ref":reference,"seq":seq,"total":total}))
}
fn close(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let lock = shift(c, s, v)?;
    if number(&v["count"], 0, MAX)? != lock.applied {
        return Err(Error::Conflict);
    }
    let session = hex(&v["session"])?;
    if !lock.closed {
        check(c.execute(
            "UPDATE pos_lan SET closed=? WHERE session=?",
            params![now_ms(), session],
        )?)?;
        super::global_catalog::propagation::on_lan_close(c, s)?;
        s.audit(c, "lan.close", session)?;
    }
    Ok(json!({"closed":true,"session":session,"count":lock.applied}))
}
