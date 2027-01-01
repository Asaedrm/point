//! Moderation can change the shared projection only. Neither the review API
//! nor its audit records expose a contributor, a branch or inventory fields.
use super::{
    Connection, Error, Result, Scope, Value, json, params, propagation, safe_label, tokens,
};
use crate::{
    auth::{CURRENT, now_ms},
    db::Database,
    support,
};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, RawQuery, State, rejection::JsonRejection},
    routing::post,
};
use rusqlite::OptionalExtension;
use serde::Deserialize;

pub(in crate::sales) fn routes() -> Router<Database> {
    Router::new()
        .route("/platform/catalog", post(list))
        .route("/platform/catalog-review", post(review))
        .route("/platform/catalog-preview", post(preview))
        .layer(DefaultBodyLimit::max(4096))
}

fn authorize(s: &Scope, query: Option<String>) -> Result<()> {
    if !support::platform(s)
        || !CURRENT
            .try_with(|session| session.verified_admin())
            .unwrap_or(false)
    {
        return Err(Error::Forbidden);
    }
    if query.is_some() {
        return Err(Error::Invalid);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    status: String,
    page: u32,
    query: String,
}

fn bounded(value: &str, max: usize) -> bool {
    value.encode_utf16().count() <= max && !value.chars().any(|c| c.is_control() ||
        matches!(c, '\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}'))
}

async fn list(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    RawQuery(query): RawQuery,
    input: std::result::Result<Json<Filter>, JsonRejection>,
) -> Result<Json<Value>> {
    authorize(&s, query)?;
    let f = input.map_err(|_| Error::Invalid)?.0;
    if !matches!(
        f.status.as_str(),
        "pending" | "conflict" | "published" | "rejected"
    ) || f.page > 1_000_000
        || !bounded(&f.query, crate::catalog::PRODUCT_NAME_MAX)
    {
        return Err(Error::Invalid);
    }
    db.storefront
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let result = page(&tx, f)?;
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

fn page(c: &Connection, f: Filter) -> Result<Value> {
    let counts=c.prepare_cached(
        "SELECT count(*) FILTER(WHERE status='pending'),count(*) FILTER(WHERE status='conflict'),
                count(*) FILTER(WHERE status='published'),count(*) FILTER(WHERE status='rejected')
         FROM global_catalog_queue")?.query_row([],|r|Ok(json!({
             "pending":r.get::<_,i64>(0)?, "conflict":r.get::<_,i64>(1)?,
             "published":r.get::<_,i64>(2)?,"rejected":r.get::<_,i64>(3)?
         })))?;
    let q = f.query.trim();
    let digits = if q.bytes().all(|b| b.is_ascii_digit()) {
        q
    } else {
        ""
    };
    let normalized = tokens(q).concat();
    if !q.is_empty() && normalized.is_empty() {
        return Err(Error::Invalid);
    }
    // Match the current public name and the original labels, even if they
    // were superseded by a correction. Only exact GTIN aliases can be reviewed.
    const FILTER: &str = " FROM global_catalog_queue g
      WHERE g.status=?1 AND (?2='' OR instr(g.name_key,?2)>0
        OR (?3<>'' AND instr(g.gtin,?3)>0)
        OR EXISTS(SELECT 1 FROM global_catalog_votes v WHERE v.gtin=g.gtin
            AND (instr(v.name_key,?2)>0 OR instr(v.category_key,?2)>0)))";
    let total = c
        .prepare_cached(&format!("SELECT count(*){FILTER}"))?
        .query_row(params![f.status, normalized, digits], |r| {
            r.get::<_, i64>(0)
        })?;
    let mut stmt = c.prepare_cached(&format!(
        "SELECT g.gtin,g.version,g.status,g.businesses,p.code,coalesce(d.name,p.name),
             coalesce(d.category,p.category),d.action,d.at,d.reason FROM
            (SELECT * {FILTER} ORDER BY g.gtin LIMIT 20 OFFSET ?4) g
         JOIN global_catalog_labels p ON p.product=g.product LEFT JOIN global_catalog_decisions d USING(gtin)
         ORDER BY g.gtin"
    ))?;
    let mut rows = stmt.query(params![f.status, normalized, digits, f.page * 20])?;
    let mut variants = c.prepare_cached(
        "SELECT min(p.code),p.name,p.category,count(*) FROM global_catalog_votes v
         JOIN global_catalog_labels p ON p.product=v.product AND p.tenant=v.tenant WHERE v.gtin=? GROUP BY p.name,p.category
         ORDER BY count(*) DESC,p.name,p.category LIMIT 20",
    )?;
    let mut items = Vec::new();
    while let Some(r) = rows.next()? {
        let gtin: String = r.get(0)?;
        let decision = match r.get::<_, Option<String>>(7)? {
            None => Value::Null,
            Some(action) => {
                json!({"action":action,"at":r.get::<_,i64>(8)?,"reason":r.get::<_,String>(9)?})
            }
        };
        let choices = variants
            .query_map([&gtin], |v| {
                Ok(json!({
                    "code":v.get::<_,String>(0)?, "name":v.get::<_,String>(1)?,
                    "category":v.get::<_,String>(2)?, "businesses":v.get::<_,i64>(3)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        items.push(json!({
            "gtin":gtin,"version":r.get::<_,String>(1)?,"status":r.get::<_,String>(2)?,
            "businesses":r.get::<_,i64>(3)?,"code":r.get::<_,String>(4)?,
            "name":r.get::<_,String>(5)?,"category":r.get::<_,String>(6)?,
            "decision":decision,"variants":choices
        }));
    }
    Ok(json!({"counts":counts,"total":total,"items":items}))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Review {
    Approve {
        gtin: String,
        version: String,
        name: String,
        category: String,
        #[serde(default)]
        reason: String,
    },
    Correct {
        #[serde(default, rename = "sourceName", deserialize_with = "present_name")]
        source: Option<String>,
        gtin: String,
        version: String,
        name: String,
        category: String,
        #[serde(default)]
        reason: String,
    },
    Reject {
        gtin: String,
        version: String,
        reason: String,
    },
}

fn present_name<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

async fn preview(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    RawQuery(query): RawQuery,
    input: std::result::Result<Json<Review>, JsonRejection>,
) -> Result<Json<Value>> {
    authorize(&s, query)?;
    let review = input.map_err(|_| Error::Invalid)?.0;
    db.storefront
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let result = decide(&tx, &s, review, false)?;
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

async fn review(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    RawQuery(query): RawQuery,
    input: std::result::Result<Json<Review>, JsonRejection>,
) -> Result<Json<Value>> {
    authorize(&s, query)?;
    let review = input.map_err(|_| Error::Invalid)?.0;
    // db.write revalidates this session and wraps the version check, decision,
    // publication and audit in the same savepoint.
    db.write
        .run(move |c| decide(c, &s, review, true).map(Json))
        .await
}

fn decide(c: &Connection, s: &Scope, review: Review, apply: bool) -> Result<Value> {
    let source = match &review {
        Review::Approve { name, .. } => Some(name.clone()),
        Review::Correct { source, .. } => source.clone(),
        Review::Reject { .. } => None,
    };
    let (gtin, version, action, name, category, reason) = match review {
        Review::Approve {
            gtin,
            version,
            name,
            category,
            reason,
        } => (gtin, version, "approve", Some(name), Some(category), reason),
        Review::Correct {
            source: _,
            gtin,
            version,
            name,
            category,
            reason,
        } => (gtin, version, "correct", Some(name), Some(category), reason),
        Review::Reject {
            gtin,
            version,
            reason,
        } => (gtin, version, "reject", None, None, reason),
    };
    if gtin.len() != 14
        || !gtin.bytes().all(|b| b.is_ascii_digit())
        || version.len() != 32
        || !version.bytes().all(|b| b.is_ascii_hexdigit())
        || !bounded(&reason, 300)
        || (action == "reject" && reason.trim().is_empty())
    {
        return Err(Error::Invalid);
    }
    let businesses: i64 = c
        .prepare_cached("SELECT businesses FROM global_catalog_queue WHERE gtin=? AND version=?")?
        .query_row(params![gtin, version], |r| r.get(0))
        .optional()?
        .ok_or(Error::Conflict)?;
    for (field, max) in [
        (&name, crate::catalog::PRODUCT_NAME_MAX),
        (&category, 100),
        (&source, crate::catalog::PRODUCT_NAME_MAX),
    ] {
        if let Some(field) = field
            && (!bounded(field, max) || field.trim() != field || !safe_label(field))
        {
            return Err(Error::Invalid);
        }
    }
    if action=="correct" && let Some(ref src)=source && !c.prepare_cached(
        "SELECT 1 FROM global_catalog_votes v JOIN global_catalog_labels l ON l.product=v.product AND l.tenant=v.tenant
        WHERE v.gtin=?1 AND l.name=?2
        UNION ALL SELECT 1 FROM global_catalog_decisions WHERE gtin=?1 AND name=?2"
    )?.exists(params![gtin,src])? {return Err(Error::Invalid);}
    if action == "approve"
        && !c
            .prepare_cached(
                "SELECT 1 FROM global_catalog_votes v JOIN global_catalog_labels p ON p.product=v.product AND p.tenant=v.tenant
         WHERE v.gtin=? AND p.name=? AND p.category=?",
            )?
            .exists(params![gtin, name, category])?
    {
        return Err(Error::Invalid);
    }
    if !apply {
        let counts = if businesses >= 2
            && let (Some(target), Some(source)) = (&name, &source)
        {
            propagation::Correction {
                gtin: &gtin,
                target,
                source,
                typo: action == "correct",
            }
            .preview(c)?
        } else {
            propagation::Counts::default()
        };
        return Ok(json!({"updated":counts.updated,"deferred":counts.deferred}));
    }
    let key = name.as_deref().map(|v| tokens(v).concat());
    c.execute("DELETE FROM global_catalog_decisions WHERE gtin=?", [&gtin])?;
    c.execute(
        "INSERT INTO global_catalog_decisions(gtin,action,name,category,name_key,actor,at,reason)
                 VALUES(?,?,?,?,?,?,?,?)",
        params![
            gtin,
            action,
            name,
            category,
            key,
            s.user,
            now_ms(),
            reason.trim()
        ],
    )?;
    if action != "reject" {
        c.execute(
            "INSERT INTO global_catalog_basis SELECT DISTINCT gtin,name_key,category_key
                   FROM global_catalog_votes WHERE gtin=?",
            [&gtin],
        )?;
    }
    if let Some(ref category) = category {
        c.execute(
            "INSERT INTO global_catalog_propagation(gtin,source_name,category_key) VALUES(?,?,?)",
            params![gtin, source, tokens(category).concat()],
        )?;
    }
    c.execute("INSERT INTO global_catalog_refresh VALUES(?)", [&gtin])?;
    let counts = propagation::publish(c, &gtin, None)?;
    s.audit(c, &format!("catalog.{action}"), &gtin)?;
    let status: String = c
        .query_row(
            "SELECT status FROM global_catalog_queue WHERE gtin=?",
            [gtin],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::Conflict)?;
    Ok(json!({"status":status,"updated":counts.updated,"deferred":counts.deferred}))
}
