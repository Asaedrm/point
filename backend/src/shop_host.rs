// Public DNS labels always identify one immutable branch code. Public traffic
// never authorizes a POS action, and no DNS record is written per shop.
use crate::{
    auth::{Scope, now_ms},
    commerce,
    db::Database,
    market::Error,
    membership,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

pub(super) type Output = Result<Json<Value>, Error>;
pub(super) const DAY: i64 = 86_400_000;
const GRACE: i64 = 30 * DAY;

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/shop", get(shop))
        .route("/shop/check", post(check))
        .route("/shop/save", post(save))
        .route("/shop/stats", post(super::reports::stats))
        .route("/shops/list", post(super::reports::list))
        .route("/shops/manage", post(super::reports::manage))
        .route("/platform/summary", get(super::platform::summary))
        .route(
            "/platform/membership-sales",
            get(super::membership_sales::report).post(super::membership_sales::import),
        )
}

type TenantBudgets = HashMap<String, (i64, [u32; 4])>;
#[derive(Clone, Default)]
pub struct Traffic(Arc<Mutex<TenantBudgets>>);
#[derive(Clone, Copy)]
pub enum TrafficKind {
    Read,
    Order,
    Event,
    Track,
}
impl Traffic {
    // The gateway separately enforces per-IP quotas. These budgets are shared
    // by all branches and aliases of a tenant; no visitor identifier is kept.
    pub fn count(&self, c: &Connection, code: &str, kind: TrafficKind) -> Result<(), Error> {
        let tenant: Option<String> = c
            .prepare_cached("SELECT tenant FROM branch_publications WHERE code=?")?
            .query_row([code], |r| r.get(0))
            .optional()?;
        if let Some(tenant) = tenant {
            self.charge(tenant, kind, now_ms() / 60000)?;
        }
        Ok(())
    }
    pub(super) fn charge(
        &self,
        tenant: String,
        kind: TrafficKind,
        minute: i64,
    ) -> Result<(), Error> {
        let mut limits = self.0.lock().map_err(|_| Error::Busy)?;
        if limits.len() >= 16384 {
            limits.retain(|_, v| v.0 == minute);
            if limits.len() >= 16384 && !limits.contains_key(&tenant) {
                return Err(Error::Busy);
            }
        }
        let slot = limits.entry(tenant).or_insert((minute, [0; 4]));
        if slot.0 != minute {
            *slot = (minute, [0; 4]);
        }
        let i = kind as usize;
        if slot.1[i] >= [2400, 120, 1200, 1200][i] {
            return Err(Error::Limited);
        }
        slot.1[i] += 1;
        Ok(())
    }
}

pub(super) fn normalize(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter_map(|ch| match ch {
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' => Some('a'),
            'é' | 'è' | 'ë' | 'ê' => Some('e'),
            'í' | 'ì' | 'ï' | 'î' => Some('i'),
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' => Some('o'),
            'ú' | 'ù' | 'ü' | 'û' => Some('u'),
            'ñ' => Some('n'),
            'ç' => Some('c'),
            'a'..='z' | '0'..='9' => Some(ch),
            _ => None,
        })
        .collect()
}

pub(super) const RESERVED: &[&str] = &[
    "www",
    "cobrario",
    "admin",
    "superadmin",
    "soporte",
    "support",
    "api",
    "caja",
    "wallet",
    "app",
    "mail",
    "correo",
    "avisos",
    "smtp",
    "webmail",
    "login",
    "auth",
    "cdn",
    "static",
    "staging",
    "dev",
    "status",
    "pagos",
    "pay",
    "seguridad",
    "tienda",
    "panel",
    "beta",
    "help",
    "security",
    "billing",
    "ssl",
    "ssh",
    "ftp",
    "imap",
    "pop",
    "pop3",
    "ns1",
    "ns2",
    "dns",
    "proxy",
    "vpn",
    "sso",
    "reset",
    "registro",
    "register",
    "cuenta",
    "account",
    "cuentas",
    "idp",
    "verify",
    "verificar",
    "webhooks",
    "assets",
    "images",
    "dashboard",
    "checkout",
    "payments",
    "payment",
    "cobros",
    "facturacion",
    "www2",
    "portal",
    "mobile",
    "test",
    "demo",
    "docs",
    "blog",
    "root",
    "localhost",
    "localhostlocaldomain",
    "traefik",
    "coolify",
    "monitor",
    "monitoring",
    "metrics",
    "prometheus",
    "grafana",
    "backup",
    "database",
    "alerts",
    "push",
    "notificaciones",
    "firebase",
    "brevo",
    "mercadopago",
    "ionos",
    "autodiscover",
    "autoconfig",
    "postmaster",
    "abuse",
    "privacidad",
    "privacidadlegal",
    "legal",
    "pos",
    "desktop",
    "descargas",
    "oauth",
    "oauth2",
    "helpdesk",
    "www1",
    "web",
    "access",
];

pub(super) fn protected(slug: &str) -> bool {
    let letters: String = slug
        .chars()
        .map(|c| match c {
            '0' => 'o',
            '1' => 'i',
            '3' => 'e',
            '4' => 'a',
            '5' => 's',
            '7' => 't',
            _ => c,
        })
        .collect();
    RESERVED.contains(&slug)
        || RESERVED.contains(&letters.as_str())
        || [
            "cobrario",
            "cobraria",
            "cobreria",
            "mercadopago",
            "cobrari0",
        ]
        .iter()
        .any(|word| letters.contains(word))
        || [
            "login",
            "wallet",
            "soporte",
            "admin",
            "superadmin",
            "seguridad",
            "xn--",
            "www",
        ]
        .iter()
        .any(|word| letters.starts_with(word))
}

pub(super) fn manual(slug: &str) -> bool {
    (3..=48).contains(&slug.len())
        && slug.bytes().any(|c| c.is_ascii_lowercase())
        && slug
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

pub(super) fn dns(slug: &str) -> bool {
    // Only the automatic -xxxxxxxx suffix may contain a dash.
    if let Some((name, suffix)) = slug.split_once('-') {
        return (3..=48).contains(&name.len())
            && name
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && suffix.len() == 8
            && suffix.bytes().all(|c| matches!(c,b'0'..=b'9'|b'a'..=b'f'));
    }
    (3..=48).contains(&slug.len())
        && slug
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

fn unavailable(
    c: &Connection,
    slug: &str,
    own: Option<&str>,
) -> Result<Option<&'static str>, Error> {
    if !manual(slug) {
        return Ok(Some("invalid"));
    }
    if protected(slug)
        || c.prepare_cached("SELECT 1 FROM shop_reserved WHERE slug=?")?
            .exists([slug])?
    {
        return Ok(Some("reserved"));
    }
    if c.prepare_cached("SELECT 1 FROM shop_aliases WHERE slug=? AND code IS NOT ?")?
        .exists(params![slug, own])?
    {
        return Ok(Some("taken"));
    }
    Ok(None)
}

fn suggest(c: &Connection, s: &Scope, code: Option<&str>) -> Result<String, Error> {
    let name: String = c
        .prepare_cached(
            "SELECT coalesce(p.business_name,b.name) FROM branches b
        LEFT JOIN business_profiles p ON p.tenant=b.tenant AND p.branch=b.id
        WHERE b.tenant=? AND b.id=?",
        )?
        .query_row([&s.tenant, &s.branch], |r| r.get(0))?;
    let mut slug = normalize(&name);
    slug.truncate(48);
    match unavailable(c, &slug, code)? {
        None => return Ok(slug),
        Some("taken") => {}
        _ => slug = "tienda".into(),
    }
    let Some(code) = code else { return Ok(slug) };
    // Never derive a suffix from a login, an email or an internal customer ID.
    for suffix in code.as_bytes().chunks_exact(8) {
        let suffix = std::str::from_utf8(suffix).map_err(|_| Error::Internal)?;
        let candidate = format!("{slug}-{suffix}");
        if dns(&candidate)
            && !c
                .prepare_cached("SELECT 1 FROM shop_aliases WHERE slug=?")?
                .exists([&candidate])?
        {
            return Ok(candidate);
        }
    }
    Err(Error::Conflict)
}

pub fn require_plus(c: &Connection, s: &Scope) -> Result<(), Error> {
    if membership::current(c, s, now_ms())?.0 != "Plus" {
        return Err(Error::Forbidden);
    }
    if c.prepare_cached(
        "SELECT 1 FROM shop_profiles f JOIN branch_publications p USING(code)
       WHERE p.tenant=? AND p.branch=? AND f.suspended=1",
    )?
    .exists([&s.tenant, &s.branch])?
    {
        return Err(Error::Forbidden);
    }
    Ok(())
}

pub fn check_settings(c: &Connection, s: &Scope, open: bool) -> Result<(), Error> {
    // Existing settings remain available to edit the receipt note or close
    // the store. An inactive plan can never turn a closed shop on.
    if open
        && !c
            .prepare_cached(
                "SELECT 1 FROM branch_settings WHERE tenant=? AND branch=? AND settings->>'open'=1",
            )?
            .exists([&s.tenant, &s.branch])?
    {
        require_plus(c, s)?;
    }
    Ok(())
}

pub fn assign(c: &Connection, s: &Scope, code: &str) -> Result<String, Error> {
    require_plus(c, s)?;
    let slug = match c
        .prepare_cached("SELECT slug FROM shop_domains WHERE code=?")?
        .query_row([code], |r| r.get::<_, String>(0))
        .optional()?
    {
        Some(slug) => slug,
        None => {
            let slug = suggest(c, s, Some(code))?;
            c.execute("INSERT INTO shop_domains VALUES(?,?)", params![code, slug])?;
            slug
        }
    };
    c.execute("INSERT INTO shop_profiles(code,published) VALUES(?,1) ON CONFLICT(code) DO UPDATE SET published=1",[code])?;
    Ok(slug)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
struct Profile {
    description: String,
    color: String,
    hours: String,
    location: String,
    contact: String,
    logo: String,
    cover: String,
}
fn jpeg(data: &str, max: usize, width: usize, height: usize) -> bool {
    if data.is_empty() {
        return true;
    }
    let Some(b64) = data.strip_prefix("data:image/jpeg;base64,") else {
        return false;
    };
    if b64.len() > max.div_ceil(3) * 4 {
        return false;
    }
    let Ok(raw) = data_encoding::BASE64.decode(b64.as_bytes()) else {
        return false;
    };
    if raw.len() > max || !raw.starts_with(&[255, 216]) || !raw.ends_with(&[255, 217]) {
        return false;
    }
    // The private gateway decodes and reencodes the pixels before forwarding.
    // Enforce format, dimensions and binary budget again at the storage edge.
    let mut pos = 2;
    while let Some(header) = raw.get(pos..pos + 4) {
        if header[0] != 255 || matches!(header[1], 0xda | 0xd9) {
            return false;
        }
        let size = u16::from_be_bytes([header[2], header[3]]) as usize;
        if size < 2 || pos + 2 + size > raw.len() {
            return false;
        }
        if matches!(header[1], 0xc0..=0xc2) {
            if size < 11 {
                return false;
            }
            let h = u16::from_be_bytes([raw[pos + 5], raw[pos + 6]]) as usize;
            let w = u16::from_be_bytes([raw[pos + 7], raw[pos + 8]]) as usize;
            return (1..=height).contains(&h) && (1..=width).contains(&w);
        }
        pos += 2 + size;
    }
    false
}
impl Profile {
    fn validate(&self) -> Result<(), Error> {
        for (text, limit) in [
            (&self.description, 300),
            (&self.hours, 180),
            (&self.location, 180),
            (&self.contact, 120),
        ] {
            if text.chars().count() > limit
                || text.chars().any(|ch| {
                    (ch.is_control() && ch != '\n')
                        || matches!(ch,'<'|'>'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
            {
                return Err(Error::Invalid);
            }
        }
        let valid_color = self.color.is_empty()
            || (self.color.len() == 7
                && self.color.starts_with('#')
                && self.color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit));
        if !valid_color
            || !jpeg(&self.logo, 24 * 1024, 256, 256)
            || !jpeg(&self.cover, 90 * 1024, 1280, 640)
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

pub(super) fn status(
    c: &Connection,
    tenant: &str,
    plan: &str,
    now: i64,
    published: bool,
    suspended: bool,
    open: bool,
) -> Result<&'static str, Error> {
    if suspended {
        return Ok("suspended");
    }
    if !published {
        return Ok("unpublished");
    }
    if plan == "Plus" {
        return Ok(if open { "active" } else { "inactive" });
    }
    if membership::plus_until(c, tenant)?
        .is_some_and(|until| until <= now && now < until.saturating_add(GRACE))
    {
        return Ok("grace");
    }
    Ok("expired")
}

struct Record {
    tenant: String,
    branch: String,
    slug: Option<String>,
    published: bool,
    suspended: bool,
    open: bool,
    version: i64,
    renamed: Option<i64>,
}
impl Record {
    fn find(c: &Connection, code: &str) -> Result<Option<Self>, Error> {
        Ok(c.prepare_cached(
            "SELECT p.tenant,p.branch,d.slug,coalesce(f.published,0),coalesce(f.suspended,0),
              coalesce(b.settings->>'open',0),coalesce(f.version,0),f.renamed_at
             FROM branch_publications p LEFT JOIN shop_domains d USING(code)
             LEFT JOIN shop_profiles f USING(code)
             LEFT JOIN branch_settings b ON b.tenant=p.tenant AND b.branch=p.branch WHERE p.code=?",
        )?
        .query_row([code], |r| {
            Ok(Self {
                tenant: r.get(0)?,
                branch: r.get(1)?,
                slug: r.get(2)?,
                published: r.get(3)?,
                suspended: r.get(4)?,
                open: r.get(5)?,
                version: r.get(6)?,
                renamed: r.get(7)?,
            })
        })
        .optional()?)
    }
    fn state(&self, c: &Connection, plan: &str, now: i64) -> Result<&'static str, Error> {
        status(
            c,
            &self.tenant,
            plan,
            now,
            self.published,
            self.suspended,
            self.open && !crate::sales::lan::active(c, &self.tenant, &self.branch)?,
        )
    }
}
fn code_of(c: &Connection, s: &Scope) -> Result<Option<String>, Error> {
    Ok(
        c.prepare_cached("SELECT code FROM branch_publications WHERE tenant=? AND branch=?")?
            .query_row([&s.tenant, &s.branch], |r| r.get(0))
            .optional()?,
    )
}
fn profile(c: &Connection, code: &str) -> Result<Value, Error> {
    let raw: Option<String> = c
        .prepare_cached("SELECT profile FROM shop_profiles WHERE code=?")?
        .query_row([code], |r| r.get(0))
        .optional()?;
    let profile: Profile = serde_json::from_str(raw.as_deref().unwrap_or("{}"))?;
    Ok(serde_json::to_value(profile)?)
}
fn settings(c: &Connection, s: &Scope) -> Output {
    let now = now_ms();
    let (plan, until) = membership::current(c, s, now)?;
    let code = code_of(c, s)?;
    let row = Record::find(c, code.as_deref().unwrap_or(""))?;
    let status = match row.as_ref() {
        Some(row) => row.state(c, &plan, now)?,
        None => "unpublished",
    };
    let slug = row.as_ref().and_then(|r| r.slug.as_deref());
    let version = row.as_ref().map_or(0, |r| r.version);
    let rename_after = row.as_ref().and_then(|r| r.renamed).map(|at| at + GRACE);
    Ok(Json(
        json!({"plan":plan,"until":until,"status":status,"slug":slug,"code":code,
        "profile":profile(c,code.as_deref().unwrap_or(""))?, "version":version,"renameAfter":rename_after}),
    ))
}
async fn shop(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    s.require_management()?;
    db.read.run(move |c| settings(c, &s)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Domain {
    slug: String,
}

async fn check(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(d): Json<Domain>,
) -> Output {
    s.require_management()?;
    if d.slug.len() > 512 {
        return Err(Error::Invalid);
    }
    db.read
        .run(move |c| {
            require_plus(c, &s)?;
            let code = code_of(c, &s)?;
            // An unchanged automatic suffix belongs to this branch. Do not
            // strip the dash when checking its current URL.
            if d.slug.contains('-')
                && dns(&d.slug)
                && c.prepare_cached("SELECT 1 FROM shop_domains WHERE code=? AND slug=?")?
                    .exists(params![code, d.slug])?
            {
                return Ok(Json(json!({"slug":d.slug,"available":true})));
            }
            let slug = normalize(&d.slug);
            let reason = unavailable(c, &slug, code.as_deref())?;
            Ok(Json(
                json!({"slug":slug,"available":reason.is_none(),"reason":reason}),
            ))
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    version: i64,
    slug: String,
    profile: Profile,
}
async fn save(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(edit): Json<Edit>,
) -> Output {
    s.require_owner()?;
    if edit.slug.len() > 512 || !(0..i64::MAX).contains(&edit.version) {
        return Err(Error::Invalid);
    }
    edit.profile.validate()?;
    db.write.run(move|c|{
        require_plus(c,&s)?;
        let code=match code_of(c,&s)?{Some(code)=>code,None=>commerce::bind_store(c,&s,"{}".into())?};
        let old=Record::find(c,&code)?.ok_or(Error::NotFound)?;
        if edit.version!=old.version{return Err(Error::Conflict);}
        let slug=if edit.slug.trim().is_empty(){
            match old.slug.as_ref(){Some(name)=>name.clone(),None=>suggest(c,&s,Some(&code))?}
        } else if old.slug.as_deref()==Some(&edit.slug){
            edit.slug
        } else {
            let slug=normalize(&edit.slug);
            if unavailable(c,&slug,Some(&code))?.is_some(){return Err(Error::Conflict);}
            slug
        };
        let now=now_ms();
        let mut renamed=old.renamed;
        match old.slug.as_deref() {
            None=>{c.execute("INSERT INTO shop_domains VALUES(?,?)",params![code,slug])?;},
            Some(current) if current!=slug=>{
                if renamed.is_some_and(|at|now<at+GRACE){return Err(Error::Conflict);}
                c.execute("INSERT OR IGNORE INTO shop_aliases VALUES(?,?,?)",params![slug,code,now])?;
                c.execute("UPDATE shop_domains SET slug=? WHERE code=?",params![slug,code])?;
                renamed=Some(now);
                s.audit(c,"shop.rename",&slug)?;
            },
            _=>{}
        }
        c.execute("INSERT INTO shop_profiles(code,version,renamed_at,profile) VALUES(?,?,?,?)
            ON CONFLICT(code) DO UPDATE SET version=excluded.version,renamed_at=excluded.renamed_at,profile=excluded.profile",
            params![code,old.version+1,renamed,serde_json::to_string(&edit.profile)?])?;
        s.audit(c,"shop.save",&slug)?;
        settings(c,&s)
    }).await
}

pub async fn resolve(State(db): State<Database>, Json(domain): Json<Domain>) -> Output {
    if !dns(&domain.slug) {
        return Err(Error::Invalid);
    }
    db.storefront
        .run(move |c| {
            let mut query = c.prepare_cached("SELECT code FROM shop_aliases WHERE slug=?")?;
            let mut rows = query.query([domain.slug])?;
            let Some(link) = rows.next()? else {
                return Ok(Json(json!({"code":null})));
            };
            let code: String = link.get(0)?;
            db.traffic.count(c, &code, TrafficKind::Read)?;
            let row = Record::find(c, &code)?.ok_or(Error::NotFound)?;
            let now = now_ms();
            let (plan, _) = membership::tenant_plan(c, &row.tenant, now)?;
            let state = row.state(c, &plan, now)?;
            Ok(Json(
                json!({"code":code,"slug":row.slug,"status":state,"redirect":state=="expired"}),
            ))
        })
        .await
}

// Caller holds the outer SELECT open to read plan, profile and inventory from
// the exact same SQLite snapshot. Lightweight live revisions omit JPEG bytes.
pub fn public_store(
    c: &Connection,
    code: &str,
    full: bool,
    profile_version: Option<i64>,
) -> Result<String, Error> {
    let row = Record::find(c, code)?.ok_or(Error::NotFound)?;
    let now = now_ms();
    let (plan, _) = membership::tenant_plan(c, &row.tenant, now)?;
    let state = row.state(c, &plan, now)?;
    if state != "active" {
        return Ok(
            json!({"name":"Tienda","status":state,"open":false,"products":[],"pickup":""})
                .to_string(),
        );
    }
    let mut catalog: Value =
        serde_json::from_str(&commerce::project(c, &row.tenant, &row.branch)?)?;
    catalog["status"] = json!(state);
    catalog["profileVersion"] = json!(row.version);
    if full && profile_version != Some(row.version) {
        catalog["profile"] = profile(c, code)?;
    }
    Ok(catalog.to_string())
}
