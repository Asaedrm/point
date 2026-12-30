//! One user-initiated receipt per connection. No discovery, arbitrary ports,
//! raw commands from products or retries after an ambiguous socket failure.
use std::{
    io::Write,
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    time::Duration,
};

const PULSE: &[u8] = &[0x1b, b'p', 0, 25, 250]; // Drawer 1, pin 2, 50 ms
const INVALID: &str = "El ticket no cabe en este formato. Usa la impresión del sistema.";
const FAILED: &str =
    "No se confirmó el envío. Revisa la red y el papel antes de imprimir una copia.";

fn printer(address: &str) -> Result<SocketAddrV4, &'static str> {
    address
        .parse::<Ipv4Addr>()
        .ok()
        .filter(|ip| ip.is_private() && !matches!(ip.octets()[3], 0 | 255))
        .map(|ip| SocketAddrV4::new(ip, 9100))
        .ok_or("Escribe la IPv4 privada de la impresora.")
}

// ESC t 0 (CP437). Unsupported glyphs must never turn into control bytes.
fn glyph(ch: char) -> u8 {
    match ch {
        ' '..='~' => ch as u8,
        'Á' => b'A',
        'Í' => b'I',
        'Ó' => b'O',
        'Ú' => b'U',
        _ => "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»"
            .chars()
            .position(|c| c == ch)
            .map_or(b'?', |n| 128 + n as u8),
    }
}

fn encode(width: u16, lines: &[String], pulse: bool) -> Result<Vec<u8>, &'static str> {
    let columns = match width {
        58 => 32,
        80 => 48,
        _ => return Err(INVALID),
    };
    if lines.is_empty() || lines.len() > 2000 {
        return Err(INVALID);
    }
    let mut data = vec![0x1b, b'@', 0x1b, b't', 0];
    for line in lines {
        if line.chars().count() > columns || line.chars().any(char::is_control) {
            return Err(INVALID);
        }
        data.extend(line.chars().map(glyph));
        data.push(b'\n');
    }
    // Feed, partial cut if supported. The pulse is deliberately last.
    data.extend_from_slice(&[0x1b, b'd', 4, 0x1d, b'V', 1]);
    if pulse {
        data.extend_from_slice(PULSE);
    }
    Ok(data)
}

fn send(target: SocketAddrV4, data: &[u8]) -> Result<(), &'static str> {
    let timeout = Duration::from_secs(4);
    let mut socket = TcpStream::connect_timeout(&target.into(), timeout).map_err(|_| {
        "No se pudo conectar a la impresora. Revisa la IP, el Wi-Fi y el puerto 9100."
    })?;
    socket
        .set_write_timeout(Some(timeout))
        .map_err(|_| FAILED)?;
    socket.write_all(data).map_err(|_| FAILED)?;
    socket.flush().map_err(|_| FAILED)
}

#[tauri::command]
pub async fn thermal_print(
    window: tauri::WebviewWindow,
    address: String,
    width: u16,
    lines: Vec<String>,
    pulse: bool,
) -> Result<(), String> {
    let url = window.url().map_err(|_| INVALID)?;
    let local = matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    );
    let dev = cfg!(debug_assertions)
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1"))
        && matches!(url.port(), Some(4201 | 4301));
    if window.label() != "main" || !(local || dev) {
        return Err(INVALID.into());
    }
    let target = printer(&address)?;
    let data = encode(width, &lines, pulse)?;
    tauri::async_runtime::spawn_blocking(move || send(target, &data))
        .await
        .map_err(|_| FAILED)?
        .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, net::TcpListener, thread};

    #[test]
    fn private_ips_only_and_no_control_bytes() {
        for address in ["10.20.30.4", "172.16.0.5", "172.31.0.4", "192.168.0.40"] {
            assert_eq!(printer(address).unwrap().port(), 9100);
        }
        for address in [
            "8.8.8.8",
            "printer.lan",
            "localhost",
            "::1",
            "127.0.0.1",
            "10.0.0.255",
            "10.0.0.0",
            "10.1.2.3:9100",
            "169.254.1.1",
            "172.32.0.1",
            "192.168.01.1",
        ] {
            assert!(printer(address).is_err());
        }
        for line in ["bad\x1bp", "\n", "\r", "\x00", "\u{0080}"] {
            assert!(encode(58, &[line.into()], false).is_err());
        }
        assert!(encode(58, &["x".repeat(33)], false).is_err());
        assert!(encode(80, &["x".repeat(48)], false).is_ok());
        assert!(encode(80, &["x".repeat(49)], false).is_err());
        assert!(encode(58, &vec![String::new(); 2001], false).is_err());
    }

    #[test]
    fn local_printer_receives_one_pulse_then_a_safe_copy() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let target = SocketAddrV4::new(Ipv4Addr::LOCALHOST, listener.local_addr().unwrap().port());
        let receiver = thread::spawn(move || {
            for pulse in [true, false] {
                let (mut link, _) = listener.accept().unwrap();
                link.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut data = vec![];
                link.read_to_end(&mut data).unwrap();
                assert!(data.starts_with(b"\x1b@\x1bt\x00Pi\xa4a\n"));
                assert_eq!(
                    data.windows(PULSE.len()).filter(|s| *s == PULSE).count(),
                    pulse as usize
                );
                assert_eq!(data.ends_with(PULSE), pulse);
            }
        });
        for pulse in [true, false] {
            let bytes = encode(58, &["Piña".into(), "FIADO $25.00".into()], pulse).unwrap();
            send(target, &bytes).unwrap();
        }
        receiver.join().unwrap();
        assert!(send(target, b"").is_err());
    }
}
