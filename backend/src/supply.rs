//! Branch purchasing. The existing purchase is the order of record. Each
//! delivery recognizes its own cost and debt. Cash payments are withdrawals,
//! never operating expenses or another recognition of cost of goods sold.
use super::*;
use crate::operations;
#[path = "supply_summary.rs"]
mod summary;

const KIND: &str = "purchases";

// Old orders deliberately have no manufactured supplier payment history.
// Pending ones enter this ledger atomically on their first partial receipt.
fn project(c: &Connection, s: &Scope, mut order: Value, legacy: bool) -> Result<Value> {
    if order.get("version").is_some() {
        return Ok(order);
    }
    let done = order["status"] == "Recibido";
    let cancelled = order["status"] == "Cancelado";
    order["version"] = json!(1);
    order["legacy"] = json!(legacy);
    order["received"] = if done {
        order["total"].clone()
    } else {
        json!(0)
    };
    order["paid"] = json!(0);
    order["balance"] = json!(0);
    order["due"] = Value::Null;
    let mut price =
        c.prepare_cached("SELECT price FROM pos_products WHERE tenant=? AND branch=? AND id=?")?;
    for line in order["lines"].as_array_mut().ok_or(Error::Internal)? {
        let q = quantity(&line["qty"])?;
        line["pending"] = json!(if done || cancelled { 0 } else { q });
        line["received"] = json!(if done { q } else { 0 });
        line["cancelled"] = json!(if cancelled { q } else { 0 });
        line["orderedCost"] = line["cost"].clone();
        line["price"] = json!(
            price
                .query_row(params![s.tenant, s.branch, id(&line["id"])?], |r| r
                    .get::<_, i64>(0))
                .optional()?
        );
        line["marginDown"] = json!(false);
    }
    Ok(order)
}

fn order(c: &Connection, s: &Scope, key: i64) -> Result<Value> {
    project(c, s, operations::load(c, s, KIND, key)?, true)
}

fn attempt(c: &Connection, s: &Scope, key: &Value) -> Result<Value> {
    let raw = c
        .prepare_cached(
            "SELECT result FROM pos_requests WHERE tenant=? AND branch=? AND actor=?
        AND request_id=? AND action='/supply'",
        )?
        .query_row(params![s.tenant, s.branch, s.user, text(key, 100)?], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    let Some(raw) = raw else {
        return Ok(json!({"found":false}));
    };
    let result: Value = serde_json::from_str(&raw)?;
    if matches!(result["action"].as_str(), Some("create" | "receive")) {
        s.require("inventory")?
    }
    if result["event"]["method"] == "Caja" {
        s.require("tills")?
    }
    Ok(json!({"found":true,"result":result}))
}

fn event_json(c: &Connection, s: &Scope, key: i64, before: i64, limit: i64) -> Result<Vec<Value>> {
    docs(c,"SELECT json_object('id',e.id,'at',e.at,'action',e.action,'invoice',e.invoice,'amount',e.amount,
        'paid',e.paid,'balance',e.balance,'due',e.due,'method',e.method,'box',e.box,'movement',e.movement,
        'note',e.note,'actor',coalesce(u.name,e.actor),'lines',json(e.lines),'allocations',json(e.allocations))
        FROM supply_events e LEFT JOIN staff u ON e.tenant=u.tenant AND u.id=e.actor
        WHERE e.tenant=? AND e.branch=? AND e.purchase=? AND e.id<? ORDER BY e.id DESC LIMIT ?",
        params![s.tenant,s.branch,key,before,limit])
}

pub(super) fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("finance")?;
    if let Some(key) = v.get("attempt") {
        return attempt(c, s, key);
    }
    let today = day(c)?;
    if let Some(key) = v.get("id") {
        let key = id(key)?;
        let order = order(c, s, key)?;
        let before = v.get("before").map(id).transpose()?.unwrap_or(MAX);
        let events = event_json(c, s, key, before, 100)?;
        let last = events.last().and_then(|e| e["id"].as_i64()).unwrap_or(0);
        let next = if last > 0
            && c.prepare_cached(
                "SELECT 1 FROM supply_events WHERE tenant=? AND branch=? AND purchase=? AND id<?",
            )?
            .exists(params![s.tenant, s.branch, key, last])?
        {
            Some(last)
        } else {
            None
        };
        let debts = docs(
            c,
            "SELECT json_object('id',e.id,'invoice',e.invoice,'due',e.due,'balance',d.balance)
            FROM supply_events e JOIN supply_debts d ON d.receipt=e.id
            WHERE e.tenant=? AND e.branch=? AND e.purchase=? AND d.balance>0 ORDER BY e.due,e.id",
            params![s.tenant, s.branch, key],
        )?;
        return Ok(json!({"today":today,"order":order,"events":events,"next":next,"debts":debts}));
    }
    if let Some(b) = v.get("budget") {
        // The recommendation exposes aggregate product movement across sellers.
        s.require("branchSales")?;
        return summary::plan(c, s, &today, number(b, 0, MAX)?, number(&v["days"], 1, 90)?);
    }
    summary::list(c, s, &today, v)
}

fn optional_text<'a>(v: &'a Value, key: &str, limit: usize) -> Result<&'a str> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(""),
        Some(t) if t == "" => Ok(""),
        Some(t) => text(t, limit),
    }
}

fn settlement(c: &Connection, s: &Scope, v: &Value, order: i64, paid: i64) -> Result<Option<i64>> {
    // Match exactly the method checked by counter::authorize before execution.
    let method = match v.get("method") {
        None | Some(Value::Null) => "",
        Some(m) => m.as_str().ok_or(Error::Invalid)?,
    };
    match (method, paid) {
        ("", 0) => Ok(None),
        ("Externo", n) if n > 0 => Ok(None),
        ("Caja", n) if n > 0 => {
            let movement = cash::write(
                c,
                s,
                &json!({"action":"out","amount":paid,"box":v["box"],
                "shiftId":v["shiftId"],"concept":format!("Pago a proveedor · Compra #{order}")}),
            )?;
            Ok(Some(id(&movement["id"])?))
        }
        _ => Err(Error::Invalid),
    }
}

// The supplier's actual cost may put an existing presentation below the
// configured floor. Keep the receipt and flag every affected selling price.
fn margin_review(
    c: &Connection,
    product: i64,
    price: i64,
    cost: i64,
) -> Result<(i64, Vec<String>)> {
    let Some(config) = retail::settings(c, product)? else {
        return Ok((0, vec![]));
    };
    let min = number(&config["minMargin"], 0, 99)?;
    let mut affected = vec![];
    if retail::margin(price, cost, 1, min).is_err() {
        affected.push("Precio regular".to_owned());
    }
    let wholesale = number(&config["wholesalePrice"], 0, PRICE)?;
    if wholesale > 0 && retail::margin(wholesale, cost, 1, min).is_err() {
        affected.push("Mayoreo".to_owned());
    }
    for pack in config["packs"].as_array().ok_or(Error::Internal)? {
        if retail::margin(id(&pack["price"])?, cost, quantity(&pack["size"])?, min).is_err() {
            affected.push(text(&pack["name"], 40)?.to_owned());
        }
    }
    Ok((min, affected))
}

fn receive(
    c: &Connection,
    s: &Scope,
    input: &Value,
    order: &mut Value,
) -> Result<(i64, Vec<Value>)> {
    let key = id(&order["id"])?;
    let mut amount = 0;
    let mut batch = vec![];
    let items = order["lines"].as_array_mut().ok_or(Error::Internal)?;
    for item in lines(&input["lines"])? {
        let product = id(&item["id"])?;
        let qty = quantity(&item["qty"])?;
        let cost = number(&item["cost"], 1, PRICE)?;
        let line = items
            .iter_mut()
            .find(|l| l["id"] == product)
            .ok_or(Error::Conflict)?;
        let pending = number(&line["pending"], 0, QTY)?;
        if qty > pending || item["unit"] != line["unit"] {
            return Err(Error::Conflict);
        }
        let p = active(c, s, product)?;
        if p["unit"] != line["unit"] {
            return Err(Error::Conflict);
        }
        let old = number(&p["cost"], 0, PRICE)?;
        let price = id(&p["price"])?;
        let part = line_amount(cost, qty, line["unit"].as_str())?;
        if part == 0 || part > MAX - amount {
            return Err(Error::Invalid);
        }
        amount += part;
        let (min, affected) = margin_review(c, product, price, cost)?;
        let down = cost > old || cost >= price || !affected.is_empty();
        batch.push(with_unit(
            json!({"id":product,"name":line["name"],"qty":qty,"cost":cost,"amount":part,
            "oldCost":old,"price":price,"marginDown":down,"minMargin":min,"belowMargin":affected}),
            line["unit"].as_str().map(String::from),
        ));
        line["cost"] = json!(cost);
        line["price"] = json!(price);
        line["marginDown"] = json!(down);
        line["minMargin"] = json!(min);
        line["belowMargin"] = json!(!affected.is_empty());
        line["pending"] = json!(pending - qty);
        line["received"] = json!(number(&line["received"], 0, QTY)? + qty);
        receive_stock(c, s, product, qty, cost, &format!("Compra #{key}"))?;
    }
    Ok((amount, batch))
}

// Apply a single payment across the earliest outstanding invoices of this
// order. The allocation ledger is kept even after a receipt reaches zero.
fn allocate_debts(c: &Connection, s: &Scope, key: i64, mut remaining: i64) -> Result<Vec<Value>> {
    let rows = c
        .prepare_cached(
            "SELECT e.id,d.balance FROM supply_events e JOIN supply_debts d ON d.receipt=e.id
        WHERE e.tenant=? AND e.branch=? AND e.purchase=? AND d.balance>0 ORDER BY e.due,e.id",
        )?
        .query_map(params![s.tenant, s.branch, key], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut allocations = vec![];
    for (receipt, balance) in rows {
        let amount = remaining.min(balance);
        check(c.execute(
            "UPDATE supply_debts SET balance=balance-? WHERE receipt=? AND balance=?",
            params![amount, receipt, balance],
        )?)?;
        allocations.push(json!({"receipt":receipt,"amount":amount}));
        remaining -= amount;
        if remaining == 0 {
            break;
        }
    }
    if remaining != 0 {
        return Err(Error::Conflict);
    }
    Ok(allocations)
}

pub(super) fn write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("finance")?;
    let action = text(&v["action"], 20)?;
    if matches!(action, "create" | "receive") {
        s.require("inventory")?
    }
    let now = now_ms();
    if action == "create" {
        if v.get("id").is_some() {
            return Err(Error::Invalid);
        }
        let draft = operations::purchase(c, s, v)?;
        for line in lines(&draft["lines"])? {
            if line_amount(
                id(&line["cost"])?,
                quantity(&line["qty"])?,
                line["unit"].as_str(),
            )? == 0
            {
                return Err(Error::Invalid);
            }
        }
        let fresh = project(c, s, draft, false)?;
        let order = operations::save(c, s, KIND, fresh)?;
        return Ok(json!({"action":action,"id":order["id"],"order":order}));
    }
    let key = id(&v["id"])?;
    let mut order = order(c, s, key)?;
    let version = id(&v["version"])?;
    if order["version"] != version || (action != "pay" && order["status"] != "Pendiente") {
        return Err(Error::Conflict);
    }
    let supplier = id(&order["supplierId"])?;
    let prior = number(&order["balance"], 0, MAX)?;
    let mut allocations = vec![];
    let mut batch = vec![];
    let mut note = "";
    let mut invoice = "";
    let mut invoice_key = None;
    let mut due = None;
    let (amount, paid) = match action {
        "receive" => {
            invoice = optional_text(v, "invoice", 80)?;
            if !invoice.is_empty() {
                let norm = invoice.to_uppercase();
                if c.prepare_cached("SELECT 1 FROM supply_events WHERE tenant=? AND branch=? AND supplier=? AND invoice_key=?")?
                    .exists(params![s.tenant,s.branch,supplier,norm])?{return Err(Error::Conflict)}
                invoice_key = Some(norm);
            }
            let (value, delivery) = receive(c, s, v, &mut order)?;
            batch = delivery;
            let paid = number(&v["paid"], 0, value)?;
            if value > paid {
                let date = text(&v["due"], 10)?;
                valid_day(c, date)?;
                if !c.prepare_cached("SELECT 1 WHERE ?1 BETWEEN date('now','localtime') AND date('now','localtime','+365 days')")?
                    .exists([date])?{return Err(Error::Invalid)}
                due = Some(date);
            }
            let received = number(&order["received"], 0, MAX)?;
            if value > MAX - received {
                return Err(Error::Invalid);
            }
            order["received"] = json!(received + value);
            if lines(&order["lines"])?.iter().all(|l| l["pending"] == 0) {
                order["status"] = json!("Recibido");
                order["closed"] = json!(now);
            }
            (value, paid)
        }
        "pay" => {
            let amount = id(&v["amount"])?;
            if amount > prior {
                return Err(Error::Conflict);
            }
            allocations = allocate_debts(c, s, key, amount)?;
            (amount, amount)
        }
        "cancel" => {
            note = text(&v["note"], 200)?;
            for line in order["lines"].as_array_mut().ok_or(Error::Internal)? {
                if line["pending"] == 0 {
                    continue;
                }
                line["cancelled"] = line["pending"].clone();
                line["pending"] = json!(0);
                batch.push(with_unit(json!({"id":line["id"],"name":line["name"],"qty":line["cancelled"],
                    "cost":line["cost"],"oldCost":line["cost"],"price":line["price"],"marginDown":false}),
                    line["unit"].as_str().map(String::from)));
            }
            order["status"] = json!("Cancelado");
            order["closed"] = json!(now);
            (0, 0)
        }
        _ => return Err(Error::Invalid),
    };
    let movement = settlement(c, s, v, key, paid)?;
    let method = if paid == 0 {
        ""
    } else if movement.is_some() {
        "Caja"
    } else {
        "Externo"
    };
    let box_name = if movement.is_some() {
        text(&v["box"], 100)?
    } else {
        ""
    };
    let balance = prior
        + if action == "receive" {
            amount - paid
        } else {
            -paid
        };
    c.execute("INSERT INTO supply_events(tenant,branch,purchase,supplier,at,actor,action,invoice,invoice_key,
         amount,paid,balance,due,method,box,movement,note,lines,allocations)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![s.tenant,s.branch,key,supplier,now,s.user,action,invoice,invoice_key,amount,paid,balance,due,
          method,box_name,movement,note,serde_json::to_string(&batch)?,serde_json::to_string(&allocations)?])?;
    let event_id = c.last_insert_rowid();
    if amount > paid {
        c.execute(
            "INSERT INTO supply_debts VALUES(?,?)",
            params![event_id, amount - paid],
        )?;
    }
    let (debt, first): (i64, Option<String>) = c
        .prepare_cached(
            "SELECT coalesce(sum(d.balance),0),min(e.due)
        FROM supply_events e JOIN supply_debts d ON e.id=d.receipt
        WHERE e.tenant=? AND e.branch=? AND e.purchase=? AND d.balance>0",
        )?
        .query_row(params![s.tenant, s.branch, key], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    if debt != balance {
        return Err(Error::Conflict);
    }
    order["legacy"] = json!(false);
    order["paid"] = json!(number(&order["paid"], 0, MAX)? + paid);
    order["balance"] = json!(balance);
    order["due"] = json!(first);
    order["version"] = json!(version + 1);
    let order = operations::save(c, s, KIND, order)?;
    let event = event_json(c, s, key, MAX, 1)?
        .pop()
        .ok_or(Error::Internal)?;
    Ok(json!({"id":key,"action":action,"order":order,"event":event}))
}

// Full consistency checks for backups and explicit verification.
pub(crate) fn validate(c: &Connection) -> rusqlite::Result<()> {
    for sql in [
        "SELECT 1 FROM supply_events e LEFT JOIN counter_moves m ON m.id=e.movement
         WHERE e.method='Caja' AND (m.kind IS NOT 'out' OR m.amount IS NOT e.paid
                OR m.tenant IS NOT e.tenant OR m.branch IS NOT e.branch OR m.actor IS NOT e.actor OR m.box IS NOT e.box)",
        "SELECT 1 FROM supply_events e LEFT JOIN supply_debts d ON d.receipt=e.id
         WHERE (e.amount>e.paid)<>(d.receipt IS NOT NULL) OR d.balance>e.amount-e.paid",
        "WITH ledger AS (
             SELECT balance,sum(iif(action='receive',amount,0)-paid) OVER (
               PARTITION BY tenant,branch,purchase ORDER BY id) AS expected FROM supply_events
         ) SELECT 1 FROM ledger WHERE expected IS NOT balance",
        "SELECT 1 FROM supply_events e WHERE
            (e.action='receive' AND e.amount IS NOT (SELECT sum(value->>'amount') FROM json_each(e.lines)))
            OR (e.action='pay' AND e.paid IS NOT (SELECT sum(value->>'amount') FROM json_each(e.allocations)))",
        "WITH payments AS (
            SELECT p.tenant,p.branch,p.purchase,p.id,a.value->>'receipt' receipt,a.value->>'amount' amount
            FROM supply_events p,json_each(p.allocations) a WHERE p.action='pay'
         ) SELECT 1 FROM payments p LEFT JOIN supply_events e ON e.id=p.receipt
         WHERE p.amount<=0 OR p.id<=e.id OR e.action IS NOT 'receive'
            OR e.tenant IS NOT p.tenant OR e.branch IS NOT p.branch OR e.purchase IS NOT p.purchase",
        "WITH paid AS (
            SELECT a.value->>'receipt' receipt,sum(a.value->>'amount') amount
            FROM supply_events e,json_each(e.allocations) a WHERE e.action='pay' GROUP BY receipt
         ) SELECT 1 FROM supply_events e LEFT JOIN supply_debts d ON d.receipt=e.id LEFT JOIN paid p ON p.receipt=e.id
           WHERE e.action='receive' AND e.amount-e.paid IS NOT coalesce(d.balance,0)+coalesce(p.amount,0)",
        "WITH actual AS (
            SELECT e.tenant,e.branch,e.purchase,l.value->>'id' product,
                sum(iif(e.action='receive',l.value->>'qty',0)) received,
                sum(iif(e.action='cancel',l.value->>'qty',0)) cancelled
            FROM supply_events e,json_each(e.lines) l GROUP BY e.tenant,e.branch,e.purchase,product
         ), ordered AS (
            SELECT o.tenant,o.branch,o.id purchase,l.value->>'id' product,l.value->>'qty' qty,
                l.value->>'received' received,l.value->>'pending' pending,l.value->>'cancelled' cancelled
            FROM op_documents o,json_each(o.body,'$.lines') l
            WHERE o.kind='purchases' AND o.body->>'version' IS NOT NULL
         ) SELECT 1 FROM ordered o FULL OUTER JOIN actual a USING(tenant,branch,purchase,product)
           WHERE o.qty IS NOT o.received+o.pending+o.cancelled OR o.pending<0
              OR o.received IS NOT coalesce(a.received,0) OR o.cancelled IS NOT coalesce(a.cancelled,0)",
        "SELECT 1 FROM op_documents o LEFT JOIN supply_events e ON o.tenant=e.tenant AND o.branch=e.branch AND o.id=e.purchase
         LEFT JOIN supply_debts d ON d.receipt=e.id
         WHERE o.kind='purchases' AND o.body->>'version' IS NOT NULL
         GROUP BY o.tenant,o.branch,o.id HAVING coalesce(sum(e.paid),0) IS NOT o.body->>'paid'
            OR coalesce(sum(e.amount) FILTER(WHERE e.action='receive'),0) IS NOT o.body->>'received'
            OR coalesce(sum(d.balance),0) IS NOT o.body->>'balance'
            OR (o.body->>'received')-(o.body->>'paid') IS NOT o.body->>'balance'
            OR min(e.due) FILTER(WHERE d.balance>0) IS NOT o.body->>'due'
            OR count(e.id)+1 IS NOT o.body->>'version'",
    ]{
        if c.prepare(sql)?.exists([])?{return Err(rusqlite::Error::InvalidQuery)}
    }
    Ok(())
}
