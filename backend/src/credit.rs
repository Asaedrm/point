//! Branch credit. The caller runs each command in sales::execute's savepoint:
//! the journal, stock, till, debt, audit and replay response commit together.
use super::*;

const COLUMNS: &str =
    "SELECT a.id,a.name,a.limit_cents,a.blocked,a.version,a.balance,a.wallet IS NOT NULL,
    coalesce(sum(d.outstanding) FILTER(WHERE d.due<date('now','localtime')),0), min(d.due),
    coalesce(a.expires>unixepoch('subsec')*1000,0),
    (SELECT p.at FROM credit_events p WHERE p.account=a.id AND p.kind='Abono'
       AND NOT EXISTS(SELECT 1 FROM credit_events x WHERE x.reverses=p.id)
       ORDER BY p.id DESC LIMIT 1),
    coalesce((SELECT remaining FROM credit_reservations WHERE account=a.id AND closed IS NULL),0),
    EXISTS(SELECT 1 FROM credit_cases WHERE account=a.id AND closed_at IS NULL),
    coalesce((SELECT consent FROM credit_contact WHERE account=a.id),0),
    (SELECT at FROM credit_notices WHERE account=a.id ORDER BY day DESC LIMIT 1)
    FROM credit_accounts a LEFT JOIN credit_debts d ON d.account=a.id AND d.outstanding>0
    WHERE a.tenant=?1 AND a.branch=?2";

fn account_row(r: &Row<'_>, owner: bool) -> rusqlite::Result<Value> {
    let mut item = json!({"id":r.get::<_,i64>(0)?, "name":r.get::<_,String>(1)?,
        "limit":r.get::<_,i64>(2)?, "blocked":r.get::<_,bool>(3)?,
        "version":r.get::<_,i64>(4)?, "balance":r.get::<_,i64>(5)?,
        "linked":r.get::<_,bool>(6)?, "overdue":r.get::<_,i64>(7)?,
        "nextDue":r.get::<_,Option<String>>(8)?,"invitePending":r.get::<_,bool>(9)?,
        "lastPayment":r.get::<_,Option<i64>>(10)?,
        "reserved":r.get::<_,i64>(11)?, "disputed":r.get::<_,bool>(12)?});
    if owner {
        item["consent"] = json!(r.get::<_, bool>(13)?);
        item["lastNotice"] = json!(r.get::<_, Option<i64>>(14)?);
    }
    Ok(item)
}

pub(super) fn account(c: &Connection, s: &Scope, key: i64) -> Result<Value> {
    c.prepare_cached(&format!("{COLUMNS} AND a.id=?3 GROUP BY a.id"))?
        .query_row(params![s.tenant, s.branch, key], |r| {
            account_row(r, s.role == "owner")
        })
        .optional()?
        .ok_or(Error::NotFound)
}

pub(super) fn enabled(c: &Connection, s: &Scope) -> Result<bool> {
    Ok(
        c.prepare_cached(
            "SELECT 1 FROM credit_settings WHERE tenant=? AND branch=? AND enabled=1",
        )?
        .exists(params![s.tenant, s.branch])?,
    )
}

fn checked(c: &Connection, s: &Scope, input: &Value) -> Result<Value> {
    let a = account(c, s, id(&input["id"])?)?;
    if a["version"] != input["version"] {
        return Err(Error::Conflict);
    }
    Ok(a)
}

pub(super) fn due<'a>(c: &Connection, v: &'a Value) -> Result<&'a str> {
    let d = text(&v["due"], 10)?;
    valid_day(c, d)?;
    if !c.prepare_cached("SELECT 1 WHERE ? BETWEEN date('now','localtime') AND date('now','localtime','+365 days')")?.exists([d])?{
        return Err(Error::Invalid)
    }
    Ok(d)
}

fn events(c: &Connection, s: &Scope, key: i64, after: i64, before: i64) -> Result<Vec<Value>> {
    let owner = s.role == "owner";
    let mut stmt = c.prepare_cached(
        "SELECT e.id,ticket,at,kind,amount,balance,box,coalesce(p.name,actor),note,actor
         FROM credit_events e LEFT JOIN staff p ON p.tenant=?4 AND p.id=e.actor
         WHERE account=?1 AND e.id>?2 AND e.id<?3 ORDER BY e.id DESC LIMIT ?5",
    )?;
    Ok(stmt
        .query_map(
            params![
                key,
                after,
                before,
                s.tenant,
                if after == 0 { 100 } else { -1 }
            ],
            |r| {
                Ok(json!({"id":r.get::<_,i64>(0)?, "ticket":r.get::<_,i64>(1)?,
            "at":r.get::<_,i64>(2)?, "kind":r.get::<_,String>(3)?,
            "amount":r.get::<_,i64>(4)?, "balance":r.get::<_,i64>(5)?,
            "box":r.get::<_,String>(6)?,
            "actor":if owner { r.get::<_,String>(7)? } else { String::new() },
            "actorId":if owner { r.get::<_,String>(9)? } else { String::new() },
            "note":if owner { r.get::<_,String>(8)? } else { String::new() }}))
            },
        )?
        .collect::<rusqlite::Result<_>>()?)
}

fn attempt(c: &Connection, s: &Scope, request: &Value) -> Result<Value> {
    s.require("sell")?;
    let raw:Option<(String,String)>=c.prepare_cached(
        "SELECT action,result FROM pos_requests WHERE tenant=? AND branch=? AND actor=? AND request_id=?
           AND action IN ('/sales','/credit','/refunds')")?
        .query_row(params![s.tenant,s.branch,s.user,text(request,100)?], |r| Ok((r.get(0)?,r.get(1)?))).optional()?;
    if let Some((action, body)) = raw {
        let reply: Value = serde_json::from_str(&body)?;
        match action.as_str() {
            "/sales" if reply["method"] == "Fiado" => (),
            "/refunds" if reply["sale"]["method"] == "Fiado" => {
                receipt(c, s, text(&reply["sale"]["ref"], 35)?)?;
            }
            "/credit"
                if reply["action"] == "pay"
                    || (s.role == "owner" && reply["action"] == "reverse") => {}
            _ => return Ok(json!({"found":false})),
        }
        return Ok(json!({"found":true,"result":reply}));
    }
    Ok(json!({"found":false}))
}

// Undo allocations one by one in reverse order. Stop at new charges, returns
// and adjustments, even when one payment covered multiple tickets.
fn reversible(c: &Connection, key: i64) -> Result<Option<i64>> {
    Ok(c.prepare_cached(
        "SELECT CASE WHEN e.kind='Abono' THEN e.id END
           FROM credit_events e WHERE e.account=? AND e.kind<>'Reverso'
           AND NOT EXISTS(SELECT 1 FROM credit_events x WHERE x.reverses=e.id)
           ORDER BY e.id DESC LIMIT 1",
    )?
    .query_row([key], |r| r.get::<_, Option<i64>>(0))
    .optional()?
    .flatten())
}

pub(super) fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("credit")?;
    if let Some(request) = v.get("attempt") {
        return attempt(c, s, request);
    }
    let today = day(c)?;
    let on = enabled(c, s)?;
    if let Some(raw) = v.get("id") {
        let key = id(raw)?;
        let a = account(c, s, key)?;
        let before = v.get("before").map(id).transpose()?.unwrap_or(MAX);
        let history = events(c, s, key, 0, before)?;
        let next = history
            .last()
            .filter(|_| history.len() == 100)
            .map(|r| &r["id"]);
        let debts=docs(c,
            "SELECT json_object('ticket',ticket,'due',due,'original',original,'outstanding',outstanding,'waived',waived)
             FROM credit_debts WHERE account=? AND outstanding>0 ORDER BY due,ticket",[key])?;
        let undo = if s.role == "owner" {
            reversible(c, key)?
        } else {
            None
        };
        let mut detail = json!({"account":a,"debts":debts,"events":history,"next":next,
            "today":today,"enabled":on,"reversible":undo});
        if s.role == "owner" {
            continuity::detail(c, &a, &mut detail)?;
        }
        return Ok(detail);
    }
    let accounts = c
        .prepare_cached(&format!(
            "{COLUMNS} GROUP BY a.id ORDER BY a.name COLLATE NOCASE,a.id"
        ))?
        .query_map(params![s.tenant, s.branch], |r| {
            account_row(r, s.role == "owner")
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut report = json!({"enabled":on,"today":today});
    if s.role == "owner" {
        for key in ["balance", "overdue"] {
            let total = accounts
                .iter()
                .try_fold(0i64, |acc, a| {
                    acc.checked_add(a[key].as_i64()?).filter(|n| *n <= MAX)
                })
                .ok_or(Error::Invalid)?;
            report[key] = json!(total);
        }
        // Bucket individual tickets. A customer with one overdue ticket can
        // also have a different ticket whose due date has not yet arrived.
        report["aging"] = c
            .prepare_cached(
                "WITH debts(days, amount) AS (
                SELECT julianday(?3)-julianday(d.due),d.outstanding
                FROM credit_accounts a JOIN credit_debts d ON d.account=a.id
                WHERE a.tenant=?1 AND a.branch=?2 AND d.outstanding>0)
             SELECT coalesce(sum(amount) FILTER(WHERE days<=0),0),
                    coalesce(sum(amount) FILTER(WHERE days BETWEEN 1 AND 7),0),
                    coalesce(sum(amount) FILTER(WHERE days BETWEEN 8 AND 30),0),
                    coalesce(sum(amount) FILTER(WHERE days>30),0) FROM debts",
            )?
            .query_row(params![s.tenant, s.branch, today], |r| {
                Ok(json!({
                "current":r.get::<_,i64>(0)?, "week":r.get::<_,i64>(1)?,
                "month":r.get::<_,i64>(2)?, "older":r.get::<_,i64>(3)?}))
            })?;
        let breakdown = docs(
            c,
            "SELECT json_object('actor',coalesce(p.name,e.actor),'actorId',e.actor,
                    'charged',sum(CASE WHEN e.kind='Cargo' THEN e.amount ELSE 0 END),
                    'paid',-sum(CASE WHEN e.kind IN ('Abono','Reverso') THEN e.amount ELSE 0 END))
             FROM credit_accounts a JOIN credit_events e ON e.account=a.id
             LEFT JOIN staff p ON p.tenant=a.tenant AND p.id=e.actor
             WHERE a.tenant=?1 AND a.branch=?2 AND e.kind IN ('Cargo','Abono','Reverso')
               AND e.at>=unixepoch(?3,'utc')*1000 AND e.at<unixepoch(?3,'+1 day','utc')*1000
             GROUP BY e.actor ORDER BY coalesce(p.name,e.actor),e.actor",
            params![s.tenant, s.branch, today],
        )?;
        for (key, field) in [("chargedToday", "charged"), ("paidToday", "paid")] {
            let total = breakdown
                .iter()
                .try_fold(0i64, |sum, entry| {
                    sum.checked_add(entry[field].as_i64()?)
                        .filter(|x| (-MAX..=MAX).contains(x))
                })
                .ok_or(Error::Invalid)?;
            report[key] = json!(total);
        }
        report["breakdown"] = json!(breakdown);
    }
    report["accounts"] = Value::Array(accounts);
    Ok(report)
}

struct Entry<'a> {
    kind: &'static str,
    amount: i64,
    at: i64,
    ticket: i64,
    note: &'a str,
    reverses: Option<i64>,
}

fn record(c: &Connection, s: &Scope, v: &Value, key: i64, e: Entry<'_>) -> Result<()> {
    // Even an all-cash refund on a settled credit ticket updates its Wallet history.
    let balance: i64 = c
        .prepare_cached(
            "UPDATE credit_accounts SET balance=balance+?1,version=version+1
        WHERE tenant=?2 AND branch=?3 AND id=?4 AND balance+?1 BETWEEN 0 AND 99999999999
        AND (?1<=0 OR balance+?1+coalesce((SELECT remaining FROM credit_reservations
             WHERE account=?4 AND closed IS NULL),0)<=limit_cents)
        RETURNING balance",
        )?
        .query_row(params![e.amount, s.tenant, s.branch, key], |r| r.get(0))
        .optional()?
        .ok_or(Error::Conflict)?;
    let cashier = matches!(e.kind, "Cargo" | "Abono" | "Devolución" | "Reverso");
    let (till, shift) = if cashier {
        (text(&v["box"], 100)?, Some(text(&v["shiftId"], 100)?))
    } else {
        ("", None)
    };
    c.prepare_cached("INSERT INTO credit_events(account,ticket,at,kind,amount,balance,box,actor,note,shift_id,reverses)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)")?.execute(params![key,e.ticket,e.at,e.kind,e.amount,balance,till,s.user,e.note,shift,e.reverses])?;
    Ok(())
}

// Construct the credit metadata here, never copy it from the customer's request.
pub(super) fn checkout(c: &Connection, s: &Scope, v: &Value, draft: &Value) -> Result<Value> {
    s.require("credit")?;
    let src = &v["credit"];
    let total = id(&draft["total"])?;
    let initial = number(&v["received"], 0, total - 1)?;
    if v["payments"] != json!({"Efectivo":initial}) {
        return Err(Error::Invalid);
    }
    let debt = total - initial;
    let key = id(&src["id"])?;
    let (due, consumption) = if src.get("reservation").is_some() {
        (
            text(&src["due"], 10)?,
            Some(continuity::consume(c, s, v, debt)?),
        )
    } else {
        if !enabled(c, s)? {
            return Err(Error::Forbidden);
        }
        let a = checked(c, s, src)?;
        if a["blocked"] != false
            || a["overdue"] != 0
            || debt
                > id(&a["limit"])?
                    - number(&a["balance"], 0, PRICE)?
                    - number(&a["reserved"], 0, PRICE)?
        {
            return Err(Error::Conflict);
        }
        (due(c, src)?, None)
    };
    let name = text(&v["box"], 100)?;
    let mut data = json!({"box":name,"lines":draft["lines"],"payments":v["payments"],"received":initial,
        "credit":{"id":key,"due":due,"original":debt,"outstanding":debt,"waived":0}});
    if let Some(ref spend) = consumption {
        data["credit"]["provisional"] = json!(spend.folio());
    }
    apply_cash(c, s, name, initial)?;
    let sale = save_sale(c, s, data, None, v.get("ref"))?;
    let ticket = id(&sale["id"])?;
    c.prepare_cached(
        "INSERT INTO credit_debts(ticket,account,due,original,outstanding) VALUES(?,?,?,?,?)",
    )?
    .execute(params![ticket, key, due, debt, debt])?;
    if let Some(spend) = consumption {
        spend.save(c, ticket)?;
    }
    record(
        c,
        s,
        v,
        key,
        Entry {
            kind: "Cargo",
            amount: debt,
            at: id(&sale["at"])?,
            ticket,
            note: "",
            reverses: None,
        },
    )?;
    Ok(sale)
}

pub(super) fn write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("credit")?;
    let action = text(&v["action"], 20)?;
    if action == "pay" {
        s.require("sell")?
    } else {
        s.require_owner()?
    }
    if action != "create" && v.get("opening").is_some() {
        return Err(Error::Invalid);
    }
    if action == "enable" {
        let on = v["enabled"].as_bool().ok_or(Error::Invalid)?;
        c.prepare_cached(
            "INSERT INTO credit_settings VALUES(?,?,?)
            ON CONFLICT(tenant,branch) DO UPDATE SET enabled=excluded.enabled",
        )?
        .execute(params![s.tenant, s.branch, on])?;
        s.audit(
            c,
            if on {
                "credit.enabled"
            } else {
                "credit.paused"
            },
            &s.branch,
        )?;
        return Ok(json!({"enabled":on}));
    }
    let key = if action == "create" {
        c.prepare_cached("INSERT INTO credit_accounts(tenant,branch,name,limit_cents) VALUES(?,?,?,?) RETURNING id")?
           .query_row(params![s.tenant,s.branch,text(&v["name"],80)?,number(&v["limit"],1,PRICE)?], |r| r.get::<_,i64>(0))?
    } else {
        let a = checked(c, s, v)?;
        id(&a["id"])?
    };
    let cursor: i64 = c
        .prepare_cached("SELECT coalesce(max(id),0) FROM credit_events WHERE account=?")?
        .query_row([key], |r| r.get(0))?;
    let now = now_ms();
    match action {
        "create" => {
            if let Some(src) = v.get("opening") {
                let amount = number(&src["amount"], 1, id(&v["limit"])?)?;
                let note = text(&src["note"], 200)?;
                let date = due(c, src)?;
                c.prepare_cached(
                    "INSERT INTO credit_debts(ticket,account,due,original,outstanding)
                   VALUES(?,?,?,?,?)",
                )?
                .execute(params![-key, key, date, amount, amount])?;
                record(
                    c,
                    s,
                    v,
                    key,
                    Entry {
                        ticket: -key,
                        at: now,
                        kind: "Apertura",
                        amount,
                        note,
                        reverses: None,
                    },
                )?;
            }
        }
        "update" => {
            let name = text(&v["name"], 80)?;
            let blocked = v["blocked"].as_bool().ok_or(Error::Invalid)?;
            let limit = number(&v["limit"], 1, PRICE)?;
            check(c.prepare_cached("UPDATE credit_accounts SET name=?1,blocked=?2,limit_cents=?3,version=version+1,
                invite=NULL,expires=NULL WHERE id=?4 AND balance+coalesce((SELECT remaining
                  FROM credit_reservations WHERE account=?4 AND closed IS NULL),0)<=?3")?
                .execute(params![name,blocked,limit,key])?)?;
        }
        "invite" => {
            let raw = Uuid::new_v4().simple().to_string()[..12].to_ascii_uppercase();
            let expires = now + 600_000;
            let digest: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
            check(
                c.prepare_cached(
                    "UPDATE credit_accounts SET invite=?,expires=?,version=version+1
                WHERE id=? AND wallet IS NULL",
                )?
                .execute(params![digest, expires, key])?,
            )?;
            s.audit(c, "credit.invite", &key.to_string())?;
            return Ok(json!({"id":key,"code":raw,"expires":expires}));
        }
        "unlink" => {
            check(c.prepare_cached("UPDATE credit_accounts SET wallet=NULL,invite=NULL,expires=NULL,version=version+1
                WHERE id=? AND (wallet IS NOT NULL OR invite IS NOT NULL)")?.execute([key])?)?;
        }
        "pay" | "adjust" | "reverse" | "reschedule" => {
            change(c, s, v, key, now)?;
        }
        _ => return Err(Error::Invalid),
    }
    s.audit(c, &format!("credit.{action}"), &key.to_string())?;
    Ok(
        json!({"id":key,"action":action,"account":account(c,s,key)?,"events":events(c,s,key,cursor,MAX)?}),
    )
}

// One user action can settle several tickets. Record one allocation per ticket
// but exactly one till receipt for the sum. A stale amount rolls back the batch.
fn change(c: &Connection, s: &Scope, v: &Value, key: i64, at: i64) -> Result<()> {
    let action = text(&v["action"], 20)?;
    let note = if action == "pay" {
        ""
    } else {
        text(&v["note"], 200)?
    };
    let cash = matches!(action, "pay" | "reverse");
    let till = if cash {
        let till = text(&v["box"], 100)?;
        require_shift(c, s, till, v)?;
        till
    } else {
        ""
    };
    let debt_key = |value: &Value| {
        if *value == -key { Ok(-key) } else { id(value) }
    };
    let (kind, target, amount, reverse) = match action {
        "reverse" => {
            let last = reversible(c, key)?.ok_or(Error::Conflict)?;
            if id(&v["event"])? != last {
                return Err(Error::Conflict);
            }
            let (ticket, paid): (i64, i64) = c
                .prepare_cached(
                    "SELECT ticket,-amount FROM credit_events
                WHERE id=? AND account=? AND kind='Abono'",
                )?
                .query_row(params![last, key], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?
                .ok_or(Error::Conflict)?;
            ("Reverso", Some(ticket), paid, Some(last))
        }
        "adjust" => (
            "Ajuste",
            Some(debt_key(&v["ticket"])?),
            number(&v["amount"], 1, PRICE)?,
            None,
        ),
        "reschedule" => ("Plazo", Some(debt_key(&v["ticket"])?), 0, None),
        "pay" => (
            "Abono",
            v.get("ticket").map(debt_key).transpose()?,
            number(&v["amount"], 1, PRICE)?,
            None,
        ),
        _ => return Err(Error::Invalid),
    };
    let mut remaining = amount;
    let tickets: Vec<i64> = if let Some(t) = target {
        vec![t]
    } else {
        c.prepare_cached(
            "SELECT ticket FROM credit_debts WHERE account=? AND outstanding>0 ORDER BY due,ticket",
        )?
        .query_map([key], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?
    };
    for ticket in tickets {
        let (body, mut date, current, mut waived): (Option<String>, String, i64, i64) = c
            .prepare_cached(
                "SELECT t.body,d.due,d.outstanding,d.waived
                 FROM credit_debts d LEFT JOIN pos_sales t ON t.id=d.sale
                 WHERE ((t.tenant=? AND t.branch=?) OR d.ticket<0)
                 AND d.ticket=? AND d.account=? AND (d.outstanding>0 OR ?)",
            )?
            .query_row(
                params![s.tenant, s.branch, ticket, key, reverse.is_some()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(Error::Conflict)?;
        let paid = if reverse.is_some() {
            remaining
        } else {
            current.min(remaining)
        };
        let delta = if reverse.is_some() { paid } else { -paid };
        let outstanding = current + delta;
        let mut reason = note.to_owned();
        if action == "adjust" {
            waived += paid;
        } else if action == "reschedule" {
            let new = due(c, v)?;
            if date == new {
                return Err(Error::Conflict);
            }
            reason = format!("{date} → {new}. {note}");
            date = new.to_owned();
        }
        check(
            c.prepare_cached(
                "UPDATE credit_debts SET due=?,outstanding=?,waived=?
            WHERE ticket=? AND account=? AND outstanding=?",
            )?
            .execute(params![date, outstanding, waived, ticket, key, current])?,
        )?;
        if let Some(body) = body {
            let mut sale: Value = serde_json::from_str(&body)?;
            if sale["credit"]["id"] != key || sale["credit"]["outstanding"] != current {
                return Err(Error::Conflict);
            }
            sale["credit"]["outstanding"] = json!(outstanding);
            sale["credit"]["due"] = json!(date);
            sale["credit"]["waived"] = json!(waived);
            if cash {
                sale["payments"]["Efectivo"] =
                    json!(number(&sale["payments"]["Efectivo"], 0, MAX)? - delta);
            }
            persist(c, s, &sale)?;
        }
        record(
            c,
            s,
            v,
            key,
            Entry {
                ticket,
                at,
                kind,
                amount: delta,
                note: &reason,
                reverses: reverse,
            },
        )?;
        remaining -= paid;
        if remaining == 0 {
            break;
        }
    }
    if remaining != 0 {
        return Err(Error::Conflict);
    }
    if cash {
        let movement = if reverse.is_some() { -amount } else { amount };
        apply_cash(c, s, till, movement)?;
        crate::operations::receipt(c, s, at, till, [movement, 0, 0, 0], movement < 0)?;
    }
    Ok(())
}

// Non-cash portions of a return cancel the open receivable, then any
// written-off portion. Only the remainder can actually leave the drawer.
pub(super) fn refund(
    c: &Connection,
    s: &Scope,
    v: &Value,
    sale: &mut Value,
    total: i64,
    at: i64,
) -> Result<(i64, i64)> {
    s.require("credit")?;
    let ticket = id(&sale["id"])?;
    let credit = &mut sale["credit"];
    let key = id(&credit["id"])?;
    let prior = number(&credit["outstanding"], 0, PRICE)?;
    if v["expectedOutstanding"] != prior || v.get("replacement").is_some() {
        return Err(Error::Conflict);
    }
    let reduction = total.min(prior);
    let waived = number(&credit["waived"], 0, PRICE)?;
    let cancelled = waived.min(total - reduction);
    check(
        c.prepare_cached(
            "UPDATE credit_debts SET outstanding=outstanding-?,waived=waived-?
        WHERE ticket=? AND account=? AND outstanding=? AND waived=?",
        )?
        .execute(params![reduction, cancelled, ticket, key, prior, waived])?,
    )?;
    credit["outstanding"] = json!(prior - reduction);
    credit["waived"] = json!(waived - cancelled);
    record(
        c,
        s,
        v,
        key,
        Entry {
            ticket,
            at,
            kind: "Devolución",
            amount: -reduction,
            note: "",
            reverses: None,
        },
    )?;
    Ok((reduction + cancelled, cancelled))
}
