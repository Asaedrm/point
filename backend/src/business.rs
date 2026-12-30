// Owner-only, separate from the public pickup instructions and the POS replica.
use crate::{
    auth::{Scope, now_ms},
    db::Database,
    market::Error,
};
use axum::{Extension, Json, extract::State, http::Uri};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct MapNotice {
    pub url: String,
    pub controller: String,
}

fn validate_notice(url: String, controller: String) -> Option<MapNotice> {
    let uri = url.parse::<Uri>().ok()?;
    if uri.scheme_str() != Some("https")
        || uri.host()?.is_empty()
        || uri.authority()?.as_str().contains('@')
        || url.contains(['#', '\\'])
        || url.len() > 1024
        || controller.trim().is_empty()
        || controller.chars().any(char::is_control)
        || controller.chars().count() > 512
    {
        return None;
    }
    Some(MapNotice { url, controller })
}

// Both the privacy notice's versioned URL and the controller must match the
// disclosure the owner accepted. Without either, collection and reporting stop.
pub(crate) fn map_notice() -> Option<MapNotice> {
    if cfg!(test) {
        return validate_notice(
            "https://example.invalid/aviso-mapa-v1".into(),
            "Pruebas, Calle 1, México".into(),
        );
    }
    validate_notice(
        std::env::var("POINT_MAP_PRIVACY_URL").ok()?,
        std::env::var("POINT_MAP_CONTROLLER").ok()?,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MapChange {
    version: i64,
    map_consent: bool,
    state_code: Option<String>,
    notice: Option<MapNotice>,
}

impl MapChange {
    fn apply(&self, c: &Connection, s: &Scope, current: Option<MapNotice>) -> Result<(), Error> {
        let grant = match (&self.state_code, &self.notice, self.map_consent) {
            (Some(code), Some(notice), true)
                if code.len() == 2
                    && code.bytes().all(|b| b.is_ascii_digit())
                    && ("01"..="32").contains(&code.as_str())
                    && Some(notice) == current.as_ref() =>
            {
                Some((code, notice))
            }
            (None, None, false) => None,
            _ => return Err(Error::Invalid),
        };
        // Use the profile version to prevent a stale tab re-enrolling a branch
        // after revocation. Do not touch its address or geolocation permission.
        if !(1..i64::MAX).contains(&self.version)
            || c.execute(
                "UPDATE business_profiles SET version=version+1
                 WHERE tenant=? AND branch=? AND version=?",
                params![s.tenant, s.branch, self.version],
            )? != 1
        {
            return Err(Error::Conflict);
        }
        if let Some((code, notice)) = grant {
            c.execute(
                "INSERT INTO business_map_consent
                 (tenant,branch,state_code,consent_at,notice_url,controller) VALUES(?,?,?,?,?,?)
                 ON CONFLICT(tenant,branch) DO UPDATE SET state_code=excluded.state_code,
                 consent_at=excluded.consent_at,notice_url=excluded.notice_url,controller=excluded.controller",
                params![s.tenant, s.branch, code, now_ms(), notice.url, notice.controller],
            )?;
            s.audit(c, "business.map.grant", &s.branch)
        } else {
            c.execute(
                "DELETE FROM business_map_consent WHERE tenant=? AND branch=?",
                params![s.tenant, s.branch],
            )?;
            s.audit(c, "business.map.revoke", &s.branch)
        }
    }
}

// Registration and older clients only submit Profile. Changing the separate
// preference never requires those clients to send or infer a state.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Change {
    Profile(Profile),
    Map(MapChange),
}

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
    db.read.run(move |c| profile(c, &s, map_notice())).await
}

fn profile(c: &Connection, s: &Scope, notice: Option<MapNotice>) -> Result<Json<Value>, Error> {
    let (mut value, state, current) = c.query_row(
            "SELECT business_name,address,latitude,longitude,version,m.state_code,
             m.notice_url=? AND m.controller=? FROM business_profiles
             LEFT JOIN business_map_consent m USING(tenant,branch) WHERE tenant=? AND branch=?",
            params![
                notice.as_ref().map(|n| &n.url),
                notice.as_ref().map(|n| &n.controller),
                s.tenant, s.branch
            ],
            |r| Ok((
                json!({
                    "businessName": r.get::<_, String>(0)?, "address": r.get::<_, String>(1)?,
                    "latitude": r.get::<_, Option<f64>>(2)?, "longitude": r.get::<_, Option<f64>>(3)?,
                    "version": r.get::<_, i64>(4)?
                }),
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<bool>>(6)?.unwrap_or(false),
            )),
        ).optional()?.unwrap_or((json!({"version":0}), None, false));
    if notice.is_some() || state.is_some() {
        value["map"] = json!({"notice":notice,"stateCode":state,"current":current});
    }
    Ok(Json(value))
}
pub async fn update(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(change): Json<Change>,
) -> Result<Json<Value>, Error> {
    s.require_owner()?;
    db.write
        .run(move |c| {
            let version = match change {
                Change::Profile(p) => {
                    p.save(c, &s)?;
                    p.version
                }
                Change::Map(m) => {
                    m.apply(c, &s, map_notice())?;
                    m.version
                }
            };
            Ok(Json(json!({"version":version+1})))
        })
        .await
}

#[test]
fn map_collection_requires_a_complete_https_notice() {
    let notice = map_notice().unwrap();
    for invalid in [
        "http://example.invalid",
        "https://",
        "https://name@example.invalid",
        "javascript:alert(1)",
        "https://example.invalid/#v1",
    ] {
        assert!(validate_notice(invalid.into(), notice.controller.clone()).is_none());
    }
    assert!(validate_notice(notice.url, "  ".into()).is_none());
}

#[tokio::test]
async fn upgrade_never_enrolls_profiles_and_disabled_maps_still_allow_revocation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v3.sqlite");
    drop(Database::open(&path).unwrap());
    let c = Connection::open(&path).unwrap();
    // Reproduce the prior map layout and a saved GPS permission in this disposable DB.
    c.execute_batch(
        "DROP TABLE business_map_consent;
         INSERT INTO branches(tenant,id,name) VALUES ('legacy','north','Norte');
         INSERT INTO business_profiles VALUES ('legacy','north','Tienda','Privada',20,-100,123,8);",
    )
    .unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        11
    );
    let db = Database::open(&path).unwrap();
    let s = Scope {
        permissions: None,
        tenant: "legacy".into(),
        branch: "north".into(),
        user: "owner".into(),
        role: "owner".into(),
    };
    let original = profile(&c, &s, None).unwrap().0;
    assert!(original.get("map").is_none());
    assert_eq!(original["version"], 8);
    assert_eq!(original["latitude"], 20.0);
    assert!(profile(&c, &s, map_notice()).unwrap().0["map"]["stateCode"].is_null());
    let grant = MapChange {
        version: 8,
        map_consent: true,
        state_code: Some("14".into()),
        notice: map_notice(),
    };
    assert!(matches!(grant.apply(&c, &s, None), Err(Error::Invalid)));
    grant.apply(&c, &s, map_notice()).unwrap();
    let paused = profile(&c, &s, None).unwrap().0;
    assert_eq!(
        paused["map"],
        json!({"stateCode":"14","current":false,"notice":null})
    );
    let revoke = MapChange {
        version: 9,
        map_consent: false,
        state_code: None,
        notice: None,
    };
    revoke.apply(&c, &s, None).unwrap();
    assert!(profile(&c, &s, None).unwrap().0.get("map").is_none());
    drop(db);
}
