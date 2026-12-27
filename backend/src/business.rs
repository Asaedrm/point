// Owner-only, separate from the public pickup instructions and the POS replica.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
};
use axum::{Extension, Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Profile {
    business_name: String,
    address: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
    #[serde(default)]
    consent: bool,
    #[serde(default)]
    version: i64,
}
impl Profile {
    pub fn save(&self, c: &Connection, s: &Scope) -> Result<(), Error> {
        let name = self.business_name.trim();
        let address = self.address.trim();
        if name.is_empty()
            || address.is_empty()
            || name.chars().count() > 100
            || address.chars().count() > 240
            || name.chars().chain(address.chars()).any(char::is_control)
            || !(0..i64::MAX).contains(&self.version)
        {
            return Err(Error::Invalid);
        }
        let consent_at = match (self.latitude, self.longitude, self.consent) {
            (Some(lat), Some(lon), true)
                if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon) =>
            {
                Some(now_ms())
            }
            (None, None, false) => None,
            _ => return Err(Error::Invalid),
        };
        let n = if self.version == 0 {
            c.execute("INSERT OR IGNORE INTO business_profiles(tenant,branch,business_name,address,latitude,longitude,consent_at) VALUES(?,?,?,?,?,?,?)",params![s.tenant,s.branch,name,address,self.latitude,self.longitude,consent_at])?
        } else {
            c.execute("UPDATE business_profiles SET business_name=?,address=?,latitude=?,longitude=?,consent_at=?,version=version+1 WHERE tenant=? AND branch=? AND version=?",params![name,address,self.latitude,self.longitude,consent_at,s.tenant,s.branch,self.version])?
        };
        if n != 1 {
            return Err(Error::Conflict);
        }
        s.audit(c, "business.update", &s.branch)
    }
}
pub async fn read(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
) -> Result<Json<Value>, Error> {
    s.require_owner()?;
    db.read.run(move|c|Ok(Json(c.query_row("SELECT business_name,address,latitude,longitude,version FROM business_profiles WHERE tenant=? AND branch=?",[s.tenant,s.branch],|r|Ok(json!({
        "businessName":r.get::<_,String>(0)?,"address":r.get::<_,String>(1)?,"latitude":r.get::<_,Option<f64>>(2)?,
        "longitude":r.get::<_,Option<f64>>(3)?,"version":r.get::<_,i64>(4)?
    }))).optional()?.unwrap_or(json!({"version":0}))))).await
}
pub async fn update(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(p): Json<Profile>,
) -> Result<Json<Value>, Error> {
    s.require_owner()?;
    db.write
        .run(move |c| {
            p.save(c, &s)?;
            Ok(Json(json!({"version":p.version+1})))
        })
        .await
}
