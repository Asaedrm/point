//! The branch cursor and every collection are read from one SQLite snapshot.
use crate::{
    auth::Scope,
    db::Database,
    market::Error,
    operations::{DOCUMENT_ACCESS, access},
    sales::MOVEMENT_ACCESS,
};
use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, Params, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};

type Result<T> = std::result::Result<T, Error>;
const LIVE_BYTES: usize = 8 * 1024 * 1024;
const RECENT_BYTES: usize = 4 * 1024 * 1024;
const SALES: usize = 500;
const HISTORY: usize = 100;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Since {
    after: Option<i64>,
}

pub fn routes() -> Router<Database> {
    Router::new().route("/snapshot", get(snapshot))
}

async fn snapshot(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Query(page): Query<Since>,
) -> Result<Json<Value>> {
    if page
        .after
        .is_some_and(|v| !(0..=9_007_199_254_740_991).contains(&v))
    {
        return Err(Error::Invalid);
    }
    db.read
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let cursor: i64 = tx
                .prepare_cached(
                    "SELECT coalesce(max(seq),0) FROM audit_log WHERE tenant=? AND branch=?",
                )?
                .query_row(params![s.tenant, s.branch], |r| r.get(0))?;
            let payload = if page.after == Some(cursor) {
                json!({"cursor":cursor})
            } else {
                project(&tx, &s, cursor)?
            };
            tx.commit()?;
            Ok(Json(payload))
        })
        .await
}

// Use a separate budget for historical rows. Running out of history budget
// must never omit stock, open reservations, approvals or incoming orders.
#[derive(Default)]
struct Budget {
    live: usize,
    history: usize,
    truncated: BTreeSet<String>,
}
impl Budget {
    fn collect(
        &mut self,
        c: &Connection,
        key: &str,
        limit: Option<usize>,
        sql: &str,
        bind: impl Params,
    ) -> Result<Vec<Value>> {
        let mut statement = c.prepare_cached(sql)?;
        let mut rows = statement.query(bind)?;
        let mut out = vec![];
        while let Some(row) = rows.next()? {
            let raw = row.get_ref(0)?.as_str().map_err(|_| Error::Internal)?;
            if let Some(n) = limit {
                if out.len() >= n || raw.len() + self.history > RECENT_BYTES {
                    self.truncated.insert(key.to_owned());
                    break;
                }
                self.history += raw.len();
            } else {
                self.live += raw.len();
                if self.live > LIVE_BYTES {
                    return Err(Error::Busy);
                }
            }
            out.push(serde_json::from_str(raw)?);
        }
        Ok(out)
    }
}

fn project(c: &Connection, s: &Scope, cursor: i64) -> Result<Value> {
    let mut budget = Budget::default();
    let name: String = c
        .prepare_cached("SELECT name FROM branches WHERE tenant=? AND id=?")?
        .query_row(params![s.tenant, s.branch], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)?;
    let mut branch = json!({
        "name":name, "remoteId":s.branch,"demo":0,
        "shared":crate::sales::counter::shared(c,s)?,
        "continuity":true,
        "retail":true,
        "providers":crate::sales::providers::enabled(&s.tenant),
        "returns":{},"refunds":{},"references":{},
        "changes":[],"cuts":[],"waste":[],"stocktake":[],
        "operations":{"orders":[],"expenses":[],"reviews":[],"suppliers":[]}
    });
    if crate::sales::lan::active(c, &s.tenant, &s.branch)? {
        branch["lanActive"] = json!(true);
    }
    inventory(c, s, &mut branch, &mut budget)?;
    let requests = approvals(c, s, &mut budget)?;
    documents(c, s, &mut branch, &mut budget)?;
    sales(c, s, &mut branch, &requests, &mut budget)?;
    orders(c, s, &mut branch, &mut budget)?;
    let audit = if s.role == "owner" {
        budget.collect(c,"audit",Some(HISTORY),
            "SELECT json_object('seq',a.seq,'at',a.at,'action',a.action,'detail',a.entity,
               'actor',coalesce(u.name,CASE WHEN a.role='shopper' THEN 'Comprador' ELSE 'Equipo' END),
               'branch',b.name,'box','')
             FROM audit_log a JOIN branches b ON b.tenant=a.tenant AND b.id=a.branch
             LEFT JOIN staff u ON u.tenant=a.tenant AND u.id=a.user_id
             WHERE a.tenant=? AND a.branch=? ORDER BY a.seq DESC",params![s.tenant,s.branch])?
    } else {
        vec![]
    };
    redact(&mut branch, !s.can("finance"), s.role != "owner");
    let mut response = json!({"cursor":cursor,
        "limits":{"sales":SALES,"history":HISTORY,"liveBytes":LIVE_BYTES,"historyBytes":RECENT_BYTES},
        "truncated":budget.truncated});
    response["branch"] = branch;
    response["requests"] = Value::Array(requests);
    response["audit"] = Value::Array(audit);
    Ok(response)
}

fn redact(value: &mut Value, hide_costs: bool, hide_till: bool) {
    match value {
        Value::Object(map) => {
            if map.get("unit").is_some_and(Value::is_null) {
                map.remove("unit");
            }
            let token = map.remove("walletToken");
            let wallet = map.remove("wallet");
            if token.is_some() || wallet.is_some() {
                map.insert("walletLinked".into(), Value::Bool(true));
            }
            for key in [
                "token", "merchant", "session", "pin", "pinHash", "hash", "password",
            ] {
                map.remove(key);
            }
            if hide_costs {
                map.remove("cost");
                map.remove("minMargin");
                map.remove("allocations");
            }
            if hide_till {
                map.remove("cash");
                map.remove("float");
            }
            for child in map.values_mut() {
                redact(child, hide_costs, hide_till);
            }
        }
        Value::Array(items) => {
            for child in items {
                redact(child, hide_costs, hide_till);
            }
        }
        _ => {}
    }
}

fn inventory(c: &Connection, s: &Scope, b: &mut Value, budget: &mut Budget) -> Result<()> {
    let active_only = !(s.can("prices") || s.can("inventory"));
    let mut boxes=budget.collect(c,"boxes",None,
        "SELECT json_patch(json_object('name',name,'open',json(iif(open,'true','false')),'float',float,'cash',cash),
             json_object('shiftId',shift_id))
         FROM pos_tills LEFT JOIN (SELECT tenant,branch,name,shift_id FROM pos_shifts WHERE cut_id IS NULL)
         USING(tenant,branch,name) WHERE tenant=? AND branch=? ORDER BY name",params![s.tenant,s.branch])?;
    if boxes.is_empty() {
        boxes.push(json!({"name":"Caja 01","open":false,"float":0,"cash":0}));
    }
    b["boxes"] = Value::Array(boxes);
    // pickupHeld remains the total unavailable to new sales for older
    // clients. The two terminal counters are subsets, never extra holds.
    b["products"]=Value::Array(budget.collect(c,"products",None,
        "WITH terminal AS MATERIALIZED (
           SELECT product,sum(qty) AS held,sum(qty) FILTER(WHERE actor=?4) AS own
           FROM terminal_holds WHERE tenant=?1 AND branch=?2 GROUP BY product
         )
         SELECT json_object('id',id,'name',name,'code',code,'category',category,'image',image,'unit',unit,
          'pickupHeld',coalesce((SELECT sum(qty) FROM inventory_holds h WHERE h.product=pos_products.id AND h.expires IS NULL),0),
          'terminalHeld',coalesce(held,0),'ownTerminalHeld',coalesce(own,0),
          'stock',stock,'min',min,'price',price,'cost',cost,'archived',json(iif(archived,'true','false')),'version',version,
          'retail',json((SELECT body FROM retail_products WHERE product=pos_products.id)))
         FROM pos_products LEFT JOIN terminal ON product=id WHERE tenant=?1 AND branch=?2 AND (?3=0 OR archived=0) ORDER BY id",
         params![s.tenant,s.branch,active_only,s.user])?);
    // Even a lot reduced to zero may identify an allocation in a layaway.
    b["lots"]=Value::Array(budget.collect(c,"lots",None,
        "SELECT json_object('id',l.id,'productId',l.product,'code',l.code,'expiry',l.expiry,'qty',l.qty,'cost',l.cost,'unit',p.unit)
         FROM pos_lots l JOIN pos_products p ON p.tenant=l.tenant AND p.branch=l.branch AND p.id=l.product
         WHERE l.tenant=? AND l.branch=? AND (?=0 OR p.archived=0) ORDER BY l.expiry,l.id",
         params![s.tenant,s.branch,active_only])?);
    b["promotions"]=Value::Array(budget.collect(c,"promotions",None,
        "SELECT json_object('id',m.id,'name',m.name,'productId',m.product,'min',m.min,'percent',m.percent,
         'start',m.start,'end',m.end,'active',json(iif(m.active,'true','false')))
         FROM pos_promotions m JOIN pos_products p ON p.id=m.product AND p.tenant=m.tenant AND p.branch=m.branch
         WHERE m.tenant=? AND m.branch=? AND (?=0 OR (m.active=1 AND p.archived=0)) ORDER BY m.id DESC",
         params![s.tenant,s.branch,!s.can("promotions")])?);
    let paused = if s.can("sell") {
        budget.collect(c,"paused",None,
        "SELECT json_object('id',id,'sellerId',seller,'box',box,'at',at,'lines',json(lines),'walletLinked',json(iif(wallet IS NULL,'false','true')))
         FROM pos_paused WHERE tenant=? AND branch=? AND (? OR seller=?) ORDER BY id DESC",params![s.tenant,s.branch,s.can("branchSales"),s.user])?
    } else {
        vec![]
    };
    b["lastPause"] = json!(paused.first().and_then(|v| v["id"].as_i64()).unwrap_or(0));
    b["paused"] = Value::Array(paused);
    if s.can("tills") {
        b["cuts"] = Value::Array(budget.collect(
            c,
            "cuts",
            Some(HISTORY),
            "SELECT json_object('id',id,'at',at,'name',name,'expected',expected,'count',count)
         FROM pos_cuts WHERE tenant=? AND branch=? AND (? OR actor=?) ORDER BY id DESC",
            params![s.tenant, s.branch, s.role == "owner", s.user],
        )?);
    }
    if !s.can("inventory") {
        return Ok(());
    }
    b["stocktake"]=Value::Array(budget.collect(c,"stocktake",None,
        "SELECT json_object('id',t.product,'version',t.version,'name',p.name,'code',t.code,'qty',t.qty,'expected',t.expected,'unit',p.unit,
            'stale',json(iif(t.version<>p.version OR p.archived,'true','false')))
         FROM pos_counts t JOIN pos_products p ON p.tenant=t.tenant AND p.branch=t.branch AND p.id=t.product
         WHERE t.tenant=? AND t.branch=? ORDER BY t.product",params![s.tenant,s.branch])?);
    b["changes"]=Value::Array(budget.collect(c,"changes",Some(HISTORY),
        &format!("SELECT json_object('id',m.id,'at',m.at,'name',p.name,'qty',m.qty,'reason',m.reason,'productId',m.product,'unit',p.unit)
         FROM pos_movements m JOIN pos_products p ON p.tenant=m.tenant AND p.branch=m.branch AND p.id=m.product
         WHERE m.tenant=? AND m.branch=? AND {MOVEMENT_ACCESS} ORDER BY m.id DESC"),params![s.tenant,s.branch,s.can("branchSales"),s.user])?);
    b["waste"]=Value::Array(budget.collect(c,"waste",Some(HISTORY),
        "SELECT json_object('at',m.at,'name',p.name,'productId',m.product,'lot',coalesce(l.code,''),
             'qty',-m.qty,'cost',m.cost,'reason',m.reason,'unit',p.unit)
         FROM pos_movements m JOIN pos_products p ON p.tenant=m.tenant AND p.branch=m.branch AND p.id=m.product
         LEFT JOIN pos_lots l ON l.tenant=m.tenant AND l.branch=m.branch AND l.id=m.lot
         WHERE m.tenant=? AND m.branch=? AND m.waste=1 ORDER BY m.id DESC",params![s.tenant,s.branch])?);
    Ok(())
}

fn approvals(c: &Connection, s: &Scope, budget: &mut Budget) -> Result<Vec<Value>> {
    let mut all = vec![];
    for live in [true, false] {
        let items = budget.collect(
            c,
            "requests",
            (!live).then_some(HISTORY),
            "SELECT json_object('id',a.id,'ticket',a.ticket,'at',a.at,'branch',b.name,'box',a.box,
              'actorId',a.actor,'actor',coalesce(u.name,'Equipo'),'status',a.status)
             FROM pos_approvals a JOIN branches b ON b.tenant=a.tenant AND b.id=a.branch
             LEFT JOIN staff u ON u.tenant=a.tenant AND u.id=a.actor
             WHERE a.tenant=? AND a.branch=? AND (? OR a.actor=?)
               AND (? OR EXISTS(SELECT 1 FROM pos_sales t WHERE t.id=a.ticket AND t.tenant=a.tenant AND t.branch=a.branch AND t.seller=a.actor))
               AND (a.status IN ('Pendiente','Aprobada'))=? ORDER BY a.id DESC",
            params![s.tenant, s.branch, s.role == "owner", s.user, s.can("branchSales"), live],
        )?;
        all.extend(items);
    }
    newest(&mut all);
    Ok(all)
}
fn newest(items: &mut [Value]) {
    items.sort_by_key(|v| std::cmp::Reverse(v["id"].as_i64()));
}

fn documents(c: &Connection, s: &Scope, b: &mut Value, budget: &mut Budget) -> Result<()> {
    let today = crate::auth::now_ms();
    let favorites = budget.collect(
        c,
        "favorites",
        None,
        "SELECT CAST(id AS TEXT) FROM op_documents WHERE tenant=? AND branch=? AND kind='favorites'
         AND json_extract(body,'$.active') ORDER BY id",
        params![s.tenant, s.branch],
    )?;
    b["favorites"] = Value::Array(favorites);
    let rule:Option<String>=c.prepare_cached("SELECT body FROM op_documents WHERE tenant=? AND branch=? AND kind='reward-rule' AND id=1")?
        .query_row(params![s.tenant,s.branch],|r|r.get(0)).optional()?;
    b["rewardRule"] = match rule {
        Some(raw) => serde_json::from_str(&raw)?,
        None => json!({"active":false,"step":1000,"threshold":10,"gift":0}),
    };
    for (kind, key, manager, all_live) in [
        ("policies", "policies", false, true),
        ("claims", "claims", false, false),
        ("gifts", "gifts", false, false),
        ("invoices", "invoices", false, false),
        ("quotes", "quotes", false, false),
        ("layaways", "layaways", false, false),
        ("suppliers", "suppliers", true, true),
        ("purchases", "orders", true, false),
        ("expenses", "expenses", true, false),
        ("reviews", "reviews", true, false),
    ] {
        if access(s, kind, false).is_err() {
            continue;
        }
        let path = if manager {
            format!("operations.{key}")
        } else {
            key.to_owned()
        };
        let mut docs = vec![];
        for live in [true, false] {
            if all_live && !live {
                continue;
            }
            let rows=budget.collect(c,&path,(!live).then_some(HISTORY),
                &format!("SELECT body FROM op_documents d WHERE tenant=?1 AND branch=?2 AND kind=?3 AND {DOCUMENT_ACCESS} AND
                (CASE WHEN ?6 THEN 1 WHEN kind='quotes' THEN json_extract(body,'$.until')>=date(?7/1000,'unixepoch','localtime')
                 WHEN status IN ('En revisión','Activo','Pendiente') THEN 1 ELSE 0 END)=?8 ORDER BY id DESC"),
                params![s.tenant,s.branch,kind,s.can("branchSales"),s.user,all_live,today,live])?;
            docs.extend(rows);
        }
        newest(&mut docs);
        if kind == "quotes" {
            let mut convert = c.prepare_cached("SELECT unixepoch(?,'utc')*1000")?;
            for doc in &mut docs {
                let date = doc["until"].as_str().ok_or(Error::Internal)?;
                let unix: i64 = convert.query_row([date], |r| r.get(0))?;
                doc["until"] = json!(unix);
            }
        }
        if kind == "gifts" {
            for doc in &mut docs {
                if let Some(fields) = doc.as_object_mut() {
                    if let Some(key) = fields.remove("redemption") {
                        fields.insert("id".into(), key);
                    }
                    fields.remove("balance");
                }
            }
        }
        if manager {
            b["operations"][key] = Value::Array(docs);
        } else {
            b[key] = Value::Array(docs);
        }
    }
    Ok(())
}

fn sales(
    c: &Connection,
    s: &Scope,
    b: &mut Value,
    requests: &[Value],
    budget: &mut Budget,
) -> Result<()> {
    let mut required = HashSet::new();
    for item in requests
        .iter()
        .chain(b["claims"].as_array().into_iter().flatten())
    {
        if let Some(id) = item["ticket"].as_i64()
            && matches!(
                item["status"].as_str(),
                Some("Pendiente" | "Aprobada" | "En revisión")
            )
        {
            required.insert(id);
        }
    }
    // Keep the seller equality directly indexable even on large branches.
    let projection = crate::sales::RECEIPT_SELECT;
    let mut sales = if s.can("branchSales") {
        budget.collect(
            c,
            "sales",
            Some(SALES),
            &format!("{projection} ORDER BY t.id DESC"),
            params![s.tenant, s.branch],
        )?
    } else {
        budget.collect(
            c,
            "sales",
            Some(SALES),
            &format!("{projection} AND t.seller=?3 ORDER BY t.id DESC"),
            params![s.tenant, s.branch, s.user],
        )?
    };
    for sale in &sales {
        if let Some(id) = sale["id"].as_i64() {
            required.remove(&id);
        }
    }
    if !required.is_empty() {
        sales.extend(budget.collect(
            c,
            "sales",
            None,
            &format!(
                "{projection} AND t.id IN (SELECT value FROM json_each(?3)) AND (?4 OR t.seller=?5)"
            ),
            params![
                s.tenant,
                s.branch,
                serde_json::to_string(&required)?,
                s.can("branchSales"),
                s.user
            ],
        )?);
        newest(&mut sales);
    }
    for sale in &sales {
        let id = sale["id"].to_string();
        b["references"][&id] = sale["ref"].clone();
        if let Some(at) = sale.get("returned") {
            b["returns"][&id] = at.clone();
        }
        if let Some(events) = sale.get("refunds") {
            b["refunds"][&id] = events.clone();
        }
    }
    b["sales"] = Value::Array(sales);
    Ok(())
}

fn orders(c: &Connection, s: &Scope, b: &mut Value, budget: &mut Budget) -> Result<()> {
    let (settings, code): (Option<String>, Option<String>) = c
        .prepare_cached(
            "SELECT (SELECT settings FROM branch_settings WHERE tenant=?1 AND branch=?2),
                (SELECT p.code FROM branch_publications p JOIN shop_profiles f ON f.code=p.code
                 WHERE p.tenant=?1 AND p.branch=?2 AND f.published=1)",
        )?
        .query_row(params![s.tenant, s.branch], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut store = match settings {
        Some(raw) => serde_json::from_str(&raw)?,
        None => {
            json!({"version":0,"open":false,"pickup":"Mostrador principal","hidden":[],"receiptNote":""})
        }
    };
    store["published"] = json!(code.is_some());
    if let Some(code) = code {
        store["code"] = json!(code);
    }
    if !s.can("store") {
        store = json!({"version":0,"open":false,"hidden":[],"pickup":"","published":false,
            "receiptNote":store["receiptNote"].as_str().unwrap_or_default()});
    }
    b["storefront"] = store;
    if !s.can("orders") {
        b["customerOrders"] = json!([]);
        return Ok(());
    }
    let tickets: HashMap<_, _> = b["sales"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|sale| Some((sale.get("orderId")?.as_str()?, sale["id"].as_i64()?)))
        .collect();
    let mut items = vec![];
    for live in [true, false] {
        items.extend(budget.collect(c,"customerOrders",(!live).then_some(HISTORY),
            "SELECT json_set(o.body,'$.id',o.seq,'$.externalId',o.id,'$.total',
             (SELECT sum(CASE WHEN value->>'unit' IS NULL THEN (value->>'qty')*(value->>'price')
                 ELSE ((value->>'qty')*(value->>'price')+500)/1000 END) FROM json_each(o.body,'$.lines')))
             FROM orders o WHERE o.code=(SELECT code FROM branch_publications WHERE tenant=?1 AND branch=?2)
              AND (o.status NOT IN ('Entregado','Cancelado'))=?3
              AND (?4 OR o.status<>'Entregado' OR EXISTS(SELECT 1 FROM pos_sales t
                    WHERE t.tenant=?1 AND t.branch=?2 AND t.seller=?5 AND json_extract(t.body,'$.orderId')=o.id))
              ORDER BY o.seq DESC",
              params![s.tenant,s.branch,live,s.can("branchSales"),s.user])?);
    }
    for item in &mut items {
        if let Some(id) = item["externalId"].as_str().and_then(|key| tickets.get(key)) {
            item["ticket"] = json!(id);
        }
    }
    newest(&mut items);
    b["customerOrders"] = Value::Array(items);
    Ok(())
}

#[cfg(test)]
#[path = "snapshot_tests.rs"]
mod tests;
