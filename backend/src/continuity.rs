//! Prepared store credit is assigned to one operator, opening and device.
//! Sync spends the existing grant in order, never a second online allowance.
use super::*;

#[path = "collection.rs"]
mod collection;
pub(super) use collection::detail;

fn device(v: &Value) -> Result<[u8; 32]> {
    let secret = text(&v["device"], 100)?;
    if secret.len() < 32
        || !secret
            .bytes()
            .all(|x| x.is_ascii_alphanumeric() || b"-_".contains(&x))
    {
        return Err(Error::Invalid);
    }
    Ok(Sha256::digest(secret.as_bytes()).into())
}

pub(super) fn guard(c: &Connection, s: &Scope, box_name: Option<&str>) -> Result<()> {
    if c.prepare_cached(
        "SELECT 1 FROM credit_reservations WHERE tenant=? AND branch=?
         AND closed IS NULL AND (?3 IS NULL OR box=?3)",
    )?
    .exists(params![s.tenant, s.branch, box_name])?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn reservations(c: &Connection, s: &Scope, v: &Value, only: Option<i64>) -> Result<Vec<Value>> {
    if s.role != "owner" {
        return Ok(vec![]);
    }
    let proof = if v.get("device").is_some() {
        Some(device(v)?)
    } else {
        None
    };
    docs(c,"SELECT json_object('id',r.id,'box',r.box,'actor',r.actor,'account',a.id,'name',a.name,
         'amount',r.amount,'remaining',r.remaining,'next',r.next,'expires',r.expires,'due',r.due,'shiftId',r.shift_id,
         'mine',json(iif(r.device=?3 AND r.actor=?4,'true','false')))
         FROM credit_reservations r JOIN credit_accounts a ON a.id=r.account
         WHERE r.tenant=?1 AND r.branch=?2 AND r.closed IS NULL AND (?5 IS NULL OR r.id=?5) ORDER BY r.id",
         params![s.tenant,s.branch,proof,s.user,only])
}

fn attempt(c: &Connection, s: &Scope, request: &Value) -> Result<Value> {
    let raw:Option<(String,String)>=c.prepare_cached(
        "SELECT action,result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=?
        AND action IN ('/continuity','/sales')")?
        .query_row(params![s.tenant,s.branch,s.user,text(request,100)?], |r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let Some((path, raw)) = raw else {
        return Ok(json!({"found":false}));
    };
    let result: Value = serde_json::from_str(&raw)?;
    if path == "/sales" {
        s.require("sell")?;
        if result["credit"].get("provisional").is_some() {
            s.require_owner()?
        } else if result.get("external").is_none() {
            return Ok(json!({"found":false}));
        }
        if result["lines"]
            .as_array()
            .is_some_and(|l| l.iter().any(|v| v.get("manualDiscount").is_some()))
        {
            s.require("discounts")?;
        }
    } else if result["action"] == "match" {
        s.require("finance")?
    } else {
        s.require_owner()?
    }
    Ok(json!({"found":true,"result":result}))
}

pub(super) fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    if let Some(key) = v.get("attempt") {
        return attempt(c, s, key);
    }
    if let Some(rows) = v.get("rows") {
        return deposits::preview(c, s, rows);
    }
    if !s.can("sell") && !s.can("finance") && !s.can("credit") {
        return Err(Error::Forbidden);
    }
    Ok(
        json!({"now":now_ms(),"today":day(c)?,"canReconcile":s.can("finance"),
        "external":deposits::list(c,s)?,"reservations":reservations(c,s,v,None)?}),
    )
}

pub(super) fn write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let action = text(&v["action"], 20)?;
    if action == "match" {
        return deposits::reconcile(c, s, v);
    }
    s.require_owner()?;
    if action == "release" {
        return release(c, s, v);
    }
    let key = id(&v["account"])?;
    let a = credit::account(c, s, key)?;
    if a["version"] != v["version"] {
        return Err(Error::Conflict);
    }
    if action == "reserve" {
        return reserve(c, s, v, &a);
    }
    collection::write(c, s, v, &a, action)
}

fn reserve(c: &Connection, s: &Scope, v: &Value, a: &Value) -> Result<Value> {
    let key = id(&a["id"])?;
    let name = text(&v["box"], 100)?;
    require_shift(c, s, name, v)?;
    let shift = text(&v["shiftId"], 100)?;
    let amount = number(&v["amount"], 1, PRICE)?;
    let due = credit::due(c, v)?;
    let proof = device(v)?;
    if !credit::enabled(c, s)?
        || a["blocked"] != false
        || a["overdue"] != 0
        || a["disputed"] != false
        || amount > id(&a["limit"])? - number(&a["balance"], 0, PRICE)?
        || cash::pending(c, s, name)?.is_some()
        || c.prepare_cached(
            "SELECT 1 FROM credit_reservations WHERE tenant=?1 AND branch=?2 AND closed IS NULL
        AND (device<>?3 OR actor<>?4 OR shift_id<>?5 OR account=?6)",
        )?
        .exists(params![s.tenant, s.branch, proof, s.user, shift, key])?
    {
        return Err(Error::Conflict);
    }
    let now = now_ms();
    let end = now + 4 * 60 * 60 * 1000;
    c.execute(
        "INSERT INTO credit_reservations(tenant,branch,account,device,actor,box,shift_id,
        amount,remaining,created,expires,due) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        params![
            s.tenant, s.branch, key, proof, s.user, name, shift, amount, amount, now, end, due
        ],
    )?;
    let res = c.last_insert_rowid();
    check(c.execute(
        "UPDATE credit_accounts SET version=version+1 WHERE id=?",
        [key],
    )?)?;
    s.audit(c, "credit.reserve", &res.to_string())?;
    let grant = reservations(c, s, v, Some(res))?
        .pop()
        .ok_or(Error::Internal)?;
    Ok(json!({"action":"reserve","id":res,"reservation":grant,"now":now}))
}

fn release(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let res = id(&v["id"])?;
    let key: i64 = c
        .prepare_cached(
            "UPDATE credit_reservations SET closed=? WHERE tenant=? AND branch=? AND actor=?
        AND id=? AND device=? AND next=? AND closed IS NULL RETURNING account",
        )?
        .query_row(
            params![
                now_ms(),
                s.tenant,
                s.branch,
                s.user,
                res,
                device(v)?,
                id(&v["next"])?
            ],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::Conflict)?;
    check(c.execute(
        "UPDATE credit_accounts SET version=version+1 WHERE id=?",
        [key],
    )?)?;
    s.audit(c, "credit.release", &res.to_string())?;
    Ok(json!({"action":"release","id":res}))
}

pub(super) struct Consumption {
    reservation: i64,
    seq: i64,
    issued: i64,
}

impl Consumption {
    pub(super) fn folio(&self) -> String {
        format!("R{}-{}", self.reservation, self.seq)
    }
    pub(super) fn save(&self, c: &Connection, ticket: i64) -> Result<()> {
        c.execute(
            "INSERT INTO credit_consumptions(reservation,seq,issued,ticket) VALUES(?,?,?,?)",
            params![self.reservation, self.seq, self.issued, ticket],
        )?;
        Ok(())
    }
}

pub(super) fn consume(c: &Connection, s: &Scope, v: &Value, amount: i64) -> Result<Consumption> {
    s.require_owner()?;
    if v["received"] != 0
        || lines(&v["lines"])?
            .iter()
            .any(|l| l.get("manualDiscount").is_some())
    {
        return Err(Error::Invalid);
    }
    let src = &v["credit"];
    let seq = id(&src["seq"])?;
    let reservation = id(&src["reservation"])?;
    let issued = id(&src["createdAt"])?;
    // Server time is supplied on reservation. An interrupted upload may arrive
    // after expiry, but it must still consume the original, unreleased grant.
    check(c.prepare_cached("UPDATE credit_reservations SET remaining=remaining-?1,next=next+1
        WHERE tenant=?2 AND branch=?3 AND id=?4 AND actor=?5 AND account=?6 AND box=?7
        AND shift_id=?8 AND due=?9 AND device=?10 AND next=?11 AND closed IS NULL
        AND remaining>=?1 AND ?12>=created-60000 AND ?12<expires AND ?12<=?13+60000
        AND NOT EXISTS(SELECT 1 FROM credit_consumptions WHERE reservation=?4 AND seq=?11-1 AND issued>?12)")?
        .execute(params![amount,s.tenant,s.branch,reservation,s.user,id(&src["id"])?,
           text(&v["box"],100)?,text(&v["shiftId"],100)?,text(&src["due"],10)?,device(src)?,seq,issued,now_ms()])?)?;
    Ok(Consumption {
        reservation,
        seq,
        issued,
    })
}
