//! Aggregate activity and a single, independently revocable notification destination.
//! Only a verified Admin session can read or change either one.
use crate::{
    auth::{self, Scope, now_ms},
    db::Database,
    market::Error,
    support,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

type Output = Result<Json<Value>, Error>;

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/platform/alerts", get(feed))
        .route("/platform/alerts-read", post(read))
        .route("/platform/alerts-device", post(device))
}

fn verify() -> Result<(), Error> {
    if auth::CURRENT
        .try_with(auth::Session::verified_admin)
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err(Error::Forbidden)
    }
}

async fn feed(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    verify()?;
    db.read
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let mut activity = tx.prepare_cached(
                "SELECT day,kind,at,total,seen FROM admin_activity
                 WHERE day>unixepoch()/86400-30 ORDER BY at DESC,kind",
            )?;
            let rows = activity
                .query_map([], |r| {
                    Ok(json!({
                        "day":r.get::<_,i64>(0)?, "kind":r.get::<_,String>(1)?,
                        "at":r.get::<_,i64>(2)?, "total":r.get::<_,i64>(3)?,
                        "seen":r.get::<_,i64>(4)?
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(activity);
            let destination = tx
                .query_row(
                    "SELECT platform,expires FROM admin_destination
             WHERE tenant=? AND user_id=? AND expires>?",
                    params![s.tenant, s.user, now_ms()],
                    |r| Ok(json!({"platform":r.get::<_,String>(0)?,"expires":r.get::<_,i64>(1)?})),
                )
                .optional()?;
            let blocked: i64 = tx.query_row(
                "SELECT
             (SELECT count(*) FROM support_cases WHERE priority='blocked' AND state='open')+
             (SELECT count(*) FROM wallet_support_cases WHERE priority='blocked' AND state='open')",
                [],
                |r| r.get(0),
            )?;
            let conflicts: i64 = tx.query_row(
                "SELECT count(*) FROM global_catalog_queue WHERE status='conflict'",
                [],
                |r| r.get(0),
            )?;
            tx.commit()?;
            Ok(Json(json!({
                "rows":rows, "destination":destination, "blocked":blocked,
                "conflicts":conflicts, "now":now_ms()
            })))
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Seen {
    day: i64,
    kind: String,
    total: i64,
}

async fn read(State(db): State<Database>, Json(items): Json<Vec<Seen>>) -> Output {
    verify()?;
    if items.is_empty() || items.len() > 400 {
        return Err(Error::Invalid);
    }
    db.write
        .run(move |c| {
            // Advance only to the count displayed. Concurrent arrivals remain unread.
            let mut stmt = c.prepare_cached(
                "UPDATE admin_activity SET seen=max(seen,?1)
            WHERE day=?2 AND kind=?3 AND ?1 BETWEEN 1 AND total",
            )?;
            for row in items {
                stmt.execute(params![row.total, row.day, row.kind])?;
            }
            Ok(Json(json!({"ok":true})))
        })
        .await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Device {
    Enable { fid: String, platform: String },
    Disable,
}

async fn device(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(input): Json<Device>,
) -> Output {
    verify()?;
    db.write
        .run(move |c| {
            match input {
                Device::Disable => {
                    c.execute("DELETE FROM admin_destination", [])?;
                    s.audit(c, "admin.alerts.disable", "")?;
                }
                Device::Enable { fid, platform } => {
                    if !matches!(platform.as_str(), "android" | "ios")
                        || fid.len() != 22
                        || !fid
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                    {
                        return Err(Error::Invalid);
                    }
                    c.execute("DELETE FROM admin_delivery", [])?;
                    c.execute(
                        "INSERT INTO admin_destination(id,tenant,user_id,fid,platform,expires)
                     VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET tenant=excluded.tenant,
                     user_id=excluded.user_id,fid=excluded.fid,
                     platform=excluded.platform,expires=excluded.expires",
                        params![s.tenant, s.user, fid, platform, now_ms() + 30 * 86_400_000],
                    )?;
                    s.audit(c, "admin.alerts.enable", &platform)?;
                }
            }
            Ok(Json(json!({"ok":true})))
        })
        .await
}

// Negative IDs separate the two queues in the private worker. Each lease and
// receipt is bound to the current attempt and installation.
pub fn claim(c: &Connection, now: i64) -> Result<Option<Value>, Error> {
    let Some((id, attempts, created, fid, platform, expires, tenant, user, active)) = c
        .query_row(
            "SELECT q.id,q.attempts,q.created,d.fid,d.platform,d.expires,d.tenant,d.user_id,
         u.active AND u.role='owner' AND t.enabled
         FROM admin_delivery q JOIN admin_destination d ON d.id=q.destination
         JOIN staff u ON u.tenant=d.tenant AND u.id=d.user_id
         JOIN staff_totp t ON t.tenant=d.tenant AND t.user_id=d.user_id WHERE q.due<=?",
            [now],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, bool>(8)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    if !active || expires <= now || support::platform_identity() != Some((tenant, user)) {
        c.execute("DELETE FROM admin_destination", [])?;
        return Ok(None);
    }
    let unresolved = c
        .prepare_cached(
            "SELECT 1 FROM support_cases
         WHERE state='open' AND priority='blocked' AND created>=?1
         UNION ALL SELECT 1 FROM wallet_support_cases
         WHERE state='open' AND priority='blocked' AND created>=?1 LIMIT 1",
        )?
        .exists([created - 1000])?;
    if attempts >= 4 || now - created >= 1_800_000 || !unresolved {
        c.execute("DELETE FROM admin_delivery", [])?;
        return Ok(None);
    }
    c.execute(
        "UPDATE admin_delivery SET attempts=attempts+1,due=?",
        [now + (60_000_i64 << attempts)],
    )?;
    Ok(Some(
        json!({"id":-id,"kind":"blocked","fid":fid,"platform":platform,"attempt":attempts+1}),
    ))
}
