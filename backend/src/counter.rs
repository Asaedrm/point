//! Connected counter services. Import and reversal share the same sale
//! transaction boundary as ordinary product edits and stock movements.
use super::*;
use crate::{auth, security};

pub(crate) fn shared(c: &Connection, s: &Scope) -> Result<bool> {
    Ok(
        c.prepare_cached(
            "SELECT 1 FROM counter_settings WHERE tenant=? AND branch=? AND shared=1",
        )?
        .exists(params![s.tenant, s.branch])?,
    )
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Confirmation {
    password: String,
    #[serde(default)]
    unlock: bool,
}

pub(super) async fn revalidate(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    headers: axum::http::HeaderMap,
    Json(input): Json<Confirmation>,
) -> Result<Json<Value>> {
    let key = auth::session_key(&headers)?;
    let (hash, _) = security::reauthenticate(&db, &s, input.password)
        .await
        .map_err(|e| {
            if e == Error::Unauthorized {
                Error::Forbidden
            } else {
                e
            }
        })?;
    db.write
        .metric(move |c| {
            if !c
                .prepare_cached(
                    "SELECT 1 FROM staff WHERE tenant=? AND id=? AND hash=? AND active=1",
                )?
                .exists(params![s.tenant, s.user, hash])?
            {
                return Err(Error::Forbidden);
            }
            let now = now_ms();
            c.execute(
                "DELETE FROM counter_confirmations WHERE session=? OR expires<=?",
                params![key, now],
            )?;
            c.execute(
                "DELETE FROM security_attempts WHERE tenant=? AND user_id=?",
                params![s.tenant, s.user],
            )?;
            let until = if input.unlock { now } else { now + 120000 };
            if !input.unlock && shared(c, &s)? {
                c.execute(
                    "INSERT INTO counter_confirmations VALUES(?,?,?,?,?)",
                    params![key, s.tenant, s.branch, s.user, until],
                )?;
            }
            Ok(Json(json!({"ok":true,"until":until})))
        })
        .await
}

fn discounted(v: &Value) -> bool {
    v["lines"]
        .as_array()
        .is_some_and(|items| items.iter().any(|l| l.get("manualDiscount").is_some()))
}

pub(super) fn authorize(
    c: &Connection,
    s: &Scope,
    key: Option<[u8; 32]>,
    path: &str,
    v: &Value,
) -> Result<()> {
    let protected = match path {
        "/sales" => {
            (v.get("credit").is_some() && v["credit"].get("reservation").is_none()) || discounted(v)
        }
        "/continuity" => v["action"] == "reserve",
        "/credit" => matches!(v["action"].as_str(), Some("adjust" | "reverse")),
        "/cash" => matches!(v["action"].as_str(), Some("out" | "expense")),
        "/supply" => v["method"] == "Caja",
        "/retail" => v["action"] == "return" && v["paid"].as_i64().unwrap_or(0) > 0,
        "/counter" => v["action"] == "shared" && v["enabled"] == false,
        _ => false,
    };
    if protected && shared(c, s)? {
        let session = key.ok_or(Error::Forbidden)?;
        if c.prepare_cached("DELETE FROM counter_confirmations WHERE session=? AND tenant=? AND branch=? AND actor=? AND expires>?")?
            .execute(params![session,s.tenant,s.branch,s.user,now_ms()])? !=1 {return Err(Error::Forbidden)}
    }
    Ok(())
}

// A lost reply must not send a second pulse. This operation deliberately has
// no replay response, even if someone reuses a sale's original request id.
pub(super) async fn drawer(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    s.require("sell")?;
    db.write
        .run(move |c| {
            let name = text(&v["box"], 100)?;
            let ticket = id(&v["ticket"])?;
            let now = now_ms();
            lan::guard(c, &s.tenant, &s.branch)?;
            require_shift(c, &s, name, &v)?;
            check(
                c.prepare_cached(
                    "UPDATE counter_sales SET drawer_at=?1
           WHERE tenant=?2 AND branch=?3 AND shift_id=?4 AND ticket=?5 AND drawer_at IS NULL
             AND EXISTS(SELECT 1 FROM pos_sales t WHERE t.tenant=?2 AND t.branch=?3 AND t.id=?5
                 AND t.seller=?6 AND t.body->>'$.box'=?7 AND t.at BETWEEN ?1-300000 AND ?1
                 AND t.credited=0 AND t.body->>'$.payments.Efectivo'>0
                 AND coalesce(t.body->>'$.credit.original',0)<t.total
                 AND t.body->>'$.exchangeOf' IS NULL AND t.body->>'$.layawayId' IS NULL
                 AND t.body->>'$.lanSession' IS NULL)",
                )?
                .execute(params![
                    now,
                    s.tenant,
                    s.branch,
                    text(&v["shiftId"], 100)?,
                    ticket,
                    s.user,
                    name
                ])?,
            )?;
            s.audit(c, "drawer.reserved", &ticket.to_string())?;
            Ok(Json(json!({"reserved":true})))
        })
        .await
}

pub(super) fn attempt(c: &Connection, s: &Scope, identifier: &Value, cash: bool) -> Result<Value> {
    let raw:Option<(String,String)>=c.prepare_cached(
        "SELECT action,result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=? AND action IN ('/cash','/counter','/sales')")?
        .query_row(params![s.tenant,s.branch,s.user,text(identifier,100)?],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if let Some((route, body)) = raw {
        let reply: Value = serde_json::from_str(&body)?;
        match route.as_str() {
            "/cash" if cash => {
                s.require("tills")?;
                if reply["kind"] == "expense" {
                    s.require("finance")?;
                }
            }
            "/sales" if !cash && discounted(&reply) => {
                s.require("sell")?;
                s.require("discounts")?;
                if reply.get("credit").is_some() {
                    s.require("credit")?
                }
            }
            "/counter" if !cash => match reply["action"].as_str() {
                Some("request") => s.require("sell")?,
                Some("dismiss") => s.require("prices")?,
                Some("import" | "undo") => import_access(s)?,
                Some("shared") => s.require_owner()?,
                _ => return Ok(json!({"found":false})),
            },
            _ => return Ok(json!({"found":false})),
        }
        return Ok(json!({"found":true,"result":reply}));
    }
    Ok(json!({"found":false}))
}

fn import_access(s: &Scope) -> Result<()> {
    s.require("prices")?;
    s.require("inventory")
}
fn rows(input: &Value) -> Result<&[Value]> {
    input
        .as_array()
        .filter(|a| (1..=500).contains(&a.len()))
        .map(Vec::as_slice)
        .ok_or(Error::Invalid)
}

fn preview(c: &Connection, s: &Scope, items: &[Value]) -> Result<Value> {
    import_access(s)?;
    let mut used = HashSet::new();
    let mut errors = vec![];
    let mut exists = c.prepare_cached(
        "SELECT 1 FROM pos_products WHERE tenant=?1 AND branch=?2 AND barcode=?3
            UNION ALL SELECT 1 FROM retail_codes WHERE tenant=?1 AND branch=?2 AND barcode=?3",
    )?;
    for (i, item) in items.iter().enumerate() {
        let code = text(&item["code"], 100).ok().map(barcode);
        let issue = if let Some(code) = code {
            if !used.insert(code) {
                Some("Código repetido en el archivo.")
            } else if exists.exists(params![s.tenant, s.branch, code])? {
                Some("El código ya existe en esta sucursal.")
            } else if retail::reserved_label(c, &s.tenant, &s.branch, code)? {
                Some("El código está reservado para etiquetas de báscula de esta sucursal.")
            } else if text(&item["name"], crate::catalog::PRODUCT_NAME_MAX).is_err() {
                Some("Revisa el nombre.")
            } else if text(&item["category"], 100).is_err() {
                Some("Revisa la categoría.")
            } else if number(&item["price"], 1, PRICE).is_err() {
                Some("Precio inválido.")
            } else if item
                .get("cost")
                .is_some_and(|n| number(n, 0, PRICE).is_err())
            {
                Some("Costo inválido.")
            } else if !s.can("finance") && item.get("cost").is_some_and(|n| n != 0) {
                Some("Falta permiso para registrar costos.")
            } else if number(&item["stock"], 0, QTY).is_err()
                || item.get("min").is_some_and(|n| number(n, 0, QTY).is_err())
            {
                Some("Revisa las existencias y el mínimo.")
            } else if item.get("unit").is_some_and(|u| u != "kg" && u != "L") {
                Some("Usa piezas, kg o L.")
            } else if item.as_object().is_none_or(|o| {
                o.keys().any(|key| {
                    !matches!(
                        key.as_str(),
                        "code" | "name" | "category" | "unit" | "price" | "cost" | "stock" | "min"
                    )
                })
            }) {
                Some("Columna no admitida.")
            } else {
                None
            }
        } else {
            Some("Falta el código o contiene caracteres inválidos.")
        };
        if let Some(message) = issue {
            errors.push(json!({"row":i+1,"message":message}));
        }
    }
    Ok(json!({"count":items.len(),"errors":errors,"valid":errors.is_empty()}))
}

pub(super) fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    if let Some(key) = v.get("attempt") {
        return attempt(c, s, key, false);
    }
    if let Some(list) = v.get("rows") {
        return preview(c, s, rows(list)?);
    }
    if !s.can("prices") && !s.can("sell") && s.role != "owner" {
        return Err(Error::Forbidden);
    }
    let requests=docs(c,"SELECT json_object('id',r.id,'code',r.code,'actor',coalesce(u.name,r.actor),'at',r.at)
        FROM counter_requests r LEFT JOIN staff u ON u.tenant=r.tenant AND u.id=r.actor
        WHERE r.tenant=? AND r.branch=? AND r.resolved IS NULL AND (? OR r.actor=?) ORDER BY r.id DESC LIMIT 500",
        params![s.tenant,s.branch,s.can("prices"),s.user])?;
    let batches = if import_access(s).is_ok() {
        docs(c,"SELECT json_object('id',b.id,'count',b.count,'at',b.at,'actor',coalesce(u.name,b.actor),
            'undone',json(iif(b.undone IS NULL,'false','true')))
            FROM counter_batches b LEFT JOIN staff u ON b.tenant=u.tenant AND b.actor=u.id
            WHERE b.tenant=? AND b.branch=? ORDER BY b.id DESC LIMIT 100",params![s.tenant,s.branch])?
    } else {
        vec![]
    };
    Ok(json!({"shared":shared(c,s)?,"requests":requests,"batches":batches}))
}

pub(super) fn write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let action = text(&v["action"], 20)?;
    let now = now_ms();
    let mut result = match action {
        "shared" => {
            s.require_owner()?;
            let enabled = v["enabled"].as_bool().ok_or(Error::Invalid)?;
            c.execute(
                "INSERT INTO counter_settings VALUES(?,?,?) ON CONFLICT(tenant,branch)
                DO UPDATE SET shared=excluded.shared",
                params![s.tenant, s.branch, enabled],
            )?;
            c.execute(
                "DELETE FROM counter_confirmations WHERE tenant=? AND branch=?",
                params![s.tenant, s.branch],
            )?;
            s.audit(
                c,
                if enabled {
                    "team.shared"
                } else {
                    "team.individual"
                },
                &s.branch,
            )?;
            json!({"enabled":enabled,"shared":enabled})
        }
        "request" => {
            s.require("sell")?;
            let code = text(&v["code"], 100)?;
            let key = barcode(code);
            if c.prepare_cached(
                "SELECT 1 FROM pos_products WHERE tenant=?1 AND branch=?2 AND barcode=?3
                 UNION ALL SELECT 1 FROM retail_codes WHERE tenant=?1 AND branch=?2 AND barcode=?3",
            )?
            .exists(params![s.tenant, s.branch, key])?
                || retail::reserved_label(c, &s.tenant, &s.branch, key)?
            {
                return Err(Error::Conflict);
            }
            c.execute(
                "INSERT INTO counter_requests(tenant,branch,at,actor,code,barcode)
                VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                params![s.tenant, s.branch, now, s.user, code, key],
            )?;
            let request:i64=c.query_row("SELECT id FROM counter_requests WHERE tenant=? AND branch=? AND barcode=? AND resolved IS NULL",params![s.tenant,s.branch,key],|r|r.get(0))?;
            json!({"id":request,"code":code})
        }
        "dismiss" => {
            s.require("prices")?;
            let request = id(&v["id"])?;
            check(c.execute("UPDATE counter_requests SET resolved=? WHERE id=? AND tenant=? AND branch=? AND resolved IS NULL",
                params![now,request,s.tenant,s.branch])?)?;
            json!({"id":request})
        }
        "import" => {
            let items = rows(&v["rows"])?;
            if preview(c, s, items)?["valid"] != true {
                return Err(Error::Conflict);
            }
            c.execute(
                "INSERT INTO counter_batches(tenant,branch,actor,at,count) VALUES(?,?,?,?,?)",
                params![s.tenant, s.branch, s.user, now, items.len() as i64],
            )?;
            let batch = c.last_insert_rowid();
            let mut add = c.prepare_cached(
                "INSERT INTO counter_items(batch,product,version,request) VALUES(?,?,?,?)",
            )?;
            let mut pending = c.prepare_cached("SELECT id FROM counter_requests WHERE tenant=? AND branch=? AND barcode=? AND resolved IS NULL")?;
            for item in items {
                let code = barcode(text(&item["code"], 100)?);
                let request: Option<i64> = pending
                    .query_row(params![s.tenant, s.branch, code], |r| r.get(0))
                    .optional()?;
                let p = product_write(c, s, item)?;
                add.execute(params![batch, id(&p["id"])?, id(&p["version"])?, request])?;
            }
            json!({"id":batch,"count":items.len()})
        }
        "undo" => undo(c, s, id(&v["id"])?, now)?,
        _ => return Err(Error::Invalid),
    };
    result["action"] = json!(action);
    Ok(result)
}

// Never change products already sold, counted, linked to an order, held in
// a cart, or edited after import. An undo archives the unused records, keeps
// their stock ledger and releases their barcodes for a corrected import.
fn undo(c: &Connection, s: &Scope, batch: i64, now: i64) -> Result<Value> {
    import_access(s)?;
    let count:i64=c.prepare_cached("UPDATE counter_batches SET undone=? WHERE tenant=? AND branch=? AND id=? AND undone IS NULL RETURNING count")?
        .query_row(params![now,s.tenant,s.branch,batch], |r|r.get(0)).optional()?.ok_or(Error::Conflict)?;
    let products=c.prepare_cached("SELECT p.id,p.stock FROM counter_items b JOIN pos_products p ON b.product=p.id
        WHERE b.batch=?1 AND p.tenant=?2 AND p.branch=?3 AND p.version=b.version AND p.archived=0
        AND NOT EXISTS(SELECT 1 FROM inventory_holds WHERE product=p.id)
        AND NOT EXISTS(SELECT 1 FROM pos_counts WHERE product=p.id)
        AND NOT EXISTS(SELECT 1 FROM pos_promotions WHERE product=p.id)
        AND NOT EXISTS(SELECT 1 FROM pos_paused h,json_each(h.lines) l WHERE h.tenant=?2 AND h.branch=?3 AND l.value->>'id'=p.id)
        AND NOT EXISTS(SELECT 1 FROM op_documents d WHERE tenant=?2 AND branch=?3
            AND ((kind IN ('favorites','policies') AND id=p.id) OR (kind='reward-rule' AND body->>'gift'=p.id)))
        AND NOT EXISTS(SELECT 1 FROM op_documents d,json_each(d.body,'$.lines') l WHERE d.tenant=?2 AND d.branch=?3
            AND ((d.kind='purchases' AND d.status='Pendiente') OR (d.kind='quotes' AND d.body->>'until'>=date('now','localtime')))
            AND l.value->>'id'=p.id)
        AND NOT EXISTS(SELECT 1 FROM orders o JOIN branch_publications pub USING(code),json_each(o.body,'$.lines') l
               WHERE pub.tenant=?2 AND pub.branch=?3 AND o.status NOT IN ('Entregado','Cancelado') AND l.value->>'id'=p.id)")?
        .query_map(params![batch,s.tenant,s.branch],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if products.len() as i64 != count {
        return Err(Error::Conflict);
    }
    for (p, qty) in products {
        check(c.prepare_cached("UPDATE pos_products SET archived=1,code='',barcode=char(31)||'batch-'||id,version=version+1 WHERE id=? AND tenant=? AND branch=?")?
            .execute(params![p,s.tenant,s.branch])?)?;
        if qty > 0 {
            movement(c, s, p, -qty, "Importación revertida", None)?
        }
    }
    c.prepare_cached(
        "UPDATE counter_requests SET resolved=NULL WHERE tenant=? AND branch=?
        AND id IN (SELECT request FROM counter_items WHERE batch=? AND request IS NOT NULL)",
    )?
    .execute(params![s.tenant, s.branch, batch])?;
    Ok(json!({"id":batch,"count":count}))
}
