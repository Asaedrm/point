//! A deposit is a refundable liability. Only a drawer movement affects cash.
use super::*;

pub(in crate::sales) fn prepare(
    c: &Connection,
    s: &Scope,
    v: &Value,
    cart: &Value,
) -> Result<Option<Value>> {
    if v.get("orderId").is_some() && v.get("containers").is_none() {
        return Ok(None);
    }
    let mut rows = Vec::new();
    let incoming = match v.get("containers") {
        Some(data) => data
            .as_array()
            .filter(|x| !x.is_empty() && x.len() <= 500)
            .ok_or(Error::Invalid)?
            .as_slice(),
        None => &[],
    };
    let mut total = 0;
    for line in lines(&cart["lines"])? {
        let product = id(&line["id"])?;
        let deposit = line["containerDeposit"].as_i64().unwrap_or(0);
        if deposit == 0 {
            continue;
        }
        let qty = quantity(&line["qty"])?;
        let row = incoming
            .iter()
            .find(|x| x["id"] == line["id"])
            .ok_or(Error::Conflict)?;
        if row["deposit"] != deposit {
            return Err(Error::Conflict);
        }
        let returned = number(&row["returned"], 0, qty)?;
        let paid = number(&row["paid"], 0, qty - returned)?;
        let pending = qty - returned - paid;
        if deposit * paid > PRICE - total {
            return Err(Error::Invalid);
        }
        total += deposit * paid;
        rows.push(json!({"id":product,"name":line["name"],"qty":qty,"returned":returned,"paid":paid,"pending":pending,"deposit":deposit}));
    }
    if rows.len() != incoming.len() {
        return Err(Error::Invalid);
    }
    if rows.is_empty() {
        return Ok(None);
    }
    if ["walletToken", "credit", "external", "orderId", "paymentRef"]
        .iter()
        .any(|k| v.get(k).is_some())
        || v["payments"] != json!({"Efectivo":cart["total"]})
        || id(&cart["total"])? > MAX - total
        || id(&v["received"])? > MAX - total
    {
        return Err(Error::Invalid);
    }
    if cash::pending(c, s, text(&v["box"], 100)?)?.is_some() {
        return Err(Error::Conflict);
    }
    Ok(Some(json!({"containers":rows,"depositTotal":total})))
}

fn event(
    c: &Connection,
    s: &Scope,
    v: &Value,
    item: &Value,
    ticket: i64,
    at: i64,
    initial: bool,
) -> Result<i64> {
    let name = text(&v["box"], 100)?;
    let shift = text(&v["shiftId"], 100)?;
    let product = id(&item["id"])?;
    let paid = number(&item["paid"], 0, QTY)?;
    let pending = number(&item["pending"], 0, QTY)?;
    let amount = paid * number(&item["deposit"], 1, PRICE)?;
    let movement = if amount > 0 {
        if !initial && !c.prepare_cached("SELECT 1 FROM pos_tills WHERE tenant=? AND branch=? AND name=? AND open=1 AND cash+float>=?")?
            .exists(params![s.tenant,s.branch,name,amount])? {return Err(Error::Conflict)}
        apply_cash(c, s, name, if initial { amount } else { -amount })?;
        let (kind, concept) = if initial {
            ("in", "Depósito de envases")
        } else {
            ("out", "Reembolso de envases")
        };
        c.execute(
            "INSERT INTO counter_moves(tenant,branch,shift_id,box,actor,at,kind,amount,concept)
            VALUES(?,?,?,?,?,?,?,?,?)",
            params![
                s.tenant,
                s.branch,
                shift,
                name,
                s.user,
                at,
                kind,
                amount,
                format!("{concept} · Ticket #{ticket}")
            ],
        )?;
        Some(c.last_insert_rowid())
    } else {
        None
    };
    c.execute("INSERT INTO retail_container_events(ticket,product,actor,at,box,shift_id,initial,paid,pending,movement)
        VALUES(?,?,?,?,?,?,?,?,?,?)",params![ticket,product,s.user,at,name,shift,initial,paid,pending,movement])?;
    Ok(c.last_insert_rowid())
}

pub(in crate::sales) fn register(c: &Connection, s: &Scope, v: &Value, sale: &Value) -> Result<()> {
    let Some(items) = sale["containers"].as_array() else {
        return Ok(());
    };
    let ticket = id(&sale["id"])?;
    for row in items {
        c.execute("INSERT INTO retail_containers(ticket,product,tenant,branch,name,qty,deposit,returned,paid,pending)
            VALUES(?,?,?,?,?,?,?,?,?,?)",params![ticket,id(&row["id"])?,s.tenant,s.branch,text(&row["name"],crate::catalog::PRODUCT_NAME_MAX)?,
            quantity(&row["qty"])?,id(&row["deposit"])?,row["returned"].as_i64(),row["paid"].as_i64(),row["pending"].as_i64()])?;
        event(c, s, v, row, ticket, id(&sale["at"])?, true)?;
    }
    Ok(())
}

pub(super) fn list(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("sell")?;
    let reference = v
        .get("ref")
        .map(|code| text(code, 35).map(str::to_ascii_uppercase))
        .transpose()?;
    let all = s.can("branchSales");
    let rows=docs(c,"SELECT json_object('ticket',r.ticket,'ref',t.ref,'id',r.product,'name',r.name,'qty',r.qty,
        'returned',r.returned,'paid',r.paid,'pending',r.pending,'deposit',r.deposit,'at',t.at,'version',r.version)
        FROM retail_containers r JOIN pos_sales t ON t.id=r.ticket
        WHERE r.tenant=?1 AND r.branch=?2 AND paid+pending>0 AND (?3 IS NULL OR t.ref=?3)
        AND (?4 OR t.seller=?5 OR ?3=t.ref) ORDER BY ticket DESC,product LIMIT 500",
        params![s.tenant,s.branch,reference,all,s.user])?;
    let (liability,pending):(i64,i64)=c.prepare_cached(
        "SELECT coalesce(sum(paid*deposit),0),coalesce(sum(pending),0) FROM retail_containers r JOIN pos_sales t ON t.id=r.ticket
         WHERE r.tenant=?1 AND r.branch=?2 AND paid+pending>0 AND (?3 IS NULL OR t.ref=?3)
         AND (?4 OR t.seller=?5 OR ?3=t.ref)")?.query_row(params![s.tenant,s.branch,reference,all,s.user],|r|Ok((r.get(0)?,r.get(1)?)))?;
    Ok(json!({"containers":rows,"liability":liability,"pending":pending}))
}

pub(super) fn take_back(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("sell")?;
    let (paid, pending) = (number(&v["paid"], 0, QTY)?, number(&v["pending"], 0, QTY)?);
    if paid + pending == 0 {
        return Err(Error::Invalid);
    }
    if paid > 0 {
        s.require("refunds")?;
    }
    let name = text(&v["box"], 100)?;
    require_shift(c, s, name, v)?;
    if cash::pending(c, s, name)?.is_some() {
        return Err(Error::Conflict);
    }
    let reference = text(&v["ref"], 35)?.to_ascii_uppercase();
    let product = id(&v["id"])?;
    let (ticket,label,deposit):(i64,String,i64)=c.prepare_cached(
        "UPDATE retail_containers SET paid=paid-?1,pending=pending-?2,returned=returned+?1+?2,version=version+1
            WHERE tenant=?3 AND branch=?4 AND product=?5 AND version=?6 AND paid>=?1 AND pending>=?2
              AND ticket=(SELECT id FROM pos_sales WHERE tenant=?3 AND branch=?4 AND ref=?7)
            RETURNING ticket,name,deposit")?.query_row(params![paid,pending,s.tenant,s.branch,product,id(&v["version"])?,reference],
              |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or(Error::Conflict)?;
    let at = now_ms();
    let item = json!({"id":product,"paid":paid,"pending":pending,"deposit":deposit});
    let receipt = event(c, s, v, &item, ticket, at, false)?;
    Ok(
        json!({"action":"return","id":receipt,"ticket":ticket,"product":product,"ref":reference,"name":label,
        "paid":paid,"pending":pending,"refund":deposit*paid,"at":at,"box":name,"actor":s.user}),
    )
}

pub(super) fn validate(c: &Connection) -> rusqlite::Result<()> {
    for sql in [
        "SELECT 1 FROM retail_products r JOIN pos_products p ON p.id=r.product
            WHERE p.tenant<>r.tenant OR p.branch<>r.branch OR r.plu IS NOT nullif(r.body->>'plu','') OR
            json_array_length(r.body,'$.packs')<>(SELECT count(*) FROM retail_codes WHERE product=r.product)",
        "SELECT 1 FROM retail_codes b JOIN retail_products p USING(product)
          WHERE b.tenant<>p.tenant OR b.branch<>p.branch OR EXISTS(
            SELECT 1 FROM pos_products WHERE tenant=b.tenant AND branch=b.branch AND barcode=b.barcode)",
        "SELECT 1 FROM pos_sales t WHERE json_type(t.body,'$.containers')='array' AND
         (json_array_length(t.body,'$.containers')<>(SELECT count(*) FROM retail_containers WHERE ticket=t.id)
           OR (t.body->>'depositTotal') IS NOT (SELECT sum(e.paid*r.deposit)
             FROM retail_containers r JOIN retail_container_events e USING(ticket,product)
             WHERE r.ticket=t.id AND e.initial=1))",
        "SELECT 1 FROM retail_containers r JOIN pos_sales t ON r.ticket=t.id
            WHERE r.tenant<>t.tenant OR r.branch<>t.branch OR NOT EXISTS(
            SELECT 1 FROM json_each(t.body,'$.containers') x JOIN retail_container_events e
             ON e.ticket=r.ticket AND e.product=r.product AND e.initial=1
            WHERE x.value->>'id'=r.product AND x.value->>'qty'=r.qty
              AND x.value->>'deposit'=r.deposit AND x.value->>'paid'=e.paid AND x.value->>'pending'=e.pending
              AND x.value->>'returned'=r.qty-e.paid-e.pending)",
        "SELECT 1 FROM retail_containers r LEFT JOIN retail_container_events e USING(ticket,product)
            GROUP BY ticket,product HAVING count(e.id)<>r.version OR sum(e.initial) IS NOT 1
            OR sum(iif(e.initial,e.paid,-e.paid)) IS NOT r.paid OR sum(iif(e.initial,e.pending,-e.pending)) IS NOT r.pending",
        "SELECT 1 FROM retail_container_events e JOIN retail_containers r USING(ticket,product)
            LEFT JOIN counter_moves m ON m.id=e.movement WHERE e.paid>0 AND
            (m.tenant IS NOT r.tenant OR m.branch IS NOT r.branch OR m.box IS NOT e.box OR m.shift_id IS NOT e.shift_id
             OR m.kind IS NOT iif(e.initial,'in','out') OR m.amount IS NOT e.paid*r.deposit OR m.actor IS NOT e.actor)"
    ]{
        if c.prepare(sql)?.exists([])?{return Err(rusqlite::Error::InvalidQuery)}
    }
    Ok(())
}
