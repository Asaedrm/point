//! A privileged principal is an explicit server-side assignment. A tenant
//! identifier, email, username, customer plan or client flag cannot grant it.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
};
use axum::{Extension, Json, Router, extract::State, routing::post};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

type Output = Result<Json<Value>, Error>;

pub fn reserved(tenant: &str, user: &str) -> bool {
    if cfg!(test) {
        return tenant == "platform" && user == "admin";
    }
    std::env::var("POINT_SUPER_ADMIN").is_ok_and(|assigned| {
        !tenant.is_empty()
            && user.len() == 32
            && user.bytes().all(|v| v.is_ascii_hexdigit())
            && assigned == format!("{tenant}/{user}")
    })
}

pub fn platform(s: &Scope) -> bool {
    s.role == "owner" && reserved(&s.tenant, &s.user)
}

fn operator(s: &Scope) -> Result<(), Error> {
    if !platform(s) {
        return Err(Error::Forbidden);
    }
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/support/create", post(create))
        .route("/support/cases", post(cases))
        .route("/support/thread", post(thread))
        .route("/support/reply", post(reply))
        .route("/support/businesses", post(businesses))
        .route("/support/inspect", post(inspect))
}

fn validate(text: &str, min: usize, max: usize) -> Result<(), Error> {
    if text.len() > max * 4
        || text.chars().count() > max
        || text.trim().chars().count() < min
        || text.chars().any(|ch| ch.is_control() && ch != '\n')
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

// Reject likely card numbers and long tokens instead of putting them in a case.
fn safe_message(text: &str, min: usize, max: usize) -> Result<(), Error> {
    validate(text, min, max)?;
    let mut digits = 0;
    let mut word = 0;
    for ch in text.chars() {
        if ch.is_ascii_digit() {
            digits += 1;
        } else if ch != '-' && !ch.is_whitespace() {
            digits = 0;
        }
        word = if ch.is_ascii_alphanumeric() {
            word + 1
        } else {
            0
        };
        if digits >= 13 || word >= 40 {
            return Err(Error::Invalid);
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ticket {
    request_id: Uuid,
    branch: String,
    subject: String,
    category: String,
    priority: String,
    message: String,
}

fn throttle(c: &Connection, s: &Scope, now: i64) -> Result<(), Error> {
    let count: i64 = c.query_row(
        "SELECT count(*) FROM support_messages WHERE actor_tenant=? AND actor_id=? AND at>?",
        params![s.tenant, s.user, now - 60_000],
        |row| row.get(0),
    )?;
    if count >= if platform(s) { 40 } else { 8 } {
        return Err(Error::Limited);
    }
    Ok(())
}

fn room_for_case(c: &Connection, tenant: &str) -> Result<(), Error> {
    if c.prepare_cached(
        "SELECT 1 FROM support_cases WHERE tenant=? AND state<>'resolved' LIMIT 1 OFFSET 24",
    )?
    .exists([tenant])?
    {
        return Err(Error::Full);
    }
    Ok(())
}

// A timeout and a retry must not leave two cases or duplicate a reply.
// Reusing a request for different content is a conflict.
fn previous(
    c: &Connection,
    s: &Scope,
    request: Uuid,
    message: &str,
    sender: &str,
) -> Result<Option<String>, Error> {
    let found: Option<(String, bool)> = c
        .query_row(
            "SELECT case_id,message=?4 AND sender=?5 FROM support_messages
         WHERE actor_tenant=?1 AND actor_id=?2 AND request_id=?3",
            params![
                s.tenant,
                s.user,
                request.simple().to_string(),
                message,
                sender
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match found {
        Some((id, true)) => Ok(Some(id)),
        Some(_) => Err(Error::Conflict),
        None => Ok(None),
    }
}

async fn create(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Ticket>,
) -> Output {
    s.require_owner()?;
    if platform(&s) {
        return Err(Error::Forbidden);
    }
    safe_message(&v.subject, 4, 100)?;
    safe_message(&v.message, 8, 1600)?;
    validate(&v.branch, 1, 64)?;
    if !matches!(
        v.category.as_str(),
        "access" | "pos" | "stock" | "store" | "plan" | "other"
    ) || !matches!(v.priority.as_str(), "normal" | "blocked")
    {
        return Err(Error::Invalid);
    }
    db.write.run(move|c|{
        let now=now_ms();
        let id=v.request_id.simple().to_string();
        if let Some(prior)=previous(c,&s,v.request_id,&v.message,"merchant")? {
            if !c.prepare_cached("SELECT 1 FROM support_cases WHERE id=? AND tenant=? AND branch=? AND category=? AND subject=? AND priority=?")?
                .exists(params![prior,s.tenant,v.branch,v.category,v.subject.trim(),v.priority])? || prior!=id {
                return Err(Error::Conflict);
            }
            return Ok(Json(json!({"id":prior})));
        }
        throttle(c,&s,now)?;
        if !c.prepare_cached("SELECT 1 FROM branches WHERE tenant=? AND id=?")?.exists([&s.tenant,&v.branch])? {
            return Err(Error::NotFound);
        }
        room_for_case(c,&s.tenant)?;
        if c.execute("INSERT INTO support_cases VALUES(?,?,?,?,?,?,'open',1,?,?) ON CONFLICT(id) DO NOTHING",
            params![id,s.tenant,v.branch,v.category,v.subject.trim(),v.priority,now,now])?!=1 {return Err(Error::Conflict)}
        c.execute("INSERT INTO support_messages(case_id,actor_tenant,actor_id,request_id,sender,message,state,at)
            VALUES(?,?,?,?,'merchant',?,'open',?)",params![id,s.tenant,s.user,id,v.message,now])?;
        s.audit(c,"support.create",&id)?;
        Ok(Json(json!({"id":id})))
    }).await
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    state: String,
    tenant: String,
    offset: i64,
}

fn summary(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":r.get::<_,String>(0)?,"tenant":r.get::<_,String>(1)?,"branch":r.get::<_,String>(2)?,
        "category":r.get::<_,String>(3)?,"subject":r.get::<_,String>(4)?,"priority":r.get::<_,String>(5)?,
        "state":r.get::<_,String>(6)?,"version":r.get::<_,i64>(7)?,"created":r.get::<_,i64>(8)?,"updated":r.get::<_,i64>(9)?}),
    )
}

async fn cases(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Filter>,
) -> Output {
    s.require_owner()?;
    let global = platform(&s);
    if !global && !v.tenant.is_empty() {
        return Err(Error::Forbidden);
    }
    if !matches!(v.state.as_str(), "" | "open" | "waiting" | "resolved")
        || !(0..=100_000).contains(&v.offset)
        || v.tenant.len() > 64
    {
        return Err(Error::Invalid);
    }
    db.read.run(move|c|{
        let tenant=if global {v.tenant}else{s.tenant};
        let mut rows=c.prepare_cached("SELECT t.id,t.tenant,b.name,t.category,t.subject,t.priority,t.state,t.version,t.created,t.updated
          FROM support_cases t JOIN branches b ON b.tenant=t.tenant AND b.id=t.branch
          WHERE (?1='' OR t.tenant=?1) AND (?2='' OR t.state=?2)
          ORDER BY t.state='resolved',t.priority='blocked' DESC,t.updated DESC,t.id LIMIT 26 OFFSET ?3")?
          .query_map(params![tenant,v.state,v.offset],summary)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=rows.len()>25;
        rows.truncate(25);
        Ok(Json(json!({"rows":rows,"more":more})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Thread {
    id: String,
    #[serde(default)]
    before: i64,
}

async fn thread(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Thread>,
) -> Output {
    s.require_owner()?;
    let global = platform(&s);
    if v.id.len() != 32 || v.before < 0 {
        return Err(Error::Invalid);
    }
    db.write.run(move|c|{
        let case=c.query_row("SELECT t.id,t.tenant,b.name,t.category,t.subject,t.priority,t.state,t.version,t.created,t.updated
            FROM support_cases t JOIN branches b ON b.tenant=t.tenant AND b.id=t.branch
            WHERE t.id=?1 AND (t.tenant=?2 OR ?3)",params![v.id,s.tenant,global],summary)
            .optional()?.ok_or(Error::NotFound)?;
        let mut messages=c.prepare_cached("SELECT seq,sender,message,state,at FROM support_messages
            WHERE case_id=?1 AND (sender<>'internal' OR ?2) AND (?3=0 OR seq<?3) ORDER BY seq DESC LIMIT 41")?
            .query_map(params![v.id,global,v.before],|r|Ok(json!({"seq":r.get::<_,i64>(0)?,"sender":r.get::<_,String>(1)?,
                "message":r.get::<_,String>(2)?,"state":r.get::<_,String>(3)?,"at":r.get::<_,i64>(4)?})))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let more=messages.len()>40;
        messages.truncate(40);
        messages.reverse();
        if global {s.audit(c,"support.read",&v.id)?;}
        Ok(Json(json!({"case":case,"messages":messages,"more":more})))
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reply {
    id: String,
    version: i64,
    request_id: Uuid,
    message: String,
    state: String,
    #[serde(default)]
    internal: bool,
}
async fn reply(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Reply>,
) -> Output {
    s.require_owner()?;
    let global = platform(&s);
    if !global && (v.internal || v.state != "open") {
        return Err(Error::Forbidden);
    }
    if !matches!(v.state.as_str(), "open" | "waiting" | "resolved")
        || v.id.len() != 32
        || v.version <= 0
    {
        return Err(Error::Invalid);
    }
    safe_message(&v.message, 2, 1600)?;
    let sender = if v.internal {
        "internal"
    } else if global {
        "support"
    } else {
        "merchant"
    };
    db.write.run(move|c|{
        let now=now_ms();
        let (state,version,tenant):(String,i64,String)=c.query_row("SELECT state,version,tenant FROM support_cases WHERE id=? AND (tenant=? OR ?)",
            params![v.id,s.tenant,global],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or(Error::NotFound)?;
        let request=v.request_id.simple().to_string();
        if let Some(prior)=previous(c,&s,v.request_id,&v.message,sender)? {
            if prior!=v.id || prior==request || !c.prepare_cached(
                "SELECT 1 FROM support_messages WHERE actor_tenant=? AND actor_id=? AND request_id=? AND state=?")?
                .exists(params![s.tenant,s.user,request,v.state])? {return Err(Error::Conflict)}
            return Ok(Json(json!({"id":prior})));
        }
        if version!=v.version || (v.internal && state!=v.state) {return Err(Error::Conflict)}
        if state=="resolved" && v.state!="resolved" {room_for_case(c,&tenant)?;}
        throttle(c,&s,now)?;
        c.execute("INSERT INTO support_messages(case_id,actor_tenant,actor_id,request_id,sender,message,state,at)
             VALUES(?,?,?,?,?,?,?,?)",params![v.id,s.tenant,s.user,request,sender,v.message,v.state,now])?;
        if !v.internal {
            c.execute("UPDATE support_cases SET state=?,version=version+1,updated=? WHERE id=?",params![v.state,now,v.id])?;
        }
        s.audit(c,if v.internal{"support.note"}else{"support.reply"},&v.id)?;
        Ok(Json(json!({"id":v.id})))
    }).await
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Directory {
    search: String,
    after: String,
}
async fn businesses(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Directory>,
) -> Output {
    operator(&s)?;
    if v.search.len() > 64 || v.after.len() > 64 {
        return Err(Error::Invalid);
    }
    db.read.run(move |c|{
        let mut rows=c.prepare_cached("SELECT b.tenant,count(*),
           (SELECT count(*) FROM support_cases t WHERE t.tenant=b.tenant AND state<>'resolved'),
           (SELECT at FROM audit_log a WHERE a.tenant=b.tenant ORDER BY seq DESC LIMIT 1)
           FROM branches b WHERE b.tenant>?1 AND instr(b.tenant,lower(?2))>0 AND b.tenant<>?3
           GROUP BY b.tenant ORDER BY b.tenant LIMIT 26")?
           .query_map(params![v.after,v.search.trim(),s.tenant],|r|Ok(json!({"tenant":r.get::<_,String>(0)?,
              "branches":r.get::<_,i64>(1)?,"pending":r.get::<_,i64>(2)?,"last":r.get::<_,Option<i64>>(3)?})))?
          .collect::<rusqlite::Result<Vec<_>>>()?;
        let more=rows.len()>25;
        rows.truncate(25);
        Ok(Json(json!({"rows":rows,"more":more})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inspection {
    tenant: String,
    reason: String,
    #[serde(default)]
    after: String,
}

async fn inspect(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Inspection>,
) -> Output {
    operator(&s)?;
    validate(&v.tenant, 3, 64)?;
    if v.tenant == s.tenant
        || !v
            .tenant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-@.".contains(&b))
        || v.after.len() > 64
        || !matches!(v.reason.as_str(), "incident" | "contact" | "review")
    {
        return Err(Error::Invalid);
    }
    // All cross-business diagnostics are aggregate-only. No tickets, login
    // names, IP addresses, contact details, balances or device tokens.
    let target = format!("{}/{}", v.tenant, v.reason);
    db.write
        .run(move |c| s.audit(c, "support.inspect", &target))
        .await?;
    db.read.run(move|c|{
        let now=now_ms();
        if !c.prepare_cached("SELECT 1 FROM branches WHERE tenant=?")?.exists([&v.tenant])? {return Err(Error::NotFound)}
        let (staff,blocked):(i64,i64)=c.query_row(
            "SELECT count(*),count(*) FILTER(WHERE attempts>=6 AND window_start>?) FROM staff WHERE tenant=? AND active=1",
            params![now-60_000,v.tenant],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let (plan,until)=crate::membership::tenant_plan(c,&v.tenant,now)?;
        let mut branches=c.prepare_cached(
          "SELECT b.id,b.name,
           EXISTS(SELECT 1 FROM branch_publications p JOIN branch_settings cfg ON cfg.tenant=p.tenant AND cfg.branch=p.branch
                  JOIN shop_profiles f ON f.code=p.code
                  WHERE p.tenant=b.tenant AND p.branch=b.id AND cfg.settings->>'open'=1
                  AND f.published=1 AND f.suspended=0 AND NOT EXISTS (
                    SELECT 1 FROM pos_lan l WHERE l.tenant=b.tenant AND l.branch=b.id AND l.closed IS NULL)),
           (SELECT count(*) FROM pos_tills t WHERE t.tenant=b.tenant AND t.branch=b.id AND open<>0),
           (SELECT count(*) FROM pos_products p WHERE p.tenant=b.tenant AND p.branch=b.id AND archived=0),
           (SELECT count(*) FROM pos_products p WHERE p.tenant=b.tenant AND p.branch=b.id AND archived=0 AND stock<=min),
           (SELECT count(*) FROM orders o JOIN branch_publications bp ON bp.code=o.code WHERE bp.tenant=b.tenant AND bp.branch=b.id AND o.status NOT IN ('Entregado','Cancelado')),
           (SELECT opened FROM pos_lan l WHERE l.tenant=b.tenant AND l.branch=b.id AND closed IS NULL),
           (SELECT at FROM pos_sales t WHERE t.tenant=b.tenant AND t.branch=b.id ORDER BY id DESC LIMIT 1),
           (SELECT count(*) FROM mp_test_orders m WHERE m.tenant=b.tenant AND m.branch=b.id AND m.used=0),
           (SELECT count(*) FROM pos_approvals a WHERE a.tenant=b.tenant AND a.branch=b.id AND a.status='Pendiente')
           FROM branches b WHERE b.tenant=?1 AND b.id>?2 ORDER BY b.id LIMIT 21")?
          .query_map(params![v.tenant,v.after],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,
            "published":plan=="Plus" && r.get::<_,bool>(2)?,"tills":r.get::<_,i64>(3)?,"items":r.get::<_,i64>(4)?,"low":r.get::<_,i64>(5)?,
            "orders":r.get::<_,i64>(6)?,"lan":r.get::<_,Option<i64>>(7)?,"lastSale":r.get::<_,Option<i64>>(8)?,
            "payments":r.get::<_,i64>(9)?,"returns":r.get::<_,i64>(10)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=branches.len()>20;
        branches.truncate(20);
        let events=c.prepare_cached("SELECT at,action FROM audit_log WHERE tenant=? ORDER BY seq DESC LIMIT 15")?
           .query_map([&v.tenant],|r|Ok(json!({"at":r.get::<_,i64>(0)?,"action":r.get::<_,String>(1)?})))?
           .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"tenant":v.tenant,"plan":plan,"until":until,"staff":staff,"blocked":blocked,
            "branches":branches,"more":more,"events":events,"at":now})))
    }).await
}

#[cfg(test)]
#[path = "support_tests.rs"]
mod tests;
