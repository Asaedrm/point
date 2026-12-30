// Only the private bridge sees revisions. A socket gets a content-free invalidation.
use crate::{auth, catalog::valid_id, commerce, db::Database, market::Error, wallet};
use axum::{Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, time::Duration};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Watch {
    Pos {
        session: String,
        branch: Option<String>,
    },
    Admin {
        session: String,
    },
    App {
        session: String,
    },
    Wallet {
        session: String,
    },
    Store {
        code: String,
        id: Option<String>,
    },
}

// Coalesce commits, including those whose HTTP response was lost.
pub async fn wait(State(db): State<Database>, Json(after): Json<u64>) -> Json<u64> {
    let mut changes = db.changes;
    if *changes.borrow_and_update() == after {
        let _ = tokio::time::timeout(Duration::from_secs(2), changes.changed()).await;
    }
    Json(*changes.borrow())
}

fn revision(
    c: &Connection,
    watch: Watch,
    catalogs: &mut HashMap<String, String>,
) -> Result<String, Error> {
    match watch {
        Watch::Pos { ref session, .. }
        | Watch::App { ref session }
        | Watch::Admin { ref session } => {
            let branch = match &watch {
                Watch::Pos { branch, .. } => branch.as_deref(),
                _ => None,
            };
            let portal = if matches!(watch, Watch::Admin { .. }) {
                auth::Portal::Admin
            } else {
                auth::Portal::App
            };
            let (scope, enrollment) =
                auth::lookup_portal(c, Sha256::digest(session.as_bytes()).into(), branch, portal)?;
            if enrollment {
                return Err(Error::Forbidden);
            }
            let seq: i64 = if scope.role == "owner" && branch.is_none() {
                c.prepare_cached("SELECT coalesce(max(seq),0) FROM audit_log WHERE tenant=?")?
                    .query_row([scope.tenant], |row| row.get(0))?
            } else {
                c.prepare_cached(
                    "SELECT coalesce(max(seq),0) FROM audit_log WHERE tenant=? AND branch=?",
                )?
                .query_row([scope.tenant, scope.branch], |row| row.get(0))?
            };
            Ok(seq.to_string())
        }
        Watch::Wallet { session } => {
            let digest: [u8; 32] = Sha256::digest(session.as_bytes()).into();
            let version: i64 = c
                .prepare_cached(
                    "SELECT a.revision FROM wallet_accounts a
                JOIN wallet_sessions s ON s.account=a.id WHERE s.digest=? AND s.expires>?
                AND (a.pin_hash IS NOT NULL OR ?)",
                )?
                .query_row(
                    params![digest, auth::now_ms(), wallet::demo_enabled()],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(Error::Unauthorized)?;
            Ok(version.to_string())
        }
        Watch::Store { code, id } => {
            if !valid_id(&code) || id.as_deref().is_some_and(|v| !valid_id(v)) {
                return Err(Error::Invalid);
            }
            // Never expose the timing of private actions or other customers' orders.
            if !catalogs.contains_key(&code) {
                let public = commerce::catalog(c, &code)?.ok_or(Error::NotFound)?;
                catalogs.insert(code.clone(), format!("{:x}", Sha256::digest(public)));
            }
            let mut version = catalogs[&code].clone();
            if let Some(id) = id {
                let order: Option<String> = c
                    .prepare_cached("SELECT body FROM orders WHERE code=? AND id=?")?
                    .query_row([code, id], |r| r.get(0))
                    .optional()?;
                if let Some(body) = order {
                    version.push_str(&format!("{:x}", Sha256::digest(body)));
                }
            }
            Ok(version)
        }
    }
}

pub async fn versions(
    State(db): State<Database>,
    Json(watches): Json<Vec<Watch>>,
) -> Result<Json<Vec<Option<String>>>, Error> {
    if watches.len() > 256 {
        return Err(Error::Invalid);
    }
    db.read
        .run(move |c| {
            let mut catalogs = HashMap::new();
            let mut result = Vec::with_capacity(watches.len());
            for watch in watches {
                result.push(match revision(c, watch, &mut catalogs) {
                    Ok(version) => Some(version),
                    Err(err @ (Error::Busy | Error::Internal)) => return Err(err),
                    Err(_) => None,
                });
            }
            Ok(Json(result))
        })
        .await
}
