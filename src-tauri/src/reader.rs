// A short-lived, single-phone link. The phone pins the temporary certificate
// from the QR before sending its one-time token or any product code.
use rand::{rngs::OsRng, RngCore};
use rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig, ServerConnection, StreamOwned};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, Shutdown, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};

const PAIR_TIME: Duration = Duration::from_secs(120);
type Link = BufReader<StreamOwned<ServerConnection, TcpStream>>;

#[derive(Default)]
pub struct Reader(Mutex<Option<Session>>);

pub(crate) struct Session {
    id: String,
    running: Arc<AtomicBool>,
    peer: Arc<Mutex<Option<TcpStream>>>,
    reply: SyncSender<(u64, Value)>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Release);
        if let Ok(socket) = self.peer.lock() {
            if let Some(stream) = socket.as_ref() {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
    }
}

#[tauri::command]
pub fn reader_addresses() -> Vec<String> {
    let mut addresses = vec![];
    for interface in if_addrs::get_if_addrs().unwrap_or_default() {
        if let std::net::IpAddr::V4(ip) = interface.ip() {
            if ip.is_private() && !addresses.contains(&ip.to_string()) {
                addresses.push(ip.to_string());
            }
        }
    }
    addresses
}

#[tauri::command]
pub fn stop_reader(state: State<'_, Reader>, id: String) {
    let mut slot = state.0.lock().unwrap();
    if slot.as_ref().is_some_and(|s| s.id == id) {
        slot.take();
    }
}

#[tauri::command]
pub fn reply_reader(state: State<'_, Reader>, id: String, seq: u64, result: Value) {
    if let Some(session) = state.0.lock().unwrap().as_ref().filter(|s| s.id == id) {
        let _ = session.reply.try_send((seq, result));
    }
}

#[tauri::command]
pub fn start_reader(
    state: State<'_, Reader>,
    id: String,
    address: String,
    checkout: String,
    events: Channel<Value>,
) -> Result<String, String> {
    if !reader_addresses().contains(&address) {
        return Err("Selecciona una dirección de tu red local.".into());
    }
    let mut slot = state.0.lock().unwrap();
    slot.take();
    let (session, qr) = start(
        address.parse().map_err(|_| "Dirección no válida")?,
        id,
        checkout,
        move |event| events.send(event).is_ok(),
    )
    .map_err(|_| "No se pudo iniciar el lector. Revisa tu conexión de red.")?;
    *slot = Some(session);
    Ok(qr)
}

fn start(
    ip: Ipv4Addr,
    id: String,
    checkout: String,
    emit: impl Fn(Value) -> bool + Send + 'static,
) -> io::Result<(Session, String)> {
    listen(ip, id, checkout, emit, None)
}

#[tauri::command]
pub fn start_lan(
    app: tauri::AppHandle,
    state: State<'_, Reader>,
    id: String,
    address: String,
    context: Value,
    events: Channel<Value>,
) -> Result<String, String> {
    if !reader_addresses().contains(&address) {
        return Err("Selecciona una red privada.".into());
    }
    let host = crate::lan::Host::new(&app, context)?;
    let hello = host.hello()?;
    let mut slot = state.0.lock().unwrap();
    slot.take();
    let (session, qr) = listen(
        address.parse().map_err(|_| "Dirección no válida")?,
        id,
        String::new(),
        move |e| events.send(e).is_ok(),
        Some((host, hello)),
    )
    .map_err(|_| "No se pudo iniciar la caja local.")?;
    *slot = Some(session);
    Ok(qr)
}
pub(crate) fn listen(
    ip: Ipv4Addr,
    id: String,
    checkout: String,
    emit: impl Fn(Value) -> bool + Send + 'static,
    lan: Option<(crate::lan::Host, Value)>,
) -> io::Result<(Session, String)> {
    let listener = TcpListener::bind((ip, 0))?;
    listener.set_nonblocking(true)?;
    let key = rcgen::generate_simple_self_signed(vec![ip.to_string()]).map_err(io::Error::other)?;
    let cert = key.cert.der().clone();
    let pin = format!("{:x}", Sha256::digest(&cert));
    let config =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(io::Error::other)?
            .with_no_client_auth()
            .with_single_cert(
                vec![cert],
                PrivatePkcs8KeyDer::from(key.signing_key.serialize_der()).into(),
            )
            .map_err(io::Error::other)?;
    let config = Arc::new(config);
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    let token = format!("{:032x}", u128::from_be_bytes(bytes));
    let qr = format!(
        "point:{}:{ip}:{}:{pin}:{token}",
        if lan.is_some() { 2 } else { 1 },
        listener.local_addr()?.port()
    );
    let (reply, acks) = mpsc::sync_channel(1);
    let running = Arc::new(AtomicBool::new(true));
    let peer = Arc::new(Mutex::new(None));
    let session = Session {
        id,
        reply,
        peer: peer.clone(),
        running: running.clone(),
    };
    thread::spawn(move || {
        let deadline = Instant::now() + PAIR_TIME;
        while running.load(Ordering::Acquire) && Instant::now() < deadline {
            let socket = match listener.accept() {
                Ok((socket, _)) => socket,
                Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(60));
                    continue;
                }
                Err(_) => break,
            };
            *peer.lock().unwrap() = socket.try_clone().ok();
            let link = authenticate(socket, config.clone(), &token);
            if let Ok(mut link) = link {
                if !running.load(Ordering::Acquire) || Instant::now() >= deadline {
                    break;
                }
                drop(listener);
                if emit(json!({"type":"connected"})) {
                    if let Some((host, hello)) = &lan {
                        let _ = serve_lan(&mut link, host, hello, &emit, &running);
                    } else {
                        let _ = serve(&mut link, &checkout, &acks, &emit, &running);
                    }
                }
                peer.lock().unwrap().take();
                emit(json!({"type":"closed"}));
                return;
            }
            peer.lock().unwrap().take();
        }
        emit(json!({"type":"expired"}));
    });
    Ok((session, qr))
}

fn read_line(link: &mut Link) -> io::Result<String> {
    let mut line = String::new();
    link.take(32768).read_line(&mut line)?;
    if line.pop() != Some('\n') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(line)
}

fn authenticate(socket: TcpStream, config: Arc<ServerConfig>, token: &str) -> io::Result<Link> {
    socket.set_nonblocking(false)?;
    socket.set_nodelay(true)?;
    socket.set_read_timeout(Some(Duration::from_secs(4)))?;
    socket.set_write_timeout(Some(Duration::from_secs(4)))?;
    let connection = ServerConnection::new(config).map_err(io::Error::other)?;
    let mut link = BufReader::new(StreamOwned::new(connection, socket));
    if read_line(&mut link)? != token {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    link.get_mut()
        .sock
        .set_read_timeout(Some(Duration::from_secs(26)))?;
    Ok(link)
}

fn send(link: &mut Link, value: Value) -> io::Result<()> {
    writeln!(link.get_mut(), "{value}")?;
    link.get_mut().flush()
}

fn serve_lan(
    link: &mut Link,
    host: &crate::lan::Host,
    hello: &Value,
    emit: &impl Fn(Value) -> bool,
    running: &AtomicBool,
) -> io::Result<()> {
    send(link, hello.clone())?;
    while running.load(Ordering::Acquire) {
        let msg: Value = serde_json::from_str(&read_line(link)?).map_err(io::Error::other)?;
        if !running.load(Ordering::Acquire) {
            break;
        }
        let reply = match host.request(&hello["session"], &msg, true) {
            Ok(result) => result,
            // A disk failure can make commit status ambiguous. Drop the link
            // so Android retains the exact request for reconciliation.
            Err(message) if message == crate::lan::IO => break,
            Err(message) => json!({"ok":false,"message":message}),
        };
        if reply.get("sale").is_some() && !emit(json!({"type":"sale"})) {
            break;
        }
        send(link, reply)?;
    }
    Ok(())
}
fn serve(
    link: &mut Link,
    checkout: &str,
    acks: &Receiver<(u64, Value)>,
    emit: &impl Fn(Value) -> bool,
    running: &AtomicBool,
) -> io::Result<()> {
    send(link, json!({"checkout":checkout,"editable":true}))?;
    let mut seq = 0u64;
    while running.load(Ordering::Acquire) {
        let msg = read_line(link)?;
        if msg == "ping" {
            send(link, json!({"pong":true}))?;
            continue;
        }
        seq += 1;
        let event = if let Some(code) = msg.strip_prefix("scan:") {
            if code.is_empty() || code.chars().count() > 40 || code.chars().any(char::is_control) {
                break;
            }
            json!({"type":"scan","seq":seq,"code":code})
        } else if msg == "ticket" {
            json!({"type":"ticket","seq":seq})
        } else if let Some(raw) = msg.strip_prefix("remove:") {
            let data: Value = serde_json::from_str(raw).map_err(io::Error::other)?;
            json!({"type":"remove","seq":seq,"version":data["version"],"items":data["items"]})
        } else {
            break;
        };
        if !running.load(Ordering::Acquire) || !emit(event) {
            break;
        }
        let Ok((received, result)) = acks.recv_timeout(Duration::from_secs(4)) else {
            break;
        };
        if seq != received {
            break;
        }
        send(link, result)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    // Explicit opt-in: opens a temporary port on this computer's private LAN interface.
    #[test]
    #[ignore = "requires Dart and a private IPv4 address"]
    fn dart_reader() {
        let ip = reader_addresses()[0].parse().unwrap();
        let (tx, rx) = mpsc::channel();
        let (session, qr) = start(ip, "test".into(), "Centro · Caja 01".into(), move |event| {
            tx.send(event).is_ok()
        })
        .unwrap();
        let mut dart = Command::new("dart")
            .current_dir("../mobile")
            .args(["tool/check_link.dart"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        writeln!(dart.stdin.take().unwrap(), "{qr}").unwrap();
        let next = || rx.recv_timeout(Duration::from_secs(15)).unwrap();
        assert_eq!(next()["type"], "connected");
        for (i, code) in ["7501000000012", "7501000000012", "999"].iter().enumerate() {
            let e = next();
            assert_eq!(e["code"], *code);
            assert_eq!(e["seq"], i + 1);
            session
                .reply
                .send(((i + 1) as u64, json!({"ok":i<2,"message":"Point"})))
                .unwrap();
        }
        assert_eq!(next(), json!({"type":"ticket","seq":4}));
        session
            .reply
            .send((
                4,
                json!({"ok":true,"message":"Ticket","version":5,"lines":[{"id":1,"qty":2}]}),
            ))
            .unwrap();
        assert_eq!(
            next(),
            json!({"type":"remove","seq":5,"version":5,"items":[[1,2]]})
        );
        session
            .reply
            .send((5, json!({"ok":true,"message":"Actualizado","quantity":0})))
            .unwrap();
        assert_eq!(next()["type"], "closed");
        assert!(dart.wait().unwrap().success());
    }
}
