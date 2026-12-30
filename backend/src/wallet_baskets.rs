//! Private receipt -> editable basket -> single regular pickup order.
//! Keep external bearer links separate from receipt numbers and store accounts.
use super::*;
use crate::{
    catalog::{Item, Store},
    commerce, market,
};
use serde::Serialize;
use std::collections::HashSet;

const SLOT: i64 = 1_800_000;
fn windows(now: i64) -> Vec<i64> {
    let first = ((now + 600_000 + SLOT - 1) / SLOT) * SLOT;
    (0..4).map(|i| first + i * SLOT).collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PublicCart {
    code: String,
    lines: Option<Vec<Item>>,
    order: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Choice {
    source: i64,
    id: i64,
    price: i64,
    qty: i64,
    approved: bool,
}

struct Basket {
    key: String,
    code: String,
    creator: Option<i64>,
    buyer: Option<i64>,
    order: Option<String>,
    fingerprint: Option<Vec<u8>>,
    items: Value,
    shared: bool,
    expires: i64,
    repeated: bool,
}

fn store(c: &Connection, code: &str) -> Result<Store> {
    let current = commerce::catalog(c, code)?.ok_or(Error::NotFound)?;
    // Read only catalog fields, never branch configuration or profile images.
    let shop: Store = serde_json::from_str(&current).map_err(|_| Error::Conflict)?;
    if !shop.open {
        return Err(Error::Conflict);
    }
    Ok(shop)
}
fn original(order: &Value) -> Result<Value> {
    let lines = order["lines"]
        .as_array()
        .filter(|l| !l.is_empty() && l.len() <= 500)
        .ok_or(Error::Invalid)?;
    let mut result = vec![];
    for l in lines {
        let mut row = json!({"id":l["id"],"name":l["name"],"qty":l["qty"],"price":l["price"]});
        if l["unit"].is_string() {
            row["unit"] = l["unit"].clone();
        }
        result.push(row);
    }
    Ok(json!(result))
}
fn create(
    c: &Connection,
    code: &str,
    user: Option<i64>,
    source: Option<&str>,
    lines: Value,
    shared: bool,
) -> Result<String> {
    let now = now_ms();
    c.execute(
        "DELETE FROM wallet_baskets WHERE buyer IS NULL AND expires<=?",
        [now],
    )?;
    if c.query_row(
        "SELECT count(*) FROM wallet_baskets WHERE code=? AND buyer IS NULL",
        [code],
        |r| r.get::<_, i64>(0),
    )? >= 1000
    {
        return Err(Error::Full);
    }
    let key = random();
    c.execute("INSERT INTO wallet_baskets(id,code,creator,source,items,shared,created,expires) VALUES(?,?,?,?,?,?,?,?)",
        params![key,code,user,source,lines.to_string(),shared,now,now+DAY])?;
    Ok(key)
}
pub(crate) async fn share_cart(
    State(db): State<Database>,
    Json(input): Json<PublicCart>,
) -> Result<Json<Value>> {
    if !valid_id(&input.code) {
        return Err(Error::Invalid);
    }
    db.write.run(move |c|{
        let shop=store(c,&input.code)?;
        let (items,source)=match (input.lines,input.order){
            (Some(lines),None)=>{
                let quoted=shop.quote("Tienda en línea",&lines).ok_or(Error::Conflict)?;
                (json!(quoted),None)
            }
            (None,Some(id)) if valid_id(&id)=>{
                let order:String=c.query_row("SELECT body FROM orders WHERE id=? AND code=? AND status='Entregado' AND body->>'channel'='Tienda en línea'",params![id,input.code],
                    |r|r.get(0)).optional()?.ok_or(Error::NotFound)?;
                (original(&serde_json::from_str(&order)?)?,Some(id))
            }
            _=>return Err(Error::Invalid)
        };
        let key=create(c,&input.code,None,source.as_deref(),items,true)?;
        Ok(Json(json!({"key":key})))
    }).await
}
fn get(c: &Connection, user: i64, key: &str) -> Result<Basket> {
    if !valid_id(key) {
        return Err(Error::Invalid);
    }
    let basket = c
        .query_row(
            "SELECT code,creator,items,buyer,order_id,fingerprint,shared,expires,source IS NOT NULL
         FROM wallet_baskets WHERE id=?1 AND (creator=?2 OR buyer=?2 OR shared=1)",
            params![key, user],
            |r| {
                Ok(Basket {
                    key: key.to_owned(),
                    code: r.get(0)?,
                    creator: r.get(1)?,
                    items: serde_json::from_str(&r.get::<_, String>(2)?)
                        .map_err(|_| rusqlite::Error::InvalidQuery)?,
                    buyer: r.get(3)?,
                    order: r.get(4)?,
                    fingerprint: r.get(5)?,
                    shared: r.get(6)?,
                    expires: r.get(7)?,
                    repeated: r.get(8)?,
                })
            },
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    if basket.buyer.is_some_and(|buyer| buyer != user)
        || (basket.buyer.is_none() && basket.expires <= now_ms())
    {
        return Err(Error::NotFound);
    }
    Ok(basket)
}
fn result(c: &Connection, b: &Basket) -> Result<Value> {
    let (body, name): (String, String) = c
        .query_row(
            "SELECT o.body,h.name FROM orders o JOIN branch_publications p ON p.code=o.code
         JOIN branches h ON h.tenant=p.tenant AND h.id=p.branch WHERE o.code=? AND o.id=?",
            params![b.code, b.order],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    let order: Value = serde_json::from_str(&body)?;
    Ok(
        json!({"key":b.key,"shop":name,"order":{"id":order["id"],"at":order["at"],"status":order["status"],
        "lines":original(&order)?,"window":order["window"],"pickup":order["pickup"],"repeated":order["repeated"]}}),
    )
}

pub(super) fn orders(c: &Connection, user: i64) -> Result<Value> {
    let mut stmt=c.prepare_cached(
        "SELECT b.id,h.name,b.shared,b.expires,o.id,o.at,o.status,o.slot,o.total,b.source IS NOT NULL
         FROM wallet_baskets b JOIN branch_publications p ON p.code=b.code JOIN branches h ON h.tenant=p.tenant AND h.id=p.branch
         LEFT JOIN (SELECT code,id,status,body->>'at' at,body->>'window' slot,(SELECT sum((value->>'price')*(value->>'qty')) FROM json_each(body,'$.lines')) total FROM orders) o ON o.code=b.code AND o.id=b.order_id
         WHERE b.buyer=?1 OR (b.creator=?1 AND b.buyer IS NULL AND b.expires>?2)
         ORDER BY coalesce(o.at,b.created) DESC LIMIT 100")?;
    let entries=stmt.query_map(params![user,now_ms()],|r|Ok(json!({
        "key":r.get::<_,String>(0)?,"shop":r.get::<_,String>(1)?,"shared":r.get::<_,bool>(2)?,"expires":r.get::<_,i64>(3)?,
        "id":r.get::<_,Option<String>>(4)?,"at":r.get::<_,Option<i64>>(5)?,"status":r.get::<_,Option<String>>(6)?,
        "window":r.get::<_,Option<i64>>(7)?,"total":r.get::<_,Option<i64>>(8)?,"repeated":r.get::<_,bool>(9)?
    })))?.collect::<std::result::Result<Vec<_>,_>>()?;
    Ok(json!({"entries":entries}))
}

pub(super) fn repeat(
    c: &Connection,
    user: i64,
    ticket: Option<String>,
    previous: Option<String>,
) -> Result<Value> {
    let (code, body, source): (String, String, String) = match (ticket, previous) {
        (Some(reference), None) if reference.len() == 35 => {
            let (code,body)=c.query_row(
              "SELECT p.code,s.body FROM wallet_tickets t JOIN pos_sales s ON s.ref=t.ref
               JOIN branch_publications p ON p.tenant=s.tenant AND p.branch=s.branch
               JOIN wallet_scopes w ON w.scope=t.scope AND w.legacy=0 WHERE t.account=? AND t.ref=?",
              params![user,reference],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::NotFound)?;
            (code, body, reference)
        }
        (None, Some(key)) if valid_id(&key) => {
            let (code,body,id)=c.query_row(
              "SELECT b.code,o.body,o.id FROM wallet_baskets b JOIN orders o ON o.code=b.code AND o.id=b.order_id
               WHERE b.buyer=? AND b.id=? AND o.status='Entregado'",
              params![user,key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or(Error::NotFound)?;
            (code, body, id)
        }
        _ => return Err(Error::Invalid),
    };
    let existing=c.query_row("SELECT id FROM wallet_baskets WHERE creator=? AND source=? AND buyer IS NULL AND expires>?",
        params![user,source,now_ms()],|r|r.get::<_,String>(0)).optional()?;
    let key = if let Some(active) = existing {
        active
    } else {
        create(
            c,
            &code,
            Some(user),
            Some(&source),
            original(&serde_json::from_str(&body)?)?,
            false,
        )?
    };
    review(c, user, &key)
}
pub(super) fn review(c: &Connection, user: i64, key: &str) -> Result<Value> {
    let b = get(c, user, key)?;
    if b.order.is_some() {
        return result(c, &b);
    }
    let shop = store(c, &b.code)?;
    Ok(
        json!({"key":key,"shop":shop.name,"pickup":shop.pickup,"products":shop.products,"items":b.items,
        "shared":b.shared,"mine":b.creator==Some(user),"expires":b.expires,"windows":windows(now_ms())}),
    )
}

fn validate(b: &Basket, shop: &Store, lines: &[Choice]) -> Result<Value> {
    let source = b.items.as_array().ok_or(Error::Internal)?;
    if source.len() != lines.len() {
        return Err(Error::Invalid);
    }
    let mut seen = HashSet::new();
    let mut items = vec![];
    for (original, choice) in source.iter().zip(lines) {
        if original["id"] != choice.source || !seen.insert(choice.source) || choice.qty < 0 {
            return Err(Error::Invalid);
        }
        if (choice.id != choice.source
            || original["qty"] != choice.qty
            || original.get("unit").is_some())
            && !choice.approved
        {
            return Err(Error::Conflict);
        }
        if choice.qty == 0 {
            continue;
        }
        items.push(json!({"id":choice.id,"price":choice.price,"qty":choice.qty}));
    }
    let submitted: Vec<Item> = serde_json::from_value(json!(items)).map_err(|_| Error::Invalid)?;
    let quote = shop
        .quote("Tienda en línea", &submitted)
        .ok_or(Error::Conflict)?;
    Ok(json!(quote))
}
pub(super) fn share(c: &Connection, user: i64, key: &str, lines: Vec<Choice>) -> Result<Value> {
    let b = get(c, user, key)?;
    if b.creator != Some(user) || b.buyer.is_some() {
        return Err(Error::NotFound);
    }
    let quoted = validate(&b, &store(c, &b.code)?, &lines)?;
    if b.shared {
        if b.items != quoted {
            return Err(Error::Conflict);
        }
    } else {
        // Strip the private receipt prices, product units and removed lines.
        c.execute(
            "UPDATE wallet_baskets SET shared=1,items=? WHERE id=?",
            params![quoted.to_string(), key],
        )?;
    }
    Ok(json!({"key":key,"expires":b.expires}))
}
pub(super) fn checkout(
    c: &Connection,
    user: i64,
    key: &str,
    lines: Vec<Choice>,
    window: i64,
    pickup: &str,
) -> Result<Value> {
    let mut b = get(c, user, key)?;
    let fingerprint = digest(&json!([lines, window, pickup]).to_string());
    if b.order.is_some() {
        return if b.fingerprint.as_deref() == Some(&fingerprint) {
            result(c, &b)
        } else {
            Err(Error::Conflict)
        };
    }
    let shop = store(c, &b.code)?;
    if window % SLOT != 0
        || window < now_ms() + 60_000
        || window > now_ms() + 5 * SLOT
        || pickup != shop.pickup
    {
        return Err(Error::Conflict);
    }
    let quoted = validate(&b, &shop, &lines)?;
    let order = random();
    let document = json!({"id":order,"at":now_ms(),"channel":"Tienda en línea","lines":quoted,
        "status":"Nuevo","window":window,"pickup":pickup,"repeated":b.repeated});
    market::insert_order(c, &b.code, &document, fingerprint)?;
    if c.execute(
        "UPDATE wallet_baskets SET buyer=?,order_id=?,fingerprint=? WHERE id=? AND buyer IS NULL",
        params![user, order, fingerprint, key],
    )? != 1
    {
        return Err(Error::Conflict);
    }
    b.order = Some(order);
    result(c, &b)
}
