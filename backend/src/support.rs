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

fn platform_account(tenant: &str, user: &str) -> bool {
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
    s.role == "owner" && platform_account(&s.tenant, &s.user)
}

pub(crate) fn platform_identity() -> Option<(String, String)> {
    let assigned = if cfg!(test) {
        "platform/admin".to_owned()
    } else {
        std::env::var("POINT_SUPER_ADMIN").ok()?
    };
    let (tenant, user) = assigned.split_once('/')?;
    platform_account(tenant, user).then(|| (tenant.to_owned(), user.to_owned()))
}

fn listed_agent(list: &str, tenant: &str, user: &str) -> bool {
    (3..=64).contains(&tenant.len())
        && tenant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-@.".contains(&b))
        && user.len() == 32
        && user.bytes().all(|b| b.is_ascii_hexdigit())
        && list
            .split(',')
            .any(|pair| pair.trim().split_once('/') == Some((tenant, user)))
}

fn agents() -> String {
    if cfg!(test) {
        return "platform/11111111111111111111111111111111,platform/22222222222222222222222222222222".into();
    }
    std::env::var("POINT_SUPPORT_AGENTS").unwrap_or_default()
}

// Protect configured principals against reassignment even when a role is misconfigured.
pub fn reserved(tenant: &str, user: &str) -> bool {
    platform_account(tenant, user) || listed_agent(&agents(), tenant, user)
}

// Dedicated operator accounts aren't merchant signups, even if several owners
// share their organization. Only the authenticated platform account calls this.
pub(crate) fn operator_tenants(platform: &Scope) -> Vec<String> {
    let mut tenants = vec![platform.tenant.clone()];
    for pair in agents().split(',') {
        if let Some((tenant, user)) = pair.trim().split_once('/')
            && listed_agent(pair, tenant, user)
        {
            tenants.push(tenant.to_owned());
        }
    }
    tenants
}

pub fn can_support(s: &Scope) -> bool {
    // Retired agents stay reserved, but are no longer allowed into either portal.
    platform(s)
}

fn operator(s: &Scope) -> Result<(), Error> {
    if !can_support(s) {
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
        .route("/support/triage", post(triage))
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

fn category(key: &str) -> bool {
    matches!(
        key,
        "access"
            | "pos"
            | "payments"
            | "returns"
            | "stock"
            | "labels"
            | "bulk"
            | "purchases"
            | "store"
            | "orders"
            | "wallet"
            | "benefits"
            | "sales"
            | "staff"
            | "devices"
            | "sync"
            | "reports"
            | "plan"
            | "other"
    )
}

// Retiring support agents must not strand a conversation. Retain all previous
// routing events, append an audited claim and never change the public version.
pub(crate) fn recover_assignments(c: &Connection) -> rusqlite::Result<()> {
    let Some((tenant, user)) = platform_identity() else {
        return Ok(());
    };
    let (tenant, user) = (tenant.as_str(), user.as_str());
    let Some(branch) = c
        .query_row(
            "SELECT branch FROM staff WHERE tenant=? AND id=? AND active=1 AND role='owner'",
            [tenant, user],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    else {
        return Ok(());
    };
    let pending = c
        .prepare(
            "SELECT id, revision, version FROM support_inbox
         WHERE action='claim' AND state!='resolved' AND (actor_tenant<>? OR actor_id<>?)",
        )?
        .query_map([tenant, user], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, rev, version) in pending {
        let table = tables(&id);
        let now = now_ms();
        c.execute(&format!("INSERT INTO {table}_routing(case_id,revision,version,actor_tenant,actor_id,request_id,action,at)
            VALUES(?,?,?,?,?,?,'claim',?)"), params![id,rev+1,version,tenant,user,Uuid::new_v4().simple().to_string(),now])?;
        c.execute("INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity) VALUES(?,?,?,'owner',?,'support.reassign',?)",
            params![tenant,branch,user,now,id])?;
    }
    Ok(())
}

// The two portals authenticate differently. Both use exactly the same
// permission predicate for a list, badge, thread or reply.
enum Caller {
    Staff(Scope),
    Wallet(String),
}
enum Viewer {
    Staff(Scope),
    Buyer(String),
}

impl Caller {
    fn resolve(self, c: &Connection) -> Result<Viewer, Error> {
        match self {
            Self::Staff(s) => {
                if !matches!(s.role.as_str(), "owner" | "manager" | "cashier")
                    || reserved(&s.tenant, &s.user) && !platform(&s)
                {
                    return Err(Error::Forbidden);
                }
                Ok(Viewer::Staff(s))
            }
            Self::Wallet(session) => Ok(Viewer::Buyer(
                crate::wallet::support_account(c, &session)?.to_string(),
            )),
        }
    }
}

impl Viewer {
    fn global(&self) -> bool {
        matches!(self,Self::Staff(s) if platform(s))
    }
    fn tenant(&self) -> &str {
        match self {
            Self::Staff(s) => &s.tenant,
            Self::Buyer(_) => "",
        }
    }
    fn user(&self) -> &str {
        match self {
            Self::Staff(s) => &s.user,
            Self::Buyer(account) => account,
        }
    }
    fn branch(&self) -> &str {
        match self {
            Self::Staff(s) => &s.branch,
            Self::Buyer(_) => "",
        }
    }
    fn predicate(&self) -> &'static str {
        match self {
            Self::Buyer(_) => "channel='wallet' AND account=CAST(?2 AS INTEGER)",
            Self::Staff(s) if platform(s) => "(?1='' OR tenant=?1) AND (?4='' OR channel=?4)",
            Self::Staff(s) if s.role == "owner" => "channel='merchant' AND tenant=?1",
            Self::Staff(_) => "channel='merchant' AND tenant=?1 AND author=?2 AND branch=?3",
        }
    }
    fn audit(&self, c: &Connection, action: &str, id: &str) -> Result<(), Error> {
        if let Self::Staff(s) = self {
            s.audit(c, action, id)?;
        }
        Ok(())
    }
    fn throttle(&self, c: &Connection, now: i64) -> Result<(), Error> {
        let count:i64=c.query_row(
            "SELECT (SELECT count(*) FROM support_messages WHERE actor_tenant=?1 AND actor_id=?2 AND at>?3)
                  + (SELECT count(*) FROM support_routing WHERE actor_tenant=?1 AND actor_id=?2 AND at>?3)
                  + (SELECT count(*) FROM wallet_support_messages WHERE actor_tenant=?1 AND actor_id=?2 AND at>?3)
                  + (SELECT count(*) FROM wallet_support_routing WHERE actor_tenant=?1 AND actor_id=?2 AND at>?3)",
            params![self.tenant(),self.user(),now-60_000], |r|r.get(0))?;
        if count >= if self.global() { 40 } else { 8 } {
            return Err(Error::Limited);
        }
        Ok(())
    }
    fn unread(&self, c: &Connection) -> Result<i64, Error> {
        if self.global() {
            return Ok(0);
        }
        let allowed = self.predicate();
        Ok(c.prepare_cached(&format!(
            "SELECT count(*) FROM support_inbox i WHERE {allowed}
             AND last_reply>coalesce((SELECT last_reply FROM support_seen WHERE case_id=i.id AND reader=?2),0)
             AND ?3 IS NOT NULL"
        ))?.query_row(params![self.tenant(),self.user(),self.branch()], |r|r.get(0))?)
    }
    fn ticket(&self, c: &Connection, id: &str, channel: &str) -> Result<Value, Error> {
        if id.len() != 32 && id.len() != 33 {
            return Err(Error::Invalid);
        }
        if !channel.is_empty() && channel != channel_of(id) {
            return Err(Error::NotFound);
        }
        let allowed = self.predicate();
        let now = now_ms();
        c.prepare_cached(&format!(
            "SELECT *,0 AS unread FROM support_inbox WHERE {allowed} AND id=?5"
        ))?
        .query_row(
            params![
                if self.global() { "" } else { self.tenant() },
                self.user(),
                self.branch(),
                channel,
                id
            ],
            |r| summary(r, self, now),
        )
        .optional()?
        .ok_or(Error::NotFound)
    }
}

// Both identifiers and stored messages remain channel-specific. SQL names are
// fixed constants. No identifier or table name is interpolated from payloads.
fn tables(id: &str) -> &'static str {
    if id.starts_with('w') {
        "wallet_support"
    } else {
        "support"
    }
}
fn channel_of(id: &str) -> &'static str {
    if id.starts_with('w') {
        "wallet"
    } else {
        "merchant"
    }
}

fn room_for_case(c: &Connection, table: &str, principal: &str) -> Result<(), Error> {
    let key = if table == "support" {
        "tenant"
    } else {
        "account"
    };
    if c.prepare_cached(&format!(
        "SELECT 1 FROM {table}_cases WHERE {key}=? AND state<>'resolved' LIMIT 1 OFFSET 24"
    ))?
    .exists([principal])?
    {
        return Err(Error::Full);
    }
    Ok(())
}

// The gateway injects only the Wallet session. Never accept a client-supplied
// account number or act on an identifier copied from another portal.
pub(crate) fn wallet_routes() -> Router<Database> {
    Router::new()
        .route("/v1/support/create", post(wallet_create))
        .route("/v1/support/cases", post(wallet_cases))
        .route("/v1/support/thread", post(wallet_thread))
        .route("/v1/support/reply", post(wallet_reply))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WalletRequest<T> {
    session: String,
    #[serde(flatten)]
    body: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ticket {
    request_id: Uuid,
    #[serde(default)]
    branch: String,
    subject: String,
    category: String,
    priority: String,
    message: String,
}

async fn wallet_create(State(db): State<Database>, Json(v): Json<WalletRequest<Ticket>>) -> Output {
    new_case(db, Caller::Wallet(v.session), v.body).await
}
async fn create(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Ticket>,
) -> Output {
    new_case(db, Caller::Staff(s), v).await
}

async fn new_case(db: Database, caller: Caller, v: Ticket) -> Output {
    db.write.run(move|c|{
        let viewer=caller.resolve(c)?;
        if viewer.global(){return Err(Error::Forbidden)}
        safe_message(&v.subject,4,100)?;
        safe_message(&v.message,8,1600)?;
        if !category(&v.category)||!matches!(v.priority.as_str(),"normal"|"blocked"){return Err(Error::Invalid)}
        let (table, principal, sender)=match &viewer {
            Viewer::Buyer(account)=>{
                if !v.branch.is_empty() || !matches!(v.category.as_str(),"access"|"wallet"|"orders"|"benefits"|"other") {
                    return Err(Error::Invalid)
                }
                ("wallet_support",account.as_str(),"wallet")
            }
            Viewer::Staff(s)=>{
                validate(&v.branch,1,64)?;
                if s.role!="owner" && s.branch!=v.branch {return Err(Error::Forbidden)}
                if !c.prepare_cached("SELECT 1 FROM branches WHERE tenant=? AND id=?")?.exists([&s.tenant,&v.branch])? {
                    return Err(Error::NotFound)
                }
                ("support", s.tenant.as_str(),"merchant")
            }
        };
        let request=v.request_id.simple().to_string();
        let existing=c.prepare_cached(&format!(
            "SELECT m.case_id, m.message=?4 AND m.sender=?5 AND t.category=?6 AND t.subject=?7
                 AND t.priority=?8 AND t.branch=?9 AND m.seq=(SELECT min(seq) FROM {table}_messages WHERE case_id=t.id)
             FROM {table}_messages m JOIN support_inbox t ON t.id=m.case_id
             WHERE m.actor_tenant=?1 AND m.actor_id=?2 AND m.request_id=?3"
        ))?.query_row(params![viewer.tenant(),viewer.user(),request,v.message,sender,v.category,v.subject.trim(),v.priority,v.branch],
            |r| Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?))).optional()?;
        if let Some((id,same))=existing {
            if !same{return Err(Error::Conflict)}
            viewer.ticket(c,&id,"")?;
            return Ok(Json(json!({"id":id})));
        }
        let now=now_ms();
        viewer.throttle(c,now)?;
        room_for_case(c,table,principal)?;
        let mut id=Uuid::new_v4().simple().to_string();
        if let Viewer::Buyer(account)=&viewer{
            id.insert(0,'w');
            c.execute("INSERT INTO wallet_support_cases(id,account,category,subject,priority,state,version,created,updated)
                VALUES(?,?,?,?,?,'open',1,?,?)",params![id,account,v.category,v.subject.trim(),v.priority,now,now])?;
        } else {
            c.execute("INSERT INTO support_cases(id,tenant,branch,category,subject,priority,state,version,created,updated)
                VALUES(?,?,?,?,?,?,'open',1,?,?)",params![id,viewer.tenant(),v.branch,v.category,v.subject.trim(),v.priority,now,now])?;
            c.execute("INSERT INTO support_authors(case_id,user_id) VALUES(?,?)", [id.as_str(),viewer.user()])?;
        }
        c.execute(&format!("INSERT INTO {table}_messages(case_id,actor_tenant,actor_id,request_id,sender,message,state,at)
            VALUES(?,?,?,?,?,?,'open',?)"),params![id,viewer.tenant(),viewer.user(),request,sender,v.message,now])?;
        viewer.audit(c,"support.create",&id)?;
        Ok(Json(json!({"id":id})))
    }).await
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    state: String,
    tenant: String,
    category: String,
    priority: String,
    search: String,
    offset: i64,
    channel: String,
    count_only: bool,
}
fn summary(r: &rusqlite::Row<'_>, viewer: &Viewer, now: i64) -> rusqlite::Result<Value> {
    let due = r.get::<_, i64>("due")?;
    let first = r.get::<_, Option<i64>>("first_reply")?;
    let mut result = json!({
        "id":r.get::<_,String>("id")?, "tenant":r.get::<_,String>("tenant")?, "channel":r.get::<_,String>("channel")?,
        "branch":r.get::<_,String>("branch_name")?, "branchId":r.get::<_,String>("branch")?,
        "category":r.get::<_,String>("category")?, "subject":r.get::<_,String>("subject")?,
        "priority":r.get::<_,String>("priority")?, "state":r.get::<_,String>("state")?,
        "version":r.get::<_,i64>("version")?, "created":r.get::<_,i64>("created")?,
        "updated":r.get::<_,i64>("updated")?, "due":due, "firstReply":first,
        "overdue":first.is_none() && now>=due,
    });
    if viewer.global() {
        let status = match r.get::<_, Option<String>>("action")?.as_deref() {
            Some("escalate") => "escalated",
            Some("claim")
                if r.get::<_, String>("actor_tenant")? == viewer.tenant()
                    && r.get::<_, String>("actor_id")? == viewer.user() =>
            {
                "mine"
            }
            Some("claim") => "assigned",
            _ => "unassigned",
        };
        result["routing"] = json!({"status":status,"revision":r.get::<_,i64>("revision")?,
            "at":r.get::<_,Option<i64>>("routed")?});
    } else {
        result["unread"] = json!(r.get::<_, bool>("unread")?);
    }
    Ok(result)
}

async fn wallet_cases(State(db): State<Database>, Json(v): Json<WalletRequest<Filter>>) -> Output {
    list(db, Caller::Wallet(v.session), v.body).await
}
async fn cases(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Filter>,
) -> Output {
    list(db, Caller::Staff(s), v).await
}
async fn list(db: Database, caller: Caller, v: Filter) -> Output {
    db.read.run(move|c|{
        let tx=c.unchecked_transaction()?;
        let viewer=caller.resolve(&tx)?;
        let global=viewer.global();
        if !global && (!v.tenant.is_empty()||!v.channel.is_empty()) {return Err(Error::Forbidden)}
        if !matches!(v.state.as_str(),""|"open"|"waiting"|"resolved"){
            if !global{return Err(Error::Forbidden)}
            if !matches!(v.state.as_str(),"overdue"|"unassigned"|"mine"|"escalated"){
                return Err(Error::Invalid)
            }
        }
        if !(0..=100_000).contains(&v.offset)||v.tenant.len()>64
            || (!v.category.is_empty()&&!category(&v.category))
            || !matches!(v.priority.as_str(),""|"normal"|"blocked")
            || !matches!(v.channel.as_str(),""|"merchant"|"wallet") {
            return Err(Error::Invalid)
        }
        validate(&v.search,0,100)?;
        let unread=viewer.unread(&tx)?;
        if v.count_only{return Ok(Json(json!({"unread":unread})))}
        let now=now_ms();
        let tenant=if global{v.tenant.as_str()}else{viewer.tenant()};
        let scope=viewer.predicate();
        let mut rows=tx.prepare_cached(&format!(
            "SELECT *,coalesce(last_reply>(coalesce((SELECT last_reply FROM support_seen
             WHERE case_id=i.id AND reader=?2),0)),0) AS unread FROM support_inbox i
             WHERE {scope} AND (?5='' OR state=?5 OR (state='open' AND (
                (?5='overdue' AND first_reply IS NULL AND due<=?6)
                OR (?5='unassigned' AND (action IS NULL OR action='release'))
                OR (?5='escalated' AND action='escalate')
                OR (?5='mine' AND action='claim' AND actor_tenant=?11 AND actor_id=?2))))
             AND (?7='' OR category=?7) AND (?8='' OR priority=?8)
             AND (?9='' OR instr(lower(subject),lower(?9))>0 OR instr(lower(tenant),lower(?9))>0
                 OR instr(lower(branch_name),lower(?9))>0 OR instr(id,lower(?9))>0)
             ORDER BY state='open' DESC,state='resolved',priority='blocked' DESC,
                CASE WHEN state='open' THEN first_reply IS NULL AND due<=?6 END DESC,
                CASE WHEN ?12 AND state='open' THEN coalesce(action='escalate',0) END DESC,
                CASE WHEN state='open' AND first_reply IS NULL THEN due END ASC NULLS LAST,
                updated DESC,id LIMIT 26 OFFSET ?10"
        ))?.query_map(params![tenant,viewer.user(),viewer.branch(),v.channel,v.state,now,v.category,v.priority,v.search.trim(),v.offset,viewer.tenant(),global],
            |r|summary(r,&viewer,now))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=rows.len()>25;
        rows.truncate(25);
        let mut result=json!({"rows":rows,"more":more,"unread":unread});
        if global{
            result["counts"]=tx.query_row(
                "SELECT count(*),
                  count(*) FILTER(WHERE action IS NULL OR action='release'),
                  count(*) FILTER(WHERE action='escalate'),
                  count(*) FILTER(WHERE first_reply IS NULL AND due<=?2),
                  count(*) FILTER(WHERE action='claim' AND actor_tenant=?3 AND actor_id=?4)
                 FROM support_inbox WHERE (?1='' OR tenant=?1) AND state='open' AND (?5='' OR channel=?5)",
                params![tenant,now,viewer.tenant(),viewer.user(),v.channel],
                |r|Ok(json!({"open":r.get::<_,i64>(0)?, "unassigned":r.get::<_,i64>(1)?,
                    "escalated":r.get::<_,i64>(2)?, "overdue":r.get::<_,i64>(3)?, "mine":r.get::<_,i64>(4)?})))?;
        }
        tx.commit()?;
        Ok(Json(result))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Thread {
    id: String,
    #[serde(default)]
    before: i64,
    #[serde(default)]
    channel: String,
}
async fn wallet_thread(State(db): State<Database>, Json(v): Json<WalletRequest<Thread>>) -> Output {
    read_thread(db, Caller::Wallet(v.session), v.body).await
}
async fn thread(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Thread>,
) -> Output {
    read_thread(db, Caller::Staff(s), v).await
}
async fn read_thread(db: Database, caller: Caller, v: Thread) -> Output {
    db.write.metric(move|c|{
        let viewer=caller.resolve(c)?;
        if v.before<0{return Err(Error::Invalid)}
        let case=viewer.ticket(c,&v.id,&v.channel)?;
        let table=tables(&v.id);
        // Public cursors are local to this thread. They cannot expose gaps due
        // to another account's traffic, or the existence of private notes.
        let mut messages=c.prepare_cached(&format!(
            "SELECT * FROM (SELECT row_number() OVER(ORDER BY seq) AS position,sender,message,state,at
             FROM {table}_messages WHERE case_id=?1 AND (sender!='internal' OR ?2))
             WHERE ?3=0 OR position<?3 ORDER BY position DESC LIMIT 41"
        ))?.query_map(params![v.id,viewer.global(),v.before],|r|Ok(json!({
            "seq":r.get::<_,i64>(0)?,"sender":r.get::<_,String>(1)?,
            "message":r.get::<_,String>(2)?,"state":r.get::<_,String>(3)?,"at":r.get::<_,i64>(4)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=messages.len()>40;
        messages.truncate(40);
        messages.reverse();
        if viewer.global(){
            viewer.audit(c,"support.read",&v.id)?;
        }else if v.before==0{
            c.execute(&format!(
                "INSERT INTO support_seen(case_id,reader,last_reply)
                SELECT case_id,?2,max(seq) FROM {table}_messages WHERE case_id=?1 AND sender='support'
                GROUP BY case_id ON CONFLICT(case_id,reader) DO UPDATE SET last_reply=excluded.last_reply
                WHERE excluded.last_reply>support_seen.last_reply"
            ),params![v.id,viewer.user()])?;
        }
        Ok(Json(json!({"case":case,"messages":messages,"more":more,"unread":viewer.unread(c)?})))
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
    #[serde(default)]
    channel: String,
}
async fn wallet_reply(State(db): State<Database>, Json(v): Json<WalletRequest<Reply>>) -> Output {
    respond(db, Caller::Wallet(v.session), v.body).await
}
async fn reply(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Reply>,
) -> Output {
    respond(db, Caller::Staff(s), v).await
}
async fn respond(db: Database, caller: Caller, v: Reply) -> Output {
    db.write.run(move|c|{
        let viewer=caller.resolve(c)?;
        if !viewer.global() && (v.internal||v.state!="open"){return Err(Error::Forbidden)}
        if !matches!(v.state.as_str(),"open"|"waiting"|"resolved")||v.version<1{return Err(Error::Invalid)}
        safe_message(&v.message,2,1600)?;
        let case=viewer.ticket(c,&v.id,&v.channel)?;
        let table=tables(&v.id);
        let sender=if v.internal{"internal"}else if viewer.global(){"support"}else{channel_of(&v.id)};
        let request=v.request_id.simple().to_string();
        let retry=c.prepare_cached(&format!(
            "SELECT case_id=?4 AND sender=?5 AND message=?6 AND state=?7
             AND seq<>(SELECT min(seq) FROM {table}_messages WHERE case_id=?4)
             FROM {table}_messages WHERE actor_tenant=?1 AND actor_id=?2 AND request_id=?3"
        ))?.query_row(params![viewer.tenant(),viewer.user(),request,v.id,sender,v.message,v.state],
            |r|r.get::<_,bool>(0)).optional()?;
        if let Some(same)=retry{
            if !same{return Err(Error::Conflict)}
            return Ok(Json(json!({"id":v.id})));
        }
        if case["version"]!=v.version || (v.internal && case["state"]!=v.state){return Err(Error::Conflict)}
        if case["state"]=="resolved" && v.state!="resolved" {
            let principal=c.query_row("SELECT coalesce(tenant, '') || coalesce(account, '') FROM support_inbox WHERE id=?",
                [&v.id],|r|r.get::<_,String>(0))?;
            room_for_case(c,table,&principal)?;
        }
        let now=now_ms();
        viewer.throttle(c,now)?;
        c.execute(&format!("INSERT INTO {table}_messages(case_id,actor_tenant,actor_id,request_id,sender,message,state,at)
            VALUES(?,?,?,?,?,?,?,?)"),params![v.id,viewer.tenant(),viewer.user(),request,sender,v.message,v.state,now])?;
        if !v.internal {
            c.execute(&format!("UPDATE {table}_cases SET state=?,version=version+1,updated=? WHERE id=?"),params![v.state,now,v.id])?;
        }
        viewer.audit(c,if v.internal{"support.note"}else{"support.reply"},&v.id)?;
        Ok(Json(json!({"id":v.id})))
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Triage {
    id: String,
    request_id: Uuid,
    version: i64,
    revision: i64,
    action: String,
    #[serde(default)]
    channel: String,
}
async fn triage(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Triage>,
) -> Output {
    operator(&s)?;
    let audit = match v.action.as_str() {
        "claim" => "support.claim",
        "escalate" => "support.escalate",
        "release" => "support.release",
        _ => return Err(Error::Invalid),
    };
    if v.version < 1 || v.revision < 0 {
        return Err(Error::Invalid);
    }
    let next = v.revision.checked_add(1).ok_or(Error::Invalid)?;
    db.write.run(move|c|{
        let viewer=Viewer::Staff(s);
        let case=viewer.ticket(c,&v.id,&v.channel)?;
        let table=tables(&v.id);
        let request=v.request_id.simple().to_string();
        let retry=c.prepare_cached(&format!(
            "SELECT case_id=?4 AND action=?5 AND version=?6 AND revision=?7 FROM {table}_routing
             WHERE actor_tenant=?1 AND actor_id=?2 AND request_id=?3"
        ))?.query_row(params![viewer.tenant(),viewer.user(),request,v.id,v.action,v.version,next],
            |r|r.get::<_,bool>(0)).optional()?;
        if let Some(same)=retry{
            if !same{return Err(Error::Conflict)}
            return Ok(Json(json!({"id":v.id})));
        }
        let previous=match case["routing"]["status"].as_str(){
            Some("mine")=>"claim",Some("escalated")=>"escalate",_=>"release"
        };
        if case["state"]=="resolved"||case["version"]!=v.version||case["routing"]["revision"]!=v.revision||previous==v.action{return Err(Error::Conflict)}
        let now=now_ms();
        viewer.throttle(c,now)?;
        c.execute(&format!(
            "INSERT INTO {table}_routing(case_id,revision,version,actor_tenant,actor_id,request_id,action,at)
             VALUES(?,?,?,?,?,?,?,?)"
        ),params![v.id,next,v.version,viewer.tenant(),viewer.user(),request,v.action,now])?;
        viewer.audit(c,audit,&v.id)?;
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
