//! Read projections use the transaction shared by all branch-scoped sales
//! routes. Filters, totals and owner alerts refer to the same inventory state.
use super::*;
use std::collections::HashMap;

pub(super) fn list(c: &Connection, s: &Scope, today: &str, v: &Value) -> Result<Value> {
    let suppliers = docs(
        c,
        "SELECT body FROM op_documents WHERE tenant=? AND branch=? AND kind='suppliers'
        ORDER BY body->>'name' COLLATE NOCASE,id",
        params![s.tenant, s.branch],
    )?;
    // Outstanding orders and payables appear first. Clients can continue at
    // the (section, id) cursor without truncating either money total.
    let (section, before) = match v.get("cursor") {
        None | Some(Value::Null) => (0, MAX),
        Some(key) => (number(&key["section"], 0, 1)?, id(&key["id"])?),
    };
    let mut stmt = c.prepare_cached(
        "WITH orders AS (
         SELECT id,body,iif(status='Pendiente' OR body->>'balance'>0,0,1) section
         FROM op_documents WHERE tenant=?1 AND branch=?2 AND kind='purchases')
        SELECT section,id,body FROM orders WHERE section>?3 OR (section=?3 AND id<?4)
        ORDER BY section,id DESC LIMIT 501",
    )?;
    let mut rows = stmt.query(params![s.tenant, s.branch, section, before])?;
    let mut orders = vec![];
    let mut bytes = 0;
    let mut next = None;
    let mut last = Value::Null;
    while let Some(r) = rows.next()? {
        let item = project(c, s, serde_json::from_str(&r.get::<_, String>(2)?)?, true)?;
        bytes += serde_json::to_vec(&item)?.len();
        if (bytes > 2 * 1024 * 1024 || orders.len() == 500) && !orders.is_empty() {
            next = Some(last);
            break;
        }
        last = json!({"section":r.get::<_,i64>(0)?,"id":r.get::<_,i64>(1)?});
        orders.push(item);
    }
    let (payable, overdue): (i64, i64) = c
        .prepare_cached(
            "SELECT coalesce(sum(d.balance),0),coalesce(sum(d.balance) FILTER (WHERE e.due<?),0)
         FROM supply_events e JOIN supply_debts d ON d.receipt=e.id
         WHERE e.tenant=? AND e.branch=?",
        )?
        .query_row(params![today, s.tenant, s.branch], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    if payable > MAX {
        return Err(Error::Invalid);
    }
    let mut result = json!({"today":today,"suppliers":suppliers,"orders":orders,
        "payable":payable,"overdue":overdue,"next":next,"truncated":next.is_some()});
    if s.role == "owner" {
        result["actions"] = json!(actions(c, s, today)?);
    }
    Ok(result)
}

// Prioritize distinct issues before more rows of the same kind, so three
// actionable items do not just point the owner to the same report.
fn actions(c: &Connection, s: &Scope, today: &str) -> Result<Vec<Value>> {
    let p = params![s.tenant, s.branch, today];
    let groups=vec![
        docs(c,"SELECT json_object('kind','cut','id',id,'name',name,'amount',count-expected,
            'qty',0,'date',date(at/1000,'unixepoch','localtime'))
            FROM pos_cuts WHERE tenant=?1 AND branch=?2 AND count<>expected
                AND at>=unixepoch(?3,'-6 days','utc')*1000
            ORDER BY at DESC,abs(count-expected) DESC LIMIT 20",p)?,
        docs(c,"SELECT json_object('kind','pay','id',e.purchase,'name',o.body->>'supplier',
             'amount',sum(d.balance),'qty',0,'date',min(e.due))
            FROM supply_events e JOIN supply_debts d ON d.receipt=e.id
            JOIN op_documents o ON o.tenant=e.tenant AND o.branch=e.branch AND o.kind='purchases' AND o.id=e.purchase
            WHERE e.tenant=?1 AND e.branch=?2 AND e.due<=date(?3,'+7 days') AND d.balance>0
            GROUP BY e.purchase ORDER BY min(e.due),sum(d.balance) DESC,e.purchase LIMIT 20",p)?,
        docs(c,"SELECT json_patch(json_object('kind','expiry','id',l.id,'name',p.name,'code',l.code,
                'amount',0,'qty',l.qty,'date',l.expiry,'productId',p.id),json_object('unit',p.unit))
            FROM pos_lots l JOIN pos_products p ON p.id=l.product AND p.tenant=l.tenant AND p.branch=l.branch
            WHERE l.tenant=?1 AND l.branch=?2 AND p.archived=0 AND l.qty>0 AND l.expiry<=date(?3,'+7 days')
            ORDER BY l.expiry,l.id LIMIT 20",p)?,
        docs(c,"WITH pending AS (
              SELECT l.value->>'id' AS product,sum(coalesce(l.value->>'pending',l.value->>'qty')) AS qty
              FROM op_documents d,json_each(d.body,'$.lines') l WHERE d.tenant=?1 AND d.branch=?2
               AND d.kind='purchases' AND d.status='Pendiente' GROUP BY product
            ), stocks AS (
              SELECT id,name,unit,min,coalesce(o.qty,0) AS incoming,
                max(0,p.stock-coalesce((SELECT sum(qty) FROM pos_lots WHERE product=p.id AND expiry<?3),0)
                  -coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)) AS available
              FROM pos_products p LEFT JOIN pending o ON o.product=p.id
              WHERE p.tenant=?1 AND p.branch=?2 AND p.archived=0
            )
            SELECT json_patch(json_object('kind','stock','id',id,'name',name,'amount',0,'qty',available,
                'pending',incoming,'min',min,'date',?3),json_object('unit',unit))
            FROM stocks WHERE available=0 OR available+incoming<min
            ORDER BY available>0,incoming>0,id LIMIT 20",p)?,
    ];
    let mut rows = vec![];
    for group in groups {
        for a in group {
            let date = a["date"].as_str().ok_or(Error::Internal)?;
            let priority = match a["kind"].as_str() {
                Some("cut") => 0,
                Some("pay" | "expiry") if date <= today => 1,
                Some("stock") if a["qty"] == 0 && a["pending"] == 0 => 2,
                Some("pay" | "expiry") => 3,
                _ => 4,
            };
            rows.push((priority, a));
        }
    }
    rows.sort_by_key(|r| r.0);
    let mut first = HashSet::new();
    let mut rest = vec![];
    let mut result = vec![];
    for (_, a) in rows {
        let kind = a["kind"].as_str().ok_or(Error::Internal)?.to_owned();
        if first.insert(kind) {
            result.push(a)
        } else {
            rest.push(a)
        }
    }
    result.extend(rest);
    Ok(result)
}

// Forecast from two local calendar weeks, net of returns. Use the same stock
// scale as checkout: pieces, grams or millilitres, with kg/L prices per 1000.
pub(super) fn plan(
    c: &Connection,
    s: &Scope,
    today: &str,
    budget: i64,
    days: i64,
) -> Result<Value> {
    let mut stmt=c.prepare_cached("WITH sold AS (
            SELECT product,sum(qty) AS units FROM op_net_lines WHERE tenant=?1 AND branch=?2
                AND at>=unixepoch(?3,'-13 days','utc')*1000 AND at<unixepoch(?3,'+1 day','utc')*1000
            GROUP BY product
        ), orders AS (
            SELECT l.value->>'id' product,d.body->>'supplierId' supplier_id,d.body->>'supplier' supplier,
                l.value->>'cost' AS ordered_cost,
                sum(iif(d.status='Pendiente',coalesce(l.value->>'pending',l.value->>'qty'),0))
                    OVER (PARTITION BY l.value->>'id') AS pending,
                row_number() OVER (PARTITION BY l.value->>'id' ORDER BY d.id DESC) AS recent
            FROM op_documents d,json_each(d.body,'$.lines') l
            WHERE d.tenant=?1 AND d.branch=?2 AND d.kind='purchases'
                AND (d.status<>'Cancelado' OR l.value->>'received'>0)
        ), base AS (
            SELECT p.id,p.name,p.unit,p.price,coalesce(nullif(p.cost,0),o.ordered_cost,0) cost,p.min,
                coalesce(s.units,0) sold,coalesce(o.pending,0) pending,o.supplier_id,o.supplier,
                max(0,p.stock-coalesce((SELECT sum(qty) FROM pos_lots WHERE tenant=?1 AND branch=?2
                        AND product=p.id AND expiry<?3),0)
                    -coalesce((SELECT sum(qty) FROM inventory_holds WHERE product=p.id AND expires IS NULL),0)) stock,
                p.stock physical
            FROM pos_products p LEFT JOIN sold s ON s.product=p.id LEFT JOIN orders o ON o.product=p.id AND o.recent=1
            WHERE p.tenant=?1 AND p.branch=?2 AND p.archived=0
        ), ranked AS (
            SELECT *,(sold*?4+13)/14 AS demand,
                min(999999-physical,max(min,(sold*?4+13)/14)-stock-pending) suggested,
                CASE WHEN sold>0 THEN stock*14/sold END coverage,
                CASE WHEN cost>0 THEN CAST(round((price-cost)*100.0/price) AS INTEGER) ELSE 0 END margin,
                CASE WHEN physical=0 THEN coalesce(CAST(julianday(?3)-julianday(date((
                    SELECT max(m.at) FROM pos_movements m WHERE m.product=base.id AND m.tenant=?1
                    AND m.branch=?2 AND m.stock=0)/1000,'unixepoch','localtime')) AS INTEGER),0) ELSE 0 END days_out
            FROM base
        )
        SELECT id,name,unit,price,cost,min,sold,pending,supplier_id,supplier,stock,demand,suggested,
            coverage,margin,days_out FROM ranked WHERE suggested>0
        ORDER BY stock=0 DESC,days_out DESC,coalesce(coverage,999999),margin DESC,sold DESC,id LIMIT 501")?;
    let mut rows = stmt.query(params![s.tenant, s.branch, today, days])?;
    let mut items = vec![];
    let mut groups: Vec<Value> = vec![];
    let mut indexes: HashMap<Option<i64>, usize> = HashMap::new();
    let mut remaining = budget;
    let mut truncated = false;
    while let Some(r) = rows.next()? {
        if items.len() == 500 {
            truncated = true;
            break;
        }
        let unit = r.get::<_, Option<String>>(2)?;
        let cost = r.get::<_, i64>(4)?;
        let suggested = r.get::<_, i64>(12)?;
        let scale = if unit.is_some() { 1000 } else { 1 };
        let mut qty = if cost == 0 {
            0
        } else {
            suggested.min(remaining * scale / cost)
        };
        let total = line_amount(cost, qty, unit.as_deref())?;
        if total == 0 {
            qty = 0
        }
        remaining -= total;
        let supplier_id = r.get::<_, Option<i64>>(8)?;
        let supplier = r.get::<_, Option<String>>(9)?;
        let item = with_unit(
            json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"price":r.get::<_,i64>(3)?,
            "cost":cost,"min":r.get::<_,i64>(5)?,"sold":r.get::<_,i64>(6)?,"pending":r.get::<_,i64>(7)?,
            "supplierId":supplier_id,"supplier":supplier,"stock":r.get::<_,i64>(10)?,"demand":r.get::<_,i64>(11)?,
            "suggested":suggested,"coverage":r.get::<_,Option<i64>>(13)?,"margin":r.get::<_,i64>(14)?,
            "daysOut":r.get::<_,i64>(15)?,"qty":qty,"total":total,"needsCost":cost==0}),
            unit,
        );
        if qty > 0 {
            let ix = *indexes.entry(supplier_id).or_insert_with(|| {
                groups.push(
                    json!({"supplierId":supplier_id,"supplier":supplier,"total":0,"lines":[]}),
                );
                groups.len() - 1
            });
            let group = &mut groups[ix];
            group["total"] = json!(group["total"].as_i64().ok_or(Error::Internal)? + total);
            group["lines"]
                .as_array_mut()
                .ok_or(Error::Internal)?
                .push(item.clone());
        }
        items.push(item);
    }
    Ok(
        json!({"today":today,"budget":budget,"days":days,"spent":budget-remaining,"remaining":remaining,
        "items":items,"groups":groups,"truncated":truncated}),
    )
}
