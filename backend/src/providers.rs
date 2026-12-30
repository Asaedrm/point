//! Branch and operator scoped sandbox. Commit the reservation first, never hold
//! the writer during I/O, and never resubmit an ambiguous provider request.
use super::*;
#[path = "provider_adapter.rs"]
mod adapter;
#[path = "provider_fiscal.rs"]
mod fiscal;
use adapter::{Adapter, Decision};

pub(super) fn routes() -> Router<Database> {
    Router::new()
        .route("/providers", post(write))
        .route("/providers-list", post(read))
}
pub(crate) fn public_routes() -> Router<Database> {
    Router::new().route("/self-invoice", post(guest))
}
fn adapter(tenant: &str) -> Adapter {
    #[cfg(test)]
    if tenant == "provider-fixture" {
        return Adapter::Test;
    }
    Adapter::configured(tenant)
}
pub(crate) fn enabled(tenant: &str) -> bool {
    adapter(tenant).mode().is_ok()
}

struct Draft {
    action: String,
    subject: String,
    label: String,
    amount: i64,
    fee: i64,
    cash: i64,
    debit: i64,
    ticket: Option<i64>,
    parent: Option<i64>,
    xml: Option<String>,
    destination: Option<String>,
}
impl Draft {
    fn new(action: &str) -> Self {
        Self {
            action: action.into(),
            subject: String::new(),
            label: String::new(),
            amount: 0,
            fee: 0,
            cash: 0,
            debit: 0,
            ticket: None,
            parent: None,
            xml: None,
            destination: None,
        }
    }
}
fn key(v: &Value) -> Result<&str> {
    let k = text(&v["requestId"], 100)?;
    if k.len() < 12
        || !k
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(Error::Invalid);
    }
    Ok(k)
}
fn digest(v: &Value) -> Result<[u8; 32]> {
    Ok(Sha256::digest(serde_json::to_vec(v)?).into())
}

const SELECT:&str="SELECT id,action,state,ticket,parent,amount,cash,fee,debit,label,folio,at,movement,cancelled_by FROM provider_jobs
WHERE tenant=?1 AND branch=?2 AND mode=?3 AND (?4 OR actor=?5)";
fn item(r: &Row<'_>, costs: bool) -> rusqlite::Result<Value> {
    let mut value = json!({"id":r.get::<_,i64>(0)?,"action":r.get::<_,String>(1)?,"state":r.get::<_,String>(2)?,
  "ticket":r.get::<_,Option<i64>>(3)?,"parent":r.get::<_,Option<i64>>(4)?,"amount":r.get::<_,i64>(5)?,
  "cash":r.get::<_,i64>(6)?,"label":r.get::<_,String>(9)?,"folio":r.get::<_,Option<String>>(10)?,
  "at":r.get::<_,i64>(11)?,"movement":r.get::<_,Option<i64>>(12)?,"cancelledBy":r.get::<_,Option<i64>>(13)?});
    if costs {
        value["fee"] = json!(r.get::<_, i64>(7)?);
        value["debit"] = json!(r.get::<_, i64>(8)?);
    }
    Ok(value)
}
fn history(
    c: &Connection,
    s: &Scope,
    mode: &str,
    ticket: Option<i64>,
    before: Option<i64>,
) -> Result<Vec<Value>> {
    let sql = if ticket.is_some() {
        format!("{SELECT} AND ticket=?6 ORDER BY id DESC")
    } else {
        // Filter before paginating. A full page of restricted invoices
        // must not hide an older unresolved service.
        format!(
            "{SELECT} AND id<?6 AND (action<>'fund' OR ?7)
          AND (?8 OR ticket IS NULL OR EXISTS(
              SELECT 1 FROM pos_sales s WHERE s.id=provider_jobs.ticket
                AND json_type(s.body,'$.credit') IS NULL))
          ORDER BY id DESC LIMIT 101"
        )
    };
    let cost = s.can("finance");
    let mut q = c.prepare_cached(&sql)?;
    let row = |r: &Row<'_>| item(r, cost);
    let jobs: Vec<Value> = if let Some(k) = ticket {
        q.query_map(
            params![s.tenant, s.branch, mode, s.can("branchSales"), s.user, k],
            row,
        )?
        .collect::<rusqlite::Result<_>>()?
    } else {
        q.query_map(
            params![
                s.tenant,
                s.branch,
                mode,
                s.can("branchSales"),
                s.user,
                before.unwrap_or(MAX),
                cost,
                s.can("credit")
            ],
            row,
        )?
        .collect::<rusqlite::Result<_>>()?
    };
    Ok(jobs)
}
fn job(c: &Connection, s: &Scope, mode: &str, id: i64) -> Result<Value> {
    let r = c
        .prepare_cached(&format!("{SELECT} AND id=?6"))?
        .query_row(
            params![s.tenant, s.branch, mode, s.can("branchSales"), s.user, id],
            |r| item(r, s.can("finance")),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    if let Some(k) = r["ticket"].as_i64() {
        fiscal::sale(c, s, k)?;
    }
    if r["action"] == "fund" {
        s.require("finance")?;
    }
    Ok(r)
}
fn account(c: &Connection, s: &Scope, mode: &str) -> Result<Value> {
    let row=c.prepare_cached("SELECT
  coalesce(sum(amount) FILTER(WHERE action='fund' AND state='accepted'),0),
  coalesce(sum(fee) FILTER(WHERE action='fund' AND state='accepted'),0),
  coalesce(sum(debit) FILTER(WHERE state='pending'),0),
  coalesce(sum(debit) FILTER(WHERE state='accepted'),0),
  coalesce(sum(cash) FILTER(WHERE movement IS NOT NULL),0),
  coalesce(sum(cash) FILTER(WHERE state='accepted' AND movement IS NULL),0),
  count(*) FILTER(WHERE state='rejected' AND cash>0)
 FROM provider_jobs WHERE tenant=? AND branch=? AND mode=?")?
 .query_row(params![s.tenant,s.branch,mode],|r|{
  let fund=r.get::<_,i64>(0)?;let fees=r.get::<_,i64>(1)?;let frozen=r.get::<_,i64>(2)?;
  let spent=r.get::<_,i64>(3)?;let paid=r.get::<_,i64>(4)?;
  Ok(json!({"funded":fund,"fees":fees,"reserved":frozen,"available":fund-spent-frozen,"spent":spent,"collected":paid,
     "toCollect":r.get::<_,i64>(5)?,"failed":r.get::<_,i64>(6)?,"margin":paid-spent-fees}))
 })?;
    Ok(row)
}
fn document(c: &Connection, id: i64) -> Result<Value> {
    let xml: String = c
        .prepare_cached(
            "SELECT xml FROM provider_jobs WHERE id=? AND state='accepted' AND xml IS NOT NULL",
        )?
        .query_row([id], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(json!({"id":id,"xml":xml}))
}
async fn read(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    s.require("sell")?;
    let Ok(mode) = adapter(&s.tenant).mode() else {
        return Ok(Json(json!({"enabled":false})));
    };
    db.read.run(move|c|{
   let tx=c.unchecked_transaction()?;
   let c=&*tx;
   let out=if let Some(k)=v.get("download"){
     let k=id(k)?;job(c,&s,mode,k)?;document(c,k)?
   }else if let Some(n)=v.get("ticket"){
      let sale=fiscal::sale(c,&s,id(n)?)?;
      fiscal::detail(c,&s,mode,&sale)?
   }else if let Some(k)=v.get("attempt"){
      let found=c.prepare_cached("SELECT id FROM provider_jobs WHERE tenant=? AND branch=? AND mode=? AND actor=? AND request_key=?")?
       .query_row(params![s.tenant,s.branch,mode,s.user,text(k,100)?],|r|r.get::<_,i64>(0)).optional()?;
      if let Some(id)=found{json!({"found":true,"item":job(c,&s,mode,id)?})}else{json!({"found":false})}
   }else{
      let mut items=history(c,&s,mode,None,v.get("before").map(id).transpose()?)?;
      let next=if items.len()>100{items.truncate(100);items[99]["id"].clone()}else{Value::Null};
      let mut r=json!({"enabled":true,"mode":mode,"jobs":items,"next":next,"owner":s.role=="owner"});
      if s.can("finance"){r["account"]=account(c,&s,mode)?;}
      r
   };
   tx.commit()?;
   Ok(out)
 }).await.map(Json)
}

fn service(c: &Connection, s: &Scope, mode: &str, v: &Value) -> Result<Draft> {
    let action = text(&v["action"], 20)?;
    let mut d = Draft::new(action);
    d.amount = number(&v["amount"], 1000, 1_000_000)?;
    let reference = text(&v["reference"], 50)?;
    if !reference
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(Error::Invalid);
    }
    let reference = reference.to_ascii_uppercase();
    if action == "fund" {
        s.require_owner()?;
        if reference.len() < 6 {
            return Err(Error::Invalid);
        }
        d.fee = number(&v["fee"], 0, d.amount)?;
        d.subject = format!("fund:{reference}");
        d.label = format!("Fondeo de prueba · {reference}");
        d.destination = Some(reference);
    } else {
        let box_name = text(&v["box"], 100)?;
        require_shift(c, s, box_name, v)?;
        if cash::pending(c, s, box_name)?.is_some() {
            return Err(Error::Conflict);
        }
        match action {
            "topup" => {
                if reference.len() != 10
                    || !reference.starts_with("550000")
                    || !reference.bytes().all(|b| b.is_ascii_digit())
                    || !matches!(
                        d.amount,
                        1000 | 2000 | 3000 | 5000 | 10000 | 20000 | 30000 | 50000
                    )
                {
                    return Err(Error::Invalid);
                }
                d.cash = d.amount;
                d.debit = d.amount - d.amount * 3 / 100;
                d.label = format!("Recarga de prueba · ••••{}", &reference[6..]);
            }
            "bill" => {
                if reference.len() < 10 || !reference.starts_with("PRUEBA-") {
                    return Err(Error::Invalid);
                }
                d.fee = 500;
                d.cash = d.amount + d.fee;
                d.debit = d.amount + 200;
                d.label = format!("Agua de prueba · ••••{}", &reference[reference.len() - 4..]);
            }
            _ => return Err(Error::Invalid),
        }
        if v["cash"] != d.cash || v["confirmed"] != true {
            return Err(Error::Invalid);
        }
        d.subject = format!("{action}:{:x}", Sha256::digest(reference.as_bytes()));
        if account(c, s, mode)?["available"]
            .as_i64()
            .ok_or(Error::Internal)?
            < d.debit
        {
            return Err(Error::Conflict);
        }
        d.destination = Some(reference);
    }
    // Prevent a second station or branch from repeating a submitted payment.
    if c.prepare_cached(
        "SELECT 1 FROM provider_jobs WHERE tenant=? AND mode=? AND subject=?
    AND (state='pending' OR (state='accepted' AND (action!='topup' OR at>? OR movement IS NULL)))",
    )?
    .exists(params![s.tenant, mode, d.subject, now_ms() - 1800000])?
    {
        return Err(Error::Conflict);
    }
    Ok(d)
}
fn collect(c: &Connection, s: &Scope, mode: &str, v: &Value, key: i64) -> Result<Value> {
    let item = job(c, s, mode, key)?;
    if item["state"] != "accepted" || item["cash"] != v["cash"] || v["confirmed"] != true {
        return Err(Error::Conflict);
    }
    if !item["movement"].is_null() {
        return Ok(item);
    }
    let amount = id(&item["cash"])?;
    let name = text(&v["box"], 100)?;
    require_shift(c, s, name, v)?;
    if cash::pending(c, s, name)?.is_some() {
        return Err(Error::Conflict);
    }
    apply_cash(c, s, name, amount)?;
    c.execute("INSERT INTO counter_moves(tenant,branch,shift_id,box,actor,at,kind,amount,concept) VALUES(?,?,?,?,?,?,'in',?,?)",
   params![s.tenant,s.branch,text(&v["shiftId"],100)?,name,s.user,now_ms(),amount,format!("Servicio de prueba #{key}")])?;
    check(c.execute(
        "UPDATE provider_jobs SET movement=? WHERE id=? AND movement IS NULL",
        params![c.last_insert_rowid(), key],
    )?)?;
    s.audit(c, "provider.collect", &key.to_string())?;
    job(c, s, mode, key)
}

enum Task {
    Done(Value),
    Send {
        scope: Scope,
        job: i64,
        request: Value,
        guest: bool,
    },
}
fn outbound(
    c: &Connection,
    s: &Scope,
    mode: &str,
    key: i64,
    destination: Option<String>,
    submit: bool,
    guest: bool,
) -> Result<Task> {
    let (operation, scenario, xml): (String, String, Option<String>) = c
        .prepare_cached("SELECT operation,scenario,xml FROM provider_jobs WHERE id=?")?
        .query_row([key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let item = job(c, s, mode, key)?;
    if item["state"] != "pending" {
        return complete(c, item, guest).map(Task::Done);
    }
    let mut request = json!({"version":1,"environment":"sandbox","tenant":s.tenant,"branch":s.branch,
   "command":if submit{"submit"}else{"lookup"},"operation":operation,"scenario":scenario,"action":item["action"],
   "amount":item["amount"],"debit":item["debit"].as_i64().unwrap_or(0),"cash":item["cash"]});
    // The provider always needs the server-quoted debit, even for a cashier
    // who cannot see the provider's acquisition cost.
    request["debit"] = json!(c.query_row(
        "SELECT debit FROM provider_jobs WHERE id=?",
        [key],
        |r| r.get::<_, i64>(0)
    )?);
    if submit {
        request["destination"] = json!(destination);
        request["document"] = json!(xml.map(|x| x + "</Simulacion>"));
    }
    Ok(Task::Send {
        scope: s.clone(),
        job: key,
        request,
        guest,
    })
}
fn complete(c: &Connection, item: Value, guest: bool) -> Result<Value> {
    if !guest {
        return Ok(json!({"item":item}));
    }
    let mut output = json!({"state":item["state"],"folio":item["folio"]});
    if item["state"] == "accepted" {
        output["xml"] = document(c, id(&item["id"])?)?["xml"].clone();
    }
    Ok(output)
}

fn start(
    c: &Connection,
    s: &Scope,
    v: &Value,
    mode: &str,
    session: Option<[u8; 32]>,
    guest: bool,
) -> Result<Task> {
    s.require("sell")?;
    let request = key(v)?;
    let action = text(&v["action"], 20)?;
    if action != v["action"] {
        return Err(Error::Invalid);
    }
    if action == "lookup" {
        return outbound(c, s, mode, id(&v["id"])?, None, false, guest);
    }
    if guest && action != "invoice" {
        return Err(Error::Forbidden);
    }
    lan::guard(c, &s.tenant, &s.branch)?;
    if action == "link" || action == "revoke" {
        let ticket = id(&v["ticket"])?;
        let t = fiscal::sale(c, s, ticket)?;
        if action == "revoke" {
            c.execute(
                "DELETE FROM provider_links WHERE ticket=? AND job IS NULL",
                [ticket],
            )?;
            s.audit(c, "provider.revoke", &ticket.to_string())?;
            return Ok(Task::Done(json!({"revoked":true})));
        }
        if !fiscal::self_allowed(&t)||c.prepare_cached("SELECT 1 FROM provider_jobs WHERE ticket=? AND mode=? AND action='invoice' AND cancelled_by IS NULL AND state!='rejected'")?
      .exists(params![ticket,mode])?{return Err(Error::Conflict)}
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let expires = now_ms() + 900_000;
        check(c.execute("INSERT INTO provider_links(ticket,mode,actor,request_key,token,expires) VALUES(?,?,?,?,?,?)
      ON CONFLICT(ticket) DO UPDATE SET mode=excluded.mode,actor=excluded.actor,request_key=excluded.request_key,token=excluded.token,expires=excluded.expires,job=NULL,claimant=NULL
      WHERE provider_links.request_key<>excluded.request_key",
      params![ticket,mode,s.user,request,Sha256::digest(token.as_bytes()).to_vec(),expires])?)?;
        s.audit(c, "provider.link", &ticket.to_string())?;
        return Ok(Task::Done(json!({"token":token,"expires":expires})));
    }
    if action == "collect" {
        let k = id(&v["id"])?;
        return Ok(Task::Done(json!({"item":collect(c,s,mode,v,k)?})));
    }
    let hash = digest(&json!([s.scope_digest(), mode, v]))?;
    if let Some((id,prior))=c.prepare_cached("SELECT id,digest FROM provider_jobs WHERE tenant=? AND branch=? AND actor=? AND request_key=?")?
   .query_row(params![s.tenant,s.branch,s.user,request],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,Vec<u8>>(1)?))).optional()?{
    if hash.as_slice()!=prior{return Err(Error::Conflict)}
    return Ok(Task::Done(complete(c,job(c,s,mode,id)?,guest)?));
 }
    if matches!(action, "cancel" | "fund" | "topup" | "bill") {
        // Use the same one-shot shared-terminal challenge as a drawer withdrawal.
        counter::authorize(c, s, session, "/cash", &json!({"action":"out"}))?;
    }
    let d = match action {
        "topup" | "bill" | "fund" => service(c, s, mode, v)?,
        "invoice" | "installment" | "refund" | "cancel" => fiscal::draft(c, s, mode, v)?,
        _ => return Err(Error::Invalid),
    };
    let scenario = v["scenario"].as_str().unwrap_or("ok");
    if !matches!(scenario, "ok" | "rejected" | "pending") {
        return Err(Error::Invalid);
    }
    let op = Uuid::new_v4().simple().to_string();
    check(c.execute("INSERT INTO provider_jobs(tenant,branch,actor,mode,request_key,digest,operation,action,subject,ticket,parent,at,state,amount,debit,fee,cash,label,scenario,xml)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
  params![s.tenant,s.branch,s.user,mode,request,hash.as_slice(),op,d.action,d.subject,d.ticket,d.parent,now_ms(),d.amount,d.debit,d.fee,d.cash,d.label,scenario,d.xml])?)?;
    let id = c.last_insert_rowid();
    if !guest && action == "invoice" {
        c.execute(
            "DELETE FROM provider_links WHERE ticket=? AND job IS NULL",
            [d.ticket],
        )?;
    }
    s.audit(c, &format!("provider.{action}"), &id.to_string())?;
    outbound(c, s, mode, id, d.destination, true, guest)
}

async fn run(db: Database, task: Task) -> Result<Json<Value>> {
    let Task::Send {
        scope: s,
        job: key,
        request,
        guest,
    } = task
    else {
        let Task::Done(v) = task else { unreachable!() };
        return Ok(Json(v));
    };
    let provider = adapter(&s.tenant);
    let mode = provider.mode()?;
    let state = tokio::time::timeout(
        std::time::Duration::from_millis(2300),
        tokio::task::spawn_blocking(move || provider.exchange(&request)),
    )
    .await
    .ok()
    .and_then(|s| s.ok())
    .flatten();
    db.write.run(move|c|{
   let item=job(c,&s,mode,key)?;
   if item["state"]=="pending"&&let Some(result)=state{
     match result{
      Decision::Rejected=>{
          check(c.execute("UPDATE provider_jobs SET state='rejected',xml=NULL WHERE id=? AND state='pending'",[key])?)?;
          s.audit(c,"provider.rejected",&key.to_string())?;
      }
      Decision::Accepted(folio)=>{
          if c.prepare_cached("SELECT 1 FROM provider_jobs WHERE tenant=? AND mode=? AND folio=?")?.exists(params![s.tenant,mode,folio])?{
              return complete(c,item,guest);
          }
          check(c.execute("UPDATE provider_jobs SET state='accepted',folio=?,xml=xml||? WHERE id=? AND state='pending'",
             params![folio,format!("<Respuesta folio=\"{folio}\"/></Simulacion>"),key])?)?;
          if item["action"]=="cancel"{
             check(c.execute("UPDATE provider_jobs SET cancelled_by=? WHERE id=? AND state='accepted' AND cancelled_by IS NULL",params![key,id(&item["parent"])?])?)?;
          }
          s.audit(c,"provider.accepted",&key.to_string())?;
      }
     }
   }
   complete(c,job(c,&s,mode,key)?,guest)
 }).await.map(Json)
}
async fn write(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    headers: axum::http::HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let mode = adapter(&s.tenant).mode()?;
    let session = crate::auth::session_key(&headers).ok();
    let task = db
        .write
        .run(move |c| start(c, &s, &v, mode, session, false))
        .await?;
    run(db, task).await
}

async fn guest(State(db): State<Database>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let task=db.write.run(move|c|{
   let token=text(&v["token"],64)?;
   if token.len()!=64||!token.as_bytes().iter().all(u8::is_ascii_hexdigit){return Err(Error::NotFound);}
   let (ticket,tenant,branch,user,mode,used,claim):(i64,String,String,String,String,Option<i64>,Option<Vec<u8>>)=
     c.prepare_cached("SELECT l.ticket,s.tenant,s.branch,s.seller,l.mode,l.job,l.claimant FROM provider_links l JOIN pos_sales s ON l.ticket=s.id
        WHERE token=? AND expires>?")?.query_row(params![Sha256::digest(token.as_bytes()).to_vec(),now_ms()],|r|{
       Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))
     }).optional()?.ok_or(Error::NotFound)?;
   if adapter(&tenant).mode()?!=mode{return Err(Error::NotFound);}
   let s=Scope{tenant,branch,user,role:"cashier".into(),permissions:Some(vec!["sell".into()])};
   let t=fiscal::sale(c,&s,ticket)?;
   let action=text(&v["action"],20)?;
   if action=="preview"{
     if used.is_some()||!fiscal::self_allowed(&t){return Err(Error::NotFound)}
     return Ok(Task::Done(json!({"ticket":ticket,"amount":t["total"]})))
   }
   let request=key(&v)?;
   if request.len()!=32||!request.bytes().all(|b|b.is_ascii_hexdigit()){return Err(Error::Invalid)}
   let hash=Sha256::digest(request.as_bytes()).to_vec();
   if let Some(job_id)=used{
       if claim!=Some(hash)||action!="lookup"{return Err(Error::NotFound)}
       return outbound(c,&s,&mode,job_id,None,false,true)
   }
   if action!="invoice"||!fiscal::self_allowed(&t){return Err(Error::Conflict)}
   let input=json!({"action":"invoice","ticket":ticket,"requestId":format!("guest-{}",Uuid::new_v4().simple()),"receiver":v["receiver"]});
   let task=start(c,&s,&input,&mode,None,true)?;
   let Task::Send{job,..}=task else{return Err(Error::Conflict)};
   check(c.execute("UPDATE provider_links SET job=?,claimant=? WHERE ticket=? AND job IS NULL",params![job,hash,ticket])?)?;
   Ok(task)
 }).await?;
    run(db, task).await
}

pub(crate) fn verify(c: &Connection) -> rusqlite::Result<()> {
    for query in [
  "SELECT 1 FROM provider_jobs j LEFT JOIN pos_sales t ON t.id=j.ticket LEFT JOIN provider_jobs p ON p.id=j.parent
    WHERE (j.ticket IS NOT NULL AND (j.tenant<>t.tenant OR j.branch<>t.branch))
       OR (j.parent IS NOT NULL AND (j.ticket<>p.ticket OR j.mode<>p.mode OR p.state<>'accepted'))
       OR (j.action='cancel' AND j.state='accepted' AND p.cancelled_by IS NOT j.id)
       OR (j.ticket IS NOT NULL AND j.state='accepted' AND (j.xml IS NULL OR instr(j.xml,j.folio)=0))
       OR (j.action='invoice' AND t.total<>j.amount)",
  "SELECT 1 FROM provider_jobs j LEFT JOIN counter_moves m ON j.movement=m.id WHERE j.movement IS NOT NULL AND (
   m.tenant<>j.tenant OR m.branch<>j.branch OR m.kind<>'in' OR j.cash<>m.amount OR m.id IS NULL)",
  "SELECT 1 FROM provider_jobs GROUP BY tenant,branch,mode
   HAVING sum(iif(action='fund' AND state='accepted',amount,0))<sum(iif(state<>'rejected',debit,0))",
  "SELECT 1 FROM provider_links l JOIN provider_jobs j ON j.id=l.job WHERE j.ticket<>l.ticket OR j.action<>'invoice' OR j.mode<>l.mode"
 ]{
   if c.prepare(query)?.exists([])?{return Err(rusqlite::Error::InvalidQuery);}
 }
    Ok(())
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
