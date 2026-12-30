//! Customer credit is a private view over the merchant ledger. It is never part
//! of the offline ticket snapshot, the points balance, or the public QR lookup.
use super::{Database, Error, digest, now_ms, support_account};
use axum::{Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub(super) struct Request {
    session: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    List {
        before: Option<i64>,
    },
    Preview {
        code: String,
    },
    Accept {
        code: String,
        version: i64,
    },
    Unlink {
        id: i64,
        version: i64,
    },
    Dispute {
        id: i64,
        version: i64,
        ticket: i64,
        question: String,
    },
    Consent {
        id: i64,
        version: i64,
        enabled: bool,
    },
    History {
        id: i64,
        version: i64,
        #[serde(rename = "beforePurchase")]
        before_purchase: Option<i64>,
        #[serde(rename = "beforeEvent")]
        before_event: Option<i64>,
    },
}

pub(super) async fn handle(
    State(db): State<Database>,
    Json(Request { session, action }): Json<Request>,
) -> Result<Json<Value>, Error> {
    if matches!(action, Action::Preview { .. } | Action::Accept { .. }) {
        // Commit the attempt even for an expired or invalid invitation.
        let check = session.clone();
        db.write
            .metric(move |c| {
                let account = support_account(c, &check)?;
                let now = now_ms();
                c.execute("DELETE FROM wallet_attempts WHERE expires<=?", [now])?;
                if c.execute(
                    "INSERT INTO wallet_attempts VALUES(?,1,?)
                 ON CONFLICT(subject) DO UPDATE SET attempts=attempts+1 WHERE attempts<12",
                    params![digest(&format!("credit:{account}")), now + 60_000],
                )? == 0
                {
                    return Err(Error::Limited);
                }
                Ok(())
            })
            .await?;
    }
    if matches!(
        action,
        Action::Accept { .. }
            | Action::Unlink { .. }
            | Action::Dispute { .. }
            | Action::Consent { .. }
    ) {
        // Both session check and compare-and-swap run in the writer's savepoint.
        db.write.run(move |c| {
            let wallet = support_account(c, &session)?;
            match action {
                Action::Accept { code, version } => {
                    let invite = invitation(&code)?;
                    let (id, current, _) = preview(c, &invite)?;
                    if current != version { return Err(Error::Conflict); }
                    // A Wallet may access at most one account per store branch.
                    let updated = c.execute(
                        "UPDATE credit_accounts AS a SET wallet=?1,invite=NULL,expires=NULL,version=version+1
                         WHERE id=?2 AND invite=?3 AND wallet IS NULL AND expires>?4 AND version=?5
                           AND NOT EXISTS(SELECT 1 FROM credit_accounts b WHERE b.tenant=a.tenant
                               AND b.branch=a.branch AND b.wallet=?1)",
                        params![wallet,id,invite,now_ms(),version],
                    )?;
                    audit(c, updated, id, "credit.link")?;
                    Ok(Json(json!({"id":id})))
                }
                Action::Dispute{id,version,ticket,question}=>{
                    check_link(c,wallet,id,version)?;
                    let question=question.trim();
                    if question.is_empty() || question.encode_utf16().count()>300 || question.chars().any(char::is_control) {
                        return Err(Error::Invalid)
                    }
                    if c.execute("INSERT INTO credit_cases(account,ticket,at,wallet,question)
                            SELECT account,ticket,?3,?4,?5 FROM credit_debts WHERE account=?1 AND ticket=?2
                            ON CONFLICT DO NOTHING",params![id,ticket,now_ms(),wallet,question])?!=1 {
                        return Err(Error::Conflict)
                    }
                    let case=c.last_insert_rowid();
                    let updated=c.execute("UPDATE credit_accounts SET version=version+1 WHERE id=? AND wallet=? AND version=?",
                        params![id,wallet,version])?;
                    audit(c,updated,id,"credit.dispute")?;
                    Ok(Json(json!({"id":case})))
                }
                Action::Consent{id,version,enabled}=>{
                    check_link(c,wallet,id,version)?;
                    c.execute("INSERT INTO credit_contact(account,consent,start_hour,end_hour,actor,changed)
                        VALUES(?,?,9,19,'shopper',?) ON CONFLICT(account) DO UPDATE SET
                        consent=excluded.consent,actor=excluded.actor,changed=excluded.changed",
                        params![id,enabled,now_ms()])?;
                    let updated=c.execute("UPDATE credit_accounts SET version=version+1 WHERE id=? AND wallet=? AND version=?",
                        params![id,wallet,version])?;
                    audit(c,updated,id,if enabled {"notice.opt-in"}else{"notice.opt-out"})?;
                    Ok(Json(json!({"ok":true})))
                }
                Action::Unlink { id, version } => {
                    check_link(c, wallet, id, version)?;
                    let updated = c.execute(
                        "UPDATE credit_accounts SET wallet=NULL,invite=NULL,expires=NULL,version=version+1
                         WHERE id=? AND wallet=? AND version=?",
                        params![id,wallet,version],
                    )?;
                    audit(c, updated, id, "credit.unlink")?;
                    Ok(Json(json!({"ok":true})))
                }
                _ => Err(Error::Invalid),
            }
        }).await
    } else {
        db.read
            .run(move |c| {
                let tx = c.unchecked_transaction()?;
                let wallet = support_account(&tx, &session)?;
                let result = match action {
                    Action::Preview { code } => {
                        // Before consent disclose only the branch, never a debtor's
                        // name, payments, purchases or personal contact information.
                        let (_, version, shop) = preview(&tx, &invitation(&code)?)?;
                        json!({"shop":shop,"version":version})
                    }
                    Action::List { before } => accounts(&tx, wallet, before)?,
                    Action::History {
                        id,
                        version,
                        before_purchase,
                        before_event,
                    } => {
                        check_link(&tx, wallet, id, version)?;
                        history(&tx, wallet, id, before_purchase, before_event)?
                    }
                    _ => return Err(Error::Invalid),
                };
                tx.commit()?;
                Ok(Json(result))
            })
            .await
    }
}

fn invitation(code: &str) -> Result<[u8; 32], Error> {
    if code.len() != 12 || !code.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::Invalid);
    }
    Ok(digest(&code.to_ascii_uppercase()))
}

fn preview(c: &Connection, invite: &[u8; 32]) -> Result<(i64, i64, String), Error> {
    c.prepare_cached(
        "SELECT a.id,a.version,b.name FROM credit_accounts a
        JOIN branches b ON a.tenant=b.tenant AND a.branch=b.id
        WHERE a.invite=? AND a.wallet IS NULL AND a.expires>?",
    )?
    .query_row(params![invite, now_ms()], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    })
    .optional()?
    .ok_or(Error::NotFound)
}

fn audit(c: &Connection, updated: usize, id: i64, action: &str) -> Result<(), Error> {
    if updated != 1 {
        return Err(Error::Conflict);
    }
    c.execute(
        "INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
         SELECT tenant,branch,'shopper','shopper',?,?,CAST(id AS TEXT) FROM credit_accounts WHERE id=?",
        params![now_ms(),action,id]
    )?;
    Ok(())
}

fn check_link(c: &Connection, wallet: i64, id: i64, version: i64) -> Result<(), Error> {
    let current: i64 = c
        .prepare_cached("SELECT version FROM credit_accounts WHERE id=? AND wallet=?")?
        .query_row(params![id, wallet], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)?;
    if current != version {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn accounts(c: &Connection, wallet: i64, before: Option<i64>) -> Result<Value, Error> {
    let mut stmt = c.prepare_cached(
        "SELECT a.id,b.name,a.balance,a.version,
        (SELECT min(d.due) FROM credit_debts d WHERE d.account=a.id AND d.outstanding>0)
        FROM credit_accounts a JOIN branches b ON a.tenant=b.tenant AND a.branch=b.id
        WHERE a.wallet=? AND a.id<? ORDER BY a.id DESC LIMIT 51",
    )?;
    let mut list = stmt
        .query_map(params![wallet, before.unwrap_or(i64::MAX)], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?,"shop":r.get::<_,String>(1)?,"balance":r.get::<_,i64>(2)?,
                "version":r.get::<_,i64>(3)?,"due":r.get::<_,Option<String>>(4)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let next = next_page(&mut list, 50, "id");
    let today: String = c.query_row("SELECT date('now','localtime')", [], |r| r.get(0))?;
    Ok(json!({"accounts":list,"next":next,"today":today}))
}

fn next_page(rows: &mut Vec<Value>, limit: usize, key: &str) -> Option<i64> {
    if rows.len() <= limit {
        return None;
    }
    rows.truncate(limit);
    rows.last()?[key].as_i64()
}

// Independent cursors prevent a busy payment history from hiding a purchase.
// The upper bound 0 means the caller has already finished that list.
fn history(
    c: &Connection,
    wallet: i64,
    id: i64,
    purchases_before: Option<i64>,
    events_before: Option<i64>,
) -> Result<Value, Error> {
    // A debt carried in from a handwritten ledger has no sale, receipt or
    // line items. Its private merchant note never leaves the register.
    let opening = c
        .prepare_cached(
            "SELECT due,original,outstanding,waived FROM credit_debts WHERE account=? AND ticket<0",
        )?
        .query_row([id], |r| {
            Ok(json!({
                "due":r.get::<_,String>(0)?,"original":r.get::<_,i64>(1)?,
                "outstanding":r.get::<_,i64>(2)?,"waived":r.get::<_,i64>(3)?
            }))
        })
        .optional()?;
    let mut stmt = c.prepare_cached(
        "SELECT d.ticket,s.at,s.total,s.credited,d.original,d.outstanding,d.due,d.waived,
         (SELECT json_group_array(json_patch(json_object('name',l.value->>'name','qty',l.value->>'qty',
             'price',l.value->>'price','unit',l.value->>'unit',
             'refundedQty',coalesce(l.value->>'refundedQty',0)),
             iif(json_type(l.value,'$.pack')='object',json_object('pack',json_object(
                'name',l.value->>'$.pack.name','size',l.value->>'$.pack.size',
                'count',l.value->>'$.pack.count','price',l.value->>'$.pack.price')),'{}')))
             FROM json_each(s.body,'$.lines') l),
         (SELECT coalesce(sum(r.value->>'$.payments.Efectivo'),0) FROM json_each(s.body,'$.refunds') r)
         FROM credit_debts d JOIN credit_accounts a ON a.id=d.account
         JOIN pos_sales s ON s.id=d.ticket AND s.tenant=a.tenant AND s.branch=a.branch
         WHERE d.account=? AND d.ticket>0 AND d.ticket<? ORDER BY d.ticket DESC LIMIT 6",
    )?;
    let mut rows = stmt.query(params![id, purchases_before.unwrap_or(i64::MAX)])?;
    let mut items = vec![];
    while let Some(r) = rows.next()? {
        let lines: Value = serde_json::from_str(&r.get::<_, String>(8)?)?;
        items.push(json!({"ticket":r.get::<_,i64>(0)?,"at":r.get::<_,i64>(1)?,
            "total":r.get::<_,i64>(2)?,"credited":r.get::<_,i64>(3)?,
            "original":r.get::<_,i64>(4)?,"outstanding":r.get::<_,i64>(5)?,
            "due":r.get::<_,String>(6)?,"waived":r.get::<_,i64>(7)?,"lines":lines,
            "cashRefunded":r.get::<_,i64>(9)?}));
    }
    let next_purchase = next_page(&mut items, 5, "ticket");
    let mut events=c.prepare_cached(
        "SELECT id,ticket,at,kind,amount,balance FROM credit_events
         WHERE account=? AND id<? ORDER BY id DESC LIMIT 31"
    )?.query_map(params![id,events_before.unwrap_or(i64::MAX)],|r|Ok(json!({
        "id":r.get::<_,i64>(0)?,"ticket":r.get::<_,Option<i64>>(1)?,"at":r.get::<_,i64>(2)?,
        "kind":r.get::<_,String>(3)?,"amount":r.get::<_,i64>(4)?,"balance":r.get::<_,i64>(5)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let next_event = next_page(&mut events, 30, "id");
    let mut result = json!({"purchases":items,"events":events,"nextPurchase":next_purchase,"nextEvent":next_event});
    // Re-linking a ledger never transfers another Wallet's messages.
    let cases=c.prepare_cached("SELECT id,ticket,at,question,answer,closed_at FROM credit_cases
        WHERE account=? AND wallet=? ORDER BY closed_at IS NOT NULL,id DESC LIMIT 500")?
        .query_map(params![id,wallet],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"ticket":r.get::<_,i64>(1)?,
            "at":r.get::<_,i64>(2)?,"question":r.get::<_,String>(3)?,"answer":r.get::<_,Option<String>>(4)?,
            "closedAt":r.get::<_,Option<i64>>(5)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    result["cases"] = json!(cases);
    result["consent"] = json!(
        c.prepare_cached("SELECT 1 FROM credit_contact WHERE account=? AND consent")?
            .exists([id])?
    );
    let hours = c
        .prepare_cached("SELECT start_hour,end_hour FROM credit_contact WHERE account=?")?
        .query_row([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .optional()?
        .unwrap_or((9, 19));
    result["startHour"] = json!(hours.0);
    result["endHour"] = json!(hours.1);
    if let Some(opening) = opening {
        result["opening"] = opening;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn call(db: &Database, session: &str, mut data: Value) -> Result<Value, Error> {
        data["session"] = json!(session);
        let payload = serde_json::from_value(data).unwrap();
        handle(State(db.clone()), Json(payload)).await.map(|r| r.0)
    }

    #[tokio::test]
    async fn only_linked_private_buyer_gets_redacted_credit_until_unlinked() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("wallet.sqlite")).unwrap();
        let first = "a".repeat(64);
        let other = "b".repeat(64);
        let demo = "c".repeat(64);
        let sessions = [digest(&first), digest(&other), digest(&demo)];
        db.write.run(move |c|{
            c.execute_batch(
                r#"INSERT INTO wallet_accounts(id,phone,code,name,pin_hash) VALUES
                   (1,'525599999991','X','Uno','test'),(2,'525599999992','Y','Dos','test'),
                   (3,'525512345678','Z','Demo',NULL);
                   INSERT INTO branches(tenant,id,name) VALUES('shop','x','Centro');
                   INSERT INTO credit_accounts(id,tenant,branch,name,limit_cents,balance)
                   VALUES(1,'shop','x','private-name',30000,6000);
                   INSERT INTO pos_sales(id,tenant,branch,ref,at,body,total)
                   VALUES (1,'shop','x','private-ref',1000,
                   '{"sellerId":"private","lines":[{"id":1,"name":"Maíz","qty":500,"price":24000,"unit":"kg","cost":9000}]}',12000);
                   INSERT INTO credit_debts(ticket,account,due,original,outstanding) VALUES(1,1,'2030-03-01',10000,6000);
                   INSERT INTO credit_events(account,ticket,at,kind,amount,balance,actor,box,note)
                   VALUES (1,1,1000,'Cargo',10000,10000,'private','private','private'),
                          (1,1,2000,'Abono',-4000,6000,'private','private','private');"#
            )?;
            for (index,hash) in sessions.iter().enumerate(){
                c.execute("INSERT INTO wallet_sessions(digest,account,expires) VALUES(?,?,?)",
                 params![hash,index as i64 + 1,now_ms()+120_000])?;
            }
            c.execute("UPDATE credit_accounts SET invite=?,expires=? WHERE id=1",params![digest("ABCD98765432"),now_ms()+60_000])?;
            Ok(())
        }).await.unwrap();
        let preview = json!({"action":"preview","code":"abcd98765432"});
        assert_eq!(
            call(&db, &demo, preview.clone()).await,
            Err(Error::Unauthorized)
        );
        assert_eq!(
            call(&db, &first, preview).await.unwrap(),
            json!({"shop":"Centro","version":1})
        );
        let accept = json!({"action":"accept","code":"ABCD98765432","version":1});
        assert_eq!(
            call(&db, &first, accept.clone()).await.unwrap(),
            json!({"id":1})
        );
        assert_eq!(call(&db, &other, accept).await, Err(Error::NotFound));
        let list = call(&db, &first, json!({"action":"list"})).await.unwrap();
        assert_eq!(list["accounts"][0]["balance"], 6000);
        assert_eq!(list["accounts"][0]["due"], "2030-03-01");
        let history = json!({"action":"history","id":1,"version":2});
        assert_eq!(
            call(&db, &other, history.clone()).await,
            Err(Error::NotFound)
        );
        let details = call(&db, &first, history.clone()).await.unwrap();
        assert_eq!(details["events"][0]["amount"], -4000);
        assert_eq!(details["purchases"][0]["cashRefunded"], 0);
        assert_eq!(
            details["purchases"][0]["lines"][0],
            json!({"name":"Maíz","price":24000,"qty":500,"unit":"kg","refundedQty":0})
        );
        assert!(
            ![list.to_string(), details.to_string()]
                .join("")
                .contains("private")
        );
        let unlink = json!({"action":"unlink","id":1,"version":2});
        assert_eq!(
            call(&db, &other, unlink.clone()).await,
            Err(Error::NotFound)
        );
        assert_eq!(call(&db, &first, unlink).await.unwrap(), json!({"ok":true}));
        assert_eq!(call(&db, &first, history).await, Err(Error::NotFound));
    }
}
