use crate::{
    auth::{Scope, now_ms},
    market::Error,
    sales,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::collections::HashMap;

#[path = "shop_host.rs"]
mod host;
#[path = "membership_sales.rs"]
mod membership_sales;
#[path = "platform.rs"]
mod platform;
#[path = "shop_reports.rs"]
mod reports;
pub use host::{
    Traffic, TrafficKind, assign, check_settings, public_store, require_plus, resolve, routes,
};
pub use reports::event;

// Freeze a branch's selection, including temporarily sold-out products.
// Older clients send only exclusions. They can toggle existing selections,
// but changing a receipt note must never publish a newly created product.
pub fn selection(
    c: &Connection,
    s: &Scope,
    visible: Option<Vec<i64>>,
    hidden: &[i64],
    open: bool,
) -> Result<Option<Vec<i64>>, Error> {
    let excluded = serde_json::to_string(hidden)?;
    if let Some(items) = visible {
        if items.len() > 500 || open && items.is_empty() {
            return Err(Error::Invalid);
        }
        let count: i64 = c
            .prepare_cached(
                "SELECT count(*) FROM pos_products WHERE tenant=? AND branch=? AND archived=0 AND code<>'' AND unit IS NULL
                AND id IN (SELECT value FROM json_each(?))
                AND id NOT IN (SELECT value FROM json_each(?))",
            )?
            .query_row(
                params![s.tenant, s.branch, serde_json::to_string(&items)?, excluded],
                |row| row.get(0),
            )?;
        if count != items.len() as i64 {
            return Err(Error::Conflict);
        }
        return Ok(Some(items));
    }
    let prior: Option<String> = c
        .prepare_cached(
            "SELECT settings FROM branch_settings WHERE tenant=? AND branch=?
         AND json_type(settings,'$.visible')='array'",
        )?
        .query_row([&s.tenant, &s.branch], |r| r.get(0))
        .optional()?;
    if !open && prior.is_none() {
        return Ok(None);
    }
    let mut stmt = c.prepare_cached(
        "SELECT id FROM pos_products WHERE tenant=?1 AND branch=?2 AND code<>'' AND unit IS NULL
            AND id NOT IN (SELECT value FROM json_each(?3))
            AND (?4 IS NULL OR id IN (SELECT value FROM json_each(?4,'$.visible'))
                 OR id IN (SELECT value FROM json_each(?4,'$.hidden'))) ORDER BY id",
    )?;
    Ok(Some(
        stmt.query_map(params![s.tenant, s.branch, excluded, prior], |row| {
            row.get(0)
        })?
        .collect::<Result<Vec<_>, _>>()?,
    ))
}

// All writes execute in the caller's savepoint. A failed quote or insufficient
// stock rolls back the status change, the reservation and any movements together.
pub fn hold(c: &Connection, code: &str, id: &str, confirmed: bool) -> Result<(), Error> {
    let now = now_ms();
    // Expired or pre-upgrade requests need a fresh reservation. Check before
    // promotion, since the upsert clears the expiration on all order lines.
    let renewing = confirmed
        && c.prepare_cached(
            "SELECT 1 FROM pickup_holds WHERE code=? AND order_id=? AND (expires IS NULL OR expires>?)",
        )?
        .exists(params![code, id, now])?;
    c.execute(
        "INSERT INTO pickup_holds(code,order_id,product,qty,expires)
         SELECT o.code,o.id,l.value->>'id',l.value->>'qty',?3
         FROM orders o JOIN branch_publications b ON b.code=o.code, json_each(o.body,'$.lines') l
         JOIN pos_products p ON p.id=l.value->>'id' AND p.tenant=b.tenant AND p.branch=b.branch
         WHERE o.code=?1 AND o.id=?2 AND o.body->>'channel'='Tienda en línea'
         ON CONFLICT(code,order_id,product) DO UPDATE SET expires=NULL WHERE excluded.expires IS NULL",
        params![code, id, (!confirmed).then_some(now + 15 * 60_000)],
    )?;
    let mut stmt =
        c.prepare_cached("SELECT product FROM pickup_holds WHERE code=? AND order_id=?")?;
    for product in stmt.query_map([code, id], |r| r.get(0))? {
        check_reservations(c, product?, 0, (!renewing).then_some(now))?;
    }
    Ok(())
}

pub fn check_stock(c: &Connection, product: i64, requested: i64) -> Result<(), Error> {
    check_reservations(c, product, requested, None)
}

// New pickup requests also compete with unexpired temporary holds. In-store
// sales and promotions of active holds only honor confirmed reservations.
fn check_reservations(
    c: &Connection,
    product: i64,
    requested: i64,
    include_pending_at: Option<i64>,
) -> Result<(), Error> {
    if c.prepare_cached(
        "SELECT 1 FROM inventory_holds WHERE product=?1 AND (expires IS NULL OR expires>?3)
         GROUP BY product HAVING sum(qty)+?2 > (SELECT stock FROM pos_products WHERE id=?1)
         - coalesce((SELECT sum(qty) FROM pos_lots WHERE product=?1 AND expiry<date('now','localtime')),0)"
    )?.exists(params![product, requested, include_pending_at])? {
        return Err(Error::Conflict);
    }
    Ok(())
}

// Compare each counted barcode with the authoritative branch catalog, never
// with a product ID or a boolean supplied by the cashier. Reject duplicate rows.
pub fn verify(c: &Connection, s: &Scope, expected: &[Value], scans: &Value) -> Result<(), Error> {
    let scans = scans
        .as_array()
        .filter(|rows| rows.len() == expected.len())
        .ok_or(Error::Conflict)?;
    let mut counts: HashMap<i64, i64> = HashMap::new();
    let mut lookup = c.prepare_cached(
        "SELECT id FROM pos_products WHERE tenant=? AND branch=? AND barcode=? AND archived=0 AND code<>'' AND unit IS NULL",
    )?;
    for row in scans {
        let raw = row["code"]
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty() && v.encode_utf16().count() <= 100)
            .ok_or(Error::Invalid)?;
        let qty = row["qty"]
            .as_i64()
            .filter(|q| *q > 0)
            .ok_or(Error::Invalid)?;
        let id = lookup
            .query_row(params![s.tenant, s.branch, sales::barcode(raw)], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or(Error::Conflict)?;
        if counts.insert(id, qty).is_some() {
            return Err(Error::Conflict);
        }
    }
    for line in expected {
        let id = line["id"].as_i64().ok_or(Error::Internal)?;
        if counts.get(&id).copied() != line["qty"].as_i64() {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "shop_tests.rs"]
mod tests;
