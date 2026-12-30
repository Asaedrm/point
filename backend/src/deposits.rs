//! A merchant confirms a deposit in their own bank or terminal before
//! releasing goods. Matching the subsequent statement is a separate event.
use super::*;

fn reference(v: &Value) -> Result<&str> {
    let raw = text(v, 80)?;
    if raw.len() < 3
        || v != raw
        || !raw
            .bytes()
            .all(|x| x.is_ascii_alphanumeric() || b"-._/".contains(&x))
    {
        return Err(Error::Invalid);
    }
    Ok(raw)
}

pub(super) fn evidence(c: &Connection, s: &Scope, v: &Value, method: &str) -> Result<Value> {
    let external = &v["external"];
    if external["verified"] != true
        || !matches!(method, "Transferencia" | "Tarjeta")
        || ["orderId", "credit", "paymentRef"]
            .iter()
            .any(|k| v.get(k).is_some())
    {
        return Err(Error::Invalid);
    }
    let code = reference(&external["reference"])?;
    if c.prepare_cached("SELECT 1 FROM deposits WHERE tenant=? AND reference=?")?
        .exists(params![s.tenant, code])?
    {
        return Err(Error::Conflict);
    }
    Ok(json!({"reference":code,"method":method,"verified":true}))
}

pub(super) fn register(c: &Connection, s: &Scope, ticket: &Value) -> Result<()> {
    let proof = &ticket["external"];
    check(
        c.prepare_cached(
            "INSERT INTO deposits(tenant,branch,ticket,method,reference,amount)
        VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",
        )?
        .execute(params![
            s.tenant,
            s.branch,
            id(&ticket["id"])?,
            text(&proof["method"], 20)?,
            reference(&proof["reference"])?,
            id(&ticket["total"])?
        ])?,
    )
}

pub(super) fn list(c: &Connection, s: &Scope) -> Result<Vec<Value>> {
    if !s.can("sell") && !s.can("finance") {
        return Ok(vec![]);
    }
    docs(c,"SELECT json_object('id',d.id,'ticket',d.ticket,'ref',t.ref,'box',t.body->>'box','at',t.at,
        'method',d.method,'reference',d.reference,'amount',d.amount,'matchedAt',b.at,'refunded',t.credited,
        'actor',t.seller,'batch',d.batch)
        FROM deposits d JOIN pos_sales t ON d.ticket=t.id LEFT JOIN deposit_batches b ON b.id=d.batch
        WHERE d.tenant=? AND d.branch=? AND (? OR t.seller=?)
        ORDER BY d.batch IS NOT NULL,d.id DESC LIMIT 500",params![s.tenant,s.branch,s.can("finance"),s.user])
}

pub(super) fn preview(c: &Connection, s: &Scope, src: &Value) -> Result<Value> {
    s.require("finance")?;
    let rows = src
        .as_array()
        .filter(|r| (1..=500).contains(&r.len()))
        .ok_or(Error::Invalid)?;
    let mut used = HashSet::new();
    let mut tickets = vec![];
    let mut errors = vec![];
    let mut total = 0;
    let mut lookup = c.prepare_cached(
        "SELECT ticket,method,amount,batch IS NOT NULL FROM deposits
        WHERE tenant=? AND branch=? AND reference=?",
    )?;
    for (i, row) in rows.iter().enumerate() {
        let message = if let Ok(key) = reference(&row["reference"]) {
            if !used.insert(key.to_ascii_uppercase()) {
                "Referencia repetida en el extracto."
            } else if let Some((ticket, method, amount, matched)) = lookup
                .query_row(params![s.tenant, s.branch, key], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, bool>(3)?,
                    ))
                })
                .optional()?
            {
                if matched {
                    "Esta referencia ya está conciliada."
                } else if row["method"] != method {
                    "El medio no coincide con el ticket."
                } else if row["amount"] != amount {
                    "El importe no coincide con el ticket."
                } else {
                    tickets.push(ticket);
                    total += amount;
                    continue;
                }
            } else {
                "No hay un cobro con esta referencia en la sucursal."
            }
        } else {
            "Referencia inválida."
        };
        errors.push(json!({"row":i+1,"message":message}));
    }
    Ok(
        json!({"count":rows.len(),"total":total,"valid":errors.is_empty(),"errors":errors,"tickets":tickets}),
    )
}

pub(super) fn reconcile(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let data = preview(c, s, &v["rows"])?;
    if data["valid"] != true {
        return Err(Error::Conflict);
    }
    let count = id(&data["count"])?;
    let total = id(&data["total"])?;
    c.execute(
        "INSERT INTO deposit_batches(tenant,branch,actor,at,count,total) VALUES(?,?,?,?,?,?)",
        params![s.tenant, s.branch, s.user, now_ms(), count, total],
    )?;
    let batch = c.last_insert_rowid();
    let mut stmt = c.prepare_cached(
        "UPDATE deposits SET batch=? WHERE tenant=? AND branch=? AND ticket=? AND batch IS NULL",
    )?;
    for ticket in data["tickets"].as_array().ok_or(Error::Internal)? {
        check(stmt.execute(params![batch, s.tenant, s.branch, id(ticket)?])?)?;
    }
    s.audit(c, "deposits.matched", &batch.to_string())?;
    Ok(json!({"action":"match","id":batch,"count":count,"total":total}))
}
