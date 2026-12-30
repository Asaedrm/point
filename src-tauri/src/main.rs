#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod invoice;
mod lan;
mod reader;
mod thermal;
mod ticket;
mod updates;
fn main() {
    tauri::Builder::default()
        .setup(updates::setup)
        .manage(reader::Reader::default())
        .manage(ticket::Tickets::default())
        .invoke_handler(tauri::generate_handler![
            reader::reader_addresses,
            reader::start_lan,
            lan::lan_command,
            print_poster,
            thermal::thermal_print,
            open_identity,
            invoice::save_invoice,
            invoice::save_document,
            ticket::show_ticket,
            ticket::hide_ticket,
            reader::start_reader,
            reader::reply_reader,
            reader::stop_reader,
            updates::check_desktop_update,
            updates::install_desktop_update
        ])
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar Cobrario");
}

#[tauri::command]
fn print_poster(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .print()
        .map_err(|_| "No se pudo abrir la impresión".into())
}

#[tauri::command]
fn open_identity(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|_| "Dirección no válida")?;
    if parsed.scheme() != "https"
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !matches!(
            (parsed.host_str(), parsed.path()),
            (Some("accounts.google.com"), "/o/oauth2/v2/auth")
                | (Some("appleid.apple.com"), "/auth/authorize")
        )
    {
        return Err("Proveedor no válido".into());
    }
    #[cfg(target_os = "macos")]
    let mut browser = std::process::Command::new("open");
    #[cfg(target_os = "linux")]
    let mut browser = std::process::Command::new("xdg-open");
    #[cfg(target_os = "windows")]
    let mut browser = {
        let mut cmd = std::process::Command::new("rundll32.exe");
        cmd.arg("url.dll,FileProtocolHandler");
        cmd
    };
    browser
        .arg(parsed.as_str())
        .spawn()
        .map(|_| ())
        .map_err(|_| "No se pudo abrir el navegador".into())
}
