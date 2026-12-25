use crate::reader::reader_addresses;
use rand::{rngs::OsRng, RngCore};
use std::{
    net::Ipv4Addr,
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tiny_http::{Header, Method, Response, Server};

#[derive(Default)]
pub struct Tickets(Mutex<Option<(String, mpsc::Sender<()>)>>);

#[tauri::command]
pub fn show_ticket(
    state: tauri::State<'_, Tickets>,
    id: String,
    address: String,
    number: u64,
    pdf: Vec<u8>,
) -> Result<String, String> {
    if !reader_addresses().contains(&address) || !pdf.starts_with(b"%PDF-") || pdf.len() > 8_000_000
    {
        return Err("Datos del ticket o red no válidos".into());
    }
    let mut slot = state.0.lock().unwrap();
    slot.take();
    let (url, end) = share(address.parse().map_err(|_| "IP no válida")?, number, pdf)
        .map_err(|_| "No se pudo compartir en esta red")?;
    *slot = Some((id, end));
    Ok(url)
}

#[tauri::command]
pub fn hide_ticket(state: tauri::State<'_, Tickets>, id: String) {
    let mut slot = state.0.lock().unwrap();
    if slot.as_ref().is_some_and(|(key, _)| *key == id) {
        slot.take();
    }
}

// Keep only the requested receipt in memory. Dropping the sender on modal
// close ends the share independently of the expiry enforced by this thread.
fn share(ip: Ipv4Addr, number: u64, pdf: Vec<u8>) -> std::io::Result<(String, mpsc::Sender<()>)> {
    let server = Server::http((ip, 0)).map_err(std::io::Error::other)?;
    let mut token = [0; 16];
    OsRng.fill_bytes(&mut token);
    let path = format!("/{:032x}/ticket-{number}.pdf", u128::from_be_bytes(token));
    let url = format!("http://{}{path}", server.server_addr());
    let (tx, rx) = mpsc::channel::<()>();
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline && matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)) {
            let req = match server.recv_timeout(Duration::from_millis(150)) {
                Ok(Some(req)) => req,
                Ok(None) => continue,
                Err(_) => break,
            };
            if req.url() != path || !matches!(req.method(), Method::Get | Method::Head) {
                let _ = req.respond(Response::empty(404));
                continue;
            }
            let header = |k: &str, v: &str| Header::from_bytes(k, v).unwrap();
            let response = Response::from_data(pdf.clone())
                .with_header(header("Content-Type", "application/pdf"))
                .with_header(header(
                    "Content-Disposition",
                    &format!("attachment; filename=\"ticket-{number}.pdf\""),
                ))
                .with_header(header("Cache-Control", "no-store"))
                .with_header(header("X-Content-Type-Options", "nosniff"));
            let _ = req.respond(response);
        }
    });
    Ok((url, tx))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpStream,
    };
    #[test]
    fn local_pdf() {
        let (url, handle) = share(Ipv4Addr::LOCALHOST, 9001, b"%PDF-test".to_vec()).unwrap();
        let (host, path) = url
            .strip_prefix("http://")
            .unwrap()
            .split_once('/')
            .unwrap();
        let get = |path: &str| {
            let mut socket = TcpStream::connect(host).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            write!(
                socket,
                "GET /{path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            let mut result = String::new();
            socket.read_to_string(&mut result).unwrap();
            result
        };
        assert!(get("ticket-9001.pdf").contains("404"));
        let result = get(path);
        assert!(
            result.contains("application/pdf")
                && result.contains("attachment;")
                && result.ends_with("%PDF-test")
        );
        drop(handle);
        thread::sleep(Duration::from_millis(400));
        assert!(TcpStream::connect(host).is_err());
    }
}
