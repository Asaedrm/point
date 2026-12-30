//! Only the bundled main window may request an update. No updater plugin
//! commands, installation paths, URLs or keys are exposed to JavaScript.
mod download;

use reqwest::{redirect::Policy, Client, StatusCode};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri::{async_runtime::Mutex, Emitter, Manager, State, Url, WebviewWindow};
use tauri_plugin_updater::{Config, Error as UpdateError, Update, Updater, UpdaterExt};

const PRODUCTION: &str = "https://app.cobrario.com/desktop/production/latest.json";
const STAGING: &str = "https://app.staging.cobrario.com/desktop/staging/latest.json";
const MANIFEST_LIMIT: usize = 64 * 1024;
const ARCHIVE_LIMIT: usize = 128 * 1024 * 1024;
const UNAVAILABLE: &str = "update_unavailable";
const CHANGED: &str = "update_changed";
const INSTALL_FAILED: &str = "install_failed";

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Updates {
    endpoint: Option<Url>,
    // Keep the exact offer shown to the user and serialize checks and installs.
    offer: Mutex<Option<(String, String)>>,
}

fn channel(identifier: &str, config: Config) -> Option<Url> {
    let expected = match identifier {
        "com.point.tienda" => PRODUCTION,
        "com.cobrario.staging.pos" => STAGING,
        _ => return None,
    };
    let [endpoint] = config.endpoints.as_slice() else {
        return None;
    };
    (endpoint.as_str() == expected
        && !config.pubkey.trim().is_empty()
        && config.require_signed_version
        && !config.allow_downgrades
        && !config.dangerous_insecure_transport_protocol
        && !config.dangerous_accept_invalid_certs
        && !config.dangerous_accept_invalid_hostnames)
        .then(|| endpoint.clone())
}

fn is_bundle(executable: &Path) -> bool {
    // A loose executable would cause the updater to replace its parent directory.
    executable.ends_with("Contents/MacOS/point")
        && executable
            .ancestors()
            .nth(3)
            .and_then(Path::extension)
            .is_some_and(|ext| ext == "app")
}

pub fn setup(app: &mut tauri::App) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut state = Updates::default();
    if cfg!(target_os = "macos")
        && !tauri::is_dev()
        && !cfg!(debug_assertions)
        && std::env::current_exe().is_ok_and(|exe| is_bundle(&exe))
    {
        let config = app.config();
        state.endpoint = config
            .plugins
            .0
            .get("updater")
            .and_then(|raw| serde_json::from_value(raw.clone()).ok())
            .and_then(|options| channel(&config.identifier, options));
        if state.endpoint.is_some() {
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
        }
    }
    app.manage(state);
    Ok(())
}

fn allowed_window(label: &str, url: &Url) -> bool {
    label == "main"
        && url.scheme() == "tauri"
        && url.host_str() == Some("localhost")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn client(window: &WebviewWindow) -> Result<Client> {
    if !allowed_window(window.label(), &window.url().map_err(|_| UNAVAILABLE)?) {
        return Err(UNAVAILABLE);
    }
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| UNAVAILABLE)
}

// Bound both declared and chunked responses before buffering them in the POS.
async fn read_bounded(
    mut response: reqwest::Response,
    limit: usize,
    mut progress: impl FnMut(usize, Option<u64>),
) -> Result<Vec<u8>> {
    let total = response.content_length();
    if response.status() != StatusCode::OK || total.is_some_and(|n| n > limit as u64) {
        return Err(UNAVAILABLE);
    }
    let mut data = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut last = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > limit - data.len() {
            return Err(UNAVAILABLE);
        }
        data.extend_from_slice(&chunk);
        if last.elapsed() >= Duration::from_millis(100) {
            progress(data.len(), total);
            last = Instant::now();
        }
    }
    progress(data.len(), Some(data.len() as u64));
    Ok(data)
}

fn candidate(updater: &Updater, endpoint: &Url, mut manifest: Value) -> Result<Option<Update>> {
    #[cfg(target_arch = "aarch64")]
    let platform = "darwin-aarch64";
    #[cfg(not(target_arch = "aarch64"))]
    let platform = "darwin-x86_64";
    let native = manifest.get("native").is_some();
    if native {
        manifest["platforms"] = manifest["native"].take();
    }
    // Tauri selects the platform, compares SemVer with the running app and
    // requires the announced version to match the signed trusted comment.
    let Some(update) = updater.restore_update(manifest).map_err(|_| UNAVAILABLE)? else {
        return Ok(None);
    };
    // The publisher only produces numeric X.Y.Z versions (no prereleases or
    // build metadata). Keep untrusted release labels out of the UI and path.
    if !update
        .version
        .split('.')
        .all(|n| n.len() <= 5 && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(UNAVAILABLE);
    }
    let folder = if native {
        format!("{platform}/")
    } else {
        String::new()
    };
    let expected = endpoint
        .join(&format!("{}/{folder}Cobrario.app.tar.gz", update.version))
        .map_err(|_| UNAVAILABLE)?;
    if update.download_url != expected || update.signature.trim().is_empty() {
        return Err(UNAVAILABLE);
    }
    Ok(Some(update))
}

fn install_error(error: UpdateError) -> &'static str {
    match error {
        UpdateError::Minisign(_)
        | UpdateError::Base64(_)
        | UpdateError::SignatureUtf8(_)
        | UpdateError::SignedVersionMismatch { .. }
        | UpdateError::MissingSignedVersion => "verification_failed",
        _ => INSTALL_FAILED,
    }
}

async fn latest(window: &WebviewWindow, client: &Client, endpoint: &Url) -> Result<Option<Update>> {
    let response = client
        .get(endpoint.clone())
        .header("Cache-Control", "no-cache")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    if response.status() == StatusCode::NO_CONTENT {
        return Ok(None);
    }
    let data = read_bounded(response, MANIFEST_LIMIT, |_, _| {}).await?;
    let updater = window.updater().map_err(|_| UNAVAILABLE)?;
    candidate(
        &updater,
        endpoint,
        serde_json::from_slice(&data).map_err(|_| UNAVAILABLE)?,
    )
}

#[tauri::command]
pub async fn check_desktop_update(
    window: WebviewWindow,
    state: State<'_, Updates>,
) -> Result<Option<Value>> {
    let Some(endpoint) = &state.endpoint else {
        return Ok(None);
    };
    let mut offer = state.offer.try_lock().map_err(|_| UNAVAILABLE)?;
    *offer = latest(&window, &client(&window)?, endpoint)
        .await?
        .map(|update| (update.version, update.signature));
    Ok(offer
        .as_ref()
        .map(|(version, _)| json!({ "version": version })))
}

#[tauri::command]
pub async fn install_desktop_update(
    window: WebviewWindow,
    state: State<'_, Updates>,
) -> Result<()> {
    let endpoint = state.endpoint.as_ref().ok_or(UNAVAILABLE)?;
    let offer = state.offer.try_lock().map_err(|_| UNAVAILABLE)?;
    let (version, signature) = offer.as_ref().ok_or(CHANGED)?;
    let client = client(&window)?;
    let update = latest(&window, &client, endpoint).await?.ok_or(CHANGED)?;
    if &update.version != version || &update.signature != signature {
        return Err(CHANGED);
    }
    let directory = window
        .path()
        .app_cache_dir()
        .map_err(|_| "download_storage")?
        .join("desktop-updates-v1");
    let archive = download::fetch(
        &client,
        &update.download_url,
        signature,
        &directory,
        |progress| {
            let _ = window.emit_to("main", "desktop-update-progress", progress);
        },
    )
    .await?;
    // The updater checks the complete archive and signed version before installing.
    tauri::async_runtime::spawn_blocking(move || {
        let result = update.install(&archive.bytes).map_err(install_error);
        if result.is_ok() || result == Err("verification_failed") {
            archive.discard();
        }
        result
    })
    .await
    .map_err(|_| INSTALL_FAILED)??;
    window.app_handle().restart()
}

#[cfg(test)]
mod tests;
