use crate::{
    auth::{hash_password, now_ms, verify_password},
    catalog::{valid_id, valid_merchant},
    db::Database,
    market::Error,
};
use axum::{
    Json, Router,
    extract::State,
    response::{IntoResponse, Response},
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use uuid::Uuid;

const DEMO_PHONE: &str = "525512345678";
const MAX_SAFE: i64 = (1 << 53) - 1;
const DAY: i64 = 86_400_000;
const METHODS: [&str; 4] = ["Efectivo", "Tarjeta", "Transferencia", "NFC"];

#[path = "wallet_credit.rs"]
mod credit;
#[path = "loyalty.rs"]
mod loyalty;

pub fn routes() -> Router<Database> {
    Router::new()
        .merge(crate::support::wallet_routes())
        .route("/v1/demo", post(demo))
        .route("/v1/login", post(login))
        .route("/v1/read", post(read))
        .route("/v1/credit", post(credit::handle))
        .route("/v1/loyalty", post(loyalty::handle))
        .route("/v1/share-cart", post(loyalty::share_cart))
        .route("/v1/logout", post(logout))
        .route("/v1/resolve", post(resolve))
        .route("/v1/deliver", post(deliver))
        .route("/v1/balance", post(balance))
        .route("/v1/redeem", post(redeem))
}

pub(crate) fn demo_enabled() -> bool {
    std::env::var("POINT_WALLET_DEMO").as_deref() == Ok("1")
}

fn random() -> String {
    Uuid::new_v4().simple().to_string()
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

// Resolve inside the same database operation as the requested private action.
// Shared demo accounts cannot access conversations or merchant credit.
pub(crate) fn support_account(c: &Connection, session: &str) -> Result<i64, Error> {
    if session.len() != 64 || !session.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Error::Unauthorized);
    }
    c.prepare_cached(
        "SELECT a.id FROM wallet_accounts a JOIN wallet_sessions s ON s.account=a.id
         WHERE s.digest=? AND s.expires>? AND a.pin_hash IS NOT NULL",
    )?
    .query_row(params![digest(session), now_ms()], |r| r.get(0))
    .optional()?
    .ok_or(Error::Unauthorized)
}

fn code() -> String {
    format!("PW1{}", random()[..20].to_ascii_uppercase())
}

fn phone(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let local = raw.strip_prefix('+').unwrap_or(raw);
    if !local
        .bytes()
        .all(|c| matches!(c, b'0'..=b'9' | b'(' | b')' | b' ' | b'.' | b'-'))
    {
        return None;
    }
    let digits = local
        .chars()
        .filter(char::is_ascii_digit)
        .collect::<String>();
    if !raw.starts_with('+') && digits.len() == 10 {
        return Some(format!("52{digits}"));
    }
    let mexican = digits.starts_with("52");
    let valid = if mexican {
        digits.len() == 12
    } else {
        raw.starts_with('+') && !digits.starts_with('0') && (8..=15).contains(&digits.len())
    };
    valid.then_some(digits)
}

fn text(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.encode_utf16().count() <= max
}

#[derive(Deserialize, Default)]
struct Cursor {
    #[serde(default)]
    since: i64,
    before: Option<i64>,
    revision: Option<i64>,
}

// Each account has its own monotonic sequence. A refund moves the modified ticket
// to the newest revision. A client must restart a page walk if a write intervened.
fn snapshot(conn: &Connection, session: &str, cursor: Cursor) -> Result<Response, Error> {
    let _read = if conn.is_autocommit() {
        Some(conn.unchecked_transaction()?)
    } else {
        None
    };
    let (account, revision, profile) = conn
        .prepare_cached(
            "SELECT a.id, a.revision, a.phone, a.name, a.code, a.pin_hash IS NULL,
         EXISTS(SELECT 1 FROM verified_contacts WHERE realm='wallet' AND principal=CAST(a.id AS TEXT))
         FROM wallet_accounts a JOIN wallet_sessions s ON s.account = a.id
         WHERE s.digest = ? AND s.expires > ? AND (a.pin_hash IS NOT NULL OR ?)",
        )?
        .query_row(params![digest(session), now_ms(), demo_enabled()], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                json!({
                    "phone":r.get::<_,String>(2)?, "name":r.get::<_,String>(3)?,
                    "code":r.get::<_,String>(4)?, "demo":r.get::<_,bool>(5)?, "verified":r.get::<_,bool>(6)?
                }),
            ))
        })
        .optional()?
        .ok_or(Error::Unauthorized)?;
    if cursor.since < 0 || cursor.before.is_some_and(|n| n <= cursor.since) {
        return Err(Error::Invalid);
    }
    if cursor.since > revision || (cursor.before.is_some() && cursor.revision != Some(revision)) {
        return Err(Error::Conflict);
    }
    let mut response = json!({
        "session":session, "profile":profile, "revision": revision, "tickets":[], "redemptions":[]
    });
    if cursor.since == revision {
        return Ok(Json(response).into_response());
    }
    let mut stmt = conn.prepare_cached(
        "SELECT revision, body, 0 AS redeemed FROM wallet_tickets
         WHERE account = ?1 AND revision > ?2 AND revision < ?3
         UNION ALL
         SELECT revision, json_object('id',id,'group',scope,'points',points,
                                     'product',product,'shop',shop,'at',at), 1
         FROM wallet_redemptions WHERE account = ?1 AND revision > ?2 AND revision < ?3
         ORDER BY revision DESC LIMIT 101",
    )?;
    let mut rows = stmt.query(params![
        account,
        cursor.since,
        cursor.before.unwrap_or(i64::MAX)
    ])?;
    let mut bytes = 0;
    let mut last = 0;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let body: String = row.get(1)?;
        if count == 100 || (count > 0 && bytes + body.len() > 512 * 1024) {
            response["next"] = json!(last);
            break;
        }
        let key = if row.get::<_, bool>(2)? {
            "redemptions"
        } else {
            "tickets"
        };
        response[key]
            .as_array_mut()
            .ok_or(Error::Internal)?
            .push(serde_json::from_str(&body)?);
        bytes += body.len();
        last = row.get::<_, i64>(0)?;
        count += 1;
    }
    Ok(Json(response).into_response())
}

fn advance(conn: &Connection, link: &Link, delta: i64) -> Result<i64, Error> {
    // A refund after a redemption can leave a negative balance. Future credits
    // first cover that debt. The amount available to spend is clamped to zero.
    if conn.execute(
        "UPDATE wallet_scopes SET balance = balance + ?1 WHERE scope = ?2
         AND balance + ?1 BETWEEN -9007199254740991 AND 9007199254740991",
        params![delta, link.scope],
    )? != 1
    {
        return Err(Error::Invalid);
    }
    Ok(conn.query_row(
        "UPDATE wallet_accounts SET revision=revision+1 WHERE id=? RETURNING revision",
        [link.account],
        |r| r.get(0),
    )?)
}

pub(crate) fn issue(conn: &Connection, id: i64, demo: bool) -> Result<Response, Error> {
    let session = random() + &random();
    let now = now_ms();
    conn.execute("DELETE FROM wallet_sessions WHERE expires <= ?", [now])?;
    conn.execute(
        "INSERT INTO wallet_sessions (account, digest, expires) VALUES (?, ?, ?)",
        params![
            id,
            digest(&session),
            now + if demo { DAY } else { 30 * DAY }
        ],
    )?;
    conn.execute(
        "DELETE FROM wallet_sessions WHERE seq IN (
            SELECT seq FROM wallet_sessions WHERE account = ? ORDER BY seq DESC LIMIT -1 OFFSET ?
        )",
        params![id, if demo { 64 } else { 8 }],
    )?;
    snapshot(conn, &session, Cursor::default())
}

fn demo_account(conn: &Connection) -> Result<i64, Error> {
    if !demo_enabled() {
        return Err(Error::Forbidden);
    }
    conn.execute(
        "INSERT INTO wallet_accounts(phone, code, name) VALUES (?, ?, 'Valeria Torres')
         ON CONFLICT(phone) DO NOTHING",
        params![DEMO_PHONE, code()],
    )?;
    Ok(conn.query_row(
        "SELECT id FROM wallet_accounts WHERE phone = ? AND pin_hash IS NULL",
        [DEMO_PHONE],
        |r| r.get(0),
    )?)
}

async fn demo(State(db): State<Database>) -> Result<Response, Error> {
    db.write
        .run(|conn| issue(conn, demo_account(conn)?, true))
        .await
}

#[derive(Deserialize)]
pub(crate) struct Login {
    phone: String,
    pin: String,
    #[serde(default)]
    name: String,
}

fn login_attempt(conn: &Connection, phone: &str) -> Result<Option<(i64, String)>, Error> {
    let now = now_ms();
    conn.execute("DELETE FROM wallet_attempts WHERE expires <= ?", [now])?;
    for (subject, limit) in [("global", 30), (phone, 6)] {
        if conn.execute(
            "INSERT INTO wallet_attempts(subject, attempts, expires) VALUES (?, 1, ?)
             ON CONFLICT(subject) DO UPDATE SET attempts = attempts + 1 WHERE attempts < ?",
            params![digest(subject), now + 60_000, limit],
        )? == 0
        {
            return Err(Error::Limited);
        }
    }
    Ok(conn
        .query_row(
            "SELECT id, pin_hash FROM wallet_accounts WHERE phone = ? AND pin_hash IS NOT NULL",
            [phone],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

async fn login(State(db): State<Database>, Json(data): Json<Login>) -> Result<Response, Error> {
    authenticate(db, data, None).await
}

pub(crate) async fn authenticate(
    db: Database,
    data: Login,
    contact: Option<crate::identity::Contact>,
) -> Result<Response, Error> {
    let invalid = || Json(json!({"invalidPin":true})).into_response();
    let Some(phone) = phone(&data.phone) else {
        return Ok(invalid());
    };
    if data.pin.len() != 6 || !data.pin.bytes().all(|n| n.is_ascii_digit()) {
        return Ok(invalid());
    }
    if contact
        .as_ref()
        .is_some_and(|c| c.phone != phone || phone == DEMO_PHONE)
    {
        return Err(Error::Invalid);
    }
    if phone == DEMO_PHONE {
        return if demo_enabled() && data.pin == "123456" {
            demo(State(db)).await
        } else {
            Ok(invalid())
        };
    }
    // Commit the rate limit before spending CPU. Password work runs outside both SQLite workers.
    let lookup = phone.clone();
    let account = db
        .write
        .run(move |conn| login_attempt(conn, &lookup))
        .await?;
    if let Some((id, hash)) = account {
        if contact.is_some() {
            return Err(Error::Conflict);
        }
        if !verify_password(data.pin, hash.clone()).await? {
            return Ok(invalid());
        }
        return db
            .write
            .run(move |conn| {
                if !conn
                    .prepare_cached("SELECT 1 FROM wallet_accounts WHERE id=? AND pin_hash=?")?
                    .exists(params![id, hash])?
                {
                    return Err(Error::Unauthorized);
                }
                issue(conn, id, false)
            })
            .await;
    }
    if contact.is_none() && std::env::var("POINT_RELEASE").as_deref() == Ok("1") {
        hash_password(data.pin).await?;
        return Ok(invalid());
    }
    if data.pin == "123456" {
        return Ok(Json(json!({"reservedPin":true})).into_response());
    }
    let name = data.name.split_whitespace().collect::<Vec<_>>().join(" ");
    if !text(&name, 50) {
        return Ok(Json(json!({"needsName":true})).into_response());
    }
    let hash = hash_password(data.pin).await?;
    db.write
        .run(move |conn| {
            let created = conn.execute(
                "INSERT INTO wallet_accounts(phone, code, name, pin_hash) VALUES (?, ?, ?, ?)
             ON CONFLICT(phone) DO NOTHING",
                params![phone, code(), name, hash],
            )?;
            if created == 0 {
                return Ok(invalid());
            }
            let id = conn.last_insert_rowid();
            if let Some(contact) = contact {
                contact.bind(conn, "wallet", &id.to_string())?;
            }
            issue(conn, id, false)
        })
        .await
}

#[derive(Deserialize)]
struct Session {
    session: String,
    #[serde(flatten)]
    cursor: Cursor,
}

async fn read(State(db): State<Database>, Json(data): Json<Session>) -> Result<Response, Error> {
    db.read
        .run(move |conn| snapshot(conn, &data.session, data.cursor))
        .await
}

async fn logout(
    State(db): State<Database>,
    Json(data): Json<Session>,
) -> Result<Json<Value>, Error> {
    db.write
        .run(move |conn| {
            conn.execute(
                "DELETE FROM wallet_sessions WHERE digest = ?",
                [digest(&data.session)],
            )?;
            Ok(Json(json!({"ok":true})))
        })
        .await
}

#[derive(Deserialize)]
struct Resolve {
    merchant: String,
    value: String,
}

async fn resolve(
    State(db): State<Database>,
    Json(data): Json<Resolve>,
) -> Result<Json<Value>, Error> {
    db.write
        .run(move |conn| {
            if !(cfg!(test) || demo_enabled())
                || conn
                    .prepare_cached("SELECT 1 FROM branches WHERE merchant = ?")?
                    .exists([&data.merchant])?
            {
                return Err(Error::Forbidden);
            }
            issue_link(conn, &data.merchant, &data.value, true).map(Json)
        })
        .await
}

pub(crate) fn resolve_for_merchant(
    conn: &Connection,
    merchant: &str,
    value: &str,
) -> Result<Value, Error> {
    issue_link(conn, merchant, value, false)
}

// A short-lived delegated pass cannot be saved for a later settlement.
pub(crate) fn require_personal_link(
    conn: &Connection,
    merchant: &str,
    token: &str,
) -> Result<(), Error> {
    let link = binding(conn, token, Some(merchant))?;
    if conn
        .prepare_cached("SELECT 1 FROM wallet_passes WHERE link=?")?
        .exists([link.digest])?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

// Only a paid, verified pickup may deliver a Wallet ticket and earn points.
pub(crate) fn pickup_token(
    conn: &Connection,
    merchant: &str,
    order: &str,
) -> Result<Option<String>, Error> {
    let buyer: Option<String> = conn
        .query_row(
            "SELECT a.code FROM wallet_baskets b JOIN stores s ON s.code=b.code
         JOIN wallet_accounts a ON a.id=b.buyer JOIN orders o ON o.code=b.code AND o.id=b.order_id
         WHERE b.order_id=? AND s.merchant=? AND a.pin_hash IS NOT NULL AND o.status='Entregado'",
            params![order, crate::market::merchant_key(merchant)?],
            |row| row.get(0),
        )
        .optional()?;
    let Some(code) = buyer else { return Ok(None) };
    let link = issue_link(conn, merchant, &code, false)?;
    Ok(Some(
        link["token"].as_str().ok_or(Error::Internal)?.to_owned(),
    ))
}

fn issue_link(
    conn: &Connection,
    merchant: &str,
    value: &str,
    legacy: bool,
) -> Result<Value, Error> {
    if !valid_merchant(merchant) {
        return Err(Error::Invalid);
    }
    let value = value.trim().to_ascii_uppercase();
    let phone = phone(&value);
    let merchant = digest(merchant);
    if phone.as_deref() == Some(DEMO_PHONE) && demo_enabled() {
        demo_account(conn)?;
    }
    let id: Option<i64> = conn
        .query_row(
            "SELECT id FROM wallet_accounts
             WHERE (phone = ? OR code = ?) AND (pin_hash IS NOT NULL OR ?)",
            params![phone, value, demo_enabled()],
            |r| r.get(0),
        )
        .optional()?;
    let Some(id) = id else {
        if !legacy && value.starts_with("PW1") {
            return loyalty::resolve(conn, &merchant, &value);
        }
        return Ok(Value::Null);
    };
    conn.execute(
        "INSERT INTO wallet_scopes(scope, account, merchant, legacy) VALUES (?, ?, ?, ?)
             ON CONFLICT(account, merchant, legacy) DO NOTHING",
        params![random(), id, merchant, legacy],
    )?;
    let token = random();
    conn.execute(
        "INSERT INTO wallet_links(digest, scope, issued)
             SELECT ?, scope, ? FROM wallet_scopes WHERE account = ? AND merchant = ? AND legacy = ?",
        params![digest(&token), now_ms(), id, merchant, legacy],
    )?;
    Ok(json!({"token":token}))
}

struct Link {
    account: i64,
    scope: String,
    issued: i64,
    digest: [u8; 32],
}

fn binding(conn: &Connection, token: &str, merchant: Option<&str>) -> Result<Link, Error> {
    // Tokens created by an authenticated branch cannot be used via the demo bridge,
    // including by a client which knows the branch identifier.
    let legacy = merchant.is_none();
    if legacy && !(cfg!(test) || demo_enabled()) {
        return Err(Error::Forbidden);
    }
    let key = digest(token);
    let (link, owner): (Link, Vec<u8>) = conn
        .query_row(
            "SELECT s.account, s.scope, l.issued, s.merchant FROM wallet_links l
         JOIN wallet_scopes s ON s.scope = l.scope JOIN wallet_accounts a ON a.id = s.account
         WHERE l.digest = ? AND (a.pin_hash IS NOT NULL OR ?) AND s.legacy = ?",
            params![key, demo_enabled(), legacy],
            |r| {
                Ok((
                    Link {
                        account: r.get(0)?,
                        scope: r.get(1)?,
                        issued: r.get(2)?,
                        digest: key,
                    },
                    r.get(3)?,
                ))
            },
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    if merchant.is_some_and(|m| owner != digest(m)) {
        return Err(Error::Forbidden);
    }
    Ok(link)
}

// Deserialize an allowlist so internal costs, barcodes, account IDs, precomputed points
// and other client fields never enter a shopper's history.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    #[serde(rename = "ref")]
    reference: String,
    id: i64,
    at: i64,
    shop: String,
    #[serde(rename = "box")]
    register: String,
    method: String,
    payments: Option<BTreeMap<String, i64>>,
    lines: Vec<Line>,
    received: Option<i64>,
    layaway_id: Option<i64>,
    deposit: Option<i64>,
    credited: i64,
    #[serde(default)]
    returned: bool,
    exchange_of: Option<i64>,
    allowance: Option<i64>,
    reward_step: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    name: String,
    price: i64,
    qty: i64,
    unit: Option<String>,
    regular_price: Option<i64>,
    active_qty: Option<i64>,
    warranty_days: Option<i64>,
    warranty_terms: Option<String>,
    warranty_until: Option<i64>,
    warranty_date: Option<String>,
}

fn amount(n: i64) -> bool {
    (0..=MAX_SAFE).contains(&n)
}

impl Ticket {
    fn document(&self, scope: &str) -> Result<(Value, i64), Error> {
        if self.reference.len() != 35
            || !self.reference.starts_with("PT1")
            || !self.reference[3..]
                .bytes()
                .all(|b| matches!(b,b'0'..=b'9'|b'A'..=b'F'))
            || !amount(self.id)
            || !(0..=8_640_000_000_000_000).contains(&self.at)
            || ![&self.shop, &self.register, &self.method]
                .iter()
                .all(|s| text(s, 100))
            || !(1..=500).contains(&self.lines.len())
        {
            return Err(Error::Invalid);
        }
        let mut gross = 0_i64;
        let mut warranty_credit = 0_i64;
        let mut covered_balance = 0_i64;
        let mut lines = Vec::with_capacity(self.lines.len());
        for l in &self.lines {
            if !text(&l.name, crate::catalog::PRODUCT_NAME_MAX)
                || !amount(l.price)
                || !(1..=MAX_SAFE).contains(&l.qty)
            {
                return Err(Error::Invalid);
            }
            let unit = l.unit.as_deref();
            let subtotal = crate::sales::line_amount(l.price, l.qty, unit)?;
            if unit.is_some() && subtotal == 0 {
                return Err(Error::Invalid);
            }
            gross = gross
                .checked_add(subtotal)
                .filter(|n| amount(*n))
                .ok_or(Error::Invalid)?;
            let mut line = crate::sales::with_unit(
                json!({"name":l.name,"price":l.price,"qty":l.qty}),
                l.unit.clone(),
            );
            if let Some(regular) = l.regular_price {
                if regular <= l.price || !amount(regular) {
                    return Err(Error::Invalid);
                }
                crate::sales::line_amount(regular, l.qty, unit)?;
                line["regularPrice"] = json!(regular);
            }
            if let Some(days) = l.warranty_days {
                let terms = l.warranty_terms.as_deref().unwrap_or_default();
                let active = if self.returned {
                    0
                } else {
                    l.active_qty.unwrap_or(l.qty)
                };
                if !(1..=1095).contains(&days)
                    || terms.encode_utf16().count() > 160
                    || !(0..=l.qty).contains(&active)
                {
                    return Err(Error::Invalid);
                }
                line["warrantyDays"] = json!(days);
                line["warrantyTerms"] = json!(terms);
                line["activeQty"] = json!(active);
                // An older receipt has neither field. Do not change its
                // immutable projection on a later refund or replay.
                match (l.warranty_until, &l.warranty_date) {
                    (Some(until), Some(date)) => {
                        line["warrantyUntil"] = json!(until);
                        line["warrantyDate"] = json!(date);
                    }
                    (None, None) => {}
                    _ => return Err(Error::Invalid),
                }
                let covered = crate::sales::line_amount(l.price, active, unit)?;
                warranty_credit += subtotal - covered;
                covered_balance += covered;
            }
            lines.push(line);
        }
        if !(warranty_credit..=gross - covered_balance).contains(&self.credited)
            || (self.returned && self.credited != gross)
        {
            return Err(Error::Invalid);
        }
        let mut body = json!({
            "ref":self.reference, "id":self.id, "at":self.at, "shop":self.shop, "box":self.register,
            "method":self.method, "lines":lines, "credited":self.credited, "returned":self.returned, "group":scope,
        });
        if let Some(payments) = &self.payments {
            if payments.is_empty()
                || (payments.len() == 1 && !payments.contains_key(&self.method))
                || (payments.len() > 1 && self.method != "Mixto")
                || payments
                    .iter()
                    .any(|(m, n)| !METHODS.contains(&m.as_str()) || !(1..=MAX_SAFE).contains(n))
                || payments.values().sum::<i64>() != gross
            {
                return Err(Error::Invalid);
            }
            body["payments"] = json!(payments);
        } else if !METHODS.contains(&self.method.as_str()) {
            return Err(Error::Invalid);
        }
        if let Some(n) = self.received {
            let cash = self
                .payments
                .as_ref()
                .map_or(self.method == "Efectivo", |p| p.contains_key("Efectivo"));
            if !amount(n) || n < gross || (n > gross && !cash) {
                return Err(Error::Invalid);
            }
            body["received"] = json!(n);
        }
        match (self.layaway_id, self.deposit) {
            (Some(id), Some(n)) if (1..=MAX_SAFE).contains(&id) && (1..gross).contains(&n) => {
                body["layawayId"] = json!(id);
                body["deposit"] = json!(n);
            }
            (None, None) => {}
            _ => return Err(Error::Invalid),
        }
        match (self.exchange_of, self.allowance) {
            (Some(id), Some(n)) if amount(id) && amount(n) => {
                body["exchangeOf"] = json!(id);
                body["allowance"] = json!(n);
            }
            (None, None) => {}
            _ => return Err(Error::Invalid),
        }
        let mut earned = 0;
        if let Some(step) = self.reward_step {
            if !(1..=99_999_999).contains(&step) {
                return Err(Error::Invalid);
            }
            body["rewardStep"] = json!(step);
            earned = (gross - self.credited) / step;
        }
        Ok((body, earned))
    }

    // An offline register can deliver a stale version after a return. Only cumulative
    // refunds and decreases in covered quantities can change an issued receipt.
    fn advances(&self, mut previous: Value, next: &Value) -> Result<bool, Error> {
        if previous == *next {
            return Ok(false);
        }
        // A stale delivery is a successful replay only for the same sale.
        // Check the immutable fields and refund progression in either order.
        let old_credit = previous["credited"].as_i64().ok_or(Error::Internal)?;
        let stale = old_credit > self.credited || previous["returned"] == true && !self.returned;
        let mut refund_delta = old_credit.abs_diff(self.credited);
        previous["credited"] = json!(self.credited);
        previous["returned"] = json!(self.returned);
        for (i, line) in previous["lines"]
            .as_array_mut()
            .ok_or(Error::Internal)?
            .iter_mut()
            .enumerate()
        {
            if let Some(old) = line["activeQty"].as_i64() {
                let active = next["lines"][i]["activeQty"]
                    .as_i64()
                    .ok_or(Error::Conflict)?;
                if (stale && active < old) || (!stale && active > old) {
                    return Err(Error::Conflict);
                }
                // One refund cannot first pay for an uncovered item and later
                // be used again to take away a warranty. Match POS rounding.
                let price = line["price"].as_i64().ok_or(Error::Internal)?;
                let unit = line["unit"].as_str();
                let before = crate::sales::line_amount(price, old, unit)?;
                let after = crate::sales::line_amount(price, active, unit)?;
                refund_delta = refund_delta
                    .checked_sub(before.abs_diff(after))
                    .ok_or(Error::Conflict)?;
                line["activeQty"] = json!(active);
            }
        }
        if previous != *next {
            return Err(Error::Conflict);
        }
        Ok(!stale)
    }
}

fn deliver_ticket(conn: &Connection, link: Link, ticket: Ticket) -> Result<Value, Error> {
    let (mut body, earned) = ticket.document(&link.scope)?;
    let old: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT scope,body,earned FROM wallet_tickets WHERE ref = ?",
            [&ticket.reference],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if let Some((owner, previous, prior_points)) = old {
        if owner != link.scope {
            return Err(Error::Conflict);
        }
        let previous: Value = serde_json::from_str(&previous)?;
        // Keep the original seller label if a branch was renamed after checkout.
        body["shop"] = previous["shop"].clone();
        if !ticket.advances(previous, &body)? {
            return Ok(json!({"ok":true}));
        }
        let revision = advance(conn, &link, earned - prior_points)?;
        conn.execute(
            "UPDATE wallet_tickets SET body = ?, earned = ?, revision = ? WHERE ref = ?",
            params![body.to_string(), earned, revision, ticket.reference],
        )?;
    } else {
        let revision = advance(conn, &link, earned)?;
        conn.execute(
            "INSERT INTO wallet_tickets(account,scope,ref,body,earned,revision) VALUES (?,?,?,?,?,?)",
            params![link.account,link.scope,ticket.reference,body.to_string(),earned,revision],
        )?;
    }
    Ok(json!({"ok":true}))
}

pub(crate) fn deliver_for_merchant(
    conn: &Connection,
    merchant: &str,
    token: &str,
    ticket: Value,
) -> Result<Value, Error> {
    let link = binding(conn, token, Some(merchant))?;
    loyalty::purchase(conn, &link, &ticket)?;
    deliver_ticket(
        conn,
        link,
        serde_json::from_value(ticket).map_err(|_| Error::Invalid)?,
    )
}

#[derive(Deserialize)]
struct Delivery {
    token: String,
    ticket: Ticket,
}

async fn deliver(
    State(db): State<Database>,
    Json(data): Json<Delivery>,
) -> Result<Json<Value>, Error> {
    // Only the POS savepoint can certify a business-calendar deadline.
    if data
        .ticket
        .lines
        .iter()
        .any(|l| l.warranty_until.is_some() || l.warranty_date.is_some())
    {
        return Err(Error::Invalid);
    }
    db.write
        .run(move |conn| {
            let link = binding(conn, &data.token, None)?;
            deliver_ticket(conn, link, data.ticket).map(Json)
        })
        .await
}

#[derive(Deserialize)]
struct Balance {
    token: String,
}

fn available(conn: &Connection, scope: &str) -> Result<i64, Error> {
    Ok(conn
        .prepare_cached("SELECT max(0,balance) FROM wallet_scopes WHERE scope=?")?
        .query_row([scope], |r| r.get(0))?)
}

fn link_balance(conn: &Connection, link: Link) -> Result<Value, Error> {
    if link.issued + 15 * 60_000 < now_ms() {
        return Err(Error::Forbidden);
    }
    Ok(json!({"points":available(conn,&link.scope)?}))
}

pub(crate) fn balance_for_merchant(
    conn: &Connection,
    merchant: &str,
    token: &str,
) -> Result<Value, Error> {
    let link = binding(conn, token, Some(merchant))?;
    if let Some(points) = loyalty::balance(conn, &link)? {
        return Ok(json!({"points":points}));
    }
    link_balance(conn, link)
}

async fn balance(
    State(db): State<Database>,
    Json(data): Json<Balance>,
) -> Result<Json<Value>, Error> {
    db.read
        .run(move |conn| link_balance(conn, binding(conn, &data.token, None)?).map(Json))
        .await
}

#[derive(Deserialize)]
struct Redemption {
    token: String,
    id: String,
    points: i64,
    product: String,
    shop: String,
}

fn spend(
    conn: &Connection,
    link: &Link,
    id: &str,
    points: i64,
    product: &str,
    shop: &str,
) -> Result<Option<i64>, Error> {
    if !valid_id(id)
        || !(1..=999_999).contains(&points)
        || !text(product, crate::catalog::PRODUCT_NAME_MAX)
        || !text(shop, 100)
    {
        return Err(Error::Invalid);
    }
    let balance = available(conn, &link.scope)?;
    // Lost replies are replayable even after the short balance window expires.
    let prior: Option<bool> = conn
        .query_row(
            "SELECT scope=?3 AND points=?4 AND product=?5 AND shop=?6 AND link=?7 FROM wallet_redemptions
         WHERE account=?1 AND id=?2",
            params![link.account, id, link.scope, points, product, shop, link.digest],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(matches) = prior {
        return Ok(matches.then_some(balance));
    }
    if points > balance || link.issued + 15 * 60_000 < now_ms() {
        return Ok(None);
    }
    if conn
        .prepare_cached("SELECT 1 FROM wallet_redemptions WHERE link=?")?
        .exists([link.digest])?
    {
        return Ok(None);
    }
    let revision = advance(conn, link, -points)?;
    conn.execute(
        "INSERT INTO wallet_redemptions(account,scope,id,points,product,shop,at,link,revision)
         VALUES(?,?,?,?,?,?,?,?,?)",
        params![
            link.account,
            link.scope,
            id,
            points,
            product,
            shop,
            now_ms(),
            link.digest,
            revision
        ],
    )?;
    Ok(Some(balance - points))
}

pub(crate) fn redeem_for_merchant(
    conn: &Connection,
    merchant: &str,
    token: &str,
    id: &str,
    points: i64,
    product: &str,
    shop: &str,
) -> Result<Option<i64>, Error> {
    let link = binding(conn, token, Some(merchant))?;
    let remaining = loyalty::gift(conn, &link, id, points)?;
    let result = spend(conn, &link, id, points, product, shop)?;
    match (remaining, result) {
        (Some(_), None) => Err(Error::Conflict),
        (Some(cap), Some(actual)) => Ok(Some(cap.min(actual))),
        _ => Ok(result),
    }
}

async fn redeem(
    State(db): State<Database>,
    Json(data): Json<Redemption>,
) -> Result<Json<Value>, Error> {
    db.write
        .run(move |conn| {
            let link = binding(conn, &data.token, None)?;
            let result = spend(
                conn,
                &link,
                &data.id,
                data.points,
                &data.product,
                &data.shop,
            )?;
            let points = match result {
                Some(n) => n,
                None => available(conn, &link.scope)?,
            };
            Ok(Json(json!({"ok": result.is_some(), "points": points})))
        })
        .await
}

#[cfg(test)]
#[path = "wallet_tests.rs"]
mod tests;
