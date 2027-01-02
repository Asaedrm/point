use crate::{db::Database, market::Error};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Extension, Json, Router,
    extract::{Request, State},
    http::HeaderMap,
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use rand_core::{OsRng, RngCore};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;
use uuid::Uuid;

type Output = Result<Json<Value>, Error>;
const SESSION_LIFETIME: i64 = 12 * 60 * 60 * 1000;
const DEVICE_LIFETIME: i64 = 30 * 24 * 60 * 60 * 1000;
static HASH_SLOTS: Semaphore = Semaphore::const_new(2);

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn id() -> String {
    Uuid::new_v4().simple().to_string()
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

// Bound the memory used by Argon2 across both Wallet and POS. Hold the
// permit inside the blocking task even if the HTTP request is cancelled.
async fn password_job<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    let permit = HASH_SLOTS.acquire().await.map_err(|_| Error::Busy)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        job()
    })
    .await
    .map_err(|_| Error::Internal)?
}

pub async fn hash_password(password: String) -> Result<String, Error> {
    password_job(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|v| v.to_string())
            .map_err(|_| Error::Internal)
    })
    .await
}

pub async fn verify_password(password: String, hash: String) -> Result<bool, Error> {
    password_job(move || {
        let parsed = PasswordHash::new(&hash).map_err(|_| Error::Internal)?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    })
    .await
}

#[path = "permissions.rs"]
mod permissions;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Scope {
    pub permissions: Option<Vec<String>>,
    pub tenant: String,
    pub branch: String,
    pub user: String,
    pub role: String,
}

impl Scope {
    pub fn require_owner(&self) -> Result<(), Error> {
        if self.role == "owner" {
            Ok(())
        } else {
            Err(Error::Forbidden)
        }
    }
    pub fn audit(&self, conn: &Connection, action: &str, entity: &str) -> Result<(), Error> {
        conn.prepare_cached("INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity) VALUES(?,?,?,?,?,?,?)")?
            .execute(params![self.tenant,self.branch,self.user,self.role,now_ms(),action,entity])?;
        Ok(())
    }
    pub fn merchant(&self, conn: &Connection) -> Result<String, Error> {
        conn.prepare_cached("SELECT merchant FROM branches WHERE tenant=? AND id=?")?
            .query_row([&self.tenant, &self.branch], |r| r.get(0))
            .optional()?
            .ok_or(Error::NotFound)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Portal {
    App,
    Admin,
}

impl Portal {
    // Only the private bridge sets this header. Older internal clients have
    // no audience marker and get exactly the same non-privileged scope as App.
    fn from_headers(headers: &HeaderMap) -> Result<Self, Error> {
        let mut values = headers.get_all("x-point-portal").iter();
        match (values.next().map(|v| v.as_bytes()), values.next()) {
            (None | Some(b"app"), None) => Ok(Self::App),
            (Some(b"admin"), None) if !mobile_client(headers) => Ok(Self::Admin),
            _ => Err(Error::Forbidden),
        }
    }

    fn authorize(self, scope: &Scope) -> Result<(), Error> {
        match self {
            Self::Admin if crate::support::platform(scope) => Ok(()),
            Self::App if !crate::support::reserved(&scope.tenant, &scope.user) => Ok(()),
            _ => Err(Error::Forbidden),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Session {
    key: [u8; 32],
    scope: Scope,
    portal: Portal,
    pub(crate) enrollment: bool,
}

tokio::task_local! {
    pub(crate) static CURRENT: Session;
}

impl Session {
    pub(crate) fn verified_admin(&self) -> bool {
        self.portal == Portal::Admin && !self.enrollment && crate::support::platform(&self.scope)
    }

    // A queued request may outlive a logout or demotion. Check again inside the transaction.
    pub(crate) fn recheck(&self, conn: &Connection) -> Result<(), Error> {
        let branch = (self.portal == Portal::App).then_some(self.scope.branch.as_str());
        let (current, enrollment) = lookup_portal(conn, self.key, branch, self.portal)?;
        if current != self.scope || enrollment != self.enrollment {
            return Err(Error::Forbidden);
        }
        Ok(())
    }
}

pub(crate) fn lookup(
    conn: &Connection,
    key: [u8; 32],
    selected: Option<&str>,
) -> Result<Scope, Error> {
    lookup_portal(conn, key, selected, Portal::App).map(|(scope, _)| scope)
}

pub(crate) fn lookup_portal(
    conn: &Connection,
    key: [u8; 32],
    selected: Option<&str>,
    portal: Portal,
) -> Result<(Scope, bool), Error> {
    let (mut scope, enrollment) = conn
        .prepare_cached(
            "SELECT u.tenant,u.branch,u.id,u.role,a.enrollment FROM staff_sessions s JOIN staff u
         ON s.tenant=u.tenant AND s.user_id=u.id LEFT JOIN staff_admin_sessions a USING(digest)
         WHERE s.digest=? AND s.expires>? AND u.active=1",
        )?
        .query_row(params![key, now_ms()], |r| {
            Ok((
                Scope {
                    permissions: None,
                    tenant: r.get(0)?,
                    branch: r.get(1)?,
                    user: r.get(2)?,
                    role: r.get(3)?,
                },
                r.get::<_, Option<bool>>(4)?,
            ))
        })
        .optional()?
        .ok_or(Error::Unauthorized)?;
    portal.authorize(&scope)?;
    scope.load_permissions(conn)?;
    match (portal, enrollment) {
        (Portal::App, None) => {}
        (Portal::Admin, Some(enrolling)) if selected.is_none() => {
            if !enrolling && !crate::security::enabled(conn, &scope)? {
                return Err(Error::Unauthorized);
            }
        }
        _ => return Err(Error::Forbidden),
    }
    if let Some(branch) = selected.filter(|v| *v != scope.branch) {
        scope.require_owner()?;
        if !conn
            .prepare_cached("SELECT 1 FROM branches WHERE tenant=? AND id=?")?
            .exists([scope.tenant.as_str(), branch])?
        {
            return Err(Error::Forbidden);
        }
        scope.branch = branch.into();
    }
    Ok((scope, enrollment.unwrap_or(false)))
}

pub(crate) fn session_key(headers: &HeaderMap) -> Result<[u8; 32], Error> {
    let value = headers
        .get("x-point-session")
        .and_then(|v| v.to_str().ok())
        .ok_or(Error::Unauthorized)?;
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::Unauthorized);
    }
    Ok(digest(value))
}

async fn authenticate(
    State(db): State<Database>,
    mut req: Request,
    next: Next,
) -> Result<Response, Error> {
    let portal = Portal::from_headers(req.headers())?;
    let key = session_key(req.headers())?;
    let branch = req
        .headers()
        .get("x-point-branch")
        .map(|v| v.to_str().map(str::to_owned).map_err(|_| Error::Invalid))
        .transpose()?;
    let (scope, enrollment) = db
        .read
        .run(move |conn| lookup_portal(conn, key, branch.as_deref(), portal))
        .await?;
    if portal == Portal::Admin {
        let path = req.uri().path();
        let action = path.strip_prefix("/v1/pos").unwrap_or(path);
        let setup = matches!(action, "/me" | "/two-factor" | "/logout");
        let platform = matches!(
            action,
            "/subscription"
                | "/platform/website"
                | "/platform/catalog"
                | "/platform/catalog-review"
                | "/platform/catalog-preview"
                | "/platform/summary"
                | "/platform/alerts"
                | "/platform/alerts-read"
                | "/platform/alerts-device"
                | "/platform/membership-sales"
                | "/shops/list"
                | "/shops/manage"
                | "/coupons"
                | "/coupons/save"
                | "/coupons/history"
                | "/support/cases"
                | "/support/thread"
                | "/support/reply"
                | "/support/triage"
                | "/support/businesses"
                | "/support/inspect"
        );
        if !setup && (enrollment || !platform) {
            return Err(Error::Forbidden);
        }
    }
    req.extensions_mut().insert(scope.clone());
    Ok(CURRENT
        .scope(
            Session {
                key,
                scope,
                portal,
                enrollment,
            },
            next.run(req),
        )
        .await)
}

fn random_token() -> Result<String, Error> {
    let mut random = [0_u8; 32];
    OsRng
        .try_fill_bytes(&mut random)
        .map_err(|_| Error::Internal)?;
    Ok(random.iter().map(|b| format!("{b:02x}")).collect())
}

fn mobile_client(headers: &HeaderMap) -> bool {
    headers
        .get("x-point-client")
        .is_some_and(|v| v == "flutter")
}

pub(crate) fn issue(conn: &Connection, scope: Scope) -> Output {
    issue_session(conn, scope, None, None)
}

fn issue_session(
    conn: &Connection,
    mut scope: Scope,
    device: Option<[u8; 32]>,
    admin_enrollment: Option<bool>,
) -> Output {
    scope.load_permissions(conn)?;
    match (admin_enrollment, device) {
        (None, _) => Portal::App.authorize(&scope)?,
        (Some(_), None) => Portal::Admin.authorize(&scope)?,
        _ => return Err(Error::Forbidden),
    }
    let now = now_ms();
    let expires = now
        + match admin_enrollment {
            Some(true) => 10 * 60 * 1000,
            Some(false) => 60 * 60 * 1000,
            None => SESSION_LIFETIME,
        };
    let token = random_token()?;
    let key = digest(&token);
    conn.execute("DELETE FROM staff_sessions WHERE expires<=?", [now])?;
    conn.execute("DELETE FROM staff_sessions WHERE digest IN (
        SELECT digest FROM staff_sessions WHERE tenant=? AND user_id=? ORDER BY expires DESC LIMIT -1 OFFSET 7
    )", [&scope.tenant,&scope.user])?;
    conn.execute(
        "INSERT INTO staff_sessions(digest,tenant,user_id,expires) VALUES(?,?,?,?)",
        params![key, scope.tenant, scope.user, expires],
    )?;
    if let Some(enrollment) = admin_enrollment {
        conn.execute(
            "INSERT INTO staff_admin_sessions(digest,enrollment) VALUES(?,?)",
            params![key, enrollment],
        )?;
    }
    if let Some(device) = device {
        let linked = conn.execute(
            "UPDATE staff_devices SET session_digest=?
             WHERE digest=? AND tenant=? AND user_id=? AND expires>?",
            params![key, device, scope.tenant, scope.user, now],
        )?;
        if linked != 1 {
            return Err(Error::Unauthorized);
        }
    }
    scope.audit(conn, "session.open", &scope.user)?;
    let mut payload = json!({"session":token,"expires":expires,"scope":scope});
    if let Some(enrollment) = admin_enrollment {
        payload["enrollmentRequired"] = json!(enrollment);
    }
    Ok(Json(payload))
}

fn remember_device(conn: &Connection, scope: Scope) -> Output {
    let now = now_ms();
    let expires = now + DEVICE_LIFETIME;
    let token = random_token()?;
    let key = digest(&token);
    conn.execute("DELETE FROM staff_devices WHERE expires<=?", [now])?;
    // Keep at most eight remembered devices per account, just like staff sessions.
    conn.execute(
        "DELETE FROM staff_devices WHERE digest IN (
            SELECT digest FROM staff_devices WHERE tenant=? AND user_id=?
            ORDER BY expires DESC,rowid DESC LIMIT -1 OFFSET 7
        )",
        [&scope.tenant, &scope.user],
    )?;
    conn.execute(
        "INSERT INTO staff_devices(digest,tenant,user_id,expires) VALUES(?,?,?,?)",
        params![key, scope.tenant, scope.user, expires],
    )?;
    let mut response = issue_session(conn, scope, Some(key), None)?;
    response["deviceToken"] = json!(token);
    response["deviceExpires"] = json!(expires);
    Ok(response)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeviceSession {
    device_token: String,
}

async fn device_session(
    State(db): State<Database>,
    headers: HeaderMap,
    Json(input): Json<DeviceSession>,
) -> Output {
    if !mobile_client(&headers) || Portal::from_headers(&headers)? != Portal::App {
        return Err(Error::Forbidden);
    }
    if input.device_token.len() != 64 || !input.device_token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(Error::Unauthorized);
    }
    let key = digest(&input.device_token);
    db.write
        .run(move |conn| {
            // Check, retire and replace under one write lock, including concurrent retries.
            let scope = conn
                .prepare_cached(
                    "SELECT u.tenant,u.branch,u.id,u.role FROM staff_devices d JOIN staff u
                     ON d.tenant=u.tenant AND d.user_id=u.id
                     WHERE d.digest=? AND d.expires>? AND u.active=1",
                )?
                .query_row(params![key, now_ms()], |r| {
                    Ok(Scope {
                        permissions: None,
                        tenant: r.get(0)?,
                        branch: r.get(1)?,
                        user: r.get(2)?,
                        role: r.get(3)?,
                    })
                })
                .optional()?
                .ok_or(Error::Unauthorized)?;
            if crate::support::reserved(&scope.tenant, &scope.user)
                || crate::security::enabled(conn, &scope)?
            {
                return Err(Error::Unauthorized);
            }
            conn.execute(
                "DELETE FROM staff_sessions WHERE digest=(
                    SELECT session_digest FROM staff_devices WHERE digest=?
                )",
                [key],
            )?;
            issue_session(conn, scope, Some(key), None)
        })
        .await
}

pub(crate) fn revoke_access(conn: &Connection, tenant: &str, user: &str) -> Result<(), Error> {
    conn.execute(
        "DELETE FROM admin_destination WHERE tenant=? AND user_id=?",
        [tenant, user],
    )?;
    conn.execute(
        "DELETE FROM staff_devices WHERE tenant=? AND user_id=?",
        [tenant, user],
    )?;
    conn.execute(
        "DELETE FROM staff_sessions WHERE tenant=? AND user_id=?",
        [tenant, user],
    )?;
    Ok(())
}

pub(crate) fn account_key(value: &str) -> Result<String, Error> {
    let value = value.trim().to_ascii_lowercase();
    if !(3..=64).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-@.".contains(&b))
    {
        return Err(Error::Invalid);
    }
    Ok(value)
}
fn name(value: &str) -> Result<String, Error> {
    let clean = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() || clean.encode_utf16().count() > 80 || clean.chars().any(char::is_control)
    {
        return Err(Error::Invalid);
    }
    Ok(clean)
}
pub(crate) fn validate_password(p: &str) -> Result<(), Error> {
    if p.trim().chars().count() < 15 || p.len() > 256 {
        return Err(Error::Invalid);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Registration {
    tenant: String,
    login: String,
    password: String,
    name: String,
    branch_name: String,
    business: Option<crate::business::Profile>,
}
async fn register(
    State(db): State<Database>,
    headers: HeaderMap,
    Json(input): Json<Registration>,
) -> Output {
    if Portal::from_headers(&headers)? != Portal::App {
        return Err(Error::Forbidden);
    }
    create(db, input, None).await
}
pub(crate) async fn create(
    db: Database,
    input: Registration,
    contact: Option<crate::identity::Contact>,
) -> Output {
    let tenant = account_key(&input.tenant)?;
    let login = account_key(&input.login)?;
    let employee = name(&input.name)?;
    let branch = name(&input.branch_name)?;
    validate_password(&input.password)?;
    let hash = hash_password(input.password).await?;
    db.write.run(move |conn| {
        if conn.prepare_cached("SELECT 1 FROM branches WHERE tenant=?")?.exists([&tenant])? {
            return Err(Error::Conflict);
        }
        let scope = Scope{permissions:None,tenant,branch:id(),user:id(),role:"owner".into()};
        conn.execute("INSERT INTO branches(tenant,id,name) VALUES(?,?,?)",params![scope.tenant,scope.branch,branch])?;
        conn.execute("INSERT INTO staff(tenant,id,branch,name,login,hash,role) VALUES(?,?,?,?,?,?,'owner')",
            params![scope.tenant,scope.user,scope.branch,employee,login,hash])?;
        if let Some(profile) = input.business { profile.save(conn,&scope)?; }
        if let Some(contact) = contact {
            contact.bind(conn, &format!("pos/{}",scope.tenant), &scope.user)?;
        }
        conn.execute("INSERT INTO admin_event VALUES('business')", [])?;
        scope.audit(conn,"branch.create",&scope.branch)?;
        issue(conn,scope)
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credentials {
    otp: Option<String>,
    #[serde(rename = "recoveryCode")]
    recovery_code: Option<String>,
    tenant: String,
    login: String,
    password: String,
}

async fn login(
    State(db): State<Database>,
    headers: HeaderMap,
    Json(input): Json<Credentials>,
) -> Output {
    let portal = Portal::from_headers(&headers)?;
    if input.recovery_code.is_some() && (portal != Portal::Admin || input.otp.is_some()) {
        return Err(Error::Invalid);
    }
    let remember =
        mobile_client(&headers) && headers.get("x-point-remember").is_some_and(|v| v == "1");
    let tenant = account_key(&input.tenant)?;
    let username = account_key(&input.login)?;
    if input.password.len() > 256 {
        return Err(Error::Invalid);
    }
    // Reserve the attempt before verifying. A failed response must not roll back this counter.
    let candidate: Option<(String,String,i64)> = db.write.run(move |conn| {
        let now = now_ms();
        let row = conn.prepare_cached(
            "UPDATE staff SET attempts=CASE WHEN window_start<=?1 THEN 1 ELSE attempts+1 END,
             window_start=CASE WHEN window_start<=?1 THEN ?2 ELSE window_start END
             WHERE tenant=?3 AND login=?4 AND active=1
             RETURNING id,hash,attempts"
        )?.query_row(params![now-60_000,now,tenant,username],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        Ok(row)
    }).await?;
    let Some((user, hash, attempts)) = candidate else {
        hash_password(input.password).await?;
        return Err(Error::Unauthorized);
    };
    if attempts > 6 {
        return Err(Error::Limited);
    }
    if !verify_password(input.password, hash.clone()).await? {
        return Err(Error::Unauthorized);
    }
    let tenant = account_key(&input.tenant)?;
    db.write
        .run(move |conn| {
            let (branch, role) = conn
                .prepare_cached(
                    "SELECT branch,role FROM staff WHERE tenant=? AND id=? AND hash=? AND active=1",
                )?
                .query_row(params![tenant, user, hash], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?
                .ok_or(Error::Unauthorized)?;
            let scope = Scope {
                permissions: None,
                tenant,
                branch,
                user,
                role,
            };
            portal.authorize(&scope)?;
            let protected = crate::security::enabled(conn, &scope)?;
            let recovery = input.recovery_code.is_some();
            if let Some(code) = input.recovery_code {
                crate::security::recover_admin(conn, &scope, &code)?;
            } else if protected {
                let Some(otp) = input.otp else {
                    return Ok(Json(json!({"twoFactorRequired":true})));
                };
                crate::security::consume(conn, &scope, &otp, false)?;
            }
            conn.execute(
                "UPDATE staff SET attempts=0 WHERE tenant=? AND id=?",
                [&scope.tenant, &scope.user],
            )?;
            if portal == Portal::Admin {
                issue_session(conn, scope, None, Some(!protected || recovery))
            } else if remember && !protected {
                remember_device(conn, scope)
            } else {
                issue(conn, scope)
            }
        })
        .await
}

async fn logout(
    State(db): State<Database>,
    Extension(scope): Extension<Scope>,
    headers: HeaderMap,
) -> Output {
    let key = session_key(&headers)?;
    db.write
        .run(move |conn| {
            conn.execute("DELETE FROM staff_devices WHERE session_digest=?", [key])?;
            conn.execute("DELETE FROM staff_sessions WHERE digest=?", [key])?;
            scope.audit(conn, "session.close", &scope.user)?;
            Ok(Json(json!({"ok":true})))
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangePassword {
    old_password: String,
    password: String,
}

async fn change_password(
    State(db): State<Database>,
    Extension(scope): Extension<Scope>,
    Json(input): Json<ChangePassword>,
) -> Output {
    crate::security::reserve(&db, &scope).await?;
    validate_password(&input.password)?;
    if input.old_password.len() > 256 || input.old_password == input.password {
        return Err(Error::Invalid);
    }
    let user = scope.clone();
    let hash: String = db
        .read
        .run(move |conn| {
            Ok(conn.query_row(
                "SELECT hash FROM staff WHERE tenant=? AND id=?",
                [&user.tenant, &user.user],
                |r| r.get(0),
            )?)
        })
        .await?;
    if !verify_password(input.old_password, hash).await? {
        return Err(Error::Unauthorized);
    }
    let hash = hash_password(input.password).await?;
    db.write
        .run(move |conn| {
            conn.execute(
                "UPDATE staff SET hash=?,version=version+1 WHERE tenant=? AND id=?",
                params![hash, scope.tenant, scope.user],
            )?;
            revoke_access(conn, &scope.tenant, &scope.user)?;
            scope.audit(conn, "staff.password", &scope.user)?;
            Ok(Json(json!({"ok":true})))
        })
        .await
}

async fn profile(State(db): State<Database>, Extension(scope): Extension<Scope>) -> Output {
    let enrollment = CURRENT.try_with(|s| s.enrollment).unwrap_or(false);
    let admin = crate::support::platform(&scope);
    db.read.run(move |c| {
        let mut stmt=c.prepare_cached("SELECT id,name,version FROM branches WHERE tenant=? AND (?='owner' OR id=?) ORDER BY name")?;
        let branches=stmt.query_map([&scope.tenant,&scope.role,&scope.branch], |r| Ok(json!({
            "id": r.get::<_,String>(0)?, "name":r.get::<_,String>(1)?, "version":r.get::<_,i64>(2)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let display:String=c.query_row("SELECT name FROM staff WHERE tenant=? AND id=?", [&scope.tenant,&scope.user],|r|r.get(0))?;
        let verified=c.prepare_cached("SELECT 1 FROM verified_contacts WHERE realm=? AND principal=?")?.exists([format!("pos/{}",scope.tenant),scope.user.clone()])?;
        let factor=crate::security::enabled(c,&scope)?;
        let mut profile = json!({"twoFactor":factor && !enrollment,"twoFactorAvailable":crate::security::available(),
            "superAdmin":admin,"enrollmentRequired":enrollment,
            "scope":scope,"name":display,"branches":branches,"verified":verified});
        if !admin {
            profile["recoveryKey"] = json!(c.prepare_cached(
                "SELECT 1 FROM staff_recovery_keys WHERE tenant=? AND user_id=?"
            )?.exists([&scope.tenant, &scope.user])?);
        }
        Ok(Json(profile))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Branch {
    id: Option<String>,
    version: Option<i64>,
    name: String,
}

async fn branch(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(data): Json<Branch>,
) -> Output {
    s.require_owner()?;
    let name = name(&data.name)?;
    db.write.run(move |c| {
        let (branch,version) = if let Some(branch) = data.id {
            let old = data.version.ok_or(Error::Invalid)?;
            let updated = c.execute("UPDATE OR IGNORE branches SET name=?,version=version+1 WHERE tenant=? AND id=? AND version=?",
                params![name,s.tenant,branch,old])?;
            if updated!=1 {return Err(Error::Conflict);}
            (branch,old+1)
        } else {
            let branch = id();
            let created = c.execute("INSERT OR IGNORE INTO branches(tenant,id,name) VALUES(?,?,?)",params![s.tenant,branch,name])?;
            if created!=1 {return Err(Error::Conflict);}
            (branch,1)
        };
        s.audit(c,"branch.save",&branch)?;
        Ok(Json(json!({"id":branch,"name":name,"version":version})))
    }).await
}

async fn staff(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    s.require_owner()?;
    db.read.run(move |c| {
        let mut stmt = c.prepare_cached("SELECT id,name,login,role,branch,active,version,permissions FROM staff WHERE tenant=? ORDER BY name")?;
        let mut cursor = stmt.query([s.tenant])?;
        let mut rows = Vec::new();
        while let Some(r) = cursor.next()? {
            let role: String = r.get(3)?;
            let raw: Option<String> = r.get(7)?;
            let permissions = permissions::effective(&role, raw.as_deref())?;
            rows.push(json!({
                "id":r.get::<_,String>(0)?, "name":r.get::<_,String>(1)?, "login":r.get::<_,String>(2)?,
                "role":role, "branch":r.get::<_,String>(4)?, "active":r.get::<_,bool>(5)?,
                "version":r.get::<_,i64>(6)?, "permissions":permissions
            }));
        }
        Ok(Json(json!({"staff":rows})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Employee {
    id: Option<String>,
    login: String,
    password: Option<String>,
    name: String,
    role: String,
    permissions: Option<Vec<String>>,
    branch: String,
    active: bool,
    version: Option<i64>,
}
async fn save_staff(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(data): Json<Employee>,
) -> Output {
    s.require_owner()?;
    if !matches!(data.role.as_str(), "owner" | "manager" | "cashier")
        || data.id.as_ref() == Some(&s.user)
        || data
            .id
            .as_ref()
            .is_some_and(|id| crate::support::reserved(&s.tenant, id))
    {
        return Err(Error::Forbidden);
    }
    // Legacy clients omit permissions. Preserve a custom list when editing
    // the same role, but never carry grants across a role change.
    let permissions = data
        .permissions
        .as_deref()
        .map(|keys| permissions::canonical(&data.role, Some(keys)))
        .transpose()?
        .map(|keys| serde_json::to_string(&keys))
        .transpose()?;
    let login = account_key(&data.login)?;
    let name = name(&data.name)?;
    let hash = match data.password {
        Some(password) => {
            validate_password(&password)?;
            Some(hash_password(password).await?)
        }
        None if data.id.is_some() => None,
        _ => return Err(Error::Invalid),
    };
    db.write.run(move |c| {
        if !c.prepare_cached("SELECT 1 FROM branches WHERE tenant=? AND id=?")?.exists([&s.tenant,&data.branch])? {return Err(Error::NotFound);}
        let (user,version)=if let Some(user)=data.id {
            let old=data.version.ok_or(Error::Invalid)?;
            let updated=c.execute("UPDATE OR IGNORE staff SET name=?,login=?,hash=coalesce(?,hash),
                permissions=CASE WHEN role=? THEN coalesce(?,permissions) ELSE ? END,
                role=?,active=?,branch=?,version=version+1
                WHERE tenant=? AND id=? AND version=?",params![name,login,hash,data.role,permissions,permissions,data.role,data.active,data.branch,s.tenant,user,old])?;
            if updated!=1 {return Err(Error::Conflict);}
            revoke_access(c, &s.tenant, &user)?;
            // An administrator may reassign an account. Remove the old recovery and external identities.
            if hash.is_some() || !data.active {
                c.execute("DELETE FROM verified_contacts WHERE realm=? AND principal=?",params![format!("pos/{}",s.tenant),user])?;
            }
            c.execute("UPDATE pos_approvals SET status='Vencida' WHERE tenant=? AND actor=? AND status IN ('Pendiente','Aprobada')", [&s.tenant,&user])?;
            (user,old+1)
        } else {
            let user=id();
            let created=c.execute("INSERT OR IGNORE INTO staff(tenant,id,name,login,hash,role,active,branch,permissions) VALUES(?,?,?,?,?,?,?,?,?)",
                params![s.tenant,user,name,login,hash,data.role,data.active,data.branch,permissions])?;
            if created!=1 {return Err(Error::Conflict);}
            (user,1)
        };
        s.audit(c,if data.active {"staff.save"} else {"staff.disable"},&user)?;
        Ok(Json(json!({"id":user,"version":version})))
    }).await
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Page {
    after: i64,
}

async fn changes(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    axum::extract::Query(page): axum::extract::Query<Page>,
) -> Output {
    events(db, s, page, false).await
}
async fn audit(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    axum::extract::Query(page): axum::extract::Query<Page>,
) -> Output {
    s.require_owner()?;
    events(db, s, page, true).await
}

async fn events(db: Database, s: Scope, page: Page, owner: bool) -> Output {
    if page.after < 0 {
        return Err(Error::Invalid);
    }
    db.read.run(move |c| {
        let sql = if owner {
            "SELECT seq,at,action,entity,user_id,branch,role FROM audit_log WHERE tenant=?1 AND seq>?2 ORDER BY seq LIMIT 101"
        } else {
            // Keep sync cursors moving without identifying other employees' transactions.
            "SELECT seq,at,CASE WHEN ?4 OR user_id=?5 THEN action ELSE 'branch.changed' END
             FROM audit_log WHERE tenant=?1 AND seq>?2 AND branch=?3 ORDER BY seq LIMIT 101"
        };
        let mut statement = c.prepare_cached(sql)?;
        let mut rows=if owner { statement.query(params![s.tenant,page.after])? } else {
            statement.query(params![s.tenant,page.after,s.branch,s.can("branchSales"),s.user])?
        };
        let mut events=Vec::new();
        let mut cursor=page.after;
        let mut more=false;
        while let Some(row)=rows.next()? {
            if events.len()==100 {more=true;break;}
            cursor=row.get(0)?;
            let mut event=json!({"seq":cursor,"at":row.get::<_,i64>(1)?,"action":row.get::<_,String>(2)?});
            if owner {
                for (i,k) in ["entity","user","branch","role"].iter().enumerate() {
                    event[*k]=Value::String(row.get(i+3)?);
                }
            }
            events.push(event);
        }
        Ok(Json(json!({"events":events,"cursor":cursor,"more":more})))
    }).await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    #[serde(default, skip_serializing)]
    request_id: Option<String>,
    version: i64,
    pickup: String,
    open: bool,
    hidden: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    visible: Option<Vec<i64>>,
    #[serde(default)]
    receipt_note: String,
}

async fn settings(State(db): State<Database>, Extension(s): Extension<Scope>) -> Output {
    s.require("store")?;
    db.read.run(move |c| {
        let raw:Option<String> = c.query_row("SELECT settings FROM branch_settings WHERE tenant=? AND branch=?",[s.tenant,s.branch], |r|r.get(0)).optional()?;
        Ok(Json(match raw {
            Some(raw)=>serde_json::from_str(&raw)?,
            None=>json!({"version":0,"pickup":"Mostrador principal","open":false,"hidden":[],"receiptNote":""})
        }))
    }).await
}
async fn save_settings(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(mut data): Json<Settings>,
) -> Output {
    s.require("store")?;
    if data.pickup.trim().is_empty()
        || data.pickup.encode_utf16().count() > 200
        || data.receipt_note.chars().count() > 250
        || data.hidden.len() > 500
        || data.hidden.iter().any(|n| *n <= 0)
        || !(0..i64::MAX).contains(&data.version)
    {
        return Err(Error::Invalid);
    }
    let keyed = if let Some(key) = data.request_id.take() {
        if !(8..=100).contains(&key.len())
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(Error::Invalid);
        }
        let fingerprint: [u8; 32] =
            Sha256::digest(serde_json::to_vec(&("/settings", s.scope_digest(), &data))?).into();
        Some((key, fingerprint))
    } else {
        None
    };
    db.write
        .run(move |c| {
            // Retries must return the original response, even after later edits.
            // A new request still needs the current optimistic version.
            if let Some((key, fingerprint)) = &keyed {
                let prior = c
                    .prepare_cached(
                        "SELECT digest,result FROM pos_requests
                     WHERE tenant=? AND branch=? AND actor=? AND request_id=?",
                    )?
                    .query_row(params![s.tenant, s.branch, s.user, key], |r| {
                        Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, String>(1)?))
                    })
                    .optional()?;
                if let Some((original, result)) = prior {
                    if original != *fingerprint {
                        return Err(Error::Conflict);
                    }
                    return Ok(Json(serde_json::from_str(&result)?));
                }
            }
            let current: i64 = c
                .query_row(
                    "SELECT version FROM branch_settings WHERE tenant=? AND branch=?",
                    [&s.tenant, &s.branch],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            if current != data.version {
                return Err(Error::Conflict);
            }
            crate::shops::check_settings(c, &s, data.open)?;
            data.visible = crate::shops::selection(c, &s, data.visible, &data.hidden, data.open)?;
            data.version += 1;
            let settings = serde_json::to_value(&data)?;
            let result = settings.to_string();
            c.execute(
                "INSERT INTO branch_settings VALUES(?,?,?,?) ON CONFLICT(tenant,branch)
                 DO UPDATE SET version=excluded.version,settings=excluded.settings",
                params![s.tenant, s.branch, data.version, result],
            )?;
            s.audit(c, "settings.save", &s.branch)?;
            if let Some((key, fingerprint)) = keyed {
                c.prepare_cached("INSERT INTO pos_requests VALUES(?,?,?,?,?,?,?,?)")?
                    .execute(params![
                        s.tenant,
                        s.branch,
                        s.user,
                        key,
                        "/settings",
                        fingerprint,
                        result,
                        now_ms()
                    ])?;
            }
            Ok(Json(settings))
        })
        .await
}

pub fn routes(db: Database, modules: Router<Database>) -> Router<Database> {
    let private = modules
        .route("/me", get(profile))
        .route("/two-factor", post(crate::security::change))
        .route("/recovery-key", post(crate::security::manage_recovery_key))
        .route(
            "/business",
            get(crate::business::read).post(crate::business::update),
        )
        .route("/terminal/pending", get(crate::terminal::pending))
        .route("/internal-terminal", post(crate::terminal::attempt))
        .route(
            "/internal-card-refund",
            post(crate::sales::point_sales::instruction),
        )
        .route("/internal-approval", post(crate::terminal::approve))
        .route("/branches", get(profile).post(branch))
        .route("/staff", get(staff).post(save_staff))
        .route("/logout", post(logout))
        .route("/password", post(change_password))
        .route("/audit", get(audit))
        .route("/changes", get(changes))
        .route("/settings", get(settings).post(save_settings))
        .route_layer(middleware::from_fn_with_state(db, authenticate));
    Router::new()
        .route("/register", post(register))
        .route("/login", post(login))
        .route("/device-session", post(device_session))
        .merge(private)
}

pub(crate) use crate::commerce::fulfill_order;
