use crate::{
    catalog::{Item, Store, valid_id, valid_merchant},
    db::Database,
    shops::TrafficKind,
};
use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    Invalid,
    Conflict,
    Unauthorized,
    Forbidden,
    NotFound,
    Limited,
    Full,
    Internal,
    Busy,
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            Self::Invalid => (StatusCode::BAD_REQUEST, "invalid_request"),
            Self::Conflict => (StatusCode::CONFLICT, "conflict"),
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden"),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            Self::Limited => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
            Self::Full => (StatusCode::TOO_MANY_REQUESTS, "inbox_full"),
            Self::Internal => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
            Self::Busy => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
        };
        (status, Json(json!({ "error": code }))).into_response()
    }
}

impl From<rusqlite::Error> for Error {
    fn from(err: rusqlite::Error) -> Self {
        if matches!(
            err.sqlite_error_code(),
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
        ) {
            return Self::Busy;
        }
        eprintln!("SQLite: {:?}", err.sqlite_error_code());
        use rusqlite::ErrorCode;
        match err.sqlite_error_code() {
            Some(
                ErrorCode::DiskFull
                | ErrorCode::ReadOnly
                | ErrorCode::SystemIoFailure
                | ErrorCode::CannotOpen
                | ErrorCode::FileLockingProtocolFailed,
            ) => Self::Busy,
            _ => Self::Internal,
        }
    }
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Internal
    }
}

pub(crate) fn merchant_key(merchant: &str) -> Result<[u8; 32], Error> {
    if !valid_merchant(merchant) {
        return Err(Error::Invalid);
    }
    Ok(Sha256::digest(merchant.as_bytes()).into())
}
fn legacy_key(conn: &Connection, merchant: &str) -> Result<[u8; 32], Error> {
    let key = merchant_key(merchant)?;
    if conn
        .prepare_cached("SELECT 1 FROM branches WHERE merchant=?")?
        .exists([merchant])?
    {
        return Err(Error::Forbidden);
    }
    Ok(key)
}

// Catalogs and orders are validated and serialized once, when written.
fn document(body: Option<String>) -> Response {
    (
        [(header::CONTENT_TYPE, "application/json")],
        body.unwrap_or_else(|| "null".into()),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct Publication {
    merchant: String,
    store: Store,
}

pub async fn publish(
    State(db): State<Database>,
    Json(mut data): Json<Publication>,
) -> Result<Json<Value>, Error> {
    if !data.store.sanitize() {
        return Err(Error::Invalid);
    }
    let catalog = serde_json::to_string(&data.store)?;
    let code: String = db
        .write
        .run(move |conn| {
            let merchant = legacy_key(conn, &data.merchant)?;
            Ok(conn
                .prepare_cached(
                    "INSERT INTO stores (merchant, code, catalog) VALUES (?, ?, ?)
             ON CONFLICT(merchant) DO UPDATE SET catalog = excluded.catalog RETURNING code",
                )?
                .query_row(
                    params![merchant, Uuid::new_v4().simple().to_string(), catalog],
                    |row| row.get(0),
                )?)
        })
        .await?;
    Ok(Json(json!({ "code": code })))
}

#[derive(Deserialize)]
pub struct Shop {
    code: String,
    #[serde(rename = "profileVersion")]
    profile_version: Option<i64>,
}

const FIND_ORDER: &str = "SELECT body FROM orders WHERE code = ? AND id = ?";

pub async fn store(State(db): State<Database>, Json(shop): Json<Shop>) -> Result<Response, Error> {
    if !valid_id(&shop.code) {
        return Err(Error::Invalid);
    }
    db.storefront
        .run(move |conn| {
            db.traffic.count(conn, &shop.code, TrafficKind::Read)?;
            Ok(document(crate::commerce::catalog_view(
                conn,
                &shop.code,
                true,
                shop.profile_version,
            )?))
        })
        .await
}

#[derive(Deserialize)]
pub struct Reference {
    code: String,
    id: String,
}

pub async fn track(
    State(db): State<Database>,
    Json(order): Json<Reference>,
) -> Result<Response, Error> {
    if !valid_id(&order.code) || !valid_id(&order.id) {
        return Err(Error::Invalid);
    }
    db.storefront
        .run(move |conn| {
            db.traffic.count(conn, &order.code, TrafficKind::Track)?;
            let body = conn
                .prepare_cached(FIND_ORDER)?
                .query_row([order.code, order.id], |row| row.get(0))
                .optional()?;
            Ok(document(body))
        })
        .await
}

#[derive(Deserialize, Serialize)]
pub struct Draft {
    code: String,
    id: String,
    channel: String,
    lines: Vec<Item>,
}

pub async fn place(
    State(db): State<Database>,
    Json(draft): Json<Draft>,
) -> Result<Response, Error> {
    if std::env::var("POINT_RELEASE").as_deref() == Ok("1") && draft.channel != "Tienda en línea" {
        return Err(Error::Forbidden);
    }
    if !valid_id(&draft.code) || !valid_id(&draft.id) {
        return Err(Error::Invalid);
    }
    let fingerprint: [u8; 32] = Sha256::digest(serde_json::to_vec(&draft)?).into();
    db.write
        .run(move |tx| {
            db.traffic.count(tx,&draft.code,TrafficKind::Order)?;
            // Replays must work even after a price change or store closure.
            let previous = tx
                .prepare_cached("SELECT body, fingerprint FROM orders WHERE code = ? AND id = ?")?
                .query_row([&draft.code, &draft.id], |row| {
                    Ok((row.get(0)?, row.get::<_, Vec<u8>>(1)?))
                })
                .optional()?;
            if let Some((body, original)) = previous {
                if original != fingerprint {
                    return Err(Error::Conflict);
                }
                return Ok(document(Some(body)));
            }
            let catalog = crate::commerce::catalog(tx,&draft.code)?;
            let Some(catalog) = catalog else {
                return Ok(document(None));
            };
            let store: Store = serde_json::from_str(&catalog)?;
            if !store.open && matches!(serde_json::from_str::<Value>(&catalog)?["status"].as_str(),
                Some("grace"|"expired"|"suspended"|"unpublished")) {
                return Err(Error::Forbidden);
            }
            let Some(lines) = store.quote(&draft.channel, &draft.lines) else {
                return Ok(Json(json!({ "changed": true })).into_response());
            };
            let at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| Error::Internal)?
                .as_millis();
            let order = json!({
                "id": draft.id, "at": at, "channel": draft.channel, "lines": lines, "status": "Nuevo"
            });
            let body = insert_order(tx, &draft.code, &order, fingerprint)?;
            Ok(document(Some(body)))
        })
        .await
}

#[derive(Deserialize)]
pub struct Inbox {
    merchant: String,
}

pub async fn orders(
    State(db): State<Database>,
    Json(inbox): Json<Inbox>,
) -> Result<Response, Error> {
    db.read
        .run(move |conn| {
            let merchant = legacy_key(conn, &inbox.merchant)?;
            let body = conn
                .prepare_cached(
                    r#"SELECT '{"orders":[' || coalesce(group_concat(body), '') || ']}'
               FROM (SELECT body FROM orders
                     WHERE code = (SELECT code FROM stores WHERE merchant = ?)
                       AND status NOT IN ('Entregado', 'Cancelado') ORDER BY seq DESC)"#,
                )?
                .query_row([merchant], |row| row.get(0))?;
            Ok(document(Some(body)))
        })
        .await
}

#[derive(Deserialize)]
pub struct Update {
    merchant: String,
    id: String,
    status: String,
}

pub async fn update(
    State(db): State<Database>,
    Json(change): Json<Update>,
) -> Result<Json<Value>, Error> {
    if !valid_id(&change.id) {
        return Err(Error::Invalid);
    }
    // Offline tills can skip intermediate stages when reconnecting.
    db.write
        .run(move |conn| {
            let merchant = legacy_key(conn, &change.merchant)?;
            let updated = conn
                .prepare_cached(
                    "UPDATE orders SET body = json_set(body, '$.status', ?1)
             WHERE code = (SELECT code FROM stores WHERE merchant = ?2) AND id = ?3
             AND (status = ?1
               OR (status = 'Nuevo' AND ?1 IN ('En preparación', 'Listo', 'Entregado', 'Cancelado'))
               OR (status = 'En preparación' AND ?1 IN ('Listo', 'Entregado', 'Cancelado'))
               OR (status = 'Listo' AND ?1 IN ('Entregado', 'Cancelado')))",
                )?
                .execute(params![change.status, merchant, change.id])?;
            if updated == 0 {
                return Err(Error::Conflict);
            }
            Ok(Json(json!({ "ok": true })))
        })
        .await
}

pub fn insert_order(
    c: &Connection,
    code: &str,
    order: &Value,
    fingerprint: [u8; 32],
) -> Result<String, Error> {
    let body = order.to_string();
    let inserted = c
        .prepare_cached(
            "INSERT INTO orders (code, body, fingerprint)
             SELECT ?1, ?2, ?3 FROM (
                 SELECT count(*) AS pending, coalesce(sum(bytes), 0) AS total
                 FROM orders WHERE code = ?1 AND status NOT IN ('Entregado', 'Cancelado')
             ) WHERE pending < 500 AND total + ?4 <= 4194304",
        )?
        .execute(params![code, body, fingerprint, body.len() as i64])?;
    if inserted == 0 {
        return Err(Error::Full);
    }
    // Counter and web orders must compete for the same units. The writer
    // rolls back the order and its statistics if the reservation fails.
    if order["channel"] == "Tienda en línea" {
        let id = order["id"].as_str().ok_or(Error::Internal)?;
        crate::shops::hold(c, code, id, false)?;
    }
    Ok(body)
}
