//! Physical drawer movements, blind counts, and operator/day filters.
//! Sale value and actual receipts are separate for layaways and store credit.
use super::*;

pub(crate) fn flow(
    c: &Connection,
    s: &Scope,
    at: i64,
    till: &str,
    sold: i64,
    collected: i64,
    cash: i64,
) -> Result<()> {
    c.prepare_cached(
        "INSERT INTO counter_flow(tenant,branch,at,actor,box,shift_id,sold,collected,cash)
        VALUES(?1,?2,?3,?4,?5,(SELECT shift_id FROM pos_shifts
            WHERE tenant=?1 AND branch=?2 AND name=?5 AND cut_id IS NULL),?6,?7,?8)",
    )?
    .execute(params![
        s.tenant, s.branch, at, s.user, till, sold, collected, cash
    ])?;
    Ok(())
}

pub(super) fn record_sale(c: &Connection, s: &Scope, sale: &Value) -> Result<()> {
    let name = text(&sale["box"], 100)?;
    check(c.prepare_cached("INSERT INTO counter_sales(ticket,tenant,branch,shift_id)
        SELECT ?,tenant,branch,shift_id FROM pos_shifts WHERE tenant=? AND branch=? AND name=? AND cut_id IS NULL")?
        .execute(params![id(&sale["id"])?,s.tenant,s.branch,name])?)?;
    flow(c, s, id(&sale["at"])?, name, id(&sale["total"])?, 0, 0)
}

pub(super) struct First {
    id: i64,
    user: String,
    count: i64,
    pieces: Value,
    expected: i64,
}

pub(super) fn pending(c: &Connection, s: &Scope, name: &str) -> Result<Option<First>> {
    let row=c.prepare_cached("SELECT f.id,f.actor,f.count,f.pieces,f.expected FROM counter_counts f
        JOIN pos_shifts h USING(tenant,branch,shift_id)
        WHERE h.tenant=? AND h.branch=? AND h.name=? AND h.cut_id IS NULL AND f.cut IS NULL AND f.cancelled IS NULL")?
        .query_row(params![s.tenant,s.branch,name],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get::<_,String>(3)?,r.get(4)?))).optional()?;
    row.map(|(id, user, count, raw, expected)| {
        Ok(First {
            id,
            user,
            count,
            expected,
            pieces: serde_json::from_str(&raw)?,
        })
    })
    .transpose()
}

fn count_pieces(pieces: &Value) -> Result<i64> {
    let mut total = 0;
    for (coin, n) in pieces.as_object().ok_or(Error::Invalid)? {
        let value = coin.parse::<i64>().map_err(|_| Error::Invalid)?;
        if !matches!(
            value,
            100000
                | 50000
                | 20000
                | 10000
                | 5000
                | 2000
                | 1000
                | 500
                | 200
                | 100
                | 50
                | 20
                | 10
                | 5
        ) || value.to_string() != *coin
        {
            return Err(Error::Invalid);
        }
        total += value * number(n, 0, QTY)?;
    }
    if total > PRICE {
        return Err(Error::Invalid);
    }
    Ok(total)
}

fn count(c: &Connection, s: &Scope, v: &Value, name: &str, expected: i64) -> Result<Value> {
    let pieces = &v["pieces"];
    let amount = count_pieces(pieces)?;
    let first = if let Some(first) = pending(c, s, name)? {
        if (first.user != s.user && s.role != "owner")
            || v["firstId"] != first.id
            || first.expected != expected
        {
            return Err(Error::Conflict);
        }
        first
    } else {
        if v.get("firstId").is_some() {
            return Err(Error::Conflict);
        }
        c.prepare_cached(
            "INSERT INTO counter_counts(tenant,branch,shift_id,actor,at,count,expected,pieces)
            VALUES(?,?,?,?,?,?,?,?)",
        )?
        .execute(params![
            s.tenant,
            s.branch,
            text(&v["shiftId"], 100)?,
            s.user,
            now_ms(),
            amount,
            expected,
            pieces.to_string()
        ])?;
        let first = c.last_insert_rowid();
        if amount != expected {
            // Never return the expected amount or even the sign of the error.
            return Ok(json!({"id":first,"recount":true}));
        }
        First {
            id: first,
            user: s.user.clone(),
            count: amount,
            pieces: pieces.clone(),
            expected,
        }
    };
    let mut cut = close_till(c, s, v, name, amount)?;
    let key = id(&cut["id"])?;
    check(c.prepare_cached("UPDATE counter_counts SET cut=?,second=? WHERE id=? AND cut IS NULL AND cancelled IS NULL")?
        .execute(params![key,v.get("firstId").map(|_|pieces.to_string()),first.id])?)?;
    if amount != expected {
        s.audit(c, "cash.difference", &key.to_string())?
    }
    cut["recount"] = json!(false);
    cut["actor"] = json!(actor_name(c, s)?);
    cut["actorId"] = json!(s.user);
    cut["firstCount"] = json!(first.count);
    cut["firstPieces"] = first.pieces;
    cut["pieces"] = pieces.clone();
    Ok(cut)
}

fn actor_name(c: &Connection, s: &Scope) -> Result<String> {
    Ok(
        c.prepare_cached("SELECT name FROM staff WHERE tenant=? AND id=?")?
            .query_row(params![s.tenant, s.user], |r| r.get(0))
            .optional()?
            .unwrap_or_else(|| s.user.clone()),
    )
}

pub(super) fn write(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("tills")?;
    let name = text(&v["box"], 100)?;
    require_shift(c, s, name, v)?;
    let action = text(&v["action"], 20)?;
    let expected: i64 = c
        .prepare_cached(
            "SELECT float+cash FROM pos_tills WHERE tenant=? AND branch=? AND name=? AND open=1",
        )?
        .query_row(params![s.tenant, s.branch, name], |r| r.get(0))
        .optional()?
        .ok_or(Error::Conflict)?;
    if action == "count" {
        continuity::guard(c, s, Some(name))?;
        return count(c, s, v, name, expected);
    }
    if !matches!(action, "in" | "out" | "expense") {
        return Err(Error::Invalid);
    }
    if pending(c, s, name)?.is_some() {
        return Err(Error::Conflict);
    }
    let shift = text(&v["shiftId"], 100)?;
    let amount = number(&v["amount"], 1, PRICE)?;
    let concept = text(&v["concept"], 100)?;
    if action != "in" && amount > expected {
        return Err(Error::Conflict);
    }
    let at = now_ms();
    let (expense, category) = if action == "expense" {
        (
            Some(crate::operations::cash_expense(c, s, v, at)?),
            Some(text(&v["category"], 20)?),
        )
    } else {
        (None, None)
    };
    apply_cash(c, s, name, if action == "in" { amount } else { -amount })?;
    c.prepare_cached("INSERT INTO counter_moves(tenant,branch,shift_id,box,actor,at,kind,amount,concept,category,expense)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)")?
         .execute(params![s.tenant,s.branch,shift,name,s.user,at,action,amount,concept,category,expense])?;
    let id = c.last_insert_rowid();
    Ok(
        json!({"id":id,"kind":action,"actor":actor_name(c,s)?,"actorId":s.user,"at":at,"box":name,
              "shiftId":shift,"amount":amount,"concept":concept,"category":category,"expense":expense}),
    )
}

fn filter<'a>(v: &'a Value, field: &str) -> Result<&'a str> {
    match v.get(field) {
        None | Some(Value::Null) => Ok(""),
        Some(Value::String(x)) if x.is_empty() => Ok(""),
        Some(value) => text(value, 100),
    }
}

struct Period<'a> {
    start: i64,
    end: i64,
    till: &'a str,
    actor: &'a str,
    age: &'a str,
    date: &'a str,
}

pub(super) fn read(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("tills")?;
    if let Some(request) = v.get("attempt") {
        return counter::attempt(c, s, request, true);
    }
    let today = day(c)?;
    let from = filter(v, "from")?;
    let to = filter(v, "to")?;
    let from = if from.is_empty() { &today } else { from };
    let to = if to.is_empty() { &today } else { to };
    valid_day(c, from)?;
    valid_day(c, to)?;
    if from > to {
        return Err(Error::Invalid);
    }
    let (start, end): (Option<i64>, Option<i64>) = c.query_row(
        "SELECT unixepoch(?,'utc')*1000,unixepoch(?,'+1 day','utc')*1000",
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let (Some(start), Some(end)) = (start, end) else {
        return Err(Error::Invalid);
    };
    let till = filter(v, "box")?;
    let actor = filter(v, "actor")?;
    let age = filter(v, "age")?;
    let owner = s.role == "owner";
    if !matches!(age, "" | "current" | "week" | "month" | "older") {
        return Err(Error::Invalid);
    }
    if !owner && (!actor.is_empty() || !age.is_empty()) {
        return Err(Error::Forbidden);
    }
    let visible = if owner { actor } else { &s.user };
    let p = params![s.tenant, s.branch, start, end, till, visible];
    let movements=docs(c,"SELECT json_object('id',m.id,'kind',m.kind,'at',m.at,
        'box',m.box,'shiftId',m.shift_id,'amount',m.amount,'concept',m.concept,'category',m.category,
        'expense',m.expense,'actorId',m.actor,'actor',coalesce(u.name,m.actor))
        FROM counter_moves m LEFT JOIN staff u ON u.tenant=m.tenant AND u.id=m.actor
        WHERE m.tenant=?1 AND m.branch=?2 AND m.at>=?3 AND m.at<?4 AND (?5='' OR m.box=?5)
        AND (?6='' OR m.actor=?6) ORDER BY m.id DESC LIMIT 501",p)?;
    let cuts=docs(c,"SELECT json_object('id',m.id,'name',m.name,'at',m.at,'shiftId',h.shift_id,
        'actorId',m.actor,'actor',coalesce(u.name,m.actor),'expected',m.expected,'count',m.count,
        'difference',m.count-m.expected,'firstCount',f.count,'firstPieces',json(coalesce(f.pieces,'{}')),
        'pieces',json(coalesce(f.second,f.pieces,'{}')),'firstActor',coalesce(a.name,f.actor))
        FROM pos_cuts m LEFT JOIN staff u ON u.tenant=m.tenant AND u.id=m.actor
        LEFT JOIN counter_counts f ON f.cut=m.id
        LEFT JOIN staff a ON a.tenant=m.tenant AND a.id=f.actor
        LEFT JOIN pos_shifts h ON h.cut_id=m.id
        WHERE m.tenant=?1 AND m.branch=?2 AND m.at>=?3 AND m.at<?4 AND (?5='' OR m.name=?5)
        AND (?6='' OR m.actor=?6) ORDER BY m.id DESC LIMIT 501",p)?;
    let pending = pending(c, s, till)?;
    let first = pending
        .as_ref()
        .filter(|a| owner || a.user == s.user)
        .map(|p| p.id);
    let mut result = json!({"today":today,"movements":movements,"cuts":cuts,"actors":[],
        "truncated":cuts.len()>500 || movements.len()>500,"firstId":first,"pendingFirst":pending.is_some()});
    if owner {
        result["partialAttribution"] = json!(
            !actor.is_empty()
                && c.prepare_cached(
                    "SELECT 1 FROM counter_flow WHERE tenant=? AND branch=? AND at>=? AND at<?
             AND (?5='' OR box=?5) AND actor IS NULL"
                )?
                .exists(params![s.tenant, s.branch, start, end, till])?
        );
        result["actors"] = json!(docs(
            c,
            "SELECT json_object('id',id,'name',name) FROM staff
             WHERE tenant=? AND (branch=? OR role='owner') ORDER BY name,id",
            params![s.tenant, s.branch]
        )?);
        result["summary"] = summary(
            c,
            s,
            Period {
                start,
                end,
                till,
                actor,
                age,
                date: to,
            },
        )?;
    }
    Ok(result)
}

fn summary(c: &Connection, s: &Scope, period: Period<'_>) -> Result<Value> {
    let Period {
        start,
        end,
        till,
        actor,
        age,
        date,
    } = period;
    let p = params![s.tenant, s.branch, start, end, till, actor];
    let (sold,collected,cash):(i64,i64,i64)=c.prepare_cached(
       "SELECT coalesce(sum(sold),0),coalesce(sum(collected),0),coalesce(sum(cash),0) FROM counter_flow
        WHERE tenant=?1 AND branch=?2 AND at>=?3 AND at<?4 AND (?5='' OR box=?5) AND (?6='' OR actor=?6)")?
        .query_row(p,|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let (incoming,outgoing,expenses):(i64,i64,i64)=c.prepare_cached(
       "SELECT coalesce(sum(amount) FILTER(WHERE kind='in'),0),coalesce(sum(amount) FILTER(WHERE kind='out'),0),
        coalesce(sum(amount) FILTER(WHERE kind='expense'),0) FROM counter_moves
        WHERE tenant=?1 AND branch=?2 AND at>=?3 AND at<?4 AND (?5='' OR box=?5) AND (?6='' OR actor=?6)")?
        .query_row(p,|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let difference:i64=c.prepare_cached("SELECT coalesce(sum(count-expected),0) FROM pos_cuts
        WHERE tenant=?1 AND branch=?2 AND at>=?3 AND at<?4 AND (?5='' OR name=?5) AND (?6='' OR actor=?6)")?
        .query_row(p,|r|r.get(0))?;
    let (charged,paid):(i64,i64)=c.prepare_cached(
        "SELECT coalesce(sum(e.amount) FILTER(WHERE e.kind='Cargo'),0),
                -coalesce(sum(e.amount) FILTER(WHERE e.kind IN ('Abono','Reverso')),0)
         FROM credit_events e JOIN credit_accounts a ON a.id=e.account
         WHERE a.tenant=?1 AND a.branch=?2 AND e.at>=?3 AND e.at<?4 AND (?5='' OR e.box=?5) AND (?6='' OR e.actor=?6)")?
         .query_row(p,|r|Ok((r.get(0)?,r.get(1)?)))?;
    // Outstanding is a stock as of the last day, not the period's sales less
    // receipts. Attribute it to the original operator, not the later collector.
    let (balance,overdue):(i64,i64)=c.prepare_cached(
        "WITH debts AS (
             SELECT d.outstanding-coalesce((SELECT sum(amount) FROM credit_events x
                     WHERE x.ticket=d.ticket AND x.at>=?3),0) AS principal,
                 julianday(?4)-julianday(coalesce((SELECT substr(x.note,1,10)
                     FROM credit_events x WHERE x.ticket=d.ticket AND x.at>=?3 AND x.kind='Plazo'
                     ORDER BY x.id LIMIT 1),d.due)) AS days
             FROM credit_accounts a JOIN credit_debts d ON d.account=a.id
             JOIN credit_events e ON e.ticket=d.ticket AND e.kind IN ('Apertura','Cargo')
             WHERE a.tenant=?1 AND a.branch=?2 AND e.at<?3 AND (?5='' OR e.box=?5) AND (?6='' OR e.actor=?6)
        ) SELECT coalesce(sum(principal),0),coalesce(sum(principal) FILTER(WHERE days>0),0) FROM debts
          WHERE ?7='' OR (?7='current' AND days<=0) OR (?7='week' AND days BETWEEN 1 AND 7)
             OR (?7='month' AND days BETWEEN 8 AND 30) OR (?7='older' AND days>30)")?
          .query_row(params![s.tenant,s.branch,end,date,till,actor,age],|r|Ok((r.get(0)?,r.get(1)?)))?;
    if [
        sold, collected, cash, charged, paid, balance, overdue, difference, incoming, outgoing,
        expenses,
    ]
    .iter()
    .any(|amount| !(-MAX..=MAX).contains(amount))
    {
        return Err(Error::Invalid);
    }
    Ok(
        json!({"sold":sold,"collected":collected,"charged":charged,"paid":paid,
            "overdue":overdue,"balance":balance,"difference":difference,"incoming":incoming,
            "outgoing":outgoing,"expenses":expenses,"cash":cash}),
    )
}
