//! Private, branch-specific grants. The QR delegates one purpose only, never a
//! session, account history, or the holder's ability to pay on credit.
use super::{DAY, Link, available, code, digest, now_ms, random, support_account, text};
use crate::{catalog::valid_id, db::Database, market::Error};
use axum::{Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[path = "wallet_baskets.rs"]
mod baskets;
pub(super) use baskets::share_cart;
type Result<T> = std::result::Result<T, Error>;

#[derive(Deserialize)]
pub(super) struct Request {
    session: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    List,
    Grant {
        id: String,
        scope: String,
        buyer: String,
        label: String,
        limit: i64,
        points: i64,
        days: i64,
    },
    Accept {
        id: String,
    },
    Revoke {
        id: String,
    },
    Pass {
        id: String,
        kind: String,
    },
    History {
        id: String,
    },
    Orders,
    Repeat {
        ticket: Option<String>,
        previous: Option<String>,
    },
    Review {
        key: String,
    },
    Share {
        key: String,
        lines: Vec<baskets::Choice>,
    },
    Checkout {
        key: String,
        lines: Vec<baskets::Choice>,
        window: i64,
        pickup: String,
    },
}

pub(super) async fn handle(
    State(db): State<Database>,
    Json(Request { session, action }): Json<Request>,
) -> Result<Json<Value>> {
    if matches!(action, Action::Grant { .. } | Action::Pass { .. }) {
        let check = session.clone();
        db.write.metric(move |c|{
            let account=support_account(c,&check)?;
            let now=now_ms();
            c.execute("DELETE FROM wallet_attempts WHERE expires<=?", [now])?;
            if c.execute("INSERT INTO wallet_attempts VALUES(?,1,?) ON CONFLICT(subject) DO UPDATE SET attempts=attempts+1 WHERE attempts<15",
                params![digest(&format!("loyalty:{account}")),now+60_000])?==0{return Err(Error::Limited)}
            Ok(())
        }).await?;
    }
    if matches!(
        action,
        Action::List | Action::History { .. } | Action::Orders | Action::Review { .. }
    ) {
        return db
            .read
            .run(move |c| {
                let tx = c.unchecked_transaction()?;
                run(&tx, &session, action).map(Json)
            })
            .await;
    }
    db.write
        .run(move |c| run(c, &session, action).map(Json))
        .await
}

fn run(c: &Connection, session: &str, action: Action) -> Result<Value> {
    let user = support_account(c, session)?;
    let now = now_ms();
    match action {
        Action::List => overview(c, user),
        Action::Orders => baskets::orders(c, user),
        Action::Repeat { ticket, previous } => baskets::repeat(c, user, ticket, previous),
        Action::Review { key } => baskets::review(c, user, &key),
        Action::Share { key, lines } => baskets::share(c, user, &key, lines),
        Action::Checkout {
            key,
            lines,
            window,
            pickup,
        } => baskets::checkout(c, user, &key, lines, window, &pickup),
        Action::Grant {
            id,
            scope,
            buyer,
            label,
            limit,
            points,
            days,
        } => {
            let buyer = buyer.trim().to_ascii_uppercase();
            let label = label.trim();
            if !valid_id(&id)
                || !valid_id(&scope)
                || !text(label, 40)
                || label.chars().any(char::is_control)
                || !(1..=99_999_999_999).contains(&limit)
                || !(0..=999_999).contains(&points)
                || !(1..=90).contains(&days)
                || buyer.len() != 23
                || !buyer.starts_with("PW1")
                || !buyer[3..].bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(Error::Invalid);
            }
            let (target,shop):(i64,String)=c.query_row(
                "SELECT a.id,t.body->>'shop' FROM wallet_accounts a, wallet_tickets t JOIN wallet_scopes w ON w.scope=t.scope
                 WHERE a.code=? AND a.pin_hash IS NOT NULL AND a.id<>? AND t.account=? AND t.scope=? AND w.legacy=0
                 ORDER BY t.revision DESC LIMIT 1",
                params![buyer,user,user,scope],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::NotFound)?;
            if let Some(same)=c.query_row("SELECT owner=? AND scope=? AND buyer=? AND label=? AND allowance=? AND points=? AND expires-created=? FROM wallet_authorizations WHERE id=?",
                params![user,scope,target,label,limit,points,days*DAY,id],|r|r.get::<_,bool>(0)).optional()?{
                return if same {Ok(json!({"id":id}))}else{Err(Error::Conflict)}
            }
            if c.prepare_cached("SELECT 1 FROM wallet_authorizations WHERE owner=? AND buyer=? AND scope=? AND expires>? AND revoked IS NULL")?
             .exists(params![user,target,scope,now])? {return Err(Error::Conflict)}
            if c.query_row("SELECT count(*) FROM wallet_authorizations WHERE owner=? AND expires>? AND revoked IS NULL",
                params![user,now],|r|r.get::<_,i64>(0))?>=30{return Err(Error::Full)}
            c.execute("INSERT INTO wallet_authorizations(id,owner,scope,buyer,label,shop,allowance,points,created,expires) VALUES(?,?,?,?,?,?,?,?,?,?)",
                params![id,user,scope,target,label,shop,limit,points,now,now+days*DAY])?;
            Ok(json!({"id":id}))
        }
        Action::Accept { id } => {
            if c.execute("UPDATE wallet_authorizations SET accepted=coalesce(accepted,?) WHERE id=? AND buyer=? AND revoked IS NULL AND expires>?",
                 params![now,id,user,now])?!=1{return Err(Error::NotFound)}
            Ok(json!({"ok":true}))
        }
        Action::Revoke { id } => {
            if c.execute("UPDATE wallet_authorizations SET revoked=coalesce(revoked,?) WHERE id=? AND (owner=? OR buyer=?)",
                 params![now,id,user,user])?!=1{return Err(Error::NotFound)}
            Ok(json!({"ok":true}))
        }
        Action::History { id } => {
            if !c
                .prepare_cached(
                    "SELECT 1 FROM wallet_authorizations WHERE id=? AND (owner=? OR buyer=?)",
                )?
                .exists(params![id, user, user])?
            {
                return Err(Error::NotFound);
            }
            let mut stmt = c.prepare_cached(
                "SELECT p.kind,p.amount,p.at,coalesce(t.body->>'credited',0),t.body->>'id'
                 FROM wallet_passes p LEFT JOIN wallet_tickets t ON t.ref=p.receipt
                 WHERE p.grant_id=? AND p.at IS NOT NULL ORDER BY p.at DESC LIMIT 100",
            )?;
            let uses=stmt.query_map([id],|r|Ok(json!({"kind":r.get::<_,String>(0)?,"amount":r.get::<_,i64>(1)?,
                "at":r.get::<_,i64>(2)?,"refunded":r.get::<_,i64>(3)?,"ticket":r.get::<_,Option<i64>>(4)?})))?
                .collect::<std::result::Result<Vec<_>,_>>()?;
            Ok(json!({"uses":uses}))
        }
        Action::Pass { id, kind } => {
            if !matches!(kind.as_str(), "purchase" | "gift") {
                return Err(Error::Invalid);
            }
            let expires:i64=c.query_row("SELECT min(expires,?1) FROM wallet_authorizations
                WHERE id=?2 AND buyer=?3 AND accepted IS NOT NULL AND revoked IS NULL AND expires>?4 AND
                CASE WHEN ?5='purchase' THEN allowance>charged ELSE points>spent END",
                params![now+120_000,id,user,now,kind],|r|r.get(0)).optional()?.ok_or(Error::Conflict)?;
            c.execute(
                "DELETE FROM wallet_passes WHERE link IS NULL AND expires<=?",
                [now],
            )?;
            c.execute(
                "UPDATE wallet_passes SET expires=? WHERE grant_id=? AND at IS NULL AND expires>?",
                params![now, id, now],
            )?;
            let qr = code();
            c.execute(
                "INSERT INTO wallet_passes(digest,grant_id,kind,expires) VALUES(?,?,?,?)",
                params![digest(&qr), id, kind, expires],
            )?;
            Ok(json!({"code":qr,"expires":expires,"now":now}))
        }
    }
}

fn overview(c: &Connection, user: i64) -> Result<Value> {
    let mut stmt=c.prepare_cached("SELECT t.scope,t.body->>'shop' FROM wallet_tickets t JOIN wallet_scopes s ON s.scope=t.scope
        WHERE t.account=? AND s.legacy=0 AND t.revision=(SELECT max(u.revision) FROM wallet_tickets u WHERE u.scope=t.scope)
        ORDER BY t.revision DESC LIMIT 100")?;
    let shops = stmt
        .query_map([user], |r| {
            Ok(json!({"scope":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?}))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let now = now_ms();
    let mut stmt=c.prepare_cached(
        "SELECT id,owner=?1,shop,CASE WHEN owner=?1 THEN label END,allowance,charged,points,spent,expires,accepted IS NOT NULL,revoked IS NOT NULL
         FROM wallet_authorizations WHERE owner=?1 OR buyer=?1 ORDER BY revoked IS NULL AND expires>?2 DESC, created DESC LIMIT 200")?;
    let grants=stmt.query_map(params![user,now],|r|Ok(json!({
        "id":r.get::<_,String>(0)?,"mine":r.get::<_,bool>(1)?,"shop":r.get::<_,String>(2)?,
        "label":r.get::<_,Option<String>>(3)?,"limit":r.get::<_,i64>(4)?,"charged":r.get::<_,i64>(5)?,
        "points":r.get::<_,i64>(6)?,"spent":r.get::<_,i64>(7)?,"expires":r.get::<_,i64>(8)?,
        "accepted":r.get::<_,bool>(9)?,"revoked":r.get::<_,bool>(10)?
    })))?.collect::<std::result::Result<Vec<_>,_>>()?;
    Ok(json!({"now":now,"shops":shops,"grants":grants}))
}

// Resolve only at the intended branch. A photographed code is useless once
// scanned; a retry needs a new QR and invalidates any older, unused binding.
pub(super) fn resolve(c: &Connection, merchant: &[u8; 32], qr: &str) -> Result<Value> {
    let now = now_ms();
    let key = digest(qr);
    let hit=c.query_row(
        "SELECT a.scope,p.kind FROM wallet_passes p JOIN wallet_authorizations a ON a.id=p.grant_id JOIN wallet_scopes s ON s.scope=a.scope
         WHERE p.digest=? AND s.legacy=0 AND s.merchant=? AND p.link IS NULL AND p.expires>?
         AND a.revoked IS NULL AND a.accepted IS NOT NULL AND a.expires>?",
         params![key,merchant,now,now],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?;
    let Some((scope, kind)) = hit else {
        return Ok(Value::Null);
    };
    let token = random();
    let link = digest(&token);
    c.execute(
        "INSERT INTO wallet_links(digest,scope,issued) VALUES(?,?,?)",
        params![link, scope, now],
    )?;
    c.execute(
        "UPDATE wallet_passes SET link=? WHERE digest=? AND link IS NULL",
        params![link, key],
    )?;
    Ok(json!({"token":token,"delegated":kind}))
}

struct Pass {
    grant: String,
    kind: String,
    remaining: i64,
    receipt: Option<String>,
    valid: bool,
}
fn lookup(c: &Connection, link: &Link) -> Result<Option<Pass>> {
    let now = now_ms();
    Ok(c.query_row(
        "SELECT p.grant_id,p.kind,CASE WHEN p.kind='gift' THEN a.points-a.spent ELSE a.allowance-a.charged END,
         p.receipt, a.revoked IS NULL AND a.accepted IS NOT NULL AND a.expires>? AND p.expires>?
         FROM wallet_passes p JOIN wallet_authorizations a ON a.id=p.grant_id WHERE p.link=? AND a.scope=?",
        params![now,now,link.digest,link.scope],|r|Ok(Pass{grant:r.get(0)?,kind:r.get(1)?,remaining:r.get(2)?,receipt:r.get(3)?,valid:r.get(4)?})).optional()?)
}

fn consume(
    c: &Connection,
    link: &Link,
    pass: &Pass,
    kind: &str,
    receipt: &str,
    amount: i64,
) -> Result<i64> {
    if pass.kind != kind
        || !pass.valid
        || pass.receipt.is_some()
        || amount < 1
        || amount > pass.remaining
    {
        return Err(Error::Conflict);
    }
    let now = now_ms();
    if c.execute("UPDATE wallet_passes SET receipt=?,amount=?,at=? WHERE link=? AND at IS NULL AND expires>?",
        params![receipt,amount,now,link.digest,now])? !=1{return Err(Error::Conflict)}
    let (charge, spent) = if kind == "purchase" {
        (amount, 0)
    } else {
        (0, amount)
    };
    if c.execute("UPDATE wallet_authorizations SET charged=charged+?1,spent=spent+?2
        WHERE id=?3 AND revoked IS NULL AND expires>?4 AND allowance-charged>=?1 AND points-spent>=?2",
        params![charge,spent,pass.grant,now])?!=1{return Err(Error::Conflict)}
    Ok(pass.remaining - amount)
}
pub(super) fn purchase(c: &Connection, link: &Link, ticket: &Value) -> Result<()> {
    let Some(pass) = lookup(c, link)? else {
        return Ok(());
    };
    let receipt = ticket["ref"].as_str().ok_or(Error::Invalid)?;
    if pass.kind == "purchase" && pass.receipt.as_deref() == Some(receipt) {
        // A return updates only the original ticket, even if the grant has expired.
        return Ok(());
    }
    if ticket["method"] != "Efectivo"
        || [
            "orderId",
            "credit",
            "layawayId",
            "exchangeOf",
            "paymentRef",
            "external",
        ]
        .iter()
        .any(|k| !ticket[*k].is_null())
    {
        return Err(Error::Conflict);
    }
    consume(
        c,
        link,
        &pass,
        "purchase",
        receipt,
        ticket["total"].as_i64().ok_or(Error::Invalid)?,
    )?;
    Ok(())
}
pub(super) fn balance(c: &Connection, link: &Link) -> Result<Option<i64>> {
    let Some(pass) = lookup(c, link)? else {
        return Ok(None);
    };
    if pass.kind != "gift" || !pass.valid || pass.receipt.is_some() {
        return Err(Error::Conflict);
    }
    Ok(Some(available(c, &link.scope)?.min(pass.remaining)))
}
pub(super) fn gift(c: &Connection, link: &Link, id: &str, points: i64) -> Result<Option<i64>> {
    let Some(pass) = lookup(c, link)? else {
        return Ok(None);
    };
    if points > available(c, &link.scope)? {
        return Err(Error::Conflict);
    }
    consume(c, link, &pass, "gift", id, points).map(Some)
}
