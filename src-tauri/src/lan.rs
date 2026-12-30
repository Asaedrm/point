// Both tills enter the same SQLite IMMEDIATE transaction. A phone never owns
// stock. Only committed receipts are acknowledged, and every retry is bound to
// the original basket. The server credential never travels over the LAN.
use rand::{rngs::OsRng, RngCore};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

type Result<T> = std::result::Result<T, String>;
const MAX: i64 = 9_007_199_254_740_991;
pub(crate) const IO: &str =
    "No se pudo guardar en el disco. Revisa el espacio y reintenta el mismo cobro.";
const INVALID: &str = "Revisa el ticket y el turno de red local.";
fn storage<T>(_: T) -> String {
    IO.into()
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn random() -> String {
    let mut b = [0; 16];
    OsRng.fill_bytes(&mut b);
    format!("{:032x}", u128::from_be_bytes(b))
}
fn number(v: &Value, min: i64, max: i64) -> Result<i64> {
    v.as_i64()
        .filter(|x| (min..=max).contains(x))
        .ok_or_else(|| INVALID.into())
}
fn parse(raw: &str) -> Result<Value> {
    serde_json::from_str(raw).map_err(storage)
}

#[derive(Clone)]
pub struct Host {
    path: PathBuf,
    context: Value,
}
impl Host {
    pub fn new(app: &tauri::AppHandle, context: Value) -> Result<Self> {
        let mut dir = app.path().app_data_dir().map_err(storage)?;
        dir.push("lan");
        std::fs::create_dir_all(&dir).map_err(storage)?;
        let scope = ["tenant", "branch", "user"].map(|k| context[k].as_str().unwrap_or(""));
        if scope.iter().any(|x| x.is_empty()) {
            return Err(INVALID.into());
        }
        dir.push(format!(
            "{:x}.sqlite",
            Sha256::digest(json!(scope).to_string())
        ));
        Ok(Self { path: dir, context })
    }
    fn connect(&self) -> Result<Connection> {
        let c = Connection::open(&self.path).map_err(storage)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.path, std::fs::Permissions::from_mode(0o600))
                .map_err(storage)?;
        }
        c.busy_timeout(Duration::from_secs(4)).map_err(storage)?;
        c.execute_batch("PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS current_shift(k INTEGER PRIMARY KEY CHECK(k=1),data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS stock(id INTEGER PRIMARY KEY,item TEXT NOT NULL,qty INTEGER NOT NULL CHECK(qty>=0));
            CREATE TABLE IF NOT EXISTS receipts(seq INTEGER PRIMARY KEY,request TEXT UNIQUE,body TEXT NOT NULL,sale TEXT NOT NULL,ack INTEGER NOT NULL DEFAULT 0);
            CREATE INDEX IF NOT EXISTS unsent ON receipts(seq) WHERE ack=0;").map_err(storage)?;
        Ok(c)
    }
    pub fn hello(&self) -> Result<Value> {
        let s = load(&self.connect()?)?;
        if s["phase"] != "active" {
            return Err(INVALID.into());
        }
        Ok(
            json!({"session":s["session"],"tenant":self.context["tenant"],"branch":self.context["branch"],
            "branchName":s["branchName"],"box":s["box"]}),
        )
    }
    pub fn request(&self, session: &Value, v: &Value, mobile: bool) -> Result<Value> {
        let mut c = self.connect()?;
        let tx = c
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let s = load(&tx)?;
        if s["session"] != *session || s["phase"] != "active" {
            return Err("El turno ya no está abierto.".into());
        }
        let sale = match v["type"].as_str() {
            Some("sale") => Some(sell(&tx, &s, v, if mobile { "mobile" } else { "pc" })?),
            Some("state") => None,
            _ => return Err(INVALID.into()),
        };
        let mut result = view(
            &tx,
            &s,
            mobile,
            if sale.is_some() {
                None
            } else {
                v["version"].as_i64()
            },
        )?;
        if let Some(ticket) = sale {
            result["sale"] = ticket;
        }
        tx.commit().map_err(storage)?;
        Ok(result)
    }
    fn command(&self, op: &str, v: &Value) -> Result<Value> {
        if op == "sale" {
            return self.request(&v["session"], v, false);
        }
        let mut c = self.connect()?;
        let tx = c
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let mut s = load(&tx)?;
        if op == "inspect" {
            return if s.is_null() {
                Ok(Value::Null)
            } else {
                view(&tx, &s, false, v["version"].as_i64())
            };
        }
        if op == "prepare" && s.is_null() {
            let shift_id = self.context["shiftId"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or(INVALID)?;
            s = json!({"session":random(),"secret":random(),"box":self.context["box"],"shiftId":shift_id,"phase":"preparing",
                "branchName":self.context["branchName"]});
        } else if s.is_null() || v["session"] != s["session"] {
            return Err(INVALID.into());
        }
        match op {
            "prepare" if s["phase"] == "preparing" => {}
            "cancel" if s["phase"] == "preparing" => {
                s = Value::Null;
            }
            "install" if s["phase"] == "preparing" && v["box"] == s["box"] => {
                if !s["shiftId"].is_null() && s["shiftId"] != v["shiftId"] {
                    return Err(INVALID.into());
                }
                for item in v["products"].as_array().ok_or(INVALID)? {
                    tx.execute(
                        "INSERT INTO stock VALUES(?,?,?)",
                        params![
                            number(&item["id"], 1, MAX)?,
                            item.to_string(),
                            number(&item["stock"], 0, 999999)?
                        ],
                    )
                    .map_err(storage)?;
                }
                s["phase"] = json!("active");
                s["deadline"] = json!(number(&v["deadline"], 1, MAX)?);
                s["opened"] = json!(number(&v["opened"], 1, MAX)?);
                s["offset"] = json!(number(&v["now"], 1, MAX)? - now());
            }
            "next" if s["phase"] != "preparing" => {
                let pending: Option<String> = tx
                    .query_row(
                        "SELECT sale FROM receipts WHERE ack=0 ORDER BY seq LIMIT 1",
                        [],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(storage)?;
                return pending.map_or(Ok(Value::Null), |row| parse(&row));
            }
            "ack" if s["phase"] != "preparing" => {
                let changed=tx.execute("UPDATE receipts SET ack=1 WHERE seq=? AND json_extract(sale,'$.ref')=? AND json_extract(sale,'$.total')=?",
                    params![number(&v["seq"],1,MAX)?,v["ref"].as_str().ok_or(INVALID)?,number(&v["total"],1,MAX)?]).map_err(storage)?;
                if changed != 1 {
                    return Err(INVALID.into());
                }
                tx.commit().map_err(storage)?;
                return Ok(json!(true));
            }
            "seal" if s["phase"] == "active" => s["phase"] = json!("sealed"),
            "finish" if s["phase"] == "sealed" && v["closed"] == true => {
                let (count, pending) = counts(&tx)?;
                if pending != 0 || v["count"] != count {
                    return Err(INVALID.into());
                }
                tx.execute_batch("DELETE FROM stock; DELETE FROM receipts;")
                    .map_err(storage)?;
                s = Value::Null;
            }
            _ => return Err(INVALID.into()),
        }
        if s.is_null() {
            tx.execute("DELETE FROM current_shift", [])
                .map_err(storage)?;
        } else {
            tx.execute(
                "INSERT OR REPLACE INTO current_shift VALUES(1,?)",
                [s.to_string()],
            )
            .map_err(storage)?;
        }
        tx.commit().map_err(storage)?;
        Ok(s)
    }
}
fn load(c: &Connection) -> Result<Value> {
    let raw: Option<String> = c
        .query_row("SELECT data FROM current_shift", [], |r| r.get(0))
        .optional()
        .map_err(storage)?;
    raw.map_or(Ok(Value::Null), |row| parse(&row))
}
fn counts(c: &Connection) -> Result<(i64, i64)> {
    c.query_row(
        "SELECT coalesce((SELECT max(seq) FROM receipts),0),(SELECT count(*) FROM receipts WHERE ack=0)",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .map_err(storage)
}
fn view(c: &Connection, s: &Value, mobile: bool, version: Option<i64>) -> Result<Value> {
    let (count, pending) = counts(c)?;
    let mut out = json!({"ok":true,"message":"Al día","version":count});
    if !mobile {
        out["shift"] = s.clone();
        out["pending"] = json!(pending);
        out["total"] = json!(c
            .query_row(
                "SELECT coalesce(sum(json_extract(sale,'$.total')),0) FROM receipts",
                [],
                |r| r.get::<_, i64>(0)
            )
            .map_err(storage)?);
        let recent:String=c.query_row("SELECT json_group_array(json(sale)) FROM (SELECT sale FROM receipts ORDER BY seq DESC LIMIT 20)",[],|r|r.get(0)).map_err(storage)?;
        out["recent"] = parse(&recent)?;
    }
    if version != Some(count) {
        let rows: String = c
            .query_row(
                "SELECT json_group_array(json_set(item,'$.stock',qty)) FROM stock",
                [],
                |r| r.get(0),
            )
            .map_err(storage)?;
        out["products"] = parse(&rows)?;
    }
    Ok(out)
}
fn sell(c: &Connection, s: &Value, v: &Value, source: &str) -> Result<Value> {
    let key = v["requestId"]
        .as_str()
        .filter(|k| {
            k.len() == 32
                && k.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or(INVALID)?;
    let body = json!([source, v["lines"], v["received"]]).to_string();
    let repeated: Option<(String, String)> = c
        .query_row(
            "SELECT body,sale FROM receipts WHERE request=?",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(storage)?;
    if let Some((original, receipt)) = repeated {
        if original != body {
            return Err("Ese folio ya se usó para otro ticket.".into());
        }
        return parse(&receipt);
    }
    let at = now() + s["offset"].as_i64().ok_or(INVALID)?;
    if at < number(&s["opened"], 1, MAX)? || at >= number(&s["deadline"], 1, MAX)? {
        return Err("Terminó el día o el periodo Plus. Sincroniza y cierra el turno.".into());
    }
    let input = v["lines"]
        .as_array()
        .filter(|a| (1..=200).contains(&a.len()))
        .ok_or(INVALID)?;
    let mut lines = vec![];
    let mut total = 0;
    let mut ids = std::collections::HashSet::new();
    for line in input {
        let id = number(&line["id"], 1, MAX)?;
        let qty = number(&line["qty"], 1, 999999)?;
        if !ids.insert(id) {
            return Err(INVALID.into());
        }
        let raw: String = c
            .query_row("SELECT item FROM stock WHERE id=?", [id], |r| r.get(0))
            .map_err(|_| INVALID)?;
        let item = parse(&raw)?;
        let mut price = number(&item["price"], 1, 99_999_999_999)?;
        for tier in item["tiers"].as_array().ok_or(INVALID)? {
            if qty >= number(&tier["min"], 1, 999999)? {
                price = price.min(number(&tier["price"], 1, 99_999_999_999)?)
            }
        }
        if line["price"] != price || total > MAX - qty * price {
            return Err("Revisa el precio y el importe.".into());
        }
        if c.execute(
            "UPDATE stock SET qty=qty-? WHERE id=? AND qty>=?",
            params![qty, id, qty],
        )
        .map_err(storage)?
            != 1
        {
            return Err(format!(
                "Existencias insuficientes de {}. Actualiza el ticket.",
                item["name"].as_str().unwrap_or("este producto")
            ));
        }
        total += qty * price;
        lines.push(json!({"id":id,"name":item["name"],"qty":qty,"price":price}));
    }
    let received = number(&v["received"], total, MAX)?;
    let seq = counts(c)?.0 + 1;
    let sale = json!({"source":source,"seq":seq,"requestId":key,"ref":format!("PT1{}",random().to_uppercase()),"at":at,
        "box":s["box"],"total":total,"received":received,"lines":lines});
    c.execute(
        "INSERT INTO receipts(seq,request,body,sale) VALUES(?,?,?,?)",
        params![seq, key, body, sale.to_string()],
    )
    .map_err(storage)?;
    Ok(sale)
}
#[tauri::command]
pub async fn lan_command(
    app: tauri::AppHandle,
    context: Value,
    op: String,
    data: Value,
) -> Result<Value> {
    let host = Host::new(&app, context)?;
    tauri::async_runtime::spawn_blocking(move || host.command(&op, &data))
        .await
        .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (Host, Value) {
        let host = Host {
            path: std::env::temp_dir().join(format!("lan-{}.sqlite", random())),
            context: json!({"tenant":"t","branch":"b","user":"u","box":"Caja 01","branchName":"Centro"}),
        };
        let session = json!("abcd".repeat(8));
        let shift =
            json!({"session":session,"box":"Caja 01","branchName":"Centro","phase":"preparing"});
        host.connect()
            .unwrap()
            .execute("INSERT INTO current_shift VALUES(1,?)", [shift.to_string()])
            .unwrap();
        host.command("install",&json!({"box":"Caja 01","session":session,"opened":now()-1000,"now":now(),"deadline":now()+3600000,
            "products":[{"id":1,"stock":1,"price":1000,"name":"Refresco","category":"Bebidas","code":"123","tiers":[]},
                        {"id":2,"stock":3,"price":500,"name":"Pan","category":"Alimentos","code":"234","tiers":[{"min":2,"price":450}]}]})).unwrap();
        (host, session)
    }
    fn payment() -> Value {
        json!({"type":"sale","requestId":random(),"received":1200,"lines":[{"id":1,"qty":1,"price":1000}]})
    }
    #[test]
    fn recovered_preparation_cannot_install_a_later_opening_of_the_same_box() {
        let temp = tempfile::tempdir().unwrap();
        let mut host = Host {
            path: temp.path().join("host.sqlite"),
            context: json!({"tenant":"t","branch":"b","user":"u","box":"Caja 01","branchName":"Centro"}),
        };
        assert!(host.command("prepare", &json!({})).is_err());
        host.context["shiftId"] = json!("opening-a");
        let preparation = host.command("prepare", &json!({})).unwrap();
        host.context["shiftId"] = json!("opening-b");
        let recovered = host.command("inspect", &json!({})).unwrap();
        assert_eq!(recovered["shift"]["shiftId"], "opening-a");
        let mut offer = json!({"box":"Caja 01","session":preparation["session"],"shiftId":"opening-b",
            "opened":now(),"now":now(),"deadline":now()+60000,"products":[]});
        assert!(host.command("install", &offer).is_err());
        offer["shiftId"] = json!("opening-a");
        let installed = host.command("install", &offer).unwrap();
        assert_eq!(installed["shiftId"], "opening-a");
        assert!(host.hello().unwrap().get("secret").is_none());
    }

    #[test]
    fn concurrent_final_unit_replay_and_recovery() {
        let (host, session) = fixture();
        let a = payment();
        let b = payment();
        let (pc, mobile) = std::thread::scope(|scope| {
            let pc = scope.spawn(|| host.request(&session, &a, false));
            let mobile = scope.spawn(|| host.request(&session, &b, true));
            (pc.join().unwrap(), mobile.join().unwrap())
        });
        assert_ne!(pc.is_ok(), mobile.is_ok());
        let (mut winner, source, output) = if let Ok(result) = pc {
            (a, false, result)
        } else {
            (b, true, mobile.unwrap())
        };
        let recovered = Host {
            path: host.path.clone(),
            context: host.context.clone(),
        };
        let retry = recovered.request(&session, &winner, source).unwrap();
        assert_eq!(retry["sale"], output["sale"]);
        assert_eq!(retry["products"][0]["stock"], 0);
        winner["received"] = json!(1300);
        assert!(host.request(&session, &winner, source).is_err());
        let mut bad = payment();
        bad["lines"] = json!([{"id":2,"qty":2,"price":450},{"id":1,"qty":1,"price":1000}]);
        assert!(host.request(&session, &bad, true).is_err());
        let status = host.command("inspect", &json!({})).unwrap();
        assert_eq!(status["products"][1]["stock"], 3);
        assert_eq!(status["version"], 1);
        assert_eq!(status["total"], 1000);
        let mut cmd = json!({"session":session,"count":1,"closed":true});
        host.command("seal", &cmd).unwrap();
        assert!(host.command("finish", &cmd).is_err());
        assert!(host.request(&session, &payment(), true).is_err());
        let next = host.command("next", &cmd).unwrap();
        assert_eq!(next, output["sale"]);
        cmd["ref"] = next["ref"].clone();
        cmd["seq"] = json!(1);
        cmd["total"] = json!(1000);
        host.command("ack", &cmd).unwrap();
        assert_eq!(host.command("next", &cmd).unwrap(), Value::Null);
        host.command("finish", &cmd).unwrap();
        assert!(host.command("inspect", &cmd).unwrap().is_null());
        std::fs::remove_file(host.path).unwrap();
    }
    #[test]
    #[ignore = "requires Dart and a private IPv4 address"]
    fn dart_lan() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let (host, _) = fixture();
        let hello = host.hello().unwrap();
        let ip = crate::reader::reader_addresses()[0].parse().unwrap();
        let (_server, qr) = crate::reader::listen(
            ip,
            "test".into(),
            String::new(),
            |_| true,
            Some((host.clone(), hello)),
        )
        .unwrap();
        let mut dart = Command::new("dart")
            .current_dir("../mobile")
            .arg("tool/check_lan.dart")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        writeln!(dart.stdin.take().unwrap(), "{qr}").unwrap();
        assert!(dart.wait().unwrap().success());
        let result = host.command("inspect", &json!({})).unwrap();
        assert_eq!(result["pending"], 1);
        assert_eq!(result["total"], 1000);
        std::fs::remove_file(host.path).unwrap();
    }
    // Exercise the compiled Angular staging assets against the real SQLite
    // host and a private Rust API. Only the WebView IPC transport is replaced.
    #[test]
    #[ignore = "requires staging build, local API release binary and Chrome"]
    fn staging_ui() {
        use std::{
            io::{BufRead, BufReader, Write},
            process::{Command, Stdio},
        };
        let host = Host {
            path: std::env::temp_dir().join(format!("lan-ui-{}.sqlite", random())),
            context: Value::Null,
        };
        let mut child = Command::new("node")
            .current_dir("..")
            .arg("tests/lan-ui.cjs")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        for line in BufReader::new(child.stdout.take().unwrap()).lines() {
            let call = parse(&line.unwrap()).unwrap();
            let mut local = host.clone();
            local.context = call["context"].clone();
            let result = local.command(call["op"].as_str().unwrap(), &call["data"]);
            writeln!(stdin, "{}", json!(result)).unwrap();
        }
        let status = child.wait().unwrap();
        if host.path.exists() {
            std::fs::remove_file(host.path).unwrap();
        }
        assert!(status.success());
    }
}
