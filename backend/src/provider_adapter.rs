//! Sandboxed transport only. Namespace, operation and amount are checked on
//! every response. A malformed or missing response is never a rejection.
use super::*;

#[derive(Clone, Debug)]
pub(super) enum Adapter {
    Off,
    Test,
    #[cfg(unix)]
    Socket(std::path::PathBuf),
}

impl Adapter {
    pub(super) fn configured(tenant: &str) -> Self {
        if tenant.is_empty()
            || std::env::var("POINT_RELEASE").as_deref() == Ok("1")
            || std::env::var("POINT_PROVIDER_TENANT").as_deref() != Ok(tenant)
        {
            return Self::Off;
        }
        match std::env::var("POINT_PROVIDER_MODE").as_deref() {
            Ok("test") => Self::Test,
            #[cfg(unix)]
            Ok("socket-test") => std::env::var_os("POINT_PROVIDER_SOCKET")
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_absolute())
                .map(Self::Socket)
                .unwrap_or(Self::Off),
            _ => Self::Off,
        }
    }
    pub(super) fn mode(&self) -> Result<&'static str> {
        match self {
            Self::Off => Err(Error::Forbidden),
            Self::Test => Ok("test"),
            #[cfg(unix)]
            Self::Socket(_) => Ok("socket-test"),
        }
    }
    pub(super) fn exchange(&self, r: &Value) -> Option<Decision> {
        match self {
            Self::Off => None,
            Self::Test => match r["scenario"].as_str()? {
                "pending" if r["command"] == "submit" => None,
                "rejected" => Some(Decision::Rejected),
                _ => Some(Decision::Accepted(format!(
                    "PRUEBA-{}",
                    r["operation"].as_str()?.to_ascii_uppercase()
                ))),
            },
            #[cfg(unix)]
            Self::Socket(path) => socket(path, r),
        }
    }
}

pub(super) enum Decision {
    Accepted(String),
    Rejected,
}

#[cfg(unix)]
fn socket(path: &std::path::Path, request: &Value) -> Option<Decision> {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        os::unix::{fs::FileTypeExt, net::UnixStream},
        time::Duration,
    };
    if !path.symlink_metadata().ok()?.file_type().is_socket() {
        return None;
    }
    let mut stream = UnixStream::connect(path).ok()?;
    let limit = Some(Duration::from_millis(1200));
    stream.set_read_timeout(limit).ok()?;
    stream.set_write_timeout(limit).ok()?;
    writeln!(stream, "{request}").ok()?;
    let mut body = String::new();
    BufReader::new(stream.take(4097))
        .read_line(&mut body)
        .ok()?;
    if !body.ends_with('\n') || body.len() > 4096 {
        return None;
    }
    let reply: Value = serde_json::from_str(&body).ok()?;
    for field in [
        "version",
        "environment",
        "tenant",
        "branch",
        "action",
        "operation",
        "amount",
        "debit",
        "cash",
    ] {
        if reply.get(field)? != request.get(field)? {
            return None;
        }
    }
    match reply["state"].as_str()? {
        "accepted" => {
            let folio = text(&reply["folio"], 80).ok()?;
            if !folio.starts_with("PRUEBA-")
                || folio.len() < 12
                || !folio
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            {
                return None;
            }
            Some(Decision::Accepted(folio.to_owned()))
        }
        "rejected" => Some(Decision::Rejected),
        _ => None,
    }
}
