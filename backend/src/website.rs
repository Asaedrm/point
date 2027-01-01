//! Public landing page. Only the platform operator sees aggregate reports.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    membership, support,
};
use axum::{Extension, Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;
type Output = Result<Json<Value>, Error>;
const DAY: i64 = 86_400_000;
const TEMPLATES: [(&str, &str, i64); 3] = [
    ("BUENFIN", "Buen Fin", 20),
    ("BLACK", "Black Friday", 25),
    ("NAVIDAD", "Navidad", 15),
];
const EVENTS: [&str; 16] = [
    "view", "plans", "demo", "login", "app", "wallet", "local", "pro", "plus", "charge", "install",
    "guide", "features", "coupon", "settings", "product",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    session: Uuid,
    event: String,
}

fn record(c: &Connection, v: Event, now: i64) -> Result<(), Error> {
    if !EVENTS.contains(&v.event.as_str()) || v.session.get_version_num() != 4 {
        return Err(Error::Invalid);
    }
    let day = now / DAY;
    // Only page loads need a session for distinct counts. Button totals cannot
    // be joined back to individual visits.
    let digest = Sha256::digest(v.session.as_bytes());
    let bucket: &[u8] = if v.event == "view" { &digest[..] } else { &[] };
    c.execute("DELETE FROM site_metrics WHERE day<=?", [day - 30])?;
    c.execute("INSERT INTO site_metrics VALUES(?,?,?,1) ON CONFLICT(day,session,event) DO UPDATE SET hits=hits+1",params![day,bucket,v.event])?;
    Ok(())
}

pub async fn track(State(db): State<Database>, Json(event): Json<Event>) -> Output {
    db.write
        .metric(move |c| {
            record(c, event, now_ms())?;
            Ok(Json(json!({})))
        })
        .await
}

fn enabled() -> bool {
    membership::sandbox() || membership::settlements_enabled()
}

fn active(c: &Connection, now: i64) -> Result<Option<Value>, Error> {
    if !enabled() {
        return Ok(None);
    }
    let sandbox = membership::sandbox();
    let row = c
        .query_row(
            "SELECT code,title,discount,ends FROM site_campaigns
       WHERE sandbox=?1 AND stopped IS NULL AND starts<=?2 AND ends>?2",
            params![sandbox, now],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((code, title, discount, ends)) = row else {
        return Ok(None);
    };
    let (price, _) = membership::rates::current_price(c, sandbox, "Pro", now)?;
    Ok(Some(
        json!({"title":title,"code":code,"discount":discount,"ends":ends,"sandbox":sandbox,"due":(price*(100-discount)+50)/100}),
    ))
}

pub async fn banner(State(db): State<Database>) -> Output {
    db.storefront
        .run(move |c| Ok(Json(json!({"offer":active(c,now_ms())?}))))
        .await
}

fn metrics(c: &Connection, now: i64, days: i64) -> Result<Value, Error> {
    let start = now / DAY - days + 1;
    let (views,sessions,clicks):(i64,i64,i64)=c.query_row("SELECT coalesce(sum(hits) FILTER(WHERE event='view'),0),
      count(DISTINCT session) FILTER(WHERE event='view'),coalesce(sum(hits) FILTER(WHERE event<>'view'),0)
      FROM site_metrics WHERE day BETWEEN ? AND ?",params![start,now/DAY],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let buttons=c.prepare("SELECT event,sum(hits) total FROM site_metrics WHERE day BETWEEN ? AND ? AND event<>'view'
        GROUP BY event ORDER BY total DESC,event")?.query_map(params![start,now/DAY],|r|Ok(json!({"key":r.get::<_,String>(0)?,"hits":r.get::<_,i64>(1)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"days":days,"views":views,"sessions":sessions,"clicks":clicks,"buttons":buttons}))
}

pub async fn report(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    if !support::platform(&s) {
        return Err(Error::Forbidden);
    }
    db.storefront.run(move|c|{
        let tx=c.unchecked_transaction()?;
        let now=now_ms();
        let sandbox=membership::sandbox();
        let (price,_)=membership::rates::current_price(&tx,sandbox,"Pro",now)?;
        let history=tx.prepare("SELECT code,title,starts,ends,stopped,discount,
            CASE WHEN sandbox=1 THEN (SELECT count(*) FROM trial_activations a WHERE a.code=p.code)
            ELSE (SELECT count(*) FROM site_redemptions a WHERE a.code=p.code) END
            FROM site_campaigns p WHERE sandbox=? ORDER BY starts DESC LIMIT 30")?
            .query_map([sandbox],|r|Ok(json!({"code":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,
            "starts":r.get::<_,i64>(2)?,"ends":r.get::<_,i64>(3)?,"stopped":r.get::<_,Option<i64>>(4)?,
            "discount":r.get::<_,i64>(5)?,"uses":r.get::<_,i64>(6)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let result=json!({"periods":[metrics(&tx,now,1)?,metrics(&tx,now,7)?,metrics(&tx,now,30)?],
            "enabled":enabled(),"sandbox":sandbox,"history":history,"active":active(&tx,now)?,
            "templates":templates(price,now),"now":now});
        tx.commit()?;
        Ok(Json(result))
    }).await
}

fn templates(price: i64, now: i64) -> Vec<Value> {
    TEMPLATES.iter().map(|(key,title,discount)|json!({"code":format!("{}-{}",key,now/DAY),
        "title":title,"discount":discount,"due":(price*(100-discount)+50)/100,"ends":(now/DAY+7)*DAY})).collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Campaign {
    code: String,
    publish: bool,
    due: i64,
}

fn update(c: &Connection, v: &Campaign, now: i64) -> Result<(), Error> {
    let sandbox = membership::sandbox();
    if !v.publish {
        if c.execute("UPDATE site_campaigns SET stopped=? WHERE sandbox=? AND code=? AND stopped IS NULL AND ends>?",params![now,sandbox,v.code,now])?!=1{return Err(Error::Conflict)}
        if sandbox {
            c.execute(
                "UPDATE trial_coupons SET active=0,version=version+1 WHERE code=?",
                [&v.code],
            )?;
        }
        return Ok(());
    }
    let (price, _) = membership::rates::current_price(c, sandbox, "Pro", now)?;
    let (_, title, discount) = TEMPLATES
        .into_iter()
        .find(|(key, _, _)| v.code == format!("{}-{}", key, now / DAY))
        .ok_or(Error::Invalid)?;
    let ends = (now / DAY + 7) * DAY;
    if active(c, now)?.is_some()
        || v.due != (price * (100 - discount) + 50) / 100
        || membership::rates::current_price(c, sandbox, "Pro", ends - 1)?.0 != price
    {
        return Err(Error::Conflict);
    }
    if c.execute(
        "INSERT OR IGNORE INTO site_campaigns VALUES(?,?,?,?,?,?,NULL)",
        params![sandbox, v.code, title, discount, now, ends],
    )? != 1
    {
        return Err(Error::Conflict);
    }
    if sandbox && c.execute("INSERT OR IGNORE INTO trial_coupons(code,plan,kind,benefit,starts,ends,max_uses,active,created)
        VALUES(?,'Pro','percent',?,?,?,1000000,1,?)",params![v.code,discount,now,ends,now])?!=1{return Err(Error::Conflict)}
    Ok(())
}

pub async fn change(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(v): Json<Campaign>,
) -> Output {
    if !support::platform(&s) || !enabled() {
        return Err(Error::Forbidden);
    }
    db.write
        .run(move |c| {
            update(c, &v, now_ms())?;
            s.audit(
                c,
                if v.publish {
                    "site.publish"
                } else {
                    "site.stop"
                },
                &v.code,
            )?;
            Ok(Json(json!({"ok":true})))
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite");
        crate::db::init(&path).unwrap();
        (dir, Connection::open(path).unwrap())
    }
    #[test]
    fn traffic_is_counted_by_session_and_expires() {
        let (_dir, c) = setup();
        let id = Uuid::new_v4();
        let now = DAY * 20_000;
        for (session, event, time) in [
            (id, "view", now - DAY),
            (id, "view", now),
            (id, "view", now),
            (id, "plans", now),
            (Uuid::new_v4(), "view", now - 8 * DAY),
        ] {
            record(
                &c,
                Event {
                    session,
                    event: event.into(),
                },
                time,
            )
            .unwrap();
        }
        let today = metrics(&c, now, 1).unwrap();
        assert_eq!(today["views"], 2);
        assert_eq!(today["sessions"], 1);
        assert_eq!(today["buttons"], json!([{"key":"plans","hits":1}]));
        assert_eq!(metrics(&c, now, 7).unwrap()["views"], 3);
        assert_eq!(metrics(&c, now, 30).unwrap()["sessions"], 2);
        assert!(
            record(
                &c,
                Event {
                    session: id,
                    event: "unlisted".into()
                },
                now
            )
            .is_err()
        );
        record(
            &c,
            Event {
                session: Uuid::new_v4(),
                event: "view".into(),
            },
            now + 30 * DAY,
        )
        .unwrap();
        assert_eq!(
            c.query_row("SELECT count(*) FROM site_metrics", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn preview_does_not_issue_and_stopping_disables_the_coupon() {
        let (_dir, c) = setup();
        let now = 20_000 * DAY;
        let t = templates(7900, now);
        let mut v = Campaign {
            code: t[0]["code"].as_str().unwrap().into(),
            publish: true,
            due: 1,
        };
        assert!(update(&c, &v, now).is_err());
        assert!(active(&c, now).unwrap().is_none());
        v.due = 6320;
        update(&c, &v, now).unwrap();
        assert_eq!(active(&c, now).unwrap().unwrap()["due"], 6320);
        assert!(active(&c, now + 7 * DAY).unwrap().is_none());
        assert!(update(&c, &v, now).is_err());
        v.publish = false;
        update(&c, &v, now).unwrap();
        assert!(active(&c, now).unwrap().is_none());
        assert_eq!(
            c.query_row("SELECT active FROM trial_coupons", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
