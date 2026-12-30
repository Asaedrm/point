//! A single sale may include cash and one verified Point transaction.
//! A card refund remains payable until a fresh provider read confirms it.
use super::*;

pub(crate) fn bind(
    c: &Connection,
    s: &Scope,
    attempt: &str,
    amount: i64,
    fields: &Value,
    new: bool,
) -> Result<()> {
    let existing: Option<(String,i64,String,String)> = c.query_row(
        "SELECT account,card,box,shift_id FROM point_tenders WHERE tenant=? AND branch=? AND actor=? AND attempt=?",
        params![s.tenant,s.branch,s.user,attempt],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
    if fields.is_null() {
        return if existing.is_none() {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let account = text(&fields["account"], 120)?;
    let card = number(&fields["card"], 1, amount)?;
    let name = text(&fields["box"], 100)?;
    let shift = text(&fields["shiftId"], 100)?;
    if let Some((a, part, till, opened)) = existing {
        if account != a || card != part || name != till || shift != opened {
            return Err(Error::Conflict);
        }
        return Ok(());
    }
    if !new {
        return Err(Error::Conflict);
    }
    require_shift(c, s, name, fields)?;
    if cash::pending(c, s, name)?.is_some() {
        return Err(Error::Conflict);
    }
    c.execute("INSERT INTO point_tenders(tenant,branch,actor,attempt,account,box,shift_id,card) VALUES(?,?,?,?,?,?,?,?)",
        params![s.tenant,s.branch,s.user,attempt,account,name,shift,card])?;
    Ok(())
}
pub(crate) fn matches(
    c: &Connection,
    s: &Scope,
    v: &Value,
    order: &str,
    total: i64,
) -> Result<bool> {
    let row:Option<(i64,String,String)>=c.query_row("SELECT t.card,t.box,t.shift_id FROM point_tenders t JOIN mp_attempts a USING(tenant,branch,actor,attempt)
        WHERE a.provider_id=? AND t.tenant=? AND t.branch=? AND t.actor=? AND t.ticket IS NULL",
        params![order,s.tenant,s.branch,s.user],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
    let Some((card, box_name, shift)) = row else {
        return Ok(v["payments"]["Tarjeta"] == total);
    };
    if c.prepare_cached("SELECT 1 FROM point_returns WHERE provider_id=? AND ticket IS NULL")?
        .exists([order])?
    {
        return Ok(false);
    }
    let parts = if card == total {
        json!({"Tarjeta":card})
    } else {
        json!({"Tarjeta":card,"Efectivo":total-card})
    };
    Ok(card <= total && v["payments"] == parts && v["box"] == box_name && v["shiftId"] == shift)
}
pub(super) fn attach(c: &Connection, s: &Scope, t: &Value) -> Result<()> {
    if let Some(order) = t["paymentRef"].as_str().and_then(|r| r.strip_prefix("MP-")) {
        c.execute("UPDATE point_tenders SET ticket=? WHERE tenant=? AND branch=? AND actor=? AND attempt=(SELECT attempt FROM mp_attempts WHERE provider_id=?) AND ticket IS NULL",
            params![id(&t["id"])?,s.tenant,s.branch,s.user,order])?;
    }
    Ok(())
}
pub(super) fn refund(c: &Connection, s: &Scope, t: &Value, event: &mut Value) -> Result<()> {
    let Some(card) = event["payments"]["Tarjeta"].as_i64() else {
        return Ok(());
    };
    let Some(order) = t["paymentRef"].as_str().and_then(|r| r.strip_prefix("MP-")) else {
        return Ok(());
    };
    let ticket = id(&t["id"])?;
    let changed=c.execute("INSERT INTO point_returns(provider_id,ticket,amount,previous,actor,created)
        SELECT ?1,ticket,?2,coalesce((SELECT sum(amount) FROM point_returns WHERE provider_id=?1),0),?3,?4
        FROM point_tenders WHERE tenant=?5 AND branch=?6 AND ticket=?7",
        params![order,card,s.user,now_ms(),s.tenant,s.branch,ticket])?;
    if changed == 1 {
        event["cardReturn"] = json!(c.last_insert_rowid());
    }
    Ok(())
}
pub(super) fn list(c: &Connection, s: &Scope, _: &Value) -> Result<Value> {
    s.require("sell")?;
    let branch = s.can("branchSales");
    let mut rows=docs(c,"SELECT json_object('order',a.provider_id,'card',t.card,'total',a.amount,'state',a.state,'at',a.created,
        'ticket',t.ticket,'box',t.box,'reference',t.settlement,'net',t.net,'fee',t.fee,'returnedAtMatch',t.refunded_at_match,
        'returned',coalesce((SELECT sum(amount) FROM point_returns WHERE provider_id=a.provider_id AND completed IS NOT NULL),0),
        'next',(SELECT id FROM point_returns WHERE provider_id=a.provider_id AND completed IS NULL ORDER BY id LIMIT 1),
        'due',(SELECT amount FROM point_returns WHERE provider_id=a.provider_id AND completed IS NULL ORDER BY id LIMIT 1))
        FROM point_tenders t JOIN mp_attempts a USING(tenant,branch,actor,attempt)
        WHERE t.tenant=? AND t.branch=? AND (? OR t.actor=?) AND a.state<>'rejected'
        ORDER BY EXISTS(SELECT 1 FROM point_returns WHERE provider_id=a.provider_id AND completed IS NULL) DESC,
        t.ticket IS NULL DESC,t.settlement IS NULL DESC,a.created DESC LIMIT 500",params![s.tenant,s.branch,branch,s.user])?;
    if !branch || !s.can("finance") {
        for row in &mut rows {
            if let Some(fields) = row.as_object_mut() {
                for field in ["reference", "fee", "net", "returnedAtMatch"] {
                    fields.remove(field);
                }
            }
        }
    }
    Ok(json!({"orders":rows}))
}
pub(super) fn reconcile(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("finance")?;
    s.require("branchSales")?;
    let order = text(&v["order"], 60)?;
    if v["action"] == "void" {
        s.require_owner()?;
        if v["checked"] != true {
            return Err(Error::Invalid);
        }
        check(c.execute("INSERT OR IGNORE INTO point_returns(provider_id,amount,previous,actor,created)
            SELECT a.provider_id,t.card,0,?1,?2 FROM mp_attempts a JOIN point_tenders t USING(tenant,branch,actor,attempt)
            WHERE t.tenant=?3 AND t.branch=?4 AND a.provider_id=?5 AND a.state='approved' AND t.ticket IS NULL AND t.card=?6",
            params![s.user,now_ms(),s.tenant,s.branch,order,id(&v["amount"])?])?)?;
        return Ok(json!({"id":c.last_insert_rowid()}));
    }
    if v["action"] != "match" {
        return Err(Error::Invalid);
    }
    let reference = text(&v["reference"], 80)?.to_ascii_uppercase();
    if reference.len() < 3
        || !reference
            .bytes()
            .all(|x| x.is_ascii_alphanumeric() || b"-._/".contains(&x))
    {
        return Err(Error::Invalid);
    }
    let net = number(&v["net"], 0, MAX)?;
    let fee = number(&v["fee"], 0, MAX)?;
    let returned = number(&v["returned"], 0, MAX)?;
    let ticket = id(&v["ticket"])?;
    check(c.execute("UPDATE OR IGNORE point_tenders SET settlement=?1,settled_at=?2,fee=?3,net=?4,refunded_at_match=?5
        WHERE tenant=?6 AND branch=?7 AND ticket=?8 AND settlement IS NULL AND card=?3+?4+?5
        AND attempt=(SELECT attempt FROM mp_attempts WHERE provider_id=?9 AND state='settled')
        AND ?5=coalesce((SELECT sum(amount) FROM point_returns WHERE provider_id=?9),0)
        AND NOT EXISTS(SELECT 1 FROM point_returns WHERE provider_id=?9 AND completed IS NULL)",
        params![reference,now_ms(),fee,net,returned,s.tenant,s.branch,ticket,order])?)?;
    Ok(json!({"id":ticket,"matched":true}))
}
// The public gateway accepts only an instruction id. Never trust a caller's
// amount, transaction id, merchant, or declaration that money was returned.
pub(crate) async fn instruction(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Value>,
) -> std::result::Result<Json<Value>, Error> {
    db.write.run(move |c| process(c, &s, &v)).await.map(Json)
}
fn process(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("refunds")?;
    s.require("sell")?;
    let key = id(&v["id"])?;
    let row: String=c.query_row("SELECT json_object('id',r.id,'order',a.provider_id,'actor',a.actor,'attempt',a.attempt,'account',t.account,
        'card',t.card,'lines',json(a.lines),'amount',r.amount,'previous',r.previous,'done',r.completed IS NOT NULL,'void',r.ticket IS NULL)
        FROM point_returns r JOIN mp_attempts a ON a.provider_id=r.provider_id JOIN point_tenders t ON t.tenant=a.tenant AND t.branch=a.branch AND t.actor=a.actor AND t.attempt=a.attempt
        WHERE r.id=? AND t.tenant=? AND t.branch=? AND (? OR a.actor=?) AND NOT EXISTS
        (SELECT 1 FROM point_returns x WHERE x.provider_id=r.provider_id AND x.id<r.id AND x.completed IS NULL)",
        params![key,s.tenant,s.branch,s.can("branchSales"),s.user],|r|r.get(0)).optional()?.ok_or(Error::NotFound)?;
    let row: Value = serde_json::from_str(&row)?;
    if row["done"] == 1 {
        return Ok(json!({"id":key,"confirmed":true}));
    }
    if v.get("refunded").is_none() {
        return Ok(row);
    }
    if row["order"] != v["order"]
        || row["account"] != v["account"]
        || id(&v["refunded"])? != id(&row["amount"])? + number(&row["previous"], 0, MAX)?
    {
        return Err(Error::Conflict);
    }
    check(c.execute(
        "UPDATE point_returns SET completed=? WHERE id=? AND completed IS NULL",
        params![now_ms(), key],
    )?)?;
    if row["void"] == 1 {
        let order = text(&row["order"], 60)?;
        check(c.execute("UPDATE mp_attempts SET state='rejected',updated=? WHERE provider_id=? AND state='approved'",params![now_ms(),order])?)?;
        c.execute("DELETE FROM mp_test_orders WHERE id=? AND used=0", [order])?;
    }
    s.audit(c, "point.refund", &key.to_string())?;
    Ok(json!({"id":key,"confirmed":true}))
}
pub(crate) fn verify(c: &Connection) -> rusqlite::Result<()> {
    if c.prepare("SELECT 1 FROM point_tenders t JOIN mp_attempts a USING(tenant,branch,actor,attempt)
        LEFT JOIN pos_sales p ON p.id=t.ticket
        WHERE t.card>a.amount OR (a.state='settled')<>(t.ticket IS NOT NULL)
        OR (t.ticket IS NOT NULL AND (p.tenant<>t.tenant OR p.branch<>t.branch OR p.seller<>t.actor
        OR p.body->>'paymentRef' IS NOT ('MP-'||a.provider_id) OR p.body->>'$.payments.Tarjeta' IS NOT t.card
        OR p.body->>'total' IS NOT a.amount OR
        coalesce((SELECT sum(value->>'$.payments.Tarjeta') FROM json_each(p.body,'$.refunds')),0)
            <>coalesce((SELECT sum(amount) FROM point_returns WHERE ticket=t.ticket),0)))
        UNION ALL SELECT 1 FROM point_returns r JOIN mp_attempts a USING(provider_id)
        LEFT JOIN point_tenders t ON t.tenant=a.tenant AND t.branch=a.branch AND t.actor=a.actor AND t.attempt=a.attempt
        WHERE t.card IS NULL OR r.ticket IS NOT t.ticket OR r.previous+r.amount>t.card
        OR r.previous<>coalesce((SELECT sum(amount) FROM point_returns x WHERE x.provider_id=r.provider_id AND x.id<r.id),0)")?.exists([])? {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(())
}
