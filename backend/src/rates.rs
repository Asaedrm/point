//! Effective-dated MXN schedules. Never use the latest price for a historical payment.
use super::*;

pub(crate) fn validate_rates(c: &Connection) -> rusqlite::Result<()> {
    c.prepare("SELECT sandbox,plan,version,effective,gross,months FROM membership_rates")?;
    c.prepare("SELECT sandbox,reference_digest,plan,version FROM membership_payment_rates")?;
    c.prepare("SELECT tenant,request_id,sandbox,plan,version FROM membership_trial_rates")?;
    c.prepare(
        "SELECT tenant,request_id,actor,until_ms,through_id,at FROM membership_cancellations",
    )?;
    let valid: bool = c.query_row(
        "SELECT (SELECT count(*) FROM membership_rates WHERE version=1 AND effective='1970-01-01'
                    AND gross=CASE plan WHEN 'Pro' THEN 7900 ELSE 14900 END AND months=1)=4
            AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
                 ('membership_pin_payment','membership_pin_trial','membership_rates_append',
                  'membership_rates_locked','membership_rates_keep'))=5",
        [],
        |r| r.get(0),
    )?;
    if !valid {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(())
}

pub(crate) fn current_price(
    c: &Connection,
    sandbox: bool,
    plan: &str,
    now: i64,
) -> Result<(i64, i64), Error> {
    if !matches!(plan, "Pro" | "Plus") {
        return Err(Error::Invalid);
    }
    Ok(c.prepare_cached(
        "SELECT gross,version FROM membership_rates WHERE sandbox=? AND plan=?
         AND effective<=date(?/1000,'unixepoch') ORDER BY effective DESC LIMIT 1",
    )?
    .query_row(params![sandbox, plan, now], |r| Ok((r.get(0)?, r.get(1)?)))?)
}

pub(super) fn plans(c: &Connection, sandbox: bool, now: i64) -> Result<Value, Error> {
    let mut plans = vec![json!({"name":"Esencial","price":0,"days":days("Esencial")})];
    for name in ["Pro", "Plus"] {
        let (price, version) = current_price(c, sandbox, name, now)?;
        plans.push(json!({"name":name,"price":price,"days":days(name),"rateVersion":version}));
    }
    Ok(Value::Array(plans))
}

pub(crate) fn schedule(c: &Connection, sandbox: bool) -> Result<Value, Error> {
    Ok(Value::Array(c.prepare_cached("SELECT plan,version,effective,gross,months FROM membership_rates
        WHERE sandbox=? ORDER BY effective DESC,plan")?
        .query_map([sandbox],|r|Ok(json!({"plan":r.get::<_,String>(0)?,"version":r.get::<_,i64>(1)?,
            "effective":r.get::<_,String>(2)?,"gross":r.get::<_,i64>(3)?,"months":r.get::<_,i64>(4)?})))?
        .collect::<rusqlite::Result<Vec<_>>>()?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Cancellation {
    request_id: Option<Uuid>,
    through_id: Option<i64>,
    until_ms: Option<i64>,
}
impl Cancellation {
    pub(super) fn empty(&self) -> bool {
        self.request_id.is_none() && self.through_id.is_none() && self.until_ms.is_none()
    }
}

// Both values change on an early renewal. A stale confirmation cannot cancel
// another term, even if a refund and a replacement have the same end date.
fn horizon(c: &Connection, tenant: &str, now: i64) -> Result<Option<(i64, i64, bool)>, Error> {
    Ok(c.prepare_cached("WITH due AS (
        SELECT max(s.id) last_id,max(s.until_ms) finish
        FROM membership_settlements s JOIN membership_payments p USING(sandbox,reference_digest)
        WHERE p.tenant=?1 AND p.sandbox=0 AND p.refunded=0 AND s.confirmed_refund=0 AND s.until_ms>?2
        )
        SELECT last_id,finish,EXISTS(SELECT 1 FROM membership_cancellations
            WHERE tenant=?1 AND through_id>=last_id AND until_ms>=finish)
        FROM due WHERE last_id IS NOT NULL")?
        .query_row(params![tenant,now], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?)
}

pub(super) fn paid_status(
    c: &Connection,
    tenant: &str,
    now: i64,
    out: &mut Value,
) -> Result<bool, Error> {
    // Return only data owned by this business. Never expose references, digests
    // or platform operator details through the POS response.
    if let Some(last)=c.prepare_cached("SELECT p.plan,p.day,p.gross,p.refunded,r.version,s.starts_ms,s.until_ms
        FROM membership_payments p JOIN membership_settlements s USING(sandbox,reference_digest)
        JOIN membership_payment_rates r USING(sandbox,reference_digest,plan)
        WHERE p.tenant=? AND p.sandbox=0 ORDER BY max(s.confirmed_at,p.imported_at) DESC,s.id DESC LIMIT 1")?
        .query_row([tenant],|r|Ok(json!({"plan":r.get::<_,String>(0)?,"day":r.get::<_,String>(1)?,
            "gross":r.get::<_,i64>(2)?,"refunded":r.get::<_,i64>(3)?,"rateVersion":r.get::<_,i64>(4)?,
            "starts":r.get::<_,Option<i64>>(5)?,"until":r.get::<_,Option<i64>>(6)?}))).optional()? {
        out["lastPayment"]=last;
    }
    if let Some((id, until, cancelled)) = horizon(c, tenant, now)? {
        out["throughId"] = json!(id);
        out["paidThrough"] = json!(until);
        if let Some((plan, starts)) = c
            .prepare_cached(
                "SELECT plan,starts_ms FROM membership_terms
            WHERE tenant=? AND starts_ms>? ORDER BY starts_ms LIMIT 1",
            )?
            .query_row(params![tenant, now], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()?
        {
            out["scheduled"] = json!({"plan":plan,"starts":starts});
        }
        return Ok(cancelled);
    }
    Ok(false)
}

pub(super) fn cancel(
    c: &Connection,
    s: &Scope,
    input: Cancellation,
    now: i64,
) -> Result<(), Error> {
    s.require_owner()?;
    let (Some(request), Some(id), Some(end)) = (input.request_id, input.through_id, input.until_ms)
    else {
        return Err(Error::Invalid);
    };
    let request = request.simple().to_string();
    if let Some(same) = c
        .prepare_cached(
            "SELECT actor=? AND through_id=? AND until_ms=?
         FROM membership_cancellations WHERE tenant=? AND request_id=?",
        )?
        .query_row(params![s.user, id, end, s.tenant, request], |r| {
            r.get::<_, bool>(0)
        })
        .optional()?
    {
        return if same { Ok(()) } else { Err(Error::Conflict) };
    }
    let (through, until, already) = horizon(c, &s.tenant, now)?.ok_or(Error::Conflict)?;
    if (id, end) != (through, until) {
        return Err(Error::Conflict);
    }
    if !already {
        c.execute(
            "INSERT INTO membership_cancellations VALUES(?,?,?,?,?,?)",
            params![s.tenant, request, s.user, end, id, now],
        )?;
        s.audit(c, "subscription.cancel", "Esencial")?;
        c.execute(
            "INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
            SELECT tenant,id,'system','system',?,'subscription.changed','membership'
            FROM branches WHERE tenant=? AND id<>?",
            params![now, s.tenant, s.branch],
        )?;
    }
    Ok(())
}
