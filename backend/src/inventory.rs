use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    membership,
};
use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    routing::get,
};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/inventory-insights", get(insights))
        .route("/branch-comparison", get(comparison))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Period {
    days: i64,
    offset_minutes: i64,
}

impl Period {
    fn bounds(&self, now: i64, max_days: i64) -> Result<(i64, i64, i64), Error> {
        if !matches!(self.days, 7 | 30 | 90 | 365)
            || !(-720..=840).contains(&self.offset_minutes)
            || self.offset_minutes % 15 != 0
        {
            return Err(Error::Invalid);
        }
        if self.days > max_days {
            return Err(Error::Forbidden);
        }
        let offset = self.offset_minutes / 15;
        let end = ((now / 900000 + offset) / 96 + 1) * 96 - offset;
        Ok((end - 96 * self.days, end, offset))
    }
}

async fn insights(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Query(p): Query<Period>,
) -> Result<Json<Value>, Error> {
    s.require("inventory")?;
    s.require_reports()?;
    db.read
        .run(move |c| {
            let tx = c.unchecked_transaction()?;
            let result = inventory(&tx, &s, &p, now_ms())?;
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

fn inventory(c: &Connection, s: &Scope, p: &Period, now: i64) -> Result<Value, Error> {
    let (plan, _) = membership::current(c, s, now)?;
    let advanced = plan != "Esencial";
    let (from, to, offset) = p.bounds(now, membership::days(&plan))?;
    // Epoch day 0 was Thursday. Use integer slots so Monday is 0, including
    // across midnight at negative offsets. Never send tickets to the client.
    let mut stmt = c.prepare_cached(
        "SELECT product,sum(units),CASE WHEN ?5 THEN ((slot+?6)/96+3)%7 END AS weekday,
            CASE WHEN ?5 THEN ((slot+?6)/4)%24 END AS hour
         FROM inventory_slots WHERE tenant=?1 AND branch=?2 AND slot>=?3 AND slot<?4
         GROUP BY product,weekday,hour LIMIT 100001",
    )?;
    let rows = stmt
        .query_map(
            params![s.tenant, s.branch, from, to, advanced, offset],
            |r| {
                let mut row = json!({"id":r.get::<_,i64>(0)?,"qty":r.get::<_,i64>(1)?});
                if advanced {
                    row["weekday"] = json!(r.get::<_, i64>(2)?);
                    row["hour"] = json!(r.get::<_, i64>(3)?);
                }
                Ok(row)
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.len() > 100000 {
        return Err(Error::Full);
    }
    Ok(json!({"plan":plan,"advanced":advanced,"rows":rows}))
}

async fn comparison(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Query(p): Query<Period>,
) -> Result<Json<Value>, Error> {
    s.require_owner()?;
    db.read.run(move|c|{
        let tx=c.unchecked_transaction()?;
        let now=now_ms();
        if membership::current(&tx,&s,now)?.0!="Plus" { return Err(Error::Forbidden) }
        let (from,to,_)=p.bounds(now,365)?;
        let branches=tx.prepare_cached(
            "SELECT b.id,b.name,coalesce(sum(t.total-t.credited) FILTER(WHERE t.at>=?2),0),
             coalesce(sum(t.total-t.credited) FILTER(WHERE t.at<?2),0),
             count(t.id) FILTER(WHERE t.at>=?2 AND t.total>t.credited)
             FROM branches b LEFT JOIN pos_sales t ON t.tenant=b.tenant AND t.branch=b.id
             AND t.at>=?4 AND t.at<?3 WHERE b.tenant=?1 GROUP BY b.id ORDER BY 3 DESC,b.name")?
            .query_map(params![s.tenant,from*900000,to*900000,(2*from-to)*900000],|r|
                Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,
                    "total":r.get::<_,i64>(2)?,"previous":r.get::<_,i64>(3)?,"tickets":r.get::<_,i64>(4)?})))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        tx.commit()?;
        Ok(Json(json!({"branches":branches})))
    }).await
}
