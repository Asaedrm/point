// TOTP (RFC 6238), authenticated encryption with an independent deployment key.
// Only the enrollment response contains the new secret. Never send it to a QR service.
use crate::{
    auth::{self, Scope, now_ms},
    db::Database,
    market::Error,
};
use axum::{Extension, Json, extract::State, http::HeaderMap};
use data_encoding::{BASE32_NOPAD, HEXLOWER};
use rand_core::{OsRng, RngCore};
use ring::{aead, hmac};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

fn key() -> Option<aead::LessSafeKey> {
    #[cfg(not(test))]
    let raw = HEXLOWER
        .decode(std::env::var("POINT_TOTP_KEY").ok()?.as_bytes())
        .ok()?;
    #[cfg(test)]
    let raw = {
        static TEMP: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
        *TEMP.get_or_init(|| {
            let mut key = [0_u8; 32];
            OsRng.fill_bytes(&mut key);
            key
        })
    };
    aead::UnboundKey::new(&aead::AES_256_GCM, &raw)
        .ok()
        .map(aead::LessSafeKey::new)
}
pub fn available() -> bool {
    key().is_some()
}
fn aad(s: &Scope) -> aead::Aad<Vec<u8>> {
    aead::Aad::from(format!("cobrario/totp/{}/{}", s.tenant, s.user).into_bytes())
}
fn encrypted(s: &Scope, secret: &[u8]) -> Result<Vec<u8>, Error> {
    let mut nonce = [0u8; 12];
    OsRng
        .try_fill_bytes(&mut nonce)
        .map_err(|_| Error::Internal)?;
    let mut data = secret.to_vec();
    key()
        .ok_or(Error::Busy)?
        .seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aad(s), &mut data)
        .map_err(|_| Error::Internal)?;
    Ok([nonce.as_slice(), &data].concat())
}
fn code(secret: &[u8], step: i64) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret);
    let tag = hmac::sign(&key, &step.to_be_bytes());
    let bytes = tag.as_ref();
    let i = usize::from(bytes[19] & 15);
    let n = u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap()) & 0x7fffffff;
    format!("{:06}", n % 1_000_000)
}

pub fn enabled(c: &Connection, s: &Scope) -> Result<bool, Error> {
    Ok(
        c.prepare_cached("SELECT 1 FROM staff_totp WHERE tenant=? AND user_id=? AND enabled=1")?
            .exists([&s.tenant, &s.user])?,
    )
}

fn new_recovery_secret() -> Result<(String, [u8; 32]), Error> {
    let mut raw = [0u8; 16];
    OsRng
        .try_fill_bytes(&mut raw)
        .map_err(|_| Error::Internal)?;
    let display = raw
        .chunks_exact(4)
        .map(|bytes| HEXLOWER.encode(bytes))
        .collect::<Vec<_>>()
        .join("-");
    Ok((display, Sha256::digest(raw).into()))
}

pub(crate) fn recovery_digest(code: &str) -> Result<[u8; 32], Error> {
    if code.len() > 64 {
        return Err(Error::Unauthorized);
    }
    let normalized = code.trim().replace('-', "").to_ascii_lowercase();
    let raw = HEXLOWER
        .decode(normalized.as_bytes())
        .map_err(|_| Error::Unauthorized)?;
    if raw.len() != 16 {
        return Err(Error::Unauthorized);
    }
    Ok(Sha256::digest(raw).into())
}

// A recovery code authorizes only a new enrollment. The previous authenticator
// remains in force until the owner has proved possession of its replacement.
pub(crate) fn recover_admin(c: &Connection, s: &Scope, code: &str) -> Result<(), Error> {
    if !crate::support::platform(s) || !enabled(c, s)? {
        return Err(Error::Unauthorized);
    }
    if !available() {
        return Err(Error::Busy);
    }
    if c.execute(
        "DELETE FROM admin_recovery_codes WHERE tenant=? AND user_id=? AND digest=?",
        params![s.tenant, s.user, recovery_digest(code)?],
    )? != 1
    {
        return Err(Error::Unauthorized);
    }
    auth::revoke_access(c, &s.tenant, &s.user)?;
    s.audit(c, "totp.recovery", &s.user)
}

fn recovery_codes(c: &Connection, s: &Scope) -> Result<Vec<String>, Error> {
    c.execute(
        "DELETE FROM admin_recovery_codes WHERE tenant=? AND user_id=?",
        [&s.tenant, &s.user],
    )?;
    let mut codes = Vec::with_capacity(8);
    let mut insert =
        c.prepare_cached("INSERT INTO admin_recovery_codes(tenant,user_id,digest) VALUES(?,?,?)")?;
    for _ in 0..8 {
        let (code, digest) = new_recovery_secret()?;
        insert.execute(params![s.tenant, s.user, digest])?;
        codes.push(code);
    }
    Ok(codes)
}

pub fn consume(c: &Connection, s: &Scope, otp: &str, enrolling: bool) -> Result<(), Error> {
    if otp.len() != 6 || !otp.bytes().all(|ch| ch.is_ascii_digit()) {
        return Err(Error::Unauthorized);
    }
    let (mut data, last):(Vec<u8>,i64)=c.query_row(
        "SELECT encrypted,last_step FROM staff_totp WHERE tenant=? AND user_id=? AND enabled=? AND (enabled=1 OR created>?)",
        params![s.tenant,s.user,!enrolling,now_ms()-180_000], |r|Ok((r.get(0)?,r.get(1)?))
    ).optional()?.ok_or(Error::Unauthorized)?;
    if data.len() != 48 {
        return Err(Error::Internal);
    }
    let (nonce, secret) = data.split_at_mut(12);
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| Error::Internal)?;
    let secret = key()
        .ok_or(Error::Busy)?
        .open_in_place(nonce, aad(s), secret)
        .map_err(|_| Error::Internal)?;
    let now = now_ms() / 30_000;
    let mut matched = None;
    for step in now - 1..=now + 1 {
        if bool::from(code(secret, step).as_bytes().ct_eq(otp.as_bytes())) && step > last {
            matched = Some(step);
        }
    }
    let step = matched.ok_or(Error::Unauthorized)?;
    c.execute(
        "UPDATE staff_totp SET last_step=?, enabled=1 WHERE tenant=? AND user_id=?",
        params![step, s.tenant, s.user],
    )?;
    Ok(())
}

// Persist the reservation in its own transaction even if the later proof fails.
pub async fn reserve(db: &Database, s: &Scope) -> Result<(), Error> {
    let s = s.clone();
    let n: i64 = db
        .write
        .run(move |c| {
            Ok(c.query_row(
                "INSERT INTO security_attempts VALUES(?1,?2,?3,1)
        ON CONFLICT(tenant,user_id) DO UPDATE SET
        attempts=CASE WHEN started<=?3-60000 THEN 1 ELSE attempts+1 END,
        started=CASE WHEN started<=?3-60000 THEN ?3 ELSE started END RETURNING attempts",
                params![s.tenant, s.user, now_ms()],
                |r| r.get(0),
            )?)
        })
        .await?;
    if n > 6 {
        return Err(Error::Limited);
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Action {
    action: String,
    password: String,
    otp: Option<String>,
}

pub(crate) async fn reauthenticate(
    db: &Database,
    s: &Scope,
    password: String,
) -> Result<(String, String), Error> {
    if password.len() > 256 {
        return Err(Error::Invalid);
    }
    reserve(db, s).await?;
    let copy = s.clone();
    let (hash, login): (String, String) = db
        .read
        .run(move |c| {
            Ok(c.query_row(
                "SELECT hash,login FROM staff WHERE tenant=? AND id=? AND active=1",
                [copy.tenant, copy.user],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .await?;
    if !auth::verify_password(password, hash.clone()).await? {
        return Err(Error::Unauthorized);
    }
    Ok((hash, login))
}

pub async fn manage_recovery_key(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    Json(a): Json<Action>,
) -> Result<Json<Value>, Error> {
    if !matches!(a.action.as_str(), "generate" | "revoke") {
        return Err(Error::Invalid);
    }
    let (hash, _) = reauthenticate(&db, &s, a.password).await?;
    db.write
        .run(move |c| {
            if !c
                .prepare_cached(
                    "SELECT 1 FROM staff WHERE tenant=? AND id=? AND hash=? AND active=1",
                )?
                .exists([&s.tenant, &s.user, &hash])?
            {
                return Err(Error::Unauthorized);
            }
            if enabled(c, &s)? {
                consume(c, &s, &a.otp.ok_or(Error::Unauthorized)?, false)?;
            }
            if a.action == "revoke" {
                c.execute(
                    "DELETE FROM staff_recovery_keys WHERE tenant=? AND user_id=?",
                    [&s.tenant, &s.user],
                )?;
                s.audit(c, "recovery.revoke", &s.user)?;
                return Ok(Json(json!({"ok":true})));
            }
            let (key, digest) = new_recovery_secret()?;
            c.execute(
                "INSERT OR REPLACE INTO staff_recovery_keys(tenant,user_id,digest) VALUES(?,?,?)",
                params![s.tenant, s.user, digest],
            )?;
            s.audit(c, "recovery.generate", &s.user)?;
            Ok(Json(json!({"ok":true, "recoveryKey":key})))
        })
        .await
}

pub async fn change(
    State(db): State<Database>,
    Extension(s): Extension<Scope>,
    headers: HeaderMap,
    Json(a): Json<Action>,
) -> Result<Json<Value>, Error> {
    if !available() {
        return Err(Error::Busy);
    }
    if !matches!(
        a.action.as_str(),
        "begin" | "enable" | "disable" | "regenerate"
    ) {
        return Err(Error::Invalid);
    }
    let admin_session = match (
        crate::support::platform(&s),
        auth::CURRENT.try_with(|v| v.enrollment).unwrap_or(false),
        a.action.as_str(),
    ) {
        (true, true, "begin" | "enable") => Some(auth::session_key(&headers)?),
        (true, false, "regenerate") | (false, false, "begin" | "enable" | "disable") => None,
        _ => return Err(Error::Forbidden),
    };
    let (hash, login) = reauthenticate(&db, &s, a.password).await?;
    db.write.run(move |c| {
        if !c.prepare_cached("SELECT 1 FROM staff WHERE tenant=? AND id=? AND hash=? AND active=1")?.exists([&s.tenant,&s.user,&hash])?{return Err(Error::Unauthorized);}
        if a.action=="regenerate" {
            consume(c,&s,&a.otp.ok_or(Error::Invalid)?,false)?;
            auth::revoke_access(c,&s.tenant,&s.user)?;
            s.audit(c,"totp.regenerate",&s.user)?;
            return Ok(Json(json!({"ok":true,"recoveryCodes":recovery_codes(c,&s)?})));
        }
        if a.action=="begin" {
            if admin_session.is_none() && enabled(c,&s)? {return Err(Error::Conflict);}
            let mut secret=[0u8;20];
            OsRng.try_fill_bytes(&mut secret).map_err(|_|Error::Internal)?;
            let protected = encrypted(&s,&secret)?;
            if let Some(key) = admin_session {
                if c.execute("UPDATE staff_admin_sessions SET pending=?,created=? WHERE digest=? AND enrollment=1",
                    params![protected,now_ms(),key])? != 1 {
                    return Err(Error::Unauthorized);
                }
            } else {
                c.execute("INSERT OR REPLACE INTO staff_totp VALUES(?,?,?,0,?,-1)",params![s.tenant,s.user,protected,now_ms()])?;
            }
            let secret=BASE32_NOPAD.encode(&secret);
            let uri=format!("otpauth://totp/Cobrario:{}%20{}?secret={secret}&issuer=Cobrario&digits=6&period=30",s.tenant,login);
            return Ok(Json(json!({"secret":secret,"uri":uri})));
        }
        let enrolling=a.action=="enable";
        if let Some(key) = admin_session {
            // If the code below is invalid the write savepoint rolls this back,
            // preserving the original authenticator and unused recovery codes.
            if c.execute("INSERT INTO staff_totp(tenant,user_id,encrypted,enabled,created,last_step)
                SELECT ?1,?2,pending,0,created,-1 FROM staff_admin_sessions
                WHERE digest=?3 AND enrollment=1 AND pending IS NOT NULL AND created>?4
                ON CONFLICT(tenant,user_id) DO UPDATE SET encrypted=excluded.encrypted,
                    enabled=0,created=excluded.created,last_step=-1",
                params![s.tenant,s.user,key,now_ms()-180_000])? != 1 {
                return Err(Error::Unauthorized);
            }
        }
        consume(c,&s,&a.otp.ok_or(Error::Invalid)?,enrolling)?;
        if !enrolling {c.execute("DELETE FROM staff_totp WHERE tenant=? AND user_id=?",[&s.tenant,&s.user])?;}
        auth::revoke_access(c,&s.tenant,&s.user)?;
        s.audit(c,if enrolling {"totp.enable"} else {"totp.disable"},&s.user)?;
        if admin_session.is_some() {
            return Ok(Json(json!({"ok":true, "recoveryCodes":recovery_codes(c,&s)?})));
        }
        Ok(Json(json!({"ok":true})))
    }).await
}

#[cfg(test)]
#[path = "portal_tests.rs"]
mod portal_tests;

#[cfg(test)]
#[test]
fn rfc6238_six_digits() {
    for (time, expected) in [
        (59, "287082"),
        (1111111109, "081804"),
        (1234567890, "005924"),
        (2000000000, "279037"),
    ] {
        assert_eq!(code(b"12345678901234567890", time / 30), expected);
    }
}
