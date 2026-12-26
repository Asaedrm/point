#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod reader;
mod invoice;
mod ticket;
fn main() {
    tauri::Builder::default()
        .manage(reader::Reader::default())
        .manage(ticket::Tickets::default())
        .invoke_handler(tauri::generate_handler![
            reader::reader_addresses,
            print_poster,
            invoice::save_invoice,
            invoice::save_document,
            ticket::show_ticket,
            ticket::hide_ticket,
            reader::start_reader,
            reader::reply_reader,
            reader::stop_reader
        ])
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar Point");
}

#[tauri::command]
fn print_poster(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .print()
        .map_err(|_| "No se pudo abrir la impresión".into())
}
