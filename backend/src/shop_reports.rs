use super::host::{self, DAY, Output, TrafficKind};
use crate::{
    auth::{Scope, now_ms},
    catalog::valid_id,
    db::Database,
    market::Error,
    membership, support,
};
use axum::{Extension, Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    code: String,
    product_id: Option<i64>,
}

pub async fn event(State(db): State<Database>, Json(event): Json<Event>) -> Output {
    if !valid_id(&event.code) || event.product_id.is_some_and(|id| id <= 0) {
        return Err(Error::Invalid);
    }
    db.write.metric(move |c|{
        let now=now_ms();
        let day=now/DAY;
        db.traffic.count(c,&event.code,TrafficKind::Event)?;
        // Do not let the event endpoint reveal private or cross-branch products.
        let tenant:Option<String>=c.prepare_cached(
            "SELECT b.tenant FROM branch_publications b JOIN shop_profiles f ON f.code=b.code
             JOIN branch_settings s ON s.tenant=b.tenant AND s.branch=b.branch
             WHERE b.code=?1 AND f.published=1 AND f.suspended=0 AND s.settings->>'open'=1
               AND NOT EXISTS(SELECT 1 FROM pos_lan l WHERE l.tenant=b.tenant AND l.branch=b.branch AND l.closed IS NULL)
               AND (?2 IS NULL OR EXISTS(
                 SELECT 1 FROM pos_products p WHERE p.tenant=b.tenant AND p.branch=b.branch AND p.id=?2 AND p.archived=0
                 AND p.code<>'' AND p.unit IS NULL
                 AND p.stock>coalesce((SELECT sum(qty) FROM inventory_holds h WHERE h.product=p.id
                      AND (h.expires IS NULL OR h.expires>?3)),0)
                      +coalesce((SELECT sum(qty) FROM pos_lots l WHERE l.product=p.id AND l.expiry<date('now','localtime')),0)
                 AND p.id IN (SELECT value FROM json_each(s.settings,'$.visible'))
                 AND p.id NOT IN (SELECT value FROM json_each(s.settings,'$.hidden'))))")?
            .query_row(params![event.code,event.product_id,now],|r|r.get(0)).optional()?;
        let tenant=tenant.ok_or(Error::Forbidden)?;
        if membership::tenant_plan(c,&tenant,now)?.0!="Plus"{return Err(Error::Forbidden);}
        c.prepare_cached("INSERT INTO shop_daily(code,day,visits) VALUES(?,?,?)
            ON CONFLICT(code,day) DO UPDATE SET visits=visits+excluded.visits")?
            .execute(params![event.code,day,event.product_id.is_none()])?;
        if let Some(id)=event.product_id {
            c.prepare_cached("INSERT INTO shop_product_views VALUES(?,?,?,1)
             ON CONFLICT(code,day,product) DO UPDATE SET views=views+1")?.execute(params![event.code,day,id])?;
        }
        Ok(Json(json!({"ok":true})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Period {
    days: i64,
}

fn totals(c: &Connection, code: &str, from: i64, to: i64) -> Result<Value, Error> {
    Ok(c.prepare_cached(
        "SELECT coalesce(sum(visits),0),coalesce(sum(orders),0),
        coalesce(sum(completed),0),coalesce(sum(sales),0) FROM shop_daily
        WHERE code=? AND day>=? AND day<?",
    )?
    .query_row(params![code, from, to], |r| {
        Ok(
            json!({"visits":r.get::<_,i64>(0)?,"orders":r.get::<_,i64>(1)?,
        "completed":r.get::<_,i64>(2)?,"sales":r.get::<_,i64>(3)?}),
        )
    })?)
}

pub(super) async fn stats(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(period): Json<Period>,
) -> Output {
    s.require("store")?;
    s.require_reports()?;
    if !matches!(period.days, 7 | 30 | 90) {
        return Err(Error::Invalid);
    }
    db.read.run(move|c|{
        if membership::current(c,&s,now_ms())?.0!="Plus" {return Err(Error::Forbidden);}
        let end=now_ms()/DAY+1;
        let start=end-period.days;
        let mut query=c.prepare_cached(
            "SELECT b.id,b.name,coalesce(p.code,'') FROM branches b
             LEFT JOIN branch_publications p ON p.tenant=b.tenant AND p.branch=b.id
             WHERE b.tenant=? AND (? OR b.id=?) ORDER BY b.name,b.id")?;
        let mut rows=query.query(params![s.tenant,s.role=="owner",s.branch])?;
        let mut branches=vec![];
        let mut selected=None;
        while let Some(row)=rows.next()? {
            let id:String=row.get(0)?;
            let code:String=row.get(2)?;
            let current=totals(c,&code,start,end)?;
            let previous=totals(c,&code,start-period.days,start)?;
            if id==s.branch {selected=Some((code,current.clone(),previous.clone()));}
            branches.push(json!({"id":id,"name":row.get::<_,String>(1)?,"current":current,"previous":previous}));
        }
        let (code,current,previous)=selected.ok_or(Error::NotFound)?;
        let products=c.prepare_cached("SELECT p.id,p.name,sum(v.views) AS views
            FROM shop_product_views v JOIN pos_products p ON p.id=v.product
            WHERE v.code=? AND v.day>=? AND v.day<? AND p.tenant=? AND p.branch=?
            GROUP BY p.id ORDER BY views DESC,p.id LIMIT 10")?
            .query_map(params![code,start,end,s.tenant,s.branch],|r|Ok(json!({
                "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"views":r.get::<_,i64>(2)?})))?
            .collect::<Result<Vec<_>,_>>()?;
        Ok(Json(json!({"current":current,"previous":previous,"branches":branches,"products":products})))
    }).await
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Filter {
    search: String,
    offset: i64,
}

pub(super) async fn list(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(filter): Json<Filter>,
) -> Output {
    if !support::platform(&s) {
        return Err(Error::Forbidden);
    }
    if filter.search.len() > 300 || !(0..=1_000_000).contains(&filter.offset) {
        return Err(Error::Invalid);
    }
    let search = filter.search.trim().to_lowercase();
    db.storefront.run(move|c|{
        let now=now_ms();
        let day=now/DAY;
        let predicate=" FROM shop_domains d JOIN branch_publications p USING(code)
              JOIN shop_profiles f USING(code)
              JOIN branches b ON b.tenant=p.tenant AND b.id=p.branch
              LEFT JOIN branch_settings cfg ON cfg.tenant=p.tenant AND cfg.branch=p.branch
              WHERE ?1='' OR instr(d.slug,?1)>0 OR instr(lower(p.tenant),?1)>0 OR instr(lower(b.name),?1)>0
                   OR EXISTS(SELECT 1 FROM shop_aliases a WHERE a.code=d.code AND instr(a.slug,?1)>0)";
        let total:i64=c.prepare_cached(&format!("SELECT count(*){predicate}"))?.query_row([&search],|r|r.get(0))?;
        let mut stmt=c.prepare_cached(&format!(
             "SELECT p.tenant,p.branch,b.name,d.slug,d.code,f.bytes,f.suspended,f.published,coalesce(cfg.settings->>'open',0)
              {predicate} ORDER BY d.slug LIMIT 50 OFFSET ?2"))?;
        let mut records=stmt.query(params![search,filter.offset])?;
        let mut rows=vec![];
        while let Some(row)=records.next()? {
            let tenant:String=row.get(0)?;
            let branch:String=row.get(1)?;
            let code:String=row.get(4)?;
            let (plan,until)=membership::tenant_plan(c,&tenant,now)?;
            let open=row.get::<_,bool>(8)? && !crate::sales::lan::active(c,&tenant,&branch)?;
            let status=host::status(c,&tenant,&plan,now,row.get(7)?,row.get(6)?,open)?;
            let usage=totals(c,&code,day-179,day+1)?;
            let aliases=c.prepare_cached("SELECT slug FROM shop_aliases WHERE code=? ORDER BY created DESC")?
                .query_map([&code], |r|r.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()?;
            rows.push(json!({"tenant":tenant,"branch":branch,"name":row.get::<_,String>(2)?,"slug":row.get::<_,String>(3)?,
                "code":code,"bytes":row.get::<_,i64>(5)?,"plan":plan,"until":until,"status":status,"aliases":aliases,
                "visits":usage["visits"],"orders":usage["orders"]}));
        }
        let mut reserved=c.prepare_cached("SELECT slug FROM shop_reserved ORDER BY slug")?
            .query_map([],|r|r.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()?;
        let custom=reserved.clone();
        reserved.extend(host::RESERVED.iter().map(|s|(*s).to_owned()));
        reserved.sort();reserved.dedup();
        let audit=c.prepare_cached("SELECT at,entity FROM audit_log WHERE action='shop.manage' ORDER BY seq DESC LIMIT 30")?
            .query_map([],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?
            .map(|row|{let(at,raw)=row?;let mut item:Value=serde_json::from_str(&raw)?;item["at"]=json!(at);Ok(item)})
            .collect::<Result<Vec<_>,Error>>()?;
        let summary=c.prepare_cached(
            "SELECT count(*),coalesce(sum(CASE WHEN ((?1 AND sub.plan='Plus' AND sub.until_ms>?2)
               OR (?4 AND EXISTS (SELECT 1 FROM membership_terms mt WHERE mt.tenant=p.tenant
                   AND mt.plan='Plus' AND mt.starts_ms<=?2 AND mt.until_ms>?2)))
               AND f.suspended=0 AND f.published=1 AND cfg.settings->>'open'=1 AND NOT EXISTS(
                   SELECT 1 FROM pos_lan l WHERE l.tenant=p.tenant AND l.branch=p.branch AND l.closed IS NULL)
                THEN 1 ELSE 0 END),0),coalesce(sum(f.bytes),0),
                (SELECT coalesce(sum(visits),0) FROM shop_daily WHERE day>=?3),
                (SELECT coalesce(sum(orders),0) FROM shop_daily WHERE day>=?3)
             FROM shop_domains d JOIN shop_profiles f USING(code) JOIN branch_publications p USING(code)
             LEFT JOIN trial_subscriptions sub ON sub.tenant=p.tenant
             LEFT JOIN branch_settings cfg ON cfg.tenant=p.tenant AND cfg.branch=p.branch")?
             .query_row(params![membership::sandbox(),now,day-179,membership::settlements_enabled()], |r|Ok(json!({
                "stores":r.get::<_,i64>(0)?,"active":r.get::<_,i64>(1)?,"bytes":r.get::<_,i64>(2)?,
                "visits":r.get::<_,i64>(3)?,"orders":r.get::<_,i64>(4)?})))?;
        Ok(Json(json!({"rows":rows,"total":total,"reserved":reserved,"customReserved":custom,"summary":summary,"audit":audit})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Action {
    action: String,
    slug: String,
    reason: String,
}

pub(super) async fn manage(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Action>,
) -> Output {
    if !support::platform(&s) {
        return Err(Error::Forbidden);
    }
    let reason = v.reason.trim().to_owned();
    if !(8..=200).contains(&reason.chars().count())
        || reason.chars().any(char::is_control)
        || !host::dns(&v.slug)
    {
        return Err(Error::Invalid);
    }
    db.write.run(move|c|{
        let changed=match v.action.as_str(){
            "suspend"|"resume"=>c.execute(
                "UPDATE shop_profiles SET suspended=?1 WHERE code=(SELECT code FROM shop_aliases WHERE slug=?2)
                   AND suspended<>?1",params![v.action=="suspend",v.slug])?,
            "reserve"|"release"=>{
                if !host::manual(&v.slug) || host::protected(&v.slug) {return Err(Error::Invalid);}
                if v.action=="reserve" {
                    c.execute("INSERT OR IGNORE INTO shop_reserved SELECT ?1,?2
                        WHERE NOT EXISTS (SELECT 1 FROM shop_aliases WHERE slug=?1)",params![v.slug,now_ms()])?
                } else {
                    c.execute("DELETE FROM shop_reserved WHERE slug=?",[&v.slug])?
                }
            },
            _=>return Err(Error::Invalid),
        };
        if changed!=1 {return Err(Error::Conflict);}
        s.audit(c,"shop.manage",&json!({"action":v.action,"slug":v.slug,"reason":reason}).to_string())?;
        Ok(Json(json!({"ok":true})))
    }).await
}
