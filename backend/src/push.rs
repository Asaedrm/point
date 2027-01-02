//! Authenticated opt-in lives on the POS API. Only the private Bun worker can
//! claim queued jobs, and only after the originating transaction committed.
use crate::{
    auth::{self, Scope, now_ms, session_key},
    db::Database,
    market::Error,
    membership,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

type Output = Result<Json<Value>, Error>;

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/push", get(status))
        .route("/push/enable", post(enable))
        .route("/push/disable", post(disable))
}

fn plan_settings(plan: &str) -> (i64, &'static [&'static str]) {
    match plan {
        "Plus" => (12000, &["order", "stock", "cut", "refund"]),
        "Pro" => (3000, &["order", "stock"]),
        _ => (300, &["order"]),
    }
}

fn usage(c: &Connection, tenant: &str) -> Result<i64, Error> {
    Ok(c.prepare_cached(
        "SELECT used FROM push_usage WHERE tenant=? AND month=strftime('%Y-%m','now')",
    )?
    .query_row([tenant], |r| r.get(0))
    .optional()?
    .unwrap_or(0))
}

fn state(c: &Connection, scope: &Scope, session: [u8; 32]) -> Output {
    let (plan, _) = membership::current(c, scope, now_ms())?;
    let (limit, kinds) = plan_settings(&plan);
    let enabled = c
        .prepare_cached("SELECT 1 FROM push_devices WHERE session=?")?
        .exists([session])?;
    Ok(Json(json!({
        "enabled":enabled,"limit":limit,"kinds":kinds,"used":usage(c,&scope.tenant)?,"plan":plan
    })))
}

async fn status(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    headers: HeaderMap,
) -> Output {
    s.require_owner()?;
    let session = session_key(&headers)?;
    db.read.run(move |c| state(c, &s, session)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Registration {
    fid: String,
    platform: String,
}

async fn enable(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    headers: HeaderMap,
    Json(reg): Json<Registration>,
) -> Output {
    s.require_owner()?;
    let session = session_key(&headers)?;
    if reg.fid.len() != 22
        || !reg
            .fid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        || !matches!(reg.platform.as_str(), "android" | "ios" | "web")
    {
        return Err(Error::Invalid);
    }
    db.write
        .run(move |c| {
            // A second tab may replace an older registration of the same owner.
            // Never reassign an active device of a different account.
            c.execute(
                "DELETE FROM push_devices WHERE fid=?1 AND session<>?2 AND session IN
            (SELECT digest FROM staff_sessions WHERE expires<=?3 OR (tenant=?4 AND user_id=?5))",
                params![reg.fid, session, now_ms(), s.tenant, s.user],
            )?;
            if c.prepare_cached("SELECT 1 FROM push_devices WHERE fid=? AND session<>?")?
                .exists(params![reg.fid, session])?
            {
                return Err(Error::Conflict);
            }
            let changed = c.execute(
                "INSERT INTO push_devices(session,tenant,fid,platform) VALUES(?,?,?,?)
            ON CONFLICT(session) DO UPDATE SET fid=excluded.fid,platform=excluded.platform
            WHERE fid<>excluded.fid OR platform<>excluded.platform",
                params![session, s.tenant, reg.fid, reg.platform],
            )?;
            if changed != 0 {
                s.audit(c, "push.enable", &reg.platform)?;
            }
            state(c, &s, session)
        })
        .await
}

async fn disable(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    headers: HeaderMap,
) -> Output {
    s.require_owner()?;
    let session = session_key(&headers)?;
    db.write
        .run(move |c| {
            if c.execute("DELETE FROM push_devices WHERE session=?", [session])? > 0 {
                s.audit(c, "push.disable", "")?;
            }
            state(c, &s, session)
        })
        .await
}

// Reserve a monthly delivery slot before sending, once per device/event. Retry
// leases survive a worker restart and never spend an extra slot.
fn batch(c: &Connection, now: i64) -> Result<Vec<Value>, Error> {
    let jobs = c
        .prepare_cached(
            "SELECT q.id,q.session,q.kind,q.attempts,q.created,d.fid,d.platform
        FROM push_queue q JOIN push_devices d ON q.session=d.session
        WHERE q.due<=? ORDER BY q.due,q.id LIMIT 12",
        )?
        .query_map([now], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, [u8; 32]>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut claimed: Vec<_> = crate::admin_alerts::claim(c, now)?.into_iter().collect();
    for (id, session, kind, attempts, created, fid, platform) in
        jobs.into_iter().take(12 - claimed.len())
    {
        let scope = match auth::lookup(c, session, None) {
            Ok(s) if s.role == "owner" => s,
            Ok(_) | Err(Error::Unauthorized | Error::Forbidden) => {
                c.execute("DELETE FROM push_devices WHERE session=?", [session])?;
                continue;
            }
            Err(err) => return Err(err),
        };
        let (plan, _) = membership::current(c, &scope, now)?;
        let (limit, kinds) = plan_settings(&plan);
        if !kinds.contains(&kind.as_str())
            || attempts >= 4
            || now - created > 1800000
            || (attempts == 0 && usage(c, &scope.tenant)? >= limit)
        {
            c.execute("DELETE FROM push_queue WHERE id=?", [id])?;
            continue;
        }
        if attempts == 0 {
            c.execute(
                "INSERT INTO push_usage(tenant,month,used) VALUES(?,strftime('%Y-%m','now'),1)
                ON CONFLICT(tenant) DO UPDATE SET month=excluded.month,
                used=CASE WHEN month=excluded.month THEN used+1 ELSE 1 END",
                [scope.tenant],
            )?;
        }
        c.execute(
            "UPDATE push_queue SET attempts=attempts+1,due=? WHERE id=?",
            params![now + (60000_i64 << attempts), id],
        )?;
        claimed
            .push(json!({"id":id,"fid":fid,"platform":platform,"kind":kind,"attempt":attempts+1}));
    }
    Ok(claimed)
}

pub async fn claim(State(db): State<Database>) -> Output {
    let now = now_ms();
    let pending = db
        .read
        .run(move |c| {
            Ok(
                c.prepare_cached("SELECT 1 FROM push_queue WHERE due<=?1 UNION ALL SELECT 1 FROM admin_delivery WHERE due<=?1 LIMIT 1")?
                    .exists([now])?,
            )
        })
        .await?;
    if !pending {
        return Ok(Json(json!([])));
    }
    db.write.run(move |c| Ok(Json(json!(batch(c, now)?)))).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Accepted,
    Invalid,
    Discard,
    Retry,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResultItem {
    id: i64,
    attempt: i64,
    fid: String,
    outcome: Outcome,
    #[serde(default, rename = "retryAfter")]
    retry_after: i64,
}

pub async fn finish(State(db): State<Database>, Json(results): Json<Vec<ResultItem>>) -> Output {
    if results.len() > 12 {
        return Err(Error::Invalid);
    }
    db.write
        .run(move |c| {
            for r in results {
                if r.id < 0 {
                    let id = r.id.checked_neg().ok_or(Error::Invalid)?;
                    if !c
                        .prepare_cached(
                            "SELECT 1 FROM admin_delivery q JOIN admin_destination d
                        ON q.destination=d.id WHERE q.id=? AND q.attempts=? AND d.fid=?",
                        )?
                        .exists(params![id, r.attempt, r.fid])?
                    {
                        continue;
                    }
                    match r.outcome {
                        Outcome::Invalid => c.execute("DELETE FROM admin_destination", [])?,
                        Outcome::Accepted | Outcome::Discard => {
                            c.execute("DELETE FROM admin_delivery", [])?
                        }
                        Outcome::Retry => c.execute(
                            "UPDATE admin_delivery SET due=max(due,?)",
                            [now_ms() + r.retry_after.clamp(0, 1800) * 1000],
                        )?,
                    };
                    continue;
                }
                match r.outcome {
                    Outcome::Invalid => {
                        // A delayed provider error cannot invalidate a rotated FID.
                        c.execute(
                            "DELETE FROM push_devices WHERE fid=? AND session IN
                        (SELECT session FROM push_queue WHERE id=? AND attempts=?)",
                            params![r.fid, r.id, r.attempt],
                        )?;
                    }
                    Outcome::Accepted | Outcome::Discard => {
                        c.execute(
                            "DELETE FROM push_queue WHERE id=? AND attempts=?",
                            params![r.id, r.attempt],
                        )?;
                    }
                    Outcome::Retry => {
                        c.execute(
                            "UPDATE push_queue SET due=max(due,?) WHERE id=? AND attempts=?",
                            params![
                                now_ms() + r.retry_after.clamp(0, 1800) * 1000,
                                r.id,
                                r.attempt
                            ],
                        )?;
                    }
                }
            }
            Ok(Json(json!({})))
        })
        .await
}

#[cfg(test)]
#[path = "push_tests.rs"]
mod tests;
