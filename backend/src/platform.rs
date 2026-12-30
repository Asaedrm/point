//! Aggregate-only overview for the platform operator. All panels use the same
//! read snapshot, eligibility rules and clock, independent of directory paging.
use super::host::{self, DAY, Output};
use crate::{
    auth::{Scope, now_ms},
    business,
    db::Database,
    market::Error,
    membership, support,
};
use axum::{
    Extension, Json,
    extract::{RawQuery, State},
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) const MERCHANTS: &str = "WITH RECURSIVE merchants AS (
    SELECT DISTINCT tenant FROM staff WHERE role='owner' AND active=1
    AND tenant NOT IN (SELECT value FROM json_each(?1))
)";

pub(super) async fn summary(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    RawQuery(query): RawQuery,
) -> Output {
    if !support::platform(&s) {
        return Err(Error::Forbidden);
    }
    // Never provide interactive geographic slices that could isolate a merchant.
    if query.is_some() {
        return Err(Error::Invalid);
    }
    let excluded = serde_json::to_string(&support::operator_tenants(&s))?;
    db.storefront
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let result = overview(&tx, &excluded, now_ms())?;
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

fn overview(c: &Connection, excluded: &str, now: i64) -> Result<Value, Error> {
    let mut plans = BTreeMap::from([("Esencial", 0_i64), ("Pro", 0), ("Plus", 0)]);
    let mut shops = BTreeMap::from([
        ("active", 0_i64),
        ("inactive", 0),
        ("unpublished", 0),
        ("suspended", 0),
        ("grace", 0),
        ("expired", 0),
    ]);
    let mut branches = 0_i64;
    let mut stmt = c.prepare_cached(&format!(
        "{MERCHANTS}
         SELECT b.tenant, f.published, f.suspended,
                coalesce(cfg.settings->>'open',0) AND NOT EXISTS (
                    SELECT 1 FROM pos_lan l WHERE l.tenant=p.tenant AND l.branch=p.branch AND l.closed IS NULL)
         FROM merchants m JOIN branches b USING(tenant)
         LEFT JOIN branch_publications p ON p.tenant=b.tenant AND p.branch=b.id
         LEFT JOIN shop_domains d ON d.code=p.code
         LEFT JOIN shop_profiles f ON f.code=d.code
         LEFT JOIN branch_settings cfg ON cfg.tenant=p.tenant AND cfg.branch=p.branch
         ORDER BY b.tenant"
    ))?;
    let mut rows = stmt.query([excluded])?;
    let mut previous = None;
    let mut plan = String::new();
    while let Some(row) = rows.next()? {
        branches += 1;
        let tenant: String = row.get(0)?;
        if previous.as_ref() != Some(&tenant) {
            // Resolve once per merchant using the same effective term as checkout,
            // including expired trials and scheduled plan changes.
            plan = membership::tenant_plan(c, &tenant, now)?.0;
            *plans.get_mut(plan.as_str()).ok_or(Error::Internal)? += 1;
            previous = Some(tenant.clone());
        }
        if let Some(published) = row.get::<_, Option<bool>>(1)? {
            let status = host::status(c, &tenant, &plan, now, published, row.get(2)?, row.get(3)?)?;
            *shops.get_mut(status).ok_or(Error::Internal)? += 1;
        }
    }
    shops.insert("total", shops.values().sum());
    let (map_enabled, regions) = match business::map_notice() {
        Some(notice) => (true, regions(c, excluded, &notice.url, &notice.controller)?),
        None => (false, vec![]),
    };
    Ok(json!({
        "asOf":now, "sandbox":membership::sandbox(), "businesses":plans.values().sum::<i64>(),
        "branches":branches, "plans":plans, "shops":shops, "daily":daily(c, excluded, now / DAY)?,
        "operations":operations(c, excluded, now)?,
        "mapEnabled":map_enabled, "regions":regions,
    }))
}

// The UTC window includes today. Refunds adjust the original sale, as in branch reports.
fn operations(c: &Connection, excluded: &str, now: i64) -> Result<Value, Error> {
    let since = (now / DAY - 29) * DAY;
    let sales = c
        .prepare_cached(&format!(
            "{MERCHANTS} SELECT coalesce(sum(s.total-s.credited),0),
          count(*) FILTER (WHERE s.total>s.credited),
          count(DISTINCT s.tenant) FILTER (WHERE s.total>s.credited)
         FROM merchants m JOIN pos_sales s USING(tenant) WHERE s.at BETWEEN ?2 AND ?3"
        ))?
        .query_row(params![excluded, since, now], |r| {
            Ok(json!({
                "net": r.get::<_,i64>(0)?, "tickets": r.get::<_,i64>(1)?,
                "merchants": r.get::<_,i64>(2)?
            }))
        })?;
    let wallet = c.query_row(
        "SELECT count(*),
          (SELECT count(*) FROM wallet_tickets t JOIN wallet_accounts w ON w.id=t.account
             WHERE w.pin_hash IS NOT NULL),
          (SELECT count(*) FROM wallet_redemptions t JOIN wallet_accounts w ON w.id=t.account
             WHERE w.pin_hash IS NOT NULL AND t.at BETWEEN ? AND ?)
         FROM wallet_accounts WHERE pin_hash IS NOT NULL",
        params![since,now], |r| Ok(json!({
            "accounts":r.get::<_,i64>(0)?, "receipts":r.get::<_,i64>(1)?, "redemptions":r.get::<_,i64>(2)?
        })))?;
    // The first public response is immutable across notes, assignments and reopens.
    let mut stmt = c.prepare_cached(
        "WITH channels(channel) AS (VALUES('merchant'),('wallet'))
         SELECT CASE ch.channel WHEN 'merchant' THEN 'app' ELSE 'wallet' END, count(*) FILTER (WHERE t.state='open'),
          count(*) FILTER (WHERE t.state='waiting'),
          CAST(avg(max(t.first_reply-t.created,0)) FILTER (WHERE t.created BETWEEN ?1 AND ?2) AS INTEGER)
         FROM channels ch LEFT JOIN support_inbox t ON t.channel=ch.channel
         GROUP BY ch.channel ORDER BY ch.channel"
    )?;
    let cases = stmt
        .query_map(params![since, now], |r| {
            Ok(json!({
                "channel": r.get::<_,String>(0)?, "open":r.get::<_,i64>(1)?,
                "waiting":r.get::<_,i64>(2)?, "avgMs":r.get::<_,Option<i64>>(3)?
            }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"sales":sales,"wallet":wallet,"cases":cases}))
}

fn daily(c: &Connection, excluded: &str, today: i64) -> Result<Vec<Value>, Error> {
    let mut stmt = c.prepare_cached(&format!(
        "{MERCHANTS}, calendar(day) AS (
            SELECT ?2-179 UNION ALL SELECT day+1 FROM calendar WHERE day<?2
         ), activity AS (
            SELECT day,sum(visits) visits,sum(orders) orders
            FROM merchants m JOIN branch_publications p USING(tenant)
            JOIN shop_domains d USING(code) JOIN shop_profiles f USING(code)
            JOIN shop_daily t USING(code) WHERE day BETWEEN ?2-179 AND ?2 GROUP BY day
         )
         SELECT date(day*86400,'unixepoch'),coalesce(visits,0),coalesce(orders,0)
         FROM calendar LEFT JOIN activity USING(day) ORDER BY day"
    ))?;
    Ok(stmt
        .query_map(params![excluded, today], |r| {
            Ok(json!({
                "day":r.get::<_,String>(0)?, "visits":r.get::<_,i64>(1)?, "orders":r.get::<_,i64>(2)?
            }))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

// Only a declared state with current, purpose-specific consent can contribute.
// No private addresses, coordinates, per-branch rows or exact counts leave SQL.
fn regions(
    c: &Connection,
    excluded: &str,
    url: &str,
    controller: &str,
) -> Result<Vec<Value>, Error> {
    let mut stmt = c.prepare_cached(&format!(
        "{MERCHANTS}, coverage AS (
            SELECT state_code,count(DISTINCT tenant) n
            FROM business_map_consent JOIN merchants USING(tenant)
            WHERE notice_url=?2 AND controller=?3 GROUP BY state_code
         )
         SELECT state_code, CASE WHEN n<10 THEN '5–9' WHEN n<25 THEN '10–24'
             WHEN n<50 THEN '25–49' ELSE '50+' END
         FROM coverage WHERE n>=5 ORDER BY state_code"
    ))?;
    Ok(stmt
        .query_map(params![excluded, url, controller], |r| {
            Ok(json!({"code":r.get::<_,String>(0)?,"band":r.get::<_,String>(1)?}))
        })?
        .collect::<rusqlite::Result<_>>()?)
}
