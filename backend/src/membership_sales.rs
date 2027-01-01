//! Payments and trials are separate. The accounting import cannot grant
//! rights. A second, explicit operator action verifies one payment at a time.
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
    if !support::platform(scope) || !(membership::sandbox() || membership::commercial_environment())
    {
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
    let mut result = json!({"asOf":now, "importedAt":imported_at, "sales":sales,
        "rates":membership::rates::schedule(c,sandbox)?,
        "reconciliationEnabled": !sandbox && membership::settlements_enabled()});
    if !sandbox {
        let (pending,refunds,off_rate):(i64,i64,i64)=c.prepare_cached(
            "SELECT count(*) FILTER(WHERE p.refunded=0 AND s.id IS NULL AND p.gross=r.gross),
                    count(*) FILTER(WHERE p.refunded>coalesce(s.confirmed_refund,0) AND (p.gross=r.gross OR d.code IS NOT NULL)),
                    count(*) FILTER(WHERE p.gross<>r.gross AND d.code IS NULL)
             FROM membership_payments p JOIN membership_payment_rates b USING(sandbox,reference_digest,plan)
             JOIN membership_rates r USING(sandbox,plan,version)
             LEFT JOIN membership_settlements s USING(sandbox,reference_digest)
             LEFT JOIN site_redemptions d USING(sandbox,reference_digest) WHERE p.sandbox=0")?
            .query_row([],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        result["review"] = json!({"pending":pending,"refunds":refunds,"offRate":off_rate});
    }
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
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Import {
    Batch { payments: Vec<Payment> },
    Verify { reconciliation: Verification },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Payment {
    reference: String,
    tenant: String,
    plan: String,
    day: String,
    gross: i64,
    refunded: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Verification {
    reference: String,
    tenant: String,
    plan: String,
    paid_at: String,
    gross: i64,
    refunded: i64,
    currency: String,
    status: String,
    confirmed: bool,
    coupon: Option<String>,
    rate_version: Option<i64>,
}

pub(super) async fn import(
    State(db): State<Database>,
    Extension(scope): Extension<Scope>,
    RawQuery(query): RawQuery,
    input: Result<Json<Import>, JsonRejection>,
) -> Output {
    authorize(&scope, query)?;
    // Do not return parser diagnostics containing fields from a payment file.
    let payments = match input.map_err(|_| Error::Invalid)?.0 {
        Import::Batch { payments } => payments,
        Import::Verify { reconciliation } => {
            if !membership::settlements_enabled() {
                return Err(Error::Forbidden);
            }
            return db
                .write
                .run(move |c| verify(c, &scope, reconciliation, now_ms()))
                .await;
        }
    };
    validate(&payments, &scope)?;
    // The write worker wraps the entire batch and its audit in one savepoint.
    db.write
        .run(move |c| reconcile(c, &scope, &payments, membership::sandbox()))
        .await
}

fn validate(payments: &[Payment], scope: &Scope) -> Result<(), Error> {
    if !(1..=250).contains(&payments.len()) {
        return Err(Error::Invalid);
    }
    let mut seen = HashSet::new();
    let operators = support::operator_tenants(scope);
    for p in payments {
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
    Ok(())
}

// Live listeners follow their own tenant/branch cursor, not the platform's.
// Do not expose references, amounts or operator identities to the business.
fn notify_business(c: &Connection, tenant: &str, now: i64) -> Result<(), Error> {
    c.prepare_cached(
        "INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
         SELECT tenant,id,'system','system',?,'subscription.changed','membership'
         FROM branches WHERE tenant=?",
    )?
    .execute(params![now, tenant])?;
    Ok(())
}

// Compare every accounting field inside the same write transaction as the
// confirmation. Status and currency are derived from the MXN ledger. Neither
// an amount nor a validity window can be chosen by the operator.
fn verify(c: &Connection, scope: &Scope, input: Verification, now: i64) -> Output {
    if !support::platform(scope) {
        return Err(Error::Forbidden);
    }
    let p = Payment {
        reference: input.reference,
        tenant: input.tenant,
        plan: input.plan,
        day: input.paid_at,
        gross: input.gross,
        refunded: input.refunded,
    };
    validate(std::slice::from_ref(&p), scope)?;
    let status = if p.refunded == 0 { "paid" } else { "refunded" };
    if !input.confirmed
        || input.currency != "MXN"
        || input.status != status
        || input.rate_version.unwrap_or(1) < 1
    {
        return Err(Error::Invalid);
    }
    let digest = Sha256::digest(p.reference.as_bytes());
    // Legacy clients can confirm version 1. Once a new version applies, the
    // operator must explicitly confirm that version for the accounting day.
    let scheduled: (i64, i64) = c
        .prepare_cached(
            "SELECT gross,version FROM membership_rates WHERE sandbox=0 AND plan=? AND effective<=?
         ORDER BY effective DESC LIMIT 1",
        )?
        .query_row(params![p.plan, p.day], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or(Error::Invalid)?;
    // The operator can only reference a published offer. Bind it once to the
    // imported receipt. A retry/refund keeps the original terms after expiry.
    let mut expected = scheduled.0;
    if let Some(code) = input.coupon.as_deref() {
        if p.plan != "Pro" {
            return Err(Error::Invalid);
        }
        let discount:i64=c.query_row("SELECT discount FROM site_campaigns
            WHERE sandbox=0 AND code=?1 AND date(starts/1000,'unixepoch')<=?2 AND date(ends/1000,'unixepoch')>?2
            AND (stopped IS NULL OR date(stopped/1000,'unixepoch')>=?2
              OR EXISTS(SELECT 1 FROM site_redemptions WHERE reference_digest=?3 AND code=?1))",
            params![code,p.day,&digest[..]],|r|r.get(0)).optional()?.ok_or(Error::Invalid)?;
        expected = (expected * (100 - discount) + 50) / 100;
    }
    if p.gross != expected {
        return Err(Error::Invalid);
    }
    if input.rate_version.unwrap_or(1) != scheduled.1 {
        return Err(Error::Conflict);
    }
    let (paid_at, previous, starts, until, checked_refund, months) = c
        .prepare_cached(
            "SELECT unixepoch(p.day)*1000,s.id,s.starts_ms,s.until_ms,s.confirmed_refund,r.months
         FROM membership_payments p
         JOIN membership_payment_rates b USING(sandbox,reference_digest,plan)
         JOIN membership_rates r USING(sandbox,plan,version)
         LEFT JOIN membership_settlements s USING(sandbox,reference_digest)
         WHERE p.sandbox=0 AND p.reference_digest=? AND p.tenant=? AND p.plan=? AND p.day=?
           AND p.gross=? AND p.refunded=? AND unixepoch(p.day)*1000<=? AND b.version=?
           AND EXISTS (SELECT 1 FROM staff WHERE tenant=p.tenant AND role='owner' AND active=1)",
        )?
        .query_row(
            params![
                &digest[..],
                p.tenant,
                p.plan,
                p.day,
                p.gross,
                p.refunded,
                now,
                scheduled.1
            ],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()?
        .ok_or(Error::Conflict)?;

    if let Some(code) = input.coupon.as_deref() {
        if previous.is_none() {
            if c.execute("INSERT OR IGNORE INTO site_redemptions(reference_digest,code,tenant) VALUES(?,?,?)",
               params![&digest[..],code,p.tenant])?!=1 {return Err(Error::Conflict)}
        } else if !c.query_row(
            "SELECT EXISTS(SELECT 1 FROM site_redemptions WHERE reference_digest=? AND code=?)",
            params![&digest[..], code],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Conflict);
        }
    }
    let unchanged = checked_refund == Some(p.refunded);
    let (starts, until) = if previous.is_none() && p.refunded == 0 {
        // Require chronological confirmations. A late import cannot extend
        // a newer payment or retroactively move an already verified term.
        let (latest, expiry) = c
            .prepare_cached("SELECT max(day), max(until_ms) FROM membership_terms WHERE tenant=?")?
            .query_row([&p.tenant], |r| {
                Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<i64>>(1)?))
            })?;
        if latest.is_some_and(|day| day > p.day) {
            return Err(Error::Conflict);
        }
        let start = paid_at.max(expiry.unwrap_or(0));
        (Some(start), Some(membership::term_end(c, start, months)?))
    } else {
        (starts, until)
    };
    if !unchanged {
        let id = if let Some(id) = previous {
            // The import already revoked access. Record the human review of
            // a larger refund without touching the prior or next term.
            let count = c.execute(
                "UPDATE membership_settlements SET confirmed_refund=?1,confirmed_at=?2
                 WHERE id=?3 AND confirmed_refund<?1",
                params![p.refunded, now, id],
            )?;
            if count != 1 {
                return Err(Error::Conflict);
            }
            id
        } else {
            c.execute(
                "INSERT INTO membership_settlements(reference_digest,starts_ms,until_ms,confirmed_refund,confirmed_at)
                 VALUES(?,?,?,?,?)", params![&digest[..],starts,until,p.refunded,now],
            )?;
            c.last_insert_rowid()
        };
        let audit = json!({"id":id, "status":status, "plan":p.plan, "refunded":p.refunded,"rateVersion":scheduled.1});
        scope.audit(c, "membership.verify", &audit.to_string())?;
        if p.refunded == 0 {
            notify_business(c, &p.tenant, now)?;
        }
    }
    let (starts, until) = if p.refunded > 0 {
        (None, None)
    } else {
        (starts, until)
    };
    let active = starts.zip(until).is_some_and(|(a, b)| a <= now && now < b);
    Ok(Json(
        json!({"status":status,"plan":p.plan,"rateVersion":scheduled.1,"starts":starts,"until":until,"active":active,"unchanged":unchanged}),
    ))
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
            // The first refund revokes exactly this term, independently of
            // whether its operator confirmation has been recorded yet.
            if !sandbox
                && refunded == 0
                && c.prepare_cached(
                    "SELECT 1 FROM membership_settlements WHERE sandbox=0 AND reference_digest=? AND confirmed_refund=0",
                )?.exists([&digest[..]])?
            {
                notify_business(c, &p.tenant, now)?;
            }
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
                permissions: None,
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

#[cfg(test)]
#[path = "settlement_tests.rs"]
mod settlement_tests;
