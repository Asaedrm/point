//! Trial and manually verified plans use separate ledgers. A client cannot
//! choose its own rights, expiration or renewal.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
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

#[path = "rates.rs"]
pub(crate) mod rates;
pub(crate) use rates::validate_rates;

type Output = Result<Json<Value>, Error>;

pub fn routes() -> Router<Database> {
    Router::new()
        .route(
            "/platform/website",
            get(crate::website::report).post(crate::website::change),
        )
        .route("/subscription", get(subscription))
        .route("/subscription/quote", post(quote))
        .route("/subscription/activate", post(activate))
        .route("/subscription/cancel", post(cancel))
        .route("/coupons", get(coupons))
        .route("/coupons/history", post(history))
        .route("/coupons/save", post(save))
}

pub(crate) fn sandbox() -> bool {
    cfg!(test) || std::env::var("POINT_TRIALS").as_deref() == Ok("1")
}

// A local process without explicit trials or a release profile cannot read
// or import commercial accounting data. Unknown flags fail closed.
pub(crate) fn commercial_environment() -> bool {
    let off = |name: &str| {
        matches!(
            std::env::var(name).as_deref(),
            Ok("0") | Err(std::env::VarError::NotPresent)
        )
    };
    !sandbox()
        && std::env::var("POINT_RELEASE").as_deref() == Ok("1")
        && off("POINT_TRIALS")
        && off("POINT_WALLET_DEMO")
}

pub(crate) fn settlements_enabled() -> bool {
    commercial_environment()
        && std::env::var("POINT_MEMBERSHIP_SETTLEMENTS").as_deref() == Ok("1")
        && crate::support::platform_identity().is_some()
}

fn admin(s: &Scope) -> bool {
    sandbox() && crate::support::platform(s)
}

fn owner(s: &Scope) -> Result<(), Error> {
    s.require_owner()?;
    if !sandbox() {
        return Err(Error::Forbidden);
    }
    Ok(())
}

pub fn current(c: &Connection, s: &Scope, now: i64) -> Result<(String, Option<i64>), Error> {
    tenant_plan(c, &s.tenant, now)
}

pub(crate) fn tenant_plan(
    c: &Connection,
    tenant: &str,
    now: i64,
) -> Result<(String, Option<i64>), Error> {
    if settlements_enabled() {
        return paid_plan(c, tenant, now);
    }
    if sandbox()
        && let Some(row) = c
            .prepare_cached(
                "SELECT plan,until_ms FROM trial_subscriptions WHERE tenant=?1 AND until_ms>?2
                 UNION ALL SELECT q.plan,q.until_ms FROM trial_schedule q
                 JOIN trial_subscriptions p ON p.tenant=q.tenant
                 WHERE q.tenant=?1 AND p.until_ms<=?2 AND q.until_ms>?2 LIMIT 1",
            )?
            .query_row(params![tenant, now], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
    {
        return Ok(row);
    }
    Ok(("Esencial".into(), None))
}

// Adjacent renewals extend the displayed validity. A refunded month breaks
// the chain without deleting or shifting any later, independently paid term.
pub(crate) fn paid_plan(
    c: &Connection,
    tenant: &str,
    now: i64,
) -> Result<(String, Option<i64>), Error> {
    let mut stmt = c.prepare_cached(
        "SELECT plan,starts_ms,until_ms FROM membership_terms
         WHERE tenant=? AND until_ms>? ORDER BY plan='Plus' DESC,starts_ms",
    )?;
    let mut rows = stmt.query(params![tenant, now])?;
    let mut plan = "Esencial".to_owned();
    let mut until = None;
    while let Some(row) = rows.next()? {
        let tier: String = row.get(0)?;
        let start: i64 = row.get(1)?;
        if until.is_some() && tier != plan {
            break;
        }
        if start <= until.unwrap_or(now) {
            plan = tier;
            until = Some(row.get(2)?);
        }
    }
    Ok((plan, until))
}

pub(crate) fn plus_until(c: &Connection, tenant: &str) -> Result<Option<i64>, Error> {
    if settlements_enabled() {
        return Ok(c
            .prepare_cached("SELECT max(until_ms) FROM membership_terms WHERE tenant=? AND plan='Plus' AND starts_ms<=?")?
            .query_row(params![tenant,now_ms()], |r| r.get(0))?);
    }
    if !sandbox() {
        return Ok(None);
    }
    Ok(c.prepare_cached(
        "SELECT coalesce((SELECT until_ms FROM trial_subscriptions WHERE tenant=?1 AND plan='Plus'),
         (SELECT max(until_ms) FROM trial_activations WHERE tenant=?1 AND plan='Plus'))",
    )?.query_row([tenant], |r| r.get(0))?)
}

pub fn days(plan: &str) -> i64 {
    match plan {
        "Plus" => 365,
        "Pro" => 90,
        _ => 30,
    }
}
fn status(c: &Connection, s: &Scope) -> Output {
    let now = now_ms();
    let (plan, until) = current(c, s, now)?;
    let commercial = settlements_enabled();
    let mut next: Option<String> = if sandbox() && until.is_some() {
        c.prepare_cached(
            "SELECT q.plan FROM trial_schedule q JOIN trial_subscriptions p USING(tenant)
             WHERE q.tenant=? AND p.until_ms>?",
        )?
        .query_row(params![s.tenant, now], |r| r.get(0))
        .optional()?
    } else if commercial && let Some(end) = until {
        let following = paid_plan(c, &s.tenant, end)?.0;
        (following != "Esencial" && following != plan).then_some(following)
    } else {
        None
    };
    let mut cancelled = next.as_deref() == Some("Esencial");
    let mut result = json!({"plan":plan,"until":until,"commercial":commercial,
        "sandbox":sandbox(),"plans":rates::plans(c, sandbox(), now)?,"couponAdmin":admin(s),
        "superAdmin":crate::support::platform(s),"supportAgent":crate::support::can_support(s)});
    if commercial {
        cancelled = rates::paid_status(c, &s.tenant, now, &mut result)?;
        if cancelled && until.is_some() && next.is_none() {
            next = Some("Esencial".into());
        }
    }
    result["cancelAtEnd"] = json!(cancelled);
    result["nextPlan"] = json!(next);
    Ok(Json(result))
}

async fn subscription(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    s.require_owner()?;
    db.read
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let result = status(&tx, &s)?;
            tx.commit()?;
            Ok(result)
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    plan: String,
    code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Activation {
    plan: String,
    code: String,
    months: i64,
    due: i64,
    request_id: Uuid,
    rate_version: Option<i64>,
}

fn normalize(value: &str) -> Result<String, Error> {
    let code = value.trim().to_ascii_uppercase();
    if !(3..=32).contains(&code.len())
        || !code.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'-')
    {
        return Err(Error::Invalid);
    }
    Ok(code)
}

fn offer(c: &Connection, s: &Scope, plan: &str, code: &str, now: i64) -> Result<Value, Error> {
    if !code.trim().is_empty() && crate::support::reserved(&s.tenant, &s.user) {
        return Err(Error::Forbidden);
    }
    let (price, version) = rates::current_price(c, true, plan, now)?;
    let mut due = price;
    let mut months = 1;
    let code = if code.trim().is_empty() {
        String::new()
    } else {
        normalize(code)?
    };
    if !code.is_empty() {
        let (kind, benefit) = c
            .prepare_cached(
                "SELECT kind,benefit FROM trial_coupons p WHERE p.code=?1 AND p.plan IN ('*',?2)
             AND active=1 AND starts<=?3 AND ends>?3
             AND NOT EXISTS(SELECT 1 FROM trial_activations WHERE code=?1 AND tenant=?4)
             AND max_uses>(SELECT count(*) FROM trial_activations WHERE code=?1)",
            )?
            .query_row(params![code, plan, now, s.tenant], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()?
            .ok_or(Error::Conflict)?;
        match kind.as_str() {
            "percent" => due = (price * (100 - benefit) + 50) / 100,
            "amount" => due = (price - benefit).max(0),
            "months" => {
                months = benefit;
                due = 0
            }
            _ => return Err(Error::Internal),
        }
    }
    let (active, expiry) = current(c, s, now)?;
    let mut start = if plan == active || active == "Plus" {
        expiry.unwrap_or(now)
    } else {
        now
    };
    if active == "Plus" && plan == "Pro" {
        start = c
            .prepare_cached("SELECT until_ms FROM trial_schedule WHERE tenant=? AND plan='Pro'")?
            .query_row([&s.tenant], |r| r.get(0))
            .optional()?
            .unwrap_or(start);
    }
    let until = term_end(c, start, months)?;
    Ok(
        json!({"plan":plan,"price":price,"rateVersion":version,"due":due,"months":months,"starts":start,"until":until,"code":code}),
    )
}

// Clamp e.g. Jan 31 + one month to the last day in February, UTC.
pub(crate) fn term_end(c: &Connection, start: i64, months: i64) -> Result<i64, Error> {
    Ok(c.query_row(
        "SELECT unixepoch(?1/1000,'unixepoch','+'||?2||' months','floor')*1000+?1%1000",
        params![start, months],
        |r| r.get(0),
    )?)
}

async fn quote(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Selection>,
) -> Output {
    owner(&s)?;
    db.read
        .run(move |c| Ok(Json(offer(c, &s, &v.plan, &v.code, now_ms())?)))
        .await
}

async fn activate(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Activation>,
) -> Output {
    owner(&s)?;
    // Worker runs this inside a write transaction. No slot is consumed by a
    // quote, by a failed activation, or by a retry after a lost response.
    db.write.run(move|c|{
        let request=v.request_id.simple().to_string();
        let code=v.code.trim().to_ascii_uppercase();
        if let Some(same)=c.prepare_cached(
            "SELECT actor=?3 AND a.plan=?4 AND coalesce(code,'')=?5 AND months=?6 AND due=?7 AND r.version=?8
             FROM trial_activations a JOIN membership_trial_rates r USING(tenant,request_id)
             WHERE tenant=?1 AND request_id=?2")?
            .query_row(params![s.tenant,request,s.user,v.plan,code,v.months,v.due,v.rate_version.unwrap_or(1)],|r|r.get::<_,bool>(0)).optional()? {
            return if same {status(c,&s)}else{Err(Error::Conflict)}
        }
        let now=now_ms();
        let result=offer(c,&s,&v.plan,&code,now)?;
        if result["due"]!=v.due || result["months"]!=v.months || result["rateVersion"]!=v.rate_version.unwrap_or(1) {return Err(Error::Conflict)}
        let until=result["until"].as_i64().ok_or(Error::Internal)?;
        c.execute("INSERT INTO trial_activations VALUES(?,?,?,?,nullif(?,''),?,?,?,?)",
            params![s.tenant,request,s.user,v.plan,code,v.due,v.months,now,until])?;
        let (active,expiry)=current(c,&s,now)?;
        if active=="Plus" && v.plan=="Pro" {
            c.execute("INSERT INTO trial_schedule VALUES(?,'Pro',?) ON CONFLICT(tenant)
                DO UPDATE SET plan='Pro',until_ms=excluded.until_ms", params![s.tenant,until])?;
        } else {
            if active=="Plus" {
                c.execute("UPDATE trial_schedule SET until_ms=until_ms+? WHERE tenant=? AND plan='Pro'",
                    params![until-expiry.unwrap_or(now),s.tenant])?;
                c.execute("DELETE FROM trial_schedule WHERE tenant=? AND plan='Esencial'", [&s.tenant])?;
            } else {
                c.execute("DELETE FROM trial_schedule WHERE tenant=?", [&s.tenant])?;
            }
            c.execute("INSERT INTO trial_subscriptions VALUES(?,?,?) ON CONFLICT(tenant) DO UPDATE SET plan=excluded.plan,until_ms=excluded.until_ms",
                params![s.tenant,v.plan,until])?;
        }
        s.audit(c,"subscription.activate",&v.plan)?;
        status(c,&s)
    }).await
}

async fn cancel(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(input): Json<rates::Cancellation>,
) -> Output {
    s.require_owner()?;
    if !sandbox() {
        if !settlements_enabled() {
            return Err(Error::Forbidden);
        }
        return db
            .write
            .run(move |c| {
                rates::cancel(c, &s, input, now_ms())?;
                status(c, &s)
            })
            .await;
    }
    // Commercial and trial messages cannot be replayed on each other's channel.
    if !input.empty() {
        return Err(Error::Invalid);
    }
    db.write
        .run(move |c| {
            let now = now_ms();
            let (plan, until) = current(c, &s, now)?;
            if let Some(until) = until {
                // Materialize Pro after a completed downgrade. Never shorten
                // a period already paid for, including a queued one.
                if plan == "Pro" {
                    c.execute(
                        "UPDATE trial_subscriptions SET plan='Pro',until_ms=? WHERE tenant=?",
                        params![until, s.tenant],
                    )?;
                    c.execute(
                        "DELETE FROM trial_schedule WHERE tenant=? AND plan='Pro'",
                        [&s.tenant],
                    )?;
                }
                if c.execute(
                    "INSERT OR IGNORE INTO trial_schedule VALUES(?,'Esencial',NULL)",
                    [&s.tenant],
                )? > 0
                {
                    s.audit(c, "subscription.cancel", "Esencial")?;
                }
            }
            status(c, &s)
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Coupon {
    code: String,
    kind: String,
    benefit: i64,
    plan: String,
    starts: i64,
    ends: i64,
    max_uses: i64,
    active: bool,
    version: i64,
}

async fn save(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Coupon>,
) -> Output {
    if !admin(&s) {
        return Err(Error::Forbidden);
    }
    let code = normalize(&v.code)?;
    if !matches!(v.plan.as_str(), "*" | "Pro" | "Plus")
        || !(1..=1000000).contains(&v.max_uses)
        || v.starts < 0
        || v.ends <= v.starts
        || v.ends > 4_102_444_800_000
        || v.version < 0
        || !match v.kind.as_str() {
            "percent" => (1..=100).contains(&v.benefit),
            "months" => (1..=12).contains(&v.benefit),
            "amount" => (1..=if v.plan == "Plus" { 14900 } else { 7900 }).contains(&v.benefit),
            _ => false,
        }
    {
        return Err(Error::Invalid);
    }
    db.write.run(move|c|{
        // Once issued the benefit and target tier are immutable. Changing a
        // campaign window never erases its redemption history.
        if c.query_row("SELECT EXISTS(SELECT 1 FROM site_campaigns WHERE sandbox=1 AND code=?)",[&code],|r|r.get::<_,bool>(0))? {
            return Err(Error::Conflict)
        }
        let changed=if v.version==0 {
            c.execute("INSERT INTO trial_coupons(code,kind,benefit,plan,starts,ends,max_uses,active,created)
                VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(code) DO NOTHING",
                params![code,v.kind,v.benefit,v.plan,v.starts,v.ends,v.max_uses,v.active,now_ms()])?
        }else{
            c.execute("UPDATE trial_coupons SET starts=?5,ends=?6,max_uses=?7,active=?8,version=version+1
                WHERE code=?1 AND kind=?2 AND benefit=?3 AND plan=?4 AND version=?9
                AND ?7>=(SELECT count(*) FROM trial_activations WHERE code=?1)",
                params![code,v.kind,v.benefit,v.plan,v.starts,v.ends,v.max_uses,v.active,v.version])?
        };
        if changed!=1{return Err(Error::Conflict)}
        s.audit(c,"coupon.save",&code)?;
        Ok(Json(json!({"ok":true})))
    }).await
}

async fn coupons(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    if !admin(&s) {
        return Err(Error::Forbidden);
    }
    db.read.run(move|c|{
        let rows=c.prepare_cached("SELECT p.code,kind,benefit,p.plan,starts,ends,max_uses,active,version,
            count(a.code),coalesce(sum(a.due),0) FROM trial_coupons p
            LEFT JOIN trial_activations a ON p.code=a.code GROUP BY p.code ORDER BY created DESC, p.code")?
            .query_map([],|r|Ok(json!({"code":r.get::<_,String>(0)?,"kind":r.get::<_,String>(1)?,
                "benefit":r.get::<_,i64>(2)?,"plan":r.get::<_,String>(3)?,"starts":r.get::<_,i64>(4)?,
                "ends":r.get::<_,i64>(5)?,"maxUses":r.get::<_,i64>(6)?,"active":r.get::<_,bool>(7)?,
                "version":r.get::<_,i64>(8)?,"used":r.get::<_,i64>(9)?,"total":r.get::<_,i64>(10)?})))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"coupons":rows})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Campaign {
    code: String,
    #[serde(default)]
    offset: i64,
}

async fn history(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Campaign>,
) -> Output {
    if !admin(&s) || !crate::support::platform(&s) {
        return Err(Error::Forbidden);
    }
    let code = normalize(&v.code)?;
    if !(0..=1_000_000).contains(&v.offset) {
        return Err(Error::Invalid);
    }
    db.write
        .run(move |c| {
            let mut rows = c
                .prepare_cached(
                    "SELECT tenant,plan,at,due,months,until_ms FROM trial_activations WHERE code=?
             ORDER BY at DESC,tenant LIMIT 21 OFFSET ?",
                )?
                .query_map(params![code, v.offset], |r| {
                    Ok(json!({
                        "tenant":r.get::<_,String>(0)?, "plan":r.get::<_,String>(1)?,
                        "at":r.get::<_,i64>(2)?, "due":r.get::<_,i64>(3)?,
                        "months":r.get::<_,i64>(4)?, "until":r.get::<_,i64>(5)?
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let more = rows.len() > 20;
            rows.truncate(20);
            s.audit(c, "coupon.history", &code)?;
            Ok(Json(json!({"rows":rows,"more":more})))
        })
        .await
}

#[cfg(test)]
#[path = "membership_tests.rs"]
mod tests;
