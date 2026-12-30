//! Reminders require a fresh owner decision, never an automatic send.
//! Record the authorization and balance, not addresses or message bodies.
use super::*;

fn message(v: &Value, max: usize) -> Result<&str> {
    v.as_str()
        .map(str::trim)
        .filter(|t| {
            !t.is_empty()
                && t.encode_utf16().count() <= max
                && !t
                    .chars()
                    .any(|x| x.is_control() && !matches!(x, '\r' | '\n'))
        })
        .ok_or(Error::Invalid)
}

fn window(c: &Connection, a: &Value) -> Result<(i64, i64, &'static str)> {
    let key = id(&a["id"])?;
    let (start,end,hour,already):(i64,i64,i64,bool)=c.prepare_cached(
        "SELECT coalesce(start_hour,9),coalesce(end_hour,19),CAST(strftime('%H','now','localtime') AS INTEGER),
          EXISTS(SELECT 1 FROM credit_notices WHERE account=?1 AND day=date('now','localtime'))
          FROM credit_accounts a LEFT JOIN credit_contact p ON p.account=a.id WHERE a.id=?1")?
        .query_row([key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
    let reason = if a["balance"] == 0 {
        "Cuenta liquidada."
    } else if a["disputed"] == true {
        "Hay una aclaración pendiente."
    } else if a["consent"] != true {
        "Falta la autorización del cliente."
    } else if already {
        "Ya se preparó un aviso hoy."
    } else if !(start..end).contains(&hour) {
        "Fuera del horario autorizado."
    } else {
        ""
    };
    Ok((start, end, reason))
}

pub(crate) fn detail(c: &Connection, a: &Value, out: &mut Value) -> Result<()> {
    let (start, end, reason) = window(c, a)?;
    out["startHour"] = json!(start);
    out["endHour"] = json!(end);
    out["canRemind"] = json!(reason.is_empty());
    out["reminderReason"] = json!(reason);
    out["cases"]=json!(docs(c,"SELECT json_object('id',f.id,'ticket',f.ticket,'at',f.at,'question',f.question,
         'answer',f.answer,'closedAt',f.closed_at,'visibleInWallet',json(iif(f.wallet=a.wallet,'true','false')))
         FROM credit_cases f JOIN credit_accounts a ON a.id=f.account
         WHERE f.account=? ORDER BY f.closed_at IS NOT NULL,f.id DESC",
         [id(&a["id"])?])?);
    Ok(())
}

pub(super) fn write(
    c: &Connection,
    s: &Scope,
    v: &Value,
    a: &Value,
    action: &str,
) -> Result<Value> {
    let key = id(&a["id"])?;
    let now = now_ms();
    let result = match action {
        "consent" => {
            let enabled = v["enabled"].as_bool().ok_or(Error::Invalid)?;
            let (start, end) = if enabled {
                let start = number(&v["startHour"], 0, 23)?;
                (start, number(&v["endHour"], start + 1, 24)?)
            } else {
                (9, 19)
            };
            c.execute("INSERT INTO credit_contact(account,consent,start_hour,end_hour,actor,changed)
               VALUES(?,?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET consent=excluded.consent,
               start_hour=excluded.start_hour,end_hour=excluded.end_hour,actor=excluded.actor,changed=excluded.changed",
               params![key,enabled,start,end,s.user,now])?;
            s.audit(
                c,
                if enabled {
                    "notice.opt-in"
                } else {
                    "notice.opt-out"
                },
                &key.to_string(),
            )?;
            key
        }
        "remind" => {
            if !window(c, a)?.2.is_empty() {
                return Err(Error::Conflict);
            }
            message(&v["message"], 500)?;
            check(c.execute(
                "INSERT INTO credit_notices(account,actor,at,day,balance)
                VALUES(?,?,?,date('now','localtime'),?) ON CONFLICT DO NOTHING",
                params![key, s.user, now, id(&a["balance"])?],
            )?)?;
            c.last_insert_rowid()
        }
        "dispute" => {
            let ticket = number(&v["ticket"], -MAX, MAX)?;
            let question = message(&v["question"], 300)?;
            check(c.execute("INSERT INTO credit_cases(account,ticket,at,wallet,opened_by,question)
                SELECT a.id,d.ticket,?3,a.wallet,?4,?5 FROM credit_accounts a JOIN credit_debts d ON d.account=a.id
                WHERE a.id=?1 AND d.ticket=?2 ON CONFLICT DO NOTHING",
                params![key,ticket,now,s.user,question])?)?;
            c.last_insert_rowid()
        }
        "resolve" => {
            let case = id(&v["id"])?;
            check(c.execute("UPDATE credit_cases SET answer=?,closed_at=?,closed_by=? WHERE account=? AND id=? AND closed_at IS NULL",
                params![message(&v["answer"],300)?,now,s.user,key,case])?)?;
            case
        }
        _ => return Err(Error::Invalid),
    };
    check(c.execute(
        "UPDATE credit_accounts SET version=version+1 WHERE id=?",
        [key],
    )?)?;
    s.audit(c, &format!("credit.{action}"), &result.to_string())?;
    Ok(json!({"action":action,"id":result,"at":now}))
}
