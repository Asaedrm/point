//! Non-fiscal XML projections. The sandbox accepts fictional identifiers only.
//! Inputs are never added to the POS snapshot, the ticket, or the audit log.
use super::*;
use std::fmt::Write;

pub(super) fn sale(c: &Connection, s: &Scope, key: i64) -> Result<Value> {
    s.require("sell")?;
    let raw: String = c
        .prepare_cached(
            "SELECT body FROM pos_sales WHERE tenant=? AND branch=? AND id=? AND (? OR seller=?)",
        )?
        .query_row(
            params![s.tenant, s.branch, key, s.can("branchSales"), s.user],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    let ticket: Value = serde_json::from_str(&raw)?;
    if ticket.get("credit").is_some() {
        s.require("credit")?;
    }
    Ok(ticket)
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub(super) fn receiver(v: &Value) -> Result<Value> {
    let rfc = text(&v["rfc"], 13)?.to_ascii_uppercase();
    let name = text(&v["name"], 120)?;
    let zip = text(&v["zip"], 5)?;
    let regime = text(&v["regime"], 3)?;
    let usage = text(&v["usage"], 4)?.to_ascii_uppercase();
    if !matches!(
        rfc.as_str(),
        "AAA010101AAA" | "XAXX010101000" | "XEXX010101000"
    ) || zip.len() != 5
        || regime.len() != 3
        || !zip
            .bytes()
            .chain(regime.bytes())
            .all(|v| v.is_ascii_digit())
        || usage.len() < 3
        || !usage.bytes().all(|v| v.is_ascii_alphanumeric())
        || !name.to_ascii_uppercase().starts_with("PRUEBA ")
    {
        return Err(Error::Invalid);
    }
    Ok(json!({"rfc":rfc,"name":name,"zip":zip,"regime":regime,"usage":usage}))
}

// Stable keys come from the original ledger: a credit event ID, the initial
// payment (0), or the position in the immutable refund list (one-based).
fn candidates(c: &Connection, t: &Value) -> Result<Vec<Value>> {
    let mut rows = vec![];
    if t.get("credit").is_some() {
        if t["received"].as_i64().unwrap_or(0) > 0 {
            rows.push(json!({"action":"installment","event":0,"at":t["at"],"amount":t["received"],"label":"Pago inicial"}));
        }
        let mut q = c.prepare_cached(
            "SELECT e.id,e.at,-e.amount,EXISTS(SELECT 1 FROM credit_events r WHERE r.reverses=e.id)
            FROM credit_events e WHERE e.ticket=? AND e.kind='Abono' ORDER BY e.id",
        )?;
        for row in q.query_map([id(&t["id"])?], |r| {
            Ok(json!({
            "action":"installment","event":r.get::<_,i64>(0)?,"at":r.get::<_,i64>(1)?,
            "amount":r.get::<_,i64>(2)?,"reversed":r.get::<_,bool>(3)?,"label":"Abono"}))
        })? {
            rows.push(row?);
        }
    }
    if let Some(items) = t["refunds"].as_array() {
        for (i, refund) in items.iter().enumerate() {
            rows.push(json!({"action":"refund","event":i+1,"at":refund["at"],"amount":refund["total"],"label":"Devolución"}));
        }
    }
    Ok(rows)
}

pub(super) fn detail(c: &Connection, s: &Scope, mode: &str, t: &Value) -> Result<Value> {
    let key = id(&t["id"])?;
    let active: Option<i64> = c
        .prepare_cached(
            "SELECT id FROM provider_jobs WHERE ticket=? AND mode=? AND action='invoice'
      AND state='accepted' AND cancelled_by IS NULL",
        )?
        .query_row(params![key, mode], |r| r.get(0))
        .optional()?;
    let mut todo = vec![];
    let mut corrections = vec![];
    if let Some(parent) = active {
        for mut item in candidates(c, t)? {
            let subject = part_key(parent, &item)?;
            let prior:Option<i64>=c.prepare_cached("SELECT id FROM provider_jobs WHERE parent=? AND subject=? AND state!='rejected' AND cancelled_by IS NULL")?
            .query_row(params![parent,subject],|r|r.get(0)).optional()?;
            match (prior, item["reversed"] == true) {
                (None, false) => {
                    item["parent"] = json!(parent);
                    todo.push(item);
                }
                (Some(key), true) => corrections.push(key),
                _ => {}
            }
        }
    }
    let mut info = json!({"ticket":key,"amount":t["total"],"credit":t.get("credit").is_some(),
            "waived":t["credit"]["waived"],"active":active,"tasks":todo,"review":corrections,
            "returned":t.get("returned").is_some(),"jobs":super::history(c,s,mode,Some(key),None)?});
    info["selfService"] = json!(self_allowed(t) && active.is_none());
    Ok(info)
}
fn part_key(parent: i64, row: &Value) -> Result<String> {
    Ok(format!(
        "{}:{parent}:{}",
        text(&row["action"], 16)?,
        number(&row["event"], 0, MAX)?
    ))
}

pub(super) fn draft(c: &Connection, s: &Scope, mode: &str, v: &Value) -> Result<Draft> {
    let key = id(&v["ticket"])?;
    let t = sale(c, s, key)?;
    let action = text(&v["action"], 16)?;
    let mut d = Draft::new(action);
    d.ticket = Some(key);
    let mut xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Simulacion ambiente="PRUEBA" valorFiscal="NO" accion="{action}" ticket="{key}">"#
    );
    match action {
        "invoice" => {
            if t.get("returned").is_some()
                || t.get("exchangeOf").is_some()
                || t.get("layawayId").is_some()
            {
                return Err(Error::Conflict);
            }
            d.subject = format!("invoice:{key}");
            d.amount = id(&t["total"])?;
            let method = if t.get("credit").is_some() {
                "Diferido"
            } else {
                "Contado"
            };
            d.label = format!("Factura de prueba · {method}");
            let r = receiver(&v["receiver"])?;
            write!(&mut xml,"<Receptor rfc=\"{}\" nombre=\"{}\" codigoPostal=\"{}\" regimen=\"{}\" uso=\"{}\"/><Operacion modalidad=\"{}\" importeCentavos=\"{}\"/>",
             text(&r["rfc"],13)?,escape(text(&r["name"],120)?),text(&r["zip"],5)?,text(&r["regime"],3)?,text(&r["usage"],4)?,method,d.amount).unwrap();
            for line in lines(&t["lines"])? {
                let q = quantity(&line["qty"])?;
                write!(&mut xml,"<Partida producto=\"{}\" cantidadBase=\"{}\" unidad=\"{}\" importeCentavos=\"{}\"/>",escape(text(&line["name"],150)?),q,
            match line["unit"].as_str(){Some("L")=>"ml",Some("kg")=>"g",_=>"pieza"},retail::extended(line,q)?).unwrap();
            }
        }
        "installment" | "refund" | "cancel" => {
            let parent = id(&v["parent"])?;
            d.parent = Some(parent);
            let (kind,amount,folio):(String,i64,String)=c.prepare_cached("SELECT action,amount,folio FROM provider_jobs WHERE id=?
          AND mode=? AND ticket=? AND state='accepted' AND cancelled_by IS NULL AND action<>'cancel'")?
          .query_row(params![parent,mode,key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or(Error::Conflict)?;
            if c.prepare_cached("SELECT 1 FROM provider_jobs WHERE parent=? AND action='cancel' AND state!='rejected'")?.exists([parent])?{return Err(Error::Conflict);}
            write!(&mut xml, "<Origen folio=\"{}\"/>", escape(&folio)).unwrap();
            if action == "cancel" {
                s.require_owner()?;
                if c.prepare_cached("SELECT 1 FROM provider_jobs WHERE parent=? AND action<>'cancel' AND state!='rejected' AND cancelled_by IS NULL")?
            .exists([parent])?{return Err(Error::Conflict);}
                let reason = text(&v["reason"], 2)?;
                if !matches!(reason, "01" | "02" | "03" | "04") {
                    return Err(Error::Invalid);
                }
                let replacement = if reason == "01" {
                    let candidate = text(&v["replacement"], 80)?;
                    if candidate == folio
                        || !candidate.starts_with("PRUEBA-")
                        || candidate.len() < 12
                        || !candidate
                            .bytes()
                            .all(|x| x.is_ascii_alphanumeric() || x == b'-')
                    {
                        return Err(Error::Invalid);
                    }
                    candidate
                } else {
                    ""
                };
                d.amount = amount;
                d.label = format!("Cancelación de prueba · {reason}");
                d.subject = format!("cancel:{parent}");
                write!(
                    &mut xml,
                    "<Cancelacion motivo=\"{reason}\" sustituto=\"{replacement}\"/>"
                )
                .unwrap();
            } else {
                if kind != "invoice" {
                    return Err(Error::Conflict);
                }
                let row = candidates(c, &t)?
                    .into_iter()
                    .find(|x| {
                        x["action"] == action && x["event"] == v["event"] && x["reversed"] != true
                    })
                    .ok_or(Error::Conflict)?;
                d.subject = part_key(parent, &row)?;
                d.amount = id(&row["amount"])?;
                d.label = text(&row["label"], 40)?.to_owned();
                write!(
                    &mut xml,
                    "<Movimiento evento=\"{}\" importeCentavos=\"{}\" fechaMs=\"{}\"/>",
                    row["event"],
                    d.amount,
                    id(&row["at"])?
                )
                .unwrap();
            }
        }
        _ => return Err(Error::Invalid),
    }
    d.xml = Some(xml);
    Ok(d)
}
pub(super) fn self_allowed(t: &Value) -> bool {
    ["credit", "exchangeOf", "layawayId", "returned"]
        .iter()
        .all(|k| t.get(k).is_none())
        && t["refunds"].as_array().is_none_or(Vec::is_empty)
}
