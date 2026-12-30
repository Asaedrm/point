//! Prices are quoted by the server. Inventory and allocations always use the
//! base unit, including partial returns of non-divisible pack prices.
use super::*;

#[path = "containers.rs"]
mod containers;
pub(super) use containers::{prepare, register};

pub(super) fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    if let Some(attempt) = v.get("attempt") {
        let found:Option<(String,String)>=c.prepare_cached(
            "SELECT action,result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=?
             AND action IN ('/retail','/sales','/refunds')")?
            .query_row(params![s.tenant,s.branch,s.user,text(attempt,100)?],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        let Some((path, raw)) = found else {
            return Ok(json!({"found":false}));
        };
        let result: Value = serde_json::from_str(&raw)?;
        match path.as_str() {
            "/retail" if result["action"] == "configure" => {
                s.require("prices")?;
                s.require("finance")?;
            }
            "/retail" => {
                s.require("sell")?;
                if result["paid"].as_i64().unwrap_or(0) > 0 {
                    s.require("refunds")?;
                }
            }
            _ => {
                s.require("sell")?;
                let ticket = if path == "/sales" {
                    &result
                } else {
                    &result["sale"]
                };
                if !s.can("branchSales") && ticket["sellerId"] != s.user {
                    return Err(Error::Forbidden);
                }
                if ticket.get("credit").is_some() {
                    s.require("credit")?;
                }
                if ticket["lines"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|l| l.get("manualDiscount").is_some()))
                {
                    s.require("discounts")?;
                }
            }
        }
        return Ok(json!({"found":true,"result":result}));
    }
    containers::list(c, s, v)
}

pub(super) fn write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    match v["action"].as_str() {
        Some("configure") => configure(c, s, v),
        Some("return") => containers::take_back(c, s, v),
        _ => Err(Error::Invalid),
    }
}

pub(super) fn settings(c: &Connection, product: i64) -> Result<Option<Value>> {
    let raw: Option<String> = c
        .prepare_cached("SELECT body FROM retail_products WHERE product=?")?
        .query_row([product], |r| r.get(0))
        .optional()?;
    raw.map(|x| serde_json::from_str(&x).map_err(Error::from))
        .transpose()
}

// A scale consumes the entire family of labels, including bad check digits.
// Never let a mistyped weight or checksum fall back to a piece/pack sale.
pub(super) fn reserved_label(
    c: &Connection,
    tenant: &str,
    branch: &str,
    barcode: &str,
) -> Result<bool> {
    if barcode.len() != 13
        || !(barcode.starts_with("20") || barcode.starts_with("21"))
        || !barcode.bytes().all(|d| d.is_ascii_digit())
    {
        return Ok(false);
    }
    Ok(
        c.prepare_cached("SELECT 1 FROM retail_products WHERE tenant=? AND branch=? AND plu=?")?
            .exists(params![tenant, branch, &barcode[2..7]])?,
    )
}

// Called only after validating the five ASCII digits. Bind both prefixes
// separately so the branch barcode indexes can narrow the lookup.
fn reserve_plu(c: &Connection, s: &Scope, plu: &str, product: i64) -> Result<()> {
    let suffix = "[0-9]".repeat(6);
    let weight = format!("20{plu}{suffix}");
    let amount = format!("21{plu}{suffix}");
    if c.prepare_cached(
        "SELECT 1 FROM retail_products WHERE tenant=?1 AND branch=?2 AND plu=?3 AND product<>?4
         UNION ALL SELECT 1 FROM pos_products WHERE tenant=?1 AND branch=?2 AND (barcode GLOB ?5 OR barcode GLOB ?6)
         UNION ALL SELECT 1 FROM retail_codes WHERE tenant=?1 AND branch=?2 AND (barcode GLOB ?5 OR barcode GLOB ?6)",
    )?
    .exists(params![s.tenant, s.branch, plu, product, weight, amount])?
    {
        return Err(Error::Conflict);
    }
    c.execute(
        "UPDATE counter_requests SET resolved=? WHERE tenant=? AND branch=? AND resolved IS NULL
         AND (barcode GLOB ? OR barcode GLOB ?)",
        params![now_ms(), s.tenant, s.branch, weight, amount],
    )?;
    Ok(())
}

pub(super) fn margin(price: i64, cost: i64, size: i64, min: i64) -> Result<()> {
    if min > 0
        && i128::from(price) * i128::from(100 - min) < i128::from(cost) * i128::from(size) * 100
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn configure(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("prices")?;
    s.require("finance")?;
    let product = id(&v["id"])?;
    let p = active(c, s, product)?;
    if p["version"] != v["version"] || terminal_held(c, product)? {
        return Err(Error::Conflict);
    }
    let config = &v["retail"];
    if !config.is_object() {
        return Err(Error::Invalid);
    }
    let optional = |key: &str, max: i64| {
        config
            .get(key)
            .map(|x| number(x, 0, max))
            .transpose()
            .map(|x| x.unwrap_or(0))
    };
    let min = optional("minMargin", 99)?;
    let threshold = optional("wholesaleQty", QTY)?;
    let wholesale = optional("wholesalePrice", PRICE)?;
    let deposit = optional("deposit", PRICE)?;
    let plu = match config.get("plu") {
        None => "",
        Some(x) => x.as_str().ok_or(Error::Invalid)?,
    };
    let empty = json!([]);
    let packs = config
        .get("packs")
        .unwrap_or(&empty)
        .as_array()
        .filter(|x| x.len() <= 12)
        .ok_or(Error::Invalid)?;
    if (!plu.is_empty()
        && (p["unit"].is_null() || plu.len() != 5 || !plu.bytes().all(|b| b.is_ascii_digit())))
        || (!p["unit"].is_null() && (!packs.is_empty() || threshold > 0 || deposit > 0))
        || (threshold == 0) != (wholesale == 0)
        || threshold == 1
        || wholesale > id(&p["price"])?
    {
        return Err(Error::Invalid);
    }
    let cost = number(&p["cost"], 0, PRICE)?;
    margin(id(&p["price"])?, cost, 1, min)?;
    if threshold > 0 {
        margin(wholesale, cost, 1, min)?;
    }
    if !plu.is_empty() {
        reserve_plu(c, s, plu, product)?;
    }
    let mut accepted = Vec::new();
    let mut codes = HashSet::new();
    for pack in packs {
        let size = number(&pack["size"], 2, QTY)?;
        let price = number(&pack["price"], 1, PRICE)?;
        let code = text(&pack["code"], 80)?;
        let name = text(&pack["name"], 40)?;
        if price < size || pack["code"] != code {
            return Err(Error::Invalid);
        }
        margin(price, cost, size, min)?;
        let key = barcode(code);
        if !codes.insert(key)
            || reserved_label(c, &s.tenant, &s.branch, key)?
            || c.prepare_cached(
                "SELECT 1 FROM pos_products WHERE tenant=?1 AND branch=?2 AND barcode=?3
                 UNION ALL SELECT 1 FROM retail_codes WHERE tenant=?1 AND branch=?2 AND barcode=?3 AND product<>?4",
            )?
            .exists(params![s.tenant, s.branch, key, product])?
        {
            return Err(Error::Conflict);
        }
        accepted.push(json!({"name":name,"code":code,"size":size,"price":price}));
    }
    let body = json!({"minMargin":min,"plu":plu,"packs":accepted,"deposit":deposit,
        "wholesaleQty":threshold,"wholesalePrice":wholesale});
    c.execute("DELETE FROM retail_codes WHERE product=?", [product])?;
    if min == 0 && plu.is_empty() && codes.is_empty() && threshold == 0 && deposit == 0 {
        c.execute("DELETE FROM retail_products WHERE product=?", [product])?;
    } else {
        c.execute("INSERT INTO retail_products(product,tenant,branch,plu,body) VALUES(?,?,?,nullif(?,''),?)
            ON CONFLICT(product) DO UPDATE SET plu=excluded.plu, body=excluded.body",
            params![product,s.tenant,s.branch,plu,body.to_string()])?;
        for code in codes {
            c.execute(
                "INSERT INTO retail_codes VALUES(?,?,?,?)",
                params![s.tenant, s.branch, code, product],
            )?;
            c.execute("UPDATE counter_requests SET resolved=? WHERE tenant=? AND branch=? AND barcode=? AND resolved IS NULL",
                params![now_ms(),s.tenant,s.branch,code])?;
        }
    }
    let version: i64 = c.query_row(
        "UPDATE pos_products SET version=version+1 WHERE id=? RETURNING version",
        [product],
        |r| r.get(0),
    )?;
    Ok(json!({"action":"configure","id":product,"version":version}))
}

// Apply tiers after automatic promotions but before cashier discounts.
pub(super) fn price(
    item: &Value,
    line: &mut Value,
    config: Option<&Value>,
    direct: bool,
) -> Result<()> {
    let pack = item.get("pack");
    let enabled = item["retail"] == true || pack.is_some();
    if enabled && !direct {
        return Err(Error::Invalid);
    }
    if !enabled {
        return Ok(());
    }
    let Some(r) = config else {
        return Err(Error::Conflict);
    };
    let qty = quantity(&line["qty"])?;
    let tier = r["wholesaleQty"].as_i64().unwrap_or(0);
    if tier > 0 && qty >= tier && id(&r["wholesalePrice"])? < id(&line["price"])? {
        if line.get("regularPrice").is_none() {
            line["regularPrice"] = line["price"].clone();
        }
        line["price"] = r["wholesalePrice"].clone();
        line["promotion"] = json!("Mayoreo");
    }
    line["retail"] = json!(true);
    if let Some(pack) = pack {
        if item.get("manualDiscount").is_some() || !line["unit"].is_null() {
            return Err(Error::Invalid);
        }
        let matched = r["packs"]
            .as_array()
            .and_then(|a| a.iter().find(|x| x["code"] == pack["code"]))
            .ok_or(Error::Conflict)?;
        let n = quantity(&pack["count"])?;
        if pack["size"] != matched["size"]
            || pack["price"] != matched["price"]
            || n * quantity(&matched["size"])? > qty
        {
            return Err(Error::Conflict);
        }
        line["pack"] = matched.clone();
        line["pack"]["count"] = json!(n);
    }
    Ok(())
}

pub(super) fn floor(line: &Value, config: &Value) -> Result<()> {
    let min = number(&config["minMargin"], 0, 99)?;
    let cost = number(&line["cost"], 0, PRICE)?;
    let mut loose = quantity(&line["qty"])?;
    if let Some(pack) = line.get("pack") {
        let size = quantity(&pack["size"])?;
        loose -= size * quantity(&pack["count"])?;
        margin(id(&pack["price"])?, cost, size, min)?;
    }
    if loose > 0 {
        margin(id(&line["price"])?, cost, 1, min)?
    }
    Ok(())
}

// Return loose pieces first. Round the residual value, never individual
// refunds. Six pieces at $5.00 can therefore be refunded in any partition.
pub(super) fn extended(line: &Value, qty: i64) -> Result<i64> {
    let price = number(&line["price"], 1, PRICE)?;
    let Some(pack) = line.get("pack") else {
        return line_amount(price, qty, line["unit"].as_str());
    };
    let size = number(&pack["size"], 2, QTY)?;
    let packed = quantity(&pack["count"])? * size;
    if qty < 0 || packed > quantity(&line["qty"])? || !line["unit"].is_null() {
        return Err(Error::Invalid);
    }
    let rate = number(&pack["price"], size, PRICE)?;
    let value = (i128::from(qty.min(packed)) * i128::from(rate) + i128::from(size / 2))
        / i128::from(size)
        + i128::from((qty - packed).max(0)) * i128::from(price);
    if value > i128::from(MAX) {
        return Err(Error::Invalid);
    }
    Ok(value as i64)
}

pub(super) fn update_net(c: &Connection, sale: &Value) -> Result<()> {
    for item in lines(&sale["lines"])? {
        if item.get("pack").is_some() {
            c.prepare_cached(
                "INSERT INTO retail_net(ticket,product,amount) VALUES(?,?,?)
                ON CONFLICT(ticket,product) DO UPDATE SET amount=excluded.amount",
            )?
            .execute(params![
                id(&sale["id"])?,
                id(&item["id"])?,
                extended(item, left(item)?)?
            ])?;
        }
    }
    Ok(())
}

pub(crate) fn validate(c: &Connection) -> rusqlite::Result<()> {
    // Net pack revenue is a projection of the immutable receipt. A damaged
    // projection must not silently fall back to the price of loose pieces.
    let mut lines=c.prepare("SELECT l.value,n.amount,o.qty
        FROM pos_sales t JOIN json_each(t.body,'$.lines') l
        LEFT JOIN retail_net n ON n.ticket=t.id AND n.product=l.value->>'id'
        LEFT JOIN op_net_lines o ON o.tenant=t.tenant AND o.branch=t.branch AND o.ticket=t.id AND o.product=l.value->>'id'
        WHERE json_type(l.value,'$.pack')='object'")?;
    let mut rows = lines.query([])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let item: Value = serde_json::from_str(&row.get::<_, String>(0)?)
            .map_err(|_| rusqlite::Error::InvalidQuery)?;
        let qty = left(&item).map_err(|_| rusqlite::Error::InvalidQuery)?;
        let value = extended(&item, qty).map_err(|_| rusqlite::Error::InvalidQuery)?;
        if value != row.get::<_, i64>(1)? || qty != row.get::<_, i64>(2)? {
            return Err(rusqlite::Error::InvalidQuery);
        }
        count += 1;
    }
    if c.query_row("SELECT count(*) FROM retail_net", [], |r| {
        r.get::<_, i64>(0)
    })? != count
    {
        return Err(rusqlite::Error::InvalidQuery);
    }
    containers::validate(c)
}
