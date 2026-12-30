// Private routes called only by the authenticated gateway. The gateway verifies
// provider assertions and challenge codes. Account mutations happen inside the
// same transaction as contact binding or session revocation.
use crate::{
    auth::{self, Scope, now_ms},
    db::Database,
    market::Error,
    wallet,
};
use axum::{
    Json, Router,
    extract::State,
    response::{IntoResponse, Response},
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/v1/identity/signup", post(signup))
        .route("/v1/identity/contacts", post(contacts))
        .route("/v1/identity/reset-key", post(reset_key))
        .route("/v1/identity/social", post(social))
        .route("/v1/identity/key", post(key))
}

#[derive(Deserialize)]
pub struct Contact {
    email: String,
    pub phone: String,
}
impl Contact {
    pub fn bind(&self, c: &Connection, realm: &str, user: &str) -> Result<(), Error> {
        let mail_only = realm.starts_with("pos/") && self.phone.is_empty();
        if self.email.len() > 254
            || !self.email.contains('@')
            || (!mail_only
                && (!self.phone.starts_with("52")
                    || self.phone.len() != 12
                    || !self.phone.bytes().all(|b| b.is_ascii_digit())))
        {
            return Err(Error::Invalid);
        }
        let inserted = c.execute(
            "INSERT OR IGNORE INTO verified_contacts(realm,principal,email,phone,verified_at) VALUES(?,?,?,?,?)",
            params![realm, user, self.email, if mail_only {format!("email-only/{user}")} else {self.phone.clone()}, now_ms()],
        )?;
        if inserted != 1 {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Signup {
    app: String,
    contact: Contact,
    data: Value,
}
async fn signup(State(db): State<Database>, Json(s): Json<Signup>) -> Result<Response, Error> {
    match s.app.as_str() {
        "pos" => Ok(auth::create(
            db,
            serde_json::from_value(s.data).map_err(|_| Error::Invalid)?,
            Some(s.contact),
        )
        .await?
        .into_response()),
        "wallet" => {
            wallet::authenticate(
                db,
                serde_json::from_value(s.data).map_err(|_| Error::Invalid)?,
                Some(s.contact),
            )
            .await
        }
        _ => Err(Error::Invalid),
    }
}

#[derive(Deserialize)]
#[serde(tag = "app", rename_all = "lowercase")]
enum Target {
    Pos { tenant: String, login: String },
    Wallet { phone: String },
}
enum Principal {
    Staff(Scope),
    Buyer(i64),
}
impl Principal {
    fn key(&self) -> (String, String) {
        match self {
            Self::Staff(s) => (format!("pos/{}", s.tenant), s.user.clone()),
            Self::Buyer(id) => ("wallet".into(), id.to_string()),
        }
    }
}
impl Target {
    fn lookup(&self, c: &Connection) -> Result<(Principal, String), Error> {
        let account = match self {
            Self::Pos { tenant, login } => c.query_row(
                "SELECT id,branch,role,hash FROM staff WHERE tenant=? AND login=? AND active=1",
                params![tenant, login],
                |r| {
                    Ok((
                        Principal::Staff(Scope {
                            permissions: None,
                            tenant: tenant.clone(),
                            user: r.get(0)?,
                            branch: r.get(1)?,
                            role: r.get(2)?,
                        }),
                        r.get(3)?,
                    ))
                },
            ),
            Self::Wallet { phone } => c.query_row(
                "SELECT id,pin_hash FROM wallet_accounts WHERE phone=? AND pin_hash IS NOT NULL",
                [phone],
                |r| Ok((Principal::Buyer(r.get(0)?), r.get(1)?)),
            ),
        }
        .optional()?
        .ok_or(Error::Unauthorized)?;
        // The public identity flow must not bind a contact, reset a password
        // or issue a social session for a dedicated platform principal.
        if let Principal::Staff(s) = &account.0
            && crate::support::reserved(&s.tenant, &s.user)
        {
            return Err(Error::Forbidden);
        }
        Ok(account)
    }
}
#[derive(Deserialize)]
struct Change {
    target: Target,
    contact: Contact,
    action: String,
    secret: String,
}
async fn contacts(
    State(db): State<Database>,
    Json(input): Json<Change>,
) -> Result<Json<Value>, Error> {
    let Change {
        target,
        contact,
        action,
        secret,
    } = input;
    match &target {
        Target::Wallet { phone }
            if phone != &contact.phone
                || secret.len() != 6
                || !secret.bytes().all(|b| b.is_ascii_digit())
                || secret == "123456" =>
        {
            return Err(Error::Invalid);
        }
        Target::Pos { .. } => auth::validate_password(&secret)?,
        _ => {}
    }
    let (target, old) = db
        .read
        .run(move |c| {
            let hash = target.lookup(c)?.1;
            Ok((target, hash))
        })
        .await?;
    let new_hash = match action.as_str() {
        "link" => {
            if !auth::verify_password(secret, old.clone()).await? {
                return Err(Error::Unauthorized);
            }
            None
        }
        "reset" => Some(auth::hash_password(secret).await?),
        _ => return Err(Error::Invalid),
    };
    db.write
        .run(move |c| {
            let (account, current) = target.lookup(c)?;
            if old != current {
                return Err(Error::Unauthorized);
            }
            let (realm, user) = account.key();
            if let Some(hash) = new_hash {
                if !c
                    .prepare_cached("SELECT 1 FROM verified_contacts WHERE realm=? AND principal=? AND email=? AND phone=?")?
                    .exists(params![realm, user, contact.email, if contact.phone.is_empty() && realm.starts_with("pos/"){format!("email-only/{user}")} else {contact.phone.clone()}])?
                {
                    return Err(Error::Unauthorized);
                }
                match account {
                    Principal::Buyer(id) => {
                        c.execute("UPDATE wallet_accounts SET pin_hash=? WHERE id=?", params![hash, id])?;
                        c.execute("DELETE FROM wallet_sessions WHERE account=?", [id])?;
                        c.execute("DELETE FROM wallet_passkeys WHERE account=?", [id])?;
                    }
                    Principal::Staff(s) => reset_staff(c, &s, &hash, "password.reset")?,
                }
            } else {
                contact.bind(c, &realm, &user)?;
                if let Principal::Staff(s) = account {
                    s.audit(c, "contact.verify", &s.user)?;
                }
            }
            Ok(Json(json!({"ok":true})))
        })
        .await
}

fn reset_staff(c: &Connection, s: &Scope, hash: &str, event: &str) -> Result<(), Error> {
    c.execute(
        "UPDATE staff SET hash=?,version=version+1,attempts=0 WHERE tenant=? AND id=?",
        params![hash, s.tenant, s.user],
    )?;
    auth::revoke_access(c, &s.tenant, &s.user)?;
    s.audit(c, event, &s.user)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResetKey {
    tenant: String,
    login: String,
    recovery_key: String,
    password: String,
}

async fn reset_key(
    State(db): State<Database>,
    Json(input): Json<ResetKey>,
) -> Result<Json<Value>, Error> {
    let target = Target::Pos {
        tenant: auth::account_key(&input.tenant)?,
        login: auth::account_key(&input.login)?,
    };
    auth::validate_password(&input.password)?;
    let digest = crate::security::recovery_digest(&input.recovery_key)?;
    // Identical password work for unknown, disabled and active accounts.
    let hash = auth::hash_password(input.password).await?;
    db.write
        .run(move |c| {
            let s = match target.lookup(c) {
                Ok((Principal::Staff(s), _)) => s,
                Ok(_) | Err(Error::Forbidden) => return Err(Error::Unauthorized),
                Err(e) => return Err(e),
            };
            // Consuming the key and changing the password share a savepoint.
            // No session is issued and the authenticator remains in force.
            if c.execute(
                "DELETE FROM staff_recovery_keys WHERE tenant=? AND user_id=? AND digest=?",
                params![s.tenant, s.user, digest],
            )? != 1
            {
                return Err(Error::Unauthorized);
            }
            reset_staff(c, &s, &hash, "password.reset_key")?;
            // Only the private gateway receives the verified notification address.
            let email: Option<String> = c
                .query_row(
                    "SELECT email FROM verified_contacts WHERE realm=? AND principal=?",
                    params![format!("pos/{}", s.tenant), s.user],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(Json(json!({"ok":true,"notificationEmail":email})))
        })
        .await
}

#[derive(Deserialize)]
struct Social {
    target: Target,
    email: String,
    provider: String,
    subject: String,
}
async fn social(State(db): State<Database>, Json(input): Json<Social>) -> Result<Response, Error> {
    db.write
        .run(move |c| {
            let (account, _) = input.target.lookup(c)?;
            let (realm, user) = account.key();
            if !matches!(input.provider.as_str(), "google" | "apple")
                || input.subject.is_empty()
                || !c.prepare_cached("SELECT 1 FROM verified_contacts WHERE realm=? AND principal=? AND email=?")?.exists(params![realm, user, input.email])?
            {
                return Err(Error::Unauthorized);
            }
            // Never replace an existing provider subject on the basis of an email match.
            c.execute("INSERT OR IGNORE INTO social_logins(realm,principal,provider,subject) VALUES(?,?,?,?)", params![realm, user, input.provider, input.subject])?;
            if !c
                .prepare_cached("SELECT 1 FROM social_logins WHERE realm=? AND principal=? AND provider=? AND subject=?")?
                .exists(params![realm, user, input.provider, input.subject])?
            {
                return Err(Error::Unauthorized);
            }
            match account {
                Principal::Buyer(id) => wallet::issue(c, id, false),
                Principal::Staff(s) => {
                    if crate::security::enabled(c,&s)? {return Err(Error::Forbidden);}
                    Ok(auth::issue(c, s)?.into_response())
                },
            }
        })
        .await
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Key {
    List {
        session: String,
    },
    Add {
        session: String,
        id: String,
        public: String,
        handle: String,
        counter: u32,
    },
    Remove {
        session: String,
    },
    Get {
        id: String,
    },
    Login {
        id: String,
        public: String,
        previous: u32,
        counter: u32,
    },
}
fn recent_buyer(c: &Connection, session: &str) -> Result<i64, Error> {
    let digest: [u8; 32] = Sha256::digest(session.as_bytes()).into();
    c.query_row(
        "SELECT a.id FROM wallet_accounts a JOIN wallet_sessions s ON s.account=a.id
      WHERE s.digest=? AND s.expires>? AND a.pin_hash IS NOT NULL",
        params![digest, now_ms() + 30 * 86400000 - 600000],
        |r| r.get(0),
    )
    .optional()?
    .ok_or(Error::Forbidden)
}
async fn key(State(db): State<Database>, Json(operation): Json<Key>) -> Result<Response, Error> {
    db.write
        .run(move |c| {
            let data = match operation {
                Key::List { session } => {
                    let buyer = recent_buyer(c, &session)?;
                    let mut stmt = c.prepare_cached("SELECT credential,handle FROM wallet_passkeys WHERE account=?")?;
                    let keys = stmt.query_map([buyer], |r| Ok(json!({"id":r.get::<_,String>(0)?,"handle":r.get::<_,String>(1)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    json!({"keys":keys})
                }
                Key::Add { session, id, public, handle, counter } => {
                    let buyer = recent_buyer(c, &session)?;
                    if c.execute(
                        "INSERT OR IGNORE INTO wallet_passkeys(credential,account,public_key,handle,counter,created)
                     SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM wallet_passkeys WHERE account=?)<8",
                        params![id, buyer, public, handle, counter, now_ms(), buyer],
                    )? != 1
                    {
                        return Err(Error::Conflict);
                    }
                    json!({"ok":true})
                }
                Key::Remove { session } => {
                    let buyer = recent_buyer(c, &session)?;
                    c.execute("DELETE FROM wallet_passkeys WHERE account=?", [buyer])?;
                    json!({"ok":true})
                }
                Key::Get { id } => c
                    .query_row("SELECT public_key,counter,handle FROM wallet_passkeys WHERE credential=?", [id], |r| {
                        Ok(json!({"public":r.get::<_,String>(0)?,"counter":r.get::<_,u32>(1)?,"handle":r.get::<_,String>(2)?}))
                    })
                    .optional()?
                    .ok_or(Error::Unauthorized)?,
                Key::Login { id, public, previous, counter } => {
                    if (counter != 0 || previous != 0) && counter <= previous {
                        return Err(Error::Unauthorized);
                    }
                    let account = c
                        .query_row(
                            "UPDATE wallet_passkeys SET counter=? WHERE credential=? AND public_key=? AND counter=? RETURNING account",
                            params![counter, id, public, previous],
                            |r| r.get(0),
                        )
                        .optional()?
                        .ok_or(Error::Unauthorized)?;
                    return wallet::issue(c, account, false);
                }
            };
            Ok(Json(data).into_response())
        })
        .await
}
