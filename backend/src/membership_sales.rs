//! Reconciled membership payments are independent of POS tickets, simulated
//! activations and subscription permissions. Only daily totals leave the API.
use super::{host::Output, platform::MERCHANTS};
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    membership, support,
};
use axum::{
    Extension, Json,
    extract::{RawQuery, State, rejection::JsonRejection},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

fn authorize(scope: &Scope, query: Option<String>) -> Result<(), Error> {
    if !support::platform(scope) {
        return Err(Error::Forbidden);
    }
    if query.is_some() {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(super) async fn report(
    State(db): State<Database>,
    Extension(scope): Extension<Scope>,
    RawQuery(query): RawQuery,
) -> Output {
    authorize(&scope, query)?;
    db.storefront
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let result = totals(&tx, &scope, membership::sandbox())?;
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

fn totals(c: &Connection, scope: &Scope, sandbox: bool) -> Result<Value, Error> {
    let now = now_ms();
    // Keep historical revenue even if a merchant later closes. Cumulative
    // refunds always adjust the original UTC payment date.
    let mut imported_at = None;
    let sales = c
        .prepare_cached(
            "SELECT day,plan,count(*),sum(gross),sum(refunded),max(imported_at)
             FROM membership_payments WHERE sandbox=? GROUP BY day,plan ORDER BY day,plan",
        )?
        .query_map([sandbox], |r| {
            imported_at = imported_at.max(Some(r.get::<_, i64>(5)?));
            Ok(json!({
                "day":r.get::<_,String>(0)?, "plan":r.get::<_,String>(1)?,
                "payments":r.get::<_,i64>(2)?, "gross":r.get::<_,i64>(3)?,
                "refunded":r.get::<_,i64>(4)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut result = json!({"asOf":now, "importedAt":imported_at, "sales":sales});
    if sandbox {
        let excluded = serde_json::to_string(&support::operator_tenants(scope))?;
        let trials = c
            .prepare_cached(&format!(
                "{MERCHANTS}
                 SELECT date(at/1000,'unixepoch') day,plan,count(*),sum(due),count(code)
                 FROM trial_activations JOIN merchants USING(tenant)
                 WHERE at BETWEEN 0 AND ?2 AND plan IN ('Pro','Plus')
                 GROUP BY day,plan ORDER BY day,plan"
            ))?
            .query_map(params![excluded, now], |r| {
                Ok(json!({
                    "day":r.get::<_,String>(0)?, "plan":r.get::<_,String>(1)?,
                    "activations":r.get::<_,i64>(2)?, "due":r.get::<_,i64>(3)?,
                    "coupons":r.get::<_,i64>(4)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        result["trials"] = Value::Array(trials);
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Import {
    payments: Vec<Payment>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Payment {
    reference: String,
    tenant: String,
    plan: String,
    day: String,
    gross: i64,
    refunded: i64,
}

pub(super) async fn import(
    State(db): State<Database>,
    Extension(scope): Extension<Scope>,
    RawQuery(query): RawQuery,
    input: Result<Json<Import>, JsonRejection>,
) -> Output {
    authorize(&scope, query)?;
    // Do not return parser diagnostics containing fields from a payment file.
    let Json(Import { payments }) = input.map_err(|_| Error::Invalid)?;
    if !(1..=250).contains(&payments.len()) {
        return Err(Error::Invalid);
    }
    let mut seen = HashSet::new();
    let operators = support::operator_tenants(&scope);
    for p in &payments {
        if !(1..=128).contains(&p.reference.len())
            || !p
                .reference
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-:/".contains(&b))
            || !seen.insert(&p.reference)
            || !(1..=64).contains(&p.tenant.len())
            || !p
                .tenant
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
            || operators.contains(&p.tenant)
            || !matches!(p.plan.as_str(), "Pro" | "Plus")
            || p.day.len() != 10
            || !(1..=100_000_000).contains(&p.gross)
            || !(0..=p.gross).contains(&p.refunded)
        {
            return Err(Error::Invalid);
        }
    }
    // The write worker wraps the entire batch and its audit in one savepoint.
    db.write
        .run(move |c| reconcile(c, &scope, &payments, membership::sandbox()))
        .await
}

// Only the server selects the partition. Retries and refunds are scoped to it,
// even when a provider uses the same references in both environments.
fn reconcile(c: &Connection, scope: &Scope, payments: &[Payment], sandbox: bool) -> Output {
    let now = now_ms();
    let (mut inserted, mut updated, mut unchanged) = (0, 0, 0);
    let mut valid_date = c.prepare_cached(
        "SELECT 1 WHERE date(?1,'+0 days')=?1 AND ?1 BETWEEN '1970-01-01' AND date(?2/1000,'unixepoch')",
    )?;
    let mut merchant =
        c.prepare_cached("SELECT 1 FROM staff WHERE tenant=? AND role='owner' AND active=1")?;
    let mut previous = c.prepare_cached(
        "SELECT tenant=?3 AND plan=?4 AND day=?5 AND gross=?6,refunded
         FROM membership_payments WHERE sandbox=?1 AND reference_digest=?2",
    )?;
    for p in payments {
        if !valid_date.exists(params![p.day, now])? {
            return Err(Error::Invalid);
        }
        // The reference is needed for matching only, never for display or audit.
        let digest = Sha256::digest(p.reference.as_bytes());
        let prior = previous
            .query_row(
                params![sandbox, &digest[..], p.tenant, p.plan, p.day, p.gross],
                |r| Ok((r.get::<_, bool>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?;
        if let Some((same_payment, refunded)) = prior {
            if !same_payment || p.refunded < refunded {
                return Err(Error::Conflict);
            }
            if p.refunded == refunded {
                unchanged += 1;
                continue;
            }
            c.prepare_cached(
                "UPDATE membership_payments SET refunded=?, imported_at=?
                 WHERE sandbox=? AND reference_digest=?",
            )?
            .execute(params![p.refunded, now, sandbox, &digest[..]])?;
            updated += 1;
        } else {
            if !merchant.exists([&p.tenant])? {
                return Err(Error::Invalid);
            }
            c.prepare_cached(
                "INSERT INTO membership_payments
                 (sandbox,reference_digest,tenant,plan,day,gross,refunded,imported_at)
                 VALUES(?,?,?,?,?,?,?,?)",
            )?
            .execute(params![
                sandbox,
                &digest[..],
                p.tenant,
                p.plan,
                p.day,
                p.gross,
                p.refunded,
                now
            ])?;
            inserted += 1;
        }
    }
    let result = json!({"inserted":inserted,"updated":updated,"unchanged":unchanged});
    let audit = json!({"sandbox":sandbox,"counts":result});
    scope.audit(c, "membership.import", &audit.to_string())?;
    Ok(Json(result))
}

#[cfg(test)]
#[tokio::test]
async fn membership_sales_separate_imports_and_refunds_when_changing_server_mode() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("payments.sqlite")).unwrap();
    db.write
        .run(|c| {
            c.execute_batch(
                "INSERT INTO branches(tenant,id,name) VALUES('shop','a','Centro');
                 INSERT INTO staff(tenant,id,branch,login,name,role,hash)
                 VALUES('shop','admin','a','owner','Dueño','owner','');",
            )?;
            let scope = Scope {
                tenant: "platform".into(),
                branch: "main".into(),
                user: "admin".into(),
                role: "owner".into(),
            };
            let save = |sandbox, gross, refunded| {
                let payment = Payment {
                    reference: "shared".into(),
                    tenant: "shop".into(),
                    day: "2024-01-01".into(),
                    plan: "Pro".into(),
                    gross,
                    refunded,
                };
                reconcile(c, &scope, &[payment], sandbox).map(|Json(v)| v)
            };
            assert_eq!(save(true, 7900, 0)?["inserted"], 1);
            let empty = totals(c, &scope, false)?;
            assert!(empty["importedAt"].is_null());
            assert_eq!(empty["sales"], json!([]));
            assert!(empty.get("trials").is_none());

            assert_eq!(save(false, 6500, 0)?["inserted"], 1);
            assert_eq!(save(true, 7900, 3000)?["updated"], 1);
            assert_eq!(save(false, 6500, 500)?["updated"], 1);
            for (sandbox, gross, refunded) in [(true, 7900, 3000), (false, 6500, 500)] {
                assert_eq!(save(sandbox, gross, refunded)?["unchanged"], 1);
                let report = totals(c, &scope, sandbox)?;
                assert_eq!(report.get("trials").is_some(), sandbox);
                assert_eq!(report["sales"], json!([{
                    "day":"2024-01-01","plan":"Pro","payments":1,"gross":gross,"refunded":refunded
                }]));
            }
            Ok(())
        })
        .await
        .unwrap();
}
