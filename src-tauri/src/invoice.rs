use std::{
    fs::OpenOptions,
    io::{self, Write},
    path::Path,
};
use tauri::Manager;

// WKWebView does not consistently support <a download> with blob URLs.
// The frontend may supply the folio and PDF, never a path or filename.
#[tauri::command]
pub fn save_invoice(app: tauri::AppHandle, number: u64, pdf: Vec<u8>) -> Result<String, String> {
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| "Descargas no disponible")?;
    write_invoice(&dir, number, &pdf).map_err(|_| "No se pudo guardar el PDF en Descargas".into())
}

fn write_invoice(dir: &Path, number: u64, pdf: &[u8]) -> io::Result<String> {
    write_pdf(dir, "factura-demo", number, pdf)
}

#[tauri::command]
pub fn save_document(
    app: tauri::AppHandle,
    kind: &str,
    number: u64,
    pdf: Vec<u8>,
) -> Result<String, String> {
    let prefix = match kind {
        "cotizacion" => "cotizacion",
        "etiquetas" => "etiquetas",
        "inventario" => "inventario",
        _ => return Err("Tipo de documento desconocido".into()),
    };
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| "Descargas no disponible")?;
    write_pdf(&dir, prefix, number, &pdf)
        .map_err(|_| "No se pudo guardar el PDF en Descargas".into())
}

fn write_pdf(dir: &Path, prefix: &str, number: u64, pdf: &[u8]) -> io::Result<String> {
    if !pdf.starts_with(b"%PDF-") || pdf.len() > 8_000_000 || number == 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    for i in 0..1000 {
        let suffix = if i == 0 {
            String::new()
        } else {
            format!(" ({i})")
        };
        let name = format!("{prefix}-{number}{suffix}.pdf");
        let path = dir.join(&name);
        let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            result => result?,
        };
        if let Err(e) = file.write_all(pdf) {
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(e);
        }
        return Ok(name);
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_original_invoice() {
        let dir = std::env::temp_dir().join(format!("point-invoice-{}", rand::random::<u64>()));
        std::fs::create_dir(&dir).unwrap();
        assert!(write_invoice(&dir, 1, b"bad").is_err());
        assert!(write_pdf(&dir, "etiquetas", 0, b"%PDF-test").is_err());
        for prefix in ["etiquetas", "cotizacion", "inventario"] {
            let file = write_pdf(&dir, prefix, 1, b"%PDF-label").unwrap();
            assert_eq!(file, format!("{prefix}-1.pdf"));
            let copy = write_pdf(&dir, prefix, 1, b"%PDF-copy").unwrap();
            assert_ne!(file, copy);
            assert_eq!(std::fs::read(dir.join(file)).unwrap(), b"%PDF-label");
        }
        let original = write_invoice(&dir, 1, b"%PDF-original").unwrap();
        let copy = write_invoice(&dir, 1, b"%PDF-copy").unwrap();
        assert_ne!(original, copy);
        assert_eq!(std::fs::read(dir.join(original)).unwrap(), b"%PDF-original");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
