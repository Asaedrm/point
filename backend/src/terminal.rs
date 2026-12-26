// Only the private service adapter can reach this handler. Issuance and
// settlement both require a valid staff session for the same branch and user.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
    sales,
};
use axum::{Extension, Json, extract::State};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
pub struct Approval {
    order: String,
    amount: i64,
    lines: Value,
}

fn basket(lines: &Value) -> Result<Vec<u8>, Error> {
    let items = lines
        .as_array()
        .ok_or(Error::Invalid)?
        .iter()
        .map(|l| json!([l["id"], l["qty"], l["price"]]))
        .collect::<Vec<_>>();
    Ok(Sha256::digest(serde_json::to_vec(&items)?).to_vec())
}

pub async fn approve(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(data): Json<Approval>,
) -> Result<Json<Value>, Error> {
    if !crate::wallet::demo_enabled()
        || !data.order.starts_with("ORD")
        || !data.order.bytes().all(|c| c.is_ascii_alphanumeric())
        || data.order.len() > 56
    {
        return Err(Error::Forbidden);
    }
    db.write.run(move|c|{
        let total=sales::quote(c,&s,&data.lines)?;
        if data.amount<=0 || total["total"]!=data.amount {return Err(Error::Conflict);}
        let digest=basket(&data.lines)?;
        let changed=c.execute("INSERT INTO mp_test_orders(id,tenant,branch,actor,amount,basket,at) VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET id=excluded.id WHERE used=0 AND tenant=excluded.tenant AND branch=excluded.branch
            AND actor=excluded.actor AND amount=excluded.amount AND basket=excluded.basket",
            params![data.order,s.tenant,s.branch,s.user,data.amount,digest,now_ms()])?;
        if changed!=1 {return Err(Error::Conflict);}
        Ok(Json(json!({"order":data.order,"state":"approved"})))
    }).await
}

pub fn settle(c: &Connection, s: &Scope, sale: &Value, total: i64) -> Result<(), Error> {
    let Some(order) = sale["paymentRef"]
        .as_str()
        .and_then(|r| r.strip_prefix("MP-"))
    else {
        if sale["payments"]["Tarjeta"].is_number()
            && std::env::var("POINT_MP_TENANT").as_deref() == Ok(&s.tenant)
        {
            return Err(Error::Forbidden);
        }
        return Ok(());
    };
    if sale["payments"]["Tarjeta"]!=total || c.execute(
        "UPDATE mp_test_orders SET used=1 WHERE id=? AND tenant=? AND branch=? AND actor=? AND amount=? AND basket=? AND used=0",
        params![order,s.tenant,s.branch,s.user,total,basket(&sale["lines"])?])?!=1 {
        return Err(Error::Conflict);
    }
    Ok(())
}
