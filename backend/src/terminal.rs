// Only the private service adapter can reach this handler. Issuance and
// settlement both require a valid staff session for the same branch and user.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    sales,
};
use axum::{
    Extension, Json,
    extract::State,
    routing::{MethodRouter, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const APPROVAL_MS: i64 = 300_000;
// One gateway gets time to create and durably bind the order. A lost creator
// can retry under the same provider key after this lease, never a new one.
const CREATE_LEASE_MS: i64 = 15_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Approval {
    attempt: String,
    #[serde(rename = "checkedAt")]
    checked_at: i64,
    order: String,
    amount: i64,
    lines: Value,
}

// Preserve the existing digest and external idempotency key for orders
// already in flight. Canonical lines must also match the original units and
// discounts, even when two percentages round to the same amount.
struct Basket {
    digest: Vec<u8>,
    lines: String,
}

fn basket(lines: &Value) -> Result<Basket, Error> {
    let lines = lines
        .as_array()
        .filter(|lines| (1..=500).contains(&lines.len()))
        .ok_or(Error::Invalid)?;
    let mut keys = Vec::with_capacity(lines.len());
    let mut items = Vec::with_capacity(lines.len());
    for l in lines {
        if ["id", "qty", "price"]
            .iter()
            .any(|k| l[*k].as_i64().is_none_or(|n| n <= 0))
        {
            return Err(Error::Invalid);
        }
        keys.push(json!([l["id"], l["qty"], l["price"]]));
        let mut item = json!({"id":l["id"], "qty":l["qty"], "price":l["price"]});
        if let Some(unit) = l.get("unit") {
            if !matches!(unit.as_str(), Some("kg" | "L")) {
                return Err(Error::Invalid);
            }
            item["unit"] = unit.clone();
        }
        if let Some(discount) = l.get("manualDiscount") {
            if !discount.as_i64().is_some_and(|n| (1..=99).contains(&n)) {
                return Err(Error::Invalid);
            }
            item["manualDiscount"] = discount.clone();
        }
        items.push(item);
    }
    Ok(Basket {
        digest: Sha256::digest(serde_json::to_vec(&keys)?).to_vec(),
        lines: serde_json::to_string(&items)?,
    })
}

// In the staging image the verified sandbox seller is limited to the seeded
// business. Normal release never starts with the trial flag or this tenant.
pub(crate) fn live() -> bool {
    std::env::var("POINT_CARD_ORDERS").as_deref() == Ok("1")
        && std::env::var("POINT_RELEASE").as_deref() == Ok("1")
        && !crate::wallet::demo_enabled()
}

pub fn pilot(s: &Scope) -> bool {
    pilot_tenant(
        &s.tenant,
        std::env::var("POINT_TRIALS").as_deref() == Ok("1"),
    ) && std::env::var("POINT_MP_TENANT").as_deref() == Ok(&s.tenant)
}

fn pilot_tenant(tenant: &str, trials: bool) -> bool {
    trials && tenant == "la-veracruzana"
}

fn valid_order(order: &str) -> bool {
    order.starts_with("ORD")
        && (13..=51).contains(&order.len())
        && order
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

pub async fn approve(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(data): Json<Approval>,
) -> Result<Json<Value>, Error> {
    if !(crate::wallet::demo_enabled() || pilot(&s) || live()) {
        return Err(Error::Forbidden);
    }
    db.write
        .run(move |c| confirm(c, &s, &data, now_ms()))
        .await
        .map(Json)
}

// Every state transition is part of the writer savepoint. A stale provider
// answer cannot resurrect a rejected/settled attempt or mint a new approval.
fn confirm(c: &Connection, s: &Scope, data: &Approval, now: i64) -> Result<Value, Error> {
    if !valid_order(&data.order) || !crate::catalog::valid_id(&data.attempt) {
        return Err(Error::Invalid);
    }
    // Compare with the start of the private gateway read. An old response
    // arriving after a refund observation is not a fresh verification.
    if data.checked_at <= now - APPROVAL_MS || data.checked_at > now {
        return Err(Error::Conflict);
    }
    let items = basket(&data.lines)?;
    if data.amount <= 0 || !terminal_quote(&sales::checkout_quote(c, s, &data.lines)?, data.amount)
    {
        return Err(Error::Conflict);
    }
    let pending = c.prepare_cached(
        "SELECT 1 FROM mp_attempts WHERE tenant=? AND branch=? AND actor=? AND attempt=? AND state='pending'"
    )?.exists(params![s.tenant, s.branch, s.user, data.attempt])?;
    let matched = c.execute(
        "UPDATE mp_attempts SET state='approved',updated=? WHERE tenant=? AND branch=? AND actor=?
         AND attempt=? AND provider_id=? AND amount=? AND basket=? AND lines=?
         AND state IN ('pending','approved') AND created<=?
         AND NOT EXISTS (SELECT 1 FROM mp_point_events e
             WHERE e.provider_id=mp_attempts.provider_id AND e.tenant=mp_attempts.tenant
               AND e.state='rejected' AND e.at>=?)",
        params![
            now,
            s.tenant,
            s.branch,
            s.user,
            data.attempt,
            data.order,
            data.amount,
            items.digest,
            items.lines,
            data.checked_at,
            data.checked_at
        ],
    )?;
    if matched != 1 {
        return Err(Error::Conflict);
    }
    let changed = c.execute(
        "INSERT INTO mp_test_orders(id,tenant,branch,actor,amount,basket,at) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET at=max(at,excluded.at)
         WHERE used=0 AND tenant=excluded.tenant AND branch=excluded.branch
           AND actor=excluded.actor AND amount=excluded.amount AND basket=excluded.basket",
        params![
            data.order,
            s.tenant,
            s.branch,
            s.user,
            data.amount,
            items.digest,
            data.checked_at
        ],
    )?;
    if changed != 1 {
        return Err(Error::Conflict);
    }
    if pending {
        s.audit(c, "terminal.approved", "terminal")?;
    }
    Ok(json!({"order":data.order,"state":"approved"}))
}

fn require_charge(s: &Scope, lines: &Value) -> Result<(), Error> {
    s.require("sell")?;
    if lines.as_array().is_some_and(|items| {
        items
            .iter()
            .any(|line| line.get("manualDiscount").is_some())
    }) {
        s.require("discounts")?;
    }
    Ok(())
}

pub fn settle(c: &Connection, s: &Scope, sale: &Value, total: i64) -> Result<(), Error> {
    require_charge(s, &sale["lines"])?;
    let Some(order) = sale["paymentRef"]
        .as_str()
        .and_then(|r| r.strip_prefix("MP-"))
    else {
        if sale["payments"]["Tarjeta"].is_number()
            && sale.get("external").is_none()
            && std::env::var("POINT_MP_TENANT").as_deref() == Ok(&s.tenant)
        {
            return Err(Error::Forbidden);
        }
        // A direct fallback for the same basket while a terminal result is
        // unknown risks double collection. Offline receipts already have a
        // folio and may predate this attempt, even for identical products.
        if (sale.get("ref").is_none() || sale.get("external").is_some())
            && sale.get("orderId").is_none()
        {
            let open: Option<String> = c
                .prepare_cached(
                    "SELECT lines FROM mp_attempts WHERE tenant=? AND branch=? AND actor=?
                 AND amount=? AND state IN ('pending','approved')",
                )?
                .query_row(params![s.tenant, s.branch, s.user, total], |r| r.get(0))
                .optional()?;
            if let Some(lines) = open
                && lines == basket(&sale["lines"])?.lines
            {
                return Err(Error::Conflict);
            }
        }
        return Ok(());
    };
    let items = basket(&sale["lines"])?;
    let now = now_ms();
    if !valid_order(order) || !sales::point_sales::matches(c, s, sale, order, total)? {
        return Err(Error::Conflict);
    }
    // A newer verified rejection (including a refund) makes this approval
    // stale. Only another credited status read can refresh it.
    let used = c.execute(
        "UPDATE mp_test_orders SET used=1 WHERE id=? AND tenant=? AND branch=? AND actor=?
         AND amount=? AND basket=? AND used=0 AND at>? AND at<=?
         AND NOT EXISTS (SELECT 1 FROM mp_point_events e
             WHERE e.provider_id=mp_test_orders.id AND e.tenant=mp_test_orders.tenant
               AND e.state='rejected' AND e.at>=mp_test_orders.at)",
        params![
            order,
            s.tenant,
            s.branch,
            s.user,
            total,
            items.digest,
            now - APPROVAL_MS,
            now
        ],
    )?;
    if used != 1 {
        return Err(Error::Conflict);
    }
    let settled = c.execute(
        "UPDATE mp_attempts SET state='settled',updated=? WHERE provider_id=? AND tenant=? AND branch=?
         AND actor=? AND amount=? AND basket=? AND lines=? AND state='approved'",
        params![now, order, s.tenant, s.branch, s.user, total, items.digest, items.lines],
    )?;
    if settled != 1 {
        return Err(Error::Conflict);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attempt {
    attempt: String,
    amount: i64,
    lines: Value,
    order: Option<String>,
    state: Option<String>,
}

// Reserve before contacting Point. A reloaded app may supply a new UUID. A
// matching basket resumes the old operation, even after a lost POST response.
// Unknown outcomes never expire automatically into a second charge.
pub async fn attempt(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(mut data): Json<Value>,
) -> Result<Json<Value>, Error> {
    if !(crate::wallet::demo_enabled() || pilot(&s) || live()) {
        return Err(Error::Forbidden);
    }
    let fields = data
        .as_object_mut()
        .and_then(|m| m.remove("tender"))
        .unwrap_or(Value::Null);
    if live()
        && !fields["account"]
            .as_str()
            .is_some_and(|a| a.starts_with("live-"))
    {
        return Err(Error::Forbidden);
    }
    let v: Attempt = serde_json::from_value(data).map_err(|_| Error::Invalid)?;
    db.write
        .run(move |c| {
            let amount=v.amount;
            let attempted=v.attempt.clone();
            let new=v.state.is_none() && !c.prepare_cached("SELECT 1 FROM mp_attempts WHERE tenant=? AND branch=? AND actor=? AND state IN ('pending','approved')")?.exists(params![s.tenant,s.branch,s.user])?;
            let result=reserve(c,&s,v,now_ms())?;
            let attempt=result["attempt"].as_str().unwrap_or(&attempted);
            sales::point_sales::bind(c,&s,attempt,amount,&fields,new)?;
            Ok(result)
        })
        .await
        .map(Json)
}

fn can_start_charge(c: &Connection, s: &Scope) -> Result<(), Error> {
    sales::lan::guard(c, &s.tenant, &s.branch)?;
    if !c
        .prepare_cached("SELECT 1 FROM pos_tills WHERE tenant=? AND branch=? AND open=1")?
        .exists(params![s.tenant, s.branch])?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn reserve(c: &Connection, s: &Scope, v: Attempt, now: i64) -> Result<Value, Error> {
    require_charge(s, &v.lines)?;
    if !crate::catalog::valid_id(&v.attempt)
        || v.amount <= 0
        || v.order.as_ref().is_some_and(|o| !valid_order(o))
    {
        return Err(Error::Invalid);
    }
    let items = basket(&v.lines)?;
    if let Some(state) = v.state {
        let order = v.order.ok_or(Error::Invalid)?;
        if !matches!(state.as_str(), "pending" | "rejected") {
            return Err(Error::Invalid);
        }
        // Bind once. A repeated acknowledgement can return the existing
        // reference but must never fire the test terminal event twice.
        // A rejection after an observed credit requires reconciliation.
        // Keep the attempt open even if no POS approval was recorded yet.
        let changed = c.execute(
            "UPDATE OR IGNORE mp_attempts SET provider_id=?1,updated=?2,state=?3
             WHERE tenant=?4 AND branch=?5 AND actor=?6 AND attempt=?7 AND basket=?8
               AND amount=?9 AND lines=?10 AND state='pending'
               AND ((?3='pending' AND provider_id IS NULL)
                 OR (?3='rejected' AND provider_id=?1 AND NOT EXISTS (
                     SELECT 1 FROM mp_point_events
                     WHERE provider_id=?1 AND tenant=?4 AND state='approved')))",
            params![
                order,
                now,
                state,
                s.tenant,
                s.branch,
                s.user,
                v.attempt,
                items.digest,
                v.amount,
                items.lines
            ],
        )?;
        if changed != 1 && !c.prepare_cached(
            "SELECT 1 FROM mp_attempts WHERE tenant=? AND branch=? AND actor=? AND attempt=?
             AND provider_id=? AND basket=? AND amount=? AND lines=? AND state=?",
        )?.exists(params![s.tenant, s.branch, s.user, v.attempt, order, items.digest, v.amount, items.lines, state])? {
            return Err(Error::Conflict);
        }
        if changed == 1 && state == "rejected" {
            s.audit(c, "terminal.release", "terminal")?;
        }
        return Ok(json!({"ok":true, "first":changed==1}));
    }
    // A delayed retry with an old key must not attach to a later purchase
    // with exactly the same basket.
    if c.prepare_cached(
        "SELECT 1 FROM mp_attempts WHERE tenant=? AND branch=? AND actor=? AND attempt=?
         AND state IN ('rejected','settled')",
    )?
    .exists(params![s.tenant, s.branch, s.user, v.attempt])?
    {
        return Err(Error::Conflict);
    }
    let open = c.prepare_cached(
        "SELECT attempt,provider_id,created,updated,basket=? AND amount=? AND lines=? FROM mp_attempts
         WHERE tenant=? AND branch=? AND actor=? AND state IN ('pending','approved')",
    )?.query_row(params![items.digest, v.amount, items.lines, s.tenant, s.branch, s.user], |r| Ok((
        r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?,
        r.get::<_, i64>(3)?, r.get::<_, bool>(4)?,
    ))).optional()?;
    if let Some((id, order, created, updated, matches)) = open {
        if !matches || (v.order.is_some() && v.order != order) {
            return Err(Error::Conflict);
        }
        if order.is_none() {
            if created > now || created <= now - APPROVAL_MS {
                return Err(Error::Conflict);
            }
            if updated > now - CREATE_LEASE_MS {
                return Err(Error::Busy);
            }
            can_start_charge(c, s)?;
            c.execute(
                "UPDATE mp_attempts SET updated=? WHERE tenant=? AND branch=? AND actor=? AND attempt=?",
                params![now, s.tenant, s.branch, s.user, id],
            )?;
        }
        return Ok(json!({"attempt":id,"order":order,"checkedAt":now}));
    }
    can_start_charge(c, s)?;
    // Include confirmed pickup holds before initiating the external charge.
    if v.order.is_some()
        || !terminal_quote(
            &sales::quote_request(c, s, &json!({"lines":v.lines}))?,
            v.amount,
        )
    {
        return Err(Error::Conflict);
    }
    if c.execute(
        "INSERT OR IGNORE INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,created,updated,state)
         VALUES(?,?,?,?,?,?,?,?,?,'pending')",
        params![s.tenant, s.branch, s.user, v.attempt, v.amount, items.digest, items.lines, now, now],
    )? != 1 {
        return Err(Error::Conflict);
    }
    s.audit(c, "terminal.hold", "terminal")?;
    Ok(json!({"attempt":v.attempt,"order":null,"checkedAt":now}))
}

pub async fn pending(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
) -> Result<Json<Value>, Error> {
    s.require("sell")?;
    if !(crate::wallet::demo_enabled() || pilot(&s) || live()) {
        return Err(Error::Forbidden);
    }
    db.read
        .run(move |c| {
            let result = c
                .prepare_cached(
                    "SELECT json_patch(json_object('attempt',attempt,'order',provider_id,'created',created,
            'amount',amount,'lines',json(lines),'state',state),coalesce((SELECT json_object('card',t.card,'box',t.box,'shiftId',t.shift_id)
            FROM point_tenders t WHERE t.tenant=a.tenant AND t.branch=a.branch AND t.actor=a.actor AND t.attempt=a.attempt),'{}')) FROM mp_attempts a
            WHERE tenant=? AND branch=? AND actor=? AND state IN ('pending','approved')",
                )?
                .query_row(params![s.tenant, s.branch, s.user], |r| {
                    r.get::<_, String>(0)
                })
                .optional()?;
            Ok(Json(serde_json::from_str(
                result.as_deref().unwrap_or("null"),
            )?))
        })
        .await
}

// Only the private gateway may submit a signed Point notification. The first
// call is read-only. The second records an independently queried provider
// state, leaving the operator to revalidate through the regular POS flow.
#[derive(Clone)]
struct EventAccess(Option<String>);

fn terminal_quote(quote: &Value, amount: i64) -> bool {
    quote["total"] == amount
        && quote["lines"].as_array().is_some_and(|lines| {
            lines.iter().all(|l| {
                l.get("containerDeposit").is_none()
                    && l.get("pack").is_none()
                    && l.get("retail").is_none()
            })
        })
}

impl EventAccess {
    fn new(tenant: Option<String>, demo: bool, trials: bool, release: bool) -> Self {
        Self(
            tenant.filter(|id| {
                !id.trim().is_empty() && ((demo && !release) || pilot_tenant(id, trials))
            }),
        )
    }
}

pub fn events() -> MethodRouter<Database> {
    let access = EventAccess::new(
        std::env::var("POINT_MP_TENANT").ok(),
        crate::wallet::demo_enabled(),
        std::env::var("POINT_TRIALS").as_deref() == Ok("1"),
        std::env::var("POINT_RELEASE").as_deref() == Ok("1"),
    );
    post(event).layer(Extension(access))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    order: String,
    event: String,
    state: Option<String>,
}

async fn event(
    State(db): State<Database>,
    Extension(EventAccess(tenant)): Extension<EventAccess>,
    Json(data): Json<Event>,
) -> Result<Json<Value>, Error> {
    let tenant = tenant.ok_or(Error::Forbidden)?;
    if !valid_order(&data.order)
        || !(1..=100).contains(&data.event.len())
        || !data
            .event
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(Error::Invalid);
    }
    if let Some(state) = data.state {
        if !matches!(state.as_str(), "pending" | "approved" | "rejected") {
            return Err(Error::Invalid);
        }
        return db
            .write
            .metric(move |c| {
                let added = c.prepare_cached(
                    "INSERT INTO mp_point_events(provider_id,event_id,tenant,at,state,local_state)
                 SELECT provider_id,?1,tenant,?2,?3,state FROM mp_attempts
                 WHERE tenant=?4 AND provider_id=?5
                 ON CONFLICT(provider_id,event_id) DO NOTHING",
                )?
                .execute(params![
                    data.event,
                    now_ms(),
                    state,
                    tenant,
                    data.order
                ])?;
                // A late positive observation can restore an expired hold.
                // Invalidate the branch cursor without exposing provider IDs.
                if added == 1 && state == "approved" {
                    c.execute(
                        "INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
                         SELECT tenant,branch,'system','system',?,'terminal.observed','terminal'
                         FROM mp_attempts WHERE tenant=? AND provider_id=? AND state='pending'",
                        params![now_ms(), tenant, data.order],
                    )?;
                }
                Ok(Json(json!({"ok":true})))
            })
            .await;
    }
    db.read.run(move|c|{
        let draft=c.prepare_cached(
            "SELECT json_object(
                'scope',json_object('tenant',a.tenant,'branch',a.branch,'user',a.actor),
                'draft',json_object('attempt',a.attempt,'amount',coalesce((SELECT t.card FROM point_tenders t
                   WHERE t.tenant=a.tenant AND t.branch=a.branch AND t.actor=a.actor AND t.attempt=a.attempt),a.amount),'order',a.provider_id,'lines',json(a.lines)))
             FROM mp_attempts a WHERE a.tenant=?1 AND a.provider_id=?2
               AND NOT EXISTS(SELECT 1 FROM mp_point_events e WHERE e.provider_id=a.provider_id AND e.event_id=?3)"
        )?.query_row(params![tenant,data.order,data.event],|r|r.get::<_,String>(0)).optional()?;
        Ok(Json(serde_json::from_str(draft.as_deref().unwrap_or("null"))?))
    }).await
}

#[cfg(test)]
#[path = "terminal_tests.rs"]
mod attempt_tests;

#[cfg(test)]
mod event_tests {
    use super::*;
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::Request,
    };
    use tower::ServiceExt;

    const ROUTE: &str = "/v1/point/event";
    const ORDER: &str = "ORD1234567890A";
    const SETTLED: &str = "ORD1234567890B";
    const OTHER: &str = "ORD1234567890C";

    fn router(db: &Database, access: EventAccess) -> Router {
        Router::new()
            .route(ROUTE, post(event).layer(Extension(access)))
            .with_state(db.clone())
    }
    async fn call(app: &Router, v: Value, expected: u16) -> Value {
        let req = Request::post(ROUTE)
            .header("Content-Type", "application/json")
            .body(Body::from(v.to_string()))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), expected, "{v}");
        let body = to_bytes(res.into_body(), 8192).await.unwrap();
        serde_json::from_slice(&body).unwrap_or_default()
    }

    #[tokio::test]
    async fn point_events_require_gateway_and_restrict_sandbox_tenant() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("event.sqlite")).unwrap();
        let valid = json!({"order":ORDER,"event":"request-1"});
        let private = crate::app(db.clone(), "private");
        call(&private, valid.clone(), 401).await;
        let req = Request::post(ROUTE)
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer private")
            .header("Origin", "https://example.com")
            .body(Body::from(valid.to_string()))
            .unwrap();
        assert_eq!(private.oneshot(req).await.unwrap().status(), 401);
        for access in [
            EventAccess::new(None, true, true, false),
            EventAccess::new(Some("shop".into()), false, true, false),
            EventAccess::new(Some("shop".into()), true, false, true),
            EventAccess::new(Some("la-veracruzana".into()), false, false, true),
        ] {
            call(&router(&db, access), valid.clone(), 403).await;
        }
        let pilot = router(
            &db,
            EventAccess::new(Some("la-veracruzana".into()), false, true, true),
        );
        assert!(call(&pilot, valid, 200).await.is_null());
        for invalid in [
            json!({"order":"ORD","event":"ok"}),
            json!({"order":"ORD1234567890a","event":"ok"}),
            json!({"order":ORDER,"event":""}),
            json!({"order":ORDER,"event":"a/b"}),
            json!({"order":ORDER,"event":"ñ"}),
            json!({"order":ORDER,"event":"a".repeat(101)}),
            json!({"order":ORDER,"event":"ok","state":"settled"}),
        ] {
            call(&pilot, invalid, 400).await;
        }
    }

    #[tokio::test]
    async fn point_reconciliation_is_idempotent_scoped_and_never_approves_or_mutates_sales() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("event.sqlite")).unwrap();
        let gateway = router(&db, EventAccess::new(Some("a".into()), true, false, false));
        db.write.run(|c|{
            for (order,tenant,state,attempt) in [(ORDER,"a","pending","a"),(SETTLED,"a","settled","b"),(OTHER,"b","pending","a")]{
                c.execute("INSERT INTO mp_attempts(tenant,branch,actor,attempt,amount,basket,lines,provider_id,created,updated,state)
                 VALUES(?,'north','clerk',?,2500,x'00',?, ?,100,100,?)",
                    params![tenant,attempt.repeat(32),
                     json!([{"id":4,"qty":2,"price":1250}]).to_string(),order,state])?;
            }
            Ok(())
        }).await.unwrap();
        let cursor = *db.changes.borrow();
        let first = json!({"order":ORDER,"event":"batch-99"});
        let draft = json!({"scope":{"tenant":"a","branch":"north","user":"clerk"},
            "draft":{"attempt":"a".repeat(32),"amount":2500,"order":ORDER,
                "lines":[{"id":4,"qty":2,"price":1250}]}});
        assert_eq!(call(&gateway, first.clone(), 200).await, draft);
        assert_eq!(call(&gateway, first.clone(), 200).await, draft);
        for order in [OTHER, "ORD0000000000Z"] {
            assert!(
                call(&gateway, json!({"order":order,"event":"batch-99"}), 200)
                    .await
                    .is_null()
            );
            call(
                &gateway,
                json!({"order":order,"event":"batch-99","state":"rejected"}),
                200,
            )
            .await;
        }
        let recorded = json!({"order":ORDER,"event":"batch-99","state":"approved"});
        let (a, b) = tokio::join!(
            call(&gateway, recorded.clone(), 200),
            call(&gateway, recorded, 200)
        );
        assert_eq!(a, json!({"ok":true}));
        assert_eq!(a, b);
        assert!(call(&gateway, first, 200).await.is_null());
        for state in ["pending", "rejected", "approved"] {
            call(
                &gateway,
                json!({"order":SETTLED,"event":state,"state":state}),
                200,
            )
            .await;
        }
        assert_eq!(*db.changes.borrow(), cursor);
        db.read.run(|c|{
            let summary=c.query_row("SELECT count(*),sum(anomaly),min(at) FROM mp_point_events",[],
                |r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)))?;
            assert_eq!((summary.0,summary.1),(4,2));
            assert!(summary.2>100);
            assert!(!c.prepare("SELECT 1 FROM mp_point_events WHERE tenant<>'a'")?.exists([])?);
            assert!(!c.prepare("SELECT 1 FROM mp_test_orders UNION ALL SELECT 1 FROM pos_sales")?.exists([])?);
            assert!(!c.prepare("SELECT 1 FROM mp_attempts WHERE updated<>100 OR state NOT IN ('settled','pending')")?.exists([])?);
            Ok(())
        }).await.unwrap();
    }
}

#[cfg(test)]
#[tokio::test]
async fn discounted_terminal_attempt_revalidates_rights_and_keeps_the_exact_line_on_retry() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("discount.sqlite")).unwrap();
    db.write.run(|c| {
        c.execute_batch(
            "INSERT INTO branches(tenant,id,name) VALUES('shop','a','Centro');
             INSERT INTO pos_tills VALUES('shop','a','Caja',1,0,0);
             INSERT INTO pos_shifts VALUES('shop','a','Caja','shift-001',NULL);
             INSERT INTO pos_products(tenant,branch,name,code,barcode,category,image,stock,price,cost,min)
             VALUES('shop','a','Pan','1','1','Panadería','',5,10,4,0);"
        )?;
        let mut cashier = Scope {
            tenant: "shop".into(), branch: "a".into(), role: "cashier".into(), user: "staff".into(),
            permissions: Some(vec!["sell".into()]),
        };
        let lines = json!([{"id":1,"qty":1,"price":9,"manualDiscount":10}]);
        let start = || Attempt {
            attempt: "a".repeat(32), amount: 9, lines: lines.clone(), order: None, state: None,
        };
        let now = now_ms();
        assert!(matches!(reserve(c, &cashier, start(), now), Err(Error::Forbidden)));
        cashier.permissions = Some(vec!["sell".into(), "discounts".into()]);
        reserve(c, &cashier, start(), now)?;
        let order = "ORD1234567890";
        reserve(c, &cashier, Attempt{ order: Some(order.into()), state: Some("pending".into()), ..start() }, now)?;
        let mut approval = Approval{
            attempt: start().attempt, amount: 9, lines: lines.clone(), order: order.into(), checked_at: now,
        };
        // A different percentage that rounds to the same nine cents is still
        // a different cart and cannot be used to confirm the pending order.
        approval.lines[0]["manualDiscount"] = json!(11);
        assert!(matches!(confirm(c, &cashier, &approval, now), Err(Error::Conflict)));
        approval.lines = lines.clone();
        confirm(c, &cashier, &approval, now)?;
        let sale = json!({"paymentRef":format!("MP-{order}"), "payments":{"Tarjeta":9}, "lines":lines});
        let mut revoked = cashier.clone();
        revoked.permissions = Some(vec!["sell".into()]);
        assert!(matches!(reserve(c, &revoked, start(), now), Err(Error::Forbidden)));
        assert!(matches!(confirm(c, &revoked, &approval, now), Err(Error::Forbidden)));
        assert!(matches!(settle(c, &revoked, &sale, 9), Err(Error::Forbidden)));
        settle(c, &cashier, &sale, 9)
    }).await.unwrap();
}
