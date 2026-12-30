//! Delivery and marketplace orders are settled outside the checkout drawer.
//! The inventory ledger and order state always share the POS savepoint.
use super::*;

pub(crate) fn routes() -> Router<Database> {
    let mut router = Router::new().route("/channels-list", post(list));
    for (path, op) in [
        ("/channels", manual as Action),
        ("/internal-channels", provider as Action),
    ] {
        router = router.route(
            path,
            post(
                move |State(db): State<Database>,
                      Extension(s): Extension<Scope>,
                      Json(v): Json<Value>| async move {
                    s.require_owner()?;
                    db.write
                        .run(move |c| execute(c, &s, path, op, &v, None))
                        .await
                        .map(Json)
                },
            ),
        );
    }
    router
}

fn simulation() -> bool {
    (cfg!(test) || crate::wallet::demo_enabled())
        && std::env::var("POINT_RELEASE").as_deref() != Ok("1")
}

async fn list(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    s.require_owner()?;
    db.read
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let report = read(&tx, &s, &v)?;
            tx.commit()?;
            Ok(report)
        })
        .await
        .map(Json)
}

fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let mut report = json!({"today":day(c)?,"simulation":simulation()});
    if let Some(key) = v.get("attempt") {
        let saved:Option<String>=c.prepare_cached("SELECT result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=?
            AND action IN ('/channels','/internal-channels')")?.query_row(params![s.tenant,s.branch,s.user,text(key,100)?],|r|r.get(0)).optional()?;
        return Ok(
            json!({"found":saved.is_some(),"result":saved.map(|r|serde_json::from_str::<Value>(&r)).transpose()?}),
        );
    }
    if let Some(key) = v.get("id") {
        let key = id(key)?;
        report["order"] = order(c, s, key)?;
        report["events"]=json!(docs(c,"SELECT json_patch(body,json_object('action',action,'at',at,'version',version,'delta',delta))
           FROM channel_events WHERE ticket=? ORDER BY version DESC LIMIT 100",[key])?);
        return Ok(report);
    }
    let stock=docs(c,"SELECT json_object('id',a.id,'item',a.item,'mode',a.mode,'sku',a.sku,'product',a.product,
        'name',p.name,'price',p.price,'cost',p.cost,'qty',a.qty,'observed',a.observed,'version',a.version,'at',a.at)
        FROM channel_stock a JOIN pos_products p ON p.id=a.product
        WHERE a.tenant=? AND a.branch=? ORDER BY a.id DESC LIMIT 500",params![s.tenant,s.branch])?;
    let mut orders = docs(
        c,
        "SELECT json_set(body,'$.id',id,'$.version',version,'$.state',state)
        FROM channel_orders WHERE tenant=? AND branch=? AND id<? ORDER BY id DESC LIMIT 101",
        params![s.tenant, s.branch, before(v)?],
    )?;
    report["more"] = json!(orders.len() > 100);
    orders.truncate(100);
    report["stock"] = json!(stock);
    report["orders"] = json!(orders);
    report["summary"] = json!(docs(
        c,
        "SELECT json_object('mode',mode,'total',count(*),
        'open',sum(state IN ('Reservado','En ruta')),
        'revenue',coalesce(sum(body->>'net') FILTER(WHERE state IN ('Entregado','Devuelto')),0),
        'margin',coalesce(sum(body->>'margin') FILTER(WHERE state IN ('Entregado','Devuelto')),0))
        FROM channel_orders WHERE tenant=? AND branch=? GROUP BY mode ORDER BY mode",
        params![s.tenant, s.branch]
    )?);
    Ok(report)
}

fn order(c: &Connection, s: &Scope, key: i64) -> Result<Value> {
    let raw: String = c
        .prepare_cached(
            "SELECT json_set(body,'$.id',id,'$.version',version,'$.state',state)
        FROM channel_orders WHERE tenant=? AND branch=? AND id=?",
        )?
        .query_row(params![s.tenant, s.branch, key], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(serde_json::from_str(&raw)?)
}

fn manual(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    match v["mode"].as_str() {
        Some("local") => apply(c, s, v, "local", ""),
        Some("demo") if simulation() => apply(c, s, v, "demo", "demo"),
        _ => Err(Error::Forbidden),
    }
}

// Only the private gateway can submit the authenticated provider projection.
// The gateway checks the active owner and the seller again for each read.
fn provider(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    if v["tenant"] != s.tenant
        || v["branch"] != s.branch
        || !matches!(v["mode"].as_str(), Some("test" | "ml"))
    {
        return Err(Error::Forbidden);
    }
    let seller = text(&v["seller"], 20)?;
    if !seller.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::Invalid);
    }
    apply(c, s, v, text(&v["mode"], 4)?, seller)
}

fn apply(c: &Connection, s: &Scope, v: &Value, mode: &str, seller: &str) -> Result<Value> {
    s.require_owner()?;
    let action = text(&v["action"], 20)?;
    match action {
        "link" | "sync" if mode != "local" => stock(c, s, v, mode, seller),
        "create" => create(c, s, v, mode, seller),
        "dispatch" | "deliver" | "cancel" | "return" => change(c, s, v, mode, seller),
        _ => Err(Error::Invalid),
    }
}

fn eligible(c: &Connection, s: &Scope, product: i64) -> Result<Value> {
    let p = active(c, s, product)?;
    if !p["unit"].is_null()
        || p["cost"] == 0
        || retail::settings(c, product)?.is_some_and(|x| x["deposit"] != 0)
    {
        return Err(Error::Conflict);
    }
    Ok(p)
}

fn enough(c: &Connection, s: &Scope, product: i64) -> Result<()> {
    // Respect even unexpired online requests when opening a new allocation.
    let reserved: i64 = c
        .prepare_cached(
            "SELECT coalesce(sum(qty),0) FROM inventory_holds
        WHERE product=? AND (expires IS NULL OR expires>?)",
        )?
        .query_row(params![product, now_ms()], |r| r.get(0))?;
    if reserved > untracked(c, s, product)? {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn item_code(v: &Value) -> Result<&str> {
    let item = text(&v["item"], 24)?;
    if !item
        .strip_prefix("MLM")
        .is_some_and(|n| n.len() >= 4 && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(Error::Invalid);
    }
    Ok(item)
}

fn stock(c: &Connection, s: &Scope, v: &Value, mode: &str, seller: &str) -> Result<Value> {
    let product = id(&v["product"])?;
    let item = item_code(v)?;
    let sku = text(&v["sku"], 100)?;
    let observed = number(&v["qty"], 0, QTY)?;
    // Allocate inventory BEFORE increasing a listing on the external site.
    // A client may raise its own floor, never shrink the provider observation.
    let intended = v
        .get("target")
        .map(|x| number(x, 0, QTY))
        .transpose()?
        .unwrap_or(0);
    let sold = if mode == "demo" {
        0
    } else {
        number(&v["sold"], 0, MAX)?
    };
    let at = now_ms();
    let key = if v["action"] == "link" {
        eligible(c, s, product)?;
        if c.prepare_cached("SELECT count(*)>=500 FROM channel_stock WHERE tenant=? AND branch=?")?
            .query_row(params![s.tenant, s.branch], |r| r.get::<_, bool>(0))?
        {
            return Err(Error::Full);
        }
        // Linking is a baseline. Only subsequent sales can consume that quota.
        check(c.execute("INSERT INTO channel_stock(tenant,branch,mode,seller,item,sku,product,qty,observed,sold,linked,at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
            params![s.tenant,s.branch,mode,seller,item,sku,product,observed.max(intended),observed,sold,at,at])?)?;
        c.last_insert_rowid()
    } else {
        let key = id(&v["id"])?;
        let version = id(&v["version"])?;
        let (old, baseline): (i64, i64) = c
            .prepare_cached(
                "SELECT qty,sold FROM channel_stock WHERE tenant=? AND branch=? AND mode=?
           AND seller=? AND item=? AND sku=? AND product=? AND id=? AND version=?",
            )?
            .query_row(
                params![
                    s.tenant, s.branch, mode, seller, item, sku, product, key, version
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::Conflict)?;
        // A smaller external number can mean unimported sales. Keep those
        // units locked. Release a manual reduction only under explicit review.
        let missing = (sold - baseline).max(0);
        let required = if mode == "demo" {
            observed
        } else {
            observed
                .max(intended)
                .checked_add(missing)
                .filter(|n| *n <= QTY)
                .ok_or(Error::Conflict)?
        };
        let target = if mode == "demo" || (v["release"] == true && sold == baseline) {
            required
        } else {
            old.max(required)
        };
        if target > old {
            eligible(c, s, product)?;
        }
        check(c.execute("UPDATE channel_stock SET qty=?,observed=?,version=version+1,at=? WHERE id=? AND version=?",
            params![target,observed,at,key,version])?)?;
        if target <= old {
            return Ok(json!({"id":key,"reserved":target,"observed":observed}));
        }
        key
    };
    enough(c, s, product)?;
    let reserved: i64 = c.query_row("SELECT qty FROM channel_stock WHERE id=?", [key], |r| {
        r.get(0)
    })?;
    Ok(json!({"id":key,"reserved":reserved,"observed":observed}))
}

fn create(c: &Connection, s: &Scope, v: &Value, mode: &str, seller: &str) -> Result<Value> {
    let qty = quantity(&v["qty"])?;
    let reference = text(&v["reference"], 64)?.to_ascii_uppercase();
    if !reference
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err(Error::Invalid);
    }
    let at = now_ms();
    let (product, listing, sku, item) = if mode == "local" {
        (id(&v["product"])?, None, String::new(), String::new())
    } else {
        let key = id(&v["listing"])?;
        let (p, sku, item, old, baseline, linked): (i64, String, String, i64, i64, i64) = c
            .prepare_cached(
                "SELECT product,sku,item,qty,sold,linked FROM channel_stock
           WHERE tenant=? AND branch=? AND mode=? AND seller=? AND id=? AND version=? AND qty>=?",
            )?
            .query_row(
                params![
                    s.tenant,
                    s.branch,
                    mode,
                    seller,
                    key,
                    id(&v["version"])?,
                    qty
                ],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?
            .ok_or(Error::Conflict)?;
        let observed = if mode == "demo" {
            old - qty
        } else {
            if v["item"] != item
                || v["sku"] != sku
                || number(&v["sold"], 0, MAX)? < baseline + qty
                || !(linked..=at).contains(&id(&v["orderedAt"])?)
            {
                return Err(Error::Conflict);
            }
            number(&v["observed"], 0, QTY)?
        };
        // Never return units to the POS while a provider listing can still sell them.
        if observed > old - qty {
            return Err(Error::Conflict);
        }
        check(c.execute("UPDATE channel_stock SET qty=qty-?,observed=?,sold=sold+?,version=version+1,at=? WHERE id=?",
            params![qty,observed,qty,at,key])?)?;
        (p, Some(key), sku, item)
    };
    let p = eligible(c, s, product)?;
    let cost = id(&p["cost"])?;
    if v["cost"] != cost {
        return Err(Error::Conflict);
    }
    let price = number(&v["price"], 1, PRICE)?;
    let fee = number(&v["fee"], 0, PRICE)?;
    let shipping = number(&v["shipping"], 0, PRICE)?;
    let gross = line_amount(price, qty, None)?;
    let expenses = line_amount(cost, qty, None)?;
    if expenses > MAX - fee - shipping {
        return Err(Error::Invalid);
    }
    if mode == "local" {
        if p["price"] != price {
            return Err(Error::Conflict);
        }
        let due = text(&v["day"], 10)?;
        valid_day(c, due)?;
        if !c.prepare_cached("SELECT 1 WHERE ?1 BETWEEN date('now','localtime') AND date('now','localtime','+90 days')")?.exists([due])?{
            return Err(Error::Invalid)
        }
        text(&v["window"], 50)?;
        text(&v["destination"], 160)?;
        if let Some(settings) = retail::settings(c, product)? {
            retail::margin(price, cost, 1, number(&settings["minMargin"], 0, 99)?)?;
        }
    }
    let mut doc = json!({"mode":mode,"seller":seller,"reference":reference,"sku":sku,"item":item,"listing":listing,
        "product":product,"name":p["name"],"qty":qty,"cost":cost,"price":price,"fee":fee,"shipping":shipping,
        "recoveredFee":0,"extra":0,"gross":gross,"net":gross,"margin":gross-expenses-fee-shipping,
        "returned":0,"restocked":0,"created":at,"state":"Reservado","version":1});
    if mode == "local" {
        for (field, max) in [("day", 10), ("window", 50), ("destination", 160)] {
            doc[field] = json!(text(&v[field], max)?);
        }
    }
    check(c.execute("INSERT INTO channel_orders(tenant,branch,mode,reference,listing,product,qty,state,at,version,body)
        VALUES(?,?,?,?,?,?,?,'Reservado',?,1,?) ON CONFLICT DO NOTHING",
        params![s.tenant,s.branch,mode,reference,listing,product,qty,at,doc.to_string()])?)?;
    let key = c.last_insert_rowid();
    enough(c, s, product)?;
    doc["id"] = json!(key);
    event(c, s, key, 1, 0, "create", &json!({"state":"Reservado"}))?;
    Ok(json!({"id":key,"order":doc}))
}

fn event(
    c: &Connection,
    s: &Scope,
    key: i64,
    version: i64,
    delta: i64,
    action: &str,
    details: &Value,
) -> Result<()> {
    c.execute("INSERT INTO channel_events(ticket,actor,at,action,version,delta,body) VALUES(?,?,?,?,?,?,?)",
        params![key,s.user,now_ms(),action,version,delta,details.to_string()])?;
    Ok(())
}

fn change(c: &Connection, s: &Scope, v: &Value, mode: &str, seller: &str) -> Result<Value> {
    let key = id(&v["id"])?;
    let version = id(&v["version"])?;
    let mut doc = order(c, s, key)?;
    if doc["mode"] != mode || doc["version"] != version || doc["seller"] != seller {
        return Err(Error::Conflict);
    }
    let action = text(&v["action"], 20)?;
    let p = id(&doc["product"])?;
    let qty = quantity(&doc["qty"])?;
    let cost = id(&doc["cost"])?;
    let price = id(&doc["price"])?;
    let remote = matches!(mode, "test" | "ml");
    if remote
        && (doc["reference"] != v["reference"]
            || doc["sku"] != v["sku"]
            || doc["item"] != v["item"]
            || doc["qty"] != v["qty"])
    {
        return Err(Error::Conflict);
    }
    let mut delta = 0;
    let mut details = json!({});
    let state = match (action, doc["state"].as_str()) {
        ("dispatch", Some("Reservado")) => {
            if qty > untracked(c, s, p)? {
                return Err(Error::Conflict);
            }
            delta = -qty;
            "En ruta"
        }
        ("deliver", Some("En ruta")) => {
            if v["settled"] != true {
                return Err(Error::Invalid);
            }
            "Entregado"
        }
        ("cancel", Some("Reservado")) => {
            // A cancelled marketplace order can be relisted by the provider.
            // Keep its units in the channel until the next reconciliation.
            if let Some(listing) = doc["listing"].as_i64() {
                check(c.execute("UPDATE channel_stock SET qty=qty+?,observed=iif(mode='demo',observed+?,observed),
                    sold=max(0,sold-?),version=version+1,at=? WHERE id=? AND qty+?<=999999",
                    params![qty,qty,qty,now_ms(),listing,qty])?)?;
            }
            doc["net"] = json!(0);
            doc["margin"] = json!(0);
            "Cancelado"
        }
        ("return", Some("Entregado" | "En ruta")) => {
            if v["received"] != true || v["settled"] != true {
                return Err(Error::Invalid);
            }
            let prev = number(&doc["returned"], 0, qty)?;
            let count = number(&v["count"], 1, qty - prev)?;
            if (remote || doc["state"] == "En ruta") && count != qty {
                return Err(Error::Conflict);
            }
            let returned = prev + count;
            delta = number(&v["restock"], 0, count)?;
            let recovered = number(&doc["recoveredFee"], 0, PRICE)?;
            let fee = number(&doc["fee"], 0, PRICE)?;
            let refund = number(&v["feeRefund"], 0, fee - recovered)?;
            let prev_extra = number(&doc["extra"], 0, PRICE)?;
            let extra = number(&v["extra"], 0, PRICE - prev_extra)?;
            let restocked = number(&doc["restocked"], 0, prev)? + delta;
            let net = line_amount(price, qty - returned, None)?;
            let expenses = line_amount(cost, qty - restocked, None)? + fee - recovered - refund
                + number(&doc["shipping"], 0, PRICE)?
                + prev_extra
                + extra;
            if expenses > MAX {
                return Err(Error::Invalid);
            }
            doc["returned"] = json!(returned);
            doc["restocked"] = json!(restocked);
            doc["extra"] = json!(prev_extra + extra);
            doc["recoveredFee"] = json!(recovered + refund);
            doc["net"] = json!(net);
            doc["margin"] = json!(net - expenses);
            details = json!({"count":count,"feeRefund":refund,"extra":extra,"amount":price*count});
            if remote {
                details["claim"] = json!(text(&v["claim"], 30)?);
                // Auto-relisting can recreate the external offer. Keep the
                // observed units covered before releasing returned inventory.
                let observed = number(&v["observed"], 0, QTY)?;
                let listing = id(&doc["listing"])?;
                check(c.execute("UPDATE channel_stock SET qty=max(qty,?1),observed=?1,version=version+1,at=?2 WHERE id=?3",
                    params![observed,now_ms(),listing])?)?;
            }
            if returned == qty {
                "Devuelto"
            } else {
                "Entregado"
            }
        }
        _ => return Err(Error::Conflict),
    };
    details["state"] = json!(state);
    doc["state"] = json!(state);
    doc["version"] = json!(version + 1);
    check(c.execute(
        "UPDATE channel_orders SET state=?,version=version+1,body=? WHERE id=? AND version=?",
        params![state, doc.to_string(), key, version],
    )?)?;
    if delta != 0 {
        if delta > 0 {
            check(c.execute(
                "UPDATE pos_products SET archived=0 WHERE id=? AND tenant=? AND branch=?",
                params![p, s.tenant, s.branch],
            )?)?;
        }
        let kind = if delta < 0 { "Envío" } else { "Devolución" };
        movement(c, s, p, delta, &format!("{kind} · Pedido #{key}"), None)?;
    }
    if remote && action == "return" {
        crate::shops::check_stock(c, p, 0)?;
    }
    event(c, s, key, version + 1, delta, action, &details)?;
    Ok(json!({"id":key,"order":doc}))
}

pub(crate) fn verify(c: &Connection) -> rusqlite::Result<()> {
    for sql in [
        "SELECT 1 FROM channel_stock a JOIN pos_products p ON a.product=p.id
            WHERE p.tenant<>a.tenant OR p.branch<>a.branch OR p.unit IS NOT NULL",
        "SELECT 1 FROM channel_orders a JOIN pos_products p ON a.product=p.id
            LEFT JOIN channel_stock b ON a.listing=b.id
            WHERE p.tenant<>a.tenant OR p.branch<>a.branch OR p.unit IS NOT NULL
            OR (a.listing IS NOT NULL AND (b.tenant<>a.tenant OR b.branch<>a.branch OR b.mode<>a.mode OR b.product<>a.product))
            OR a.body->>'product' IS NOT a.product OR a.body->>'mode' IS NOT a.mode
            OR a.body->>'state' IS NOT a.state OR a.body->>'version' IS NOT a.version OR a.body->>'qty' IS NOT a.qty
            OR a.body->>'reference' IS NOT a.reference OR a.body->>'net' IS NOT
                iif(a.state='Cancelado',0,(a.qty-(a.body->>'returned'))*(a.body->>'price'))
            OR a.body->>'margin' IS NOT iif(a.state='Cancelado',0,(a.body->>'net') -
                 (a.qty-(a.body->>'restocked'))*(a.body->>'cost')-(a.body->>'shipping')-(a.body->>'fee')
                 +(a.body->>'recoveredFee')-(a.body->>'extra'))",
        "SELECT 1 FROM channel_orders a LEFT JOIN channel_events e ON e.ticket=a.id
            GROUP BY a.id HAVING count(e.id)<>a.version OR min(e.version)<>1 OR max(e.version)<>a.version
            OR sum(e.delta)<>iif(a.state IN ('Reservado','Cancelado'),0,(a.body->>'restocked')-a.qty)",
        "SELECT 1 FROM channel_holds h JOIN pos_products p ON p.id=h.product GROUP BY h.product HAVING sum(h.qty)>p.stock"
    ]{
        if c.prepare(sql)?.exists([])?{return Err(rusqlite::Error::InvalidQuery)}
    }
    Ok(())
}
