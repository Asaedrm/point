use super::*;
use tauri::test::{mock_builder, mock_context, noop_assets};

// Public fixture for "Cobrario updater test" signed by the Tauri CLI with
// --app-version 1.2.3. The disposable private key was never stored in the repo.
const PUBLIC: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDIyNkIzMjgxMEVGMEYzRkEKUldUNjgvQU9nVEpySWgvTWdQVklNL1ZxWnhpQ09QOVYwVTRoSThuL3BMcFdEVkRsT1o0VjRzT2cK";
const SIGNED: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUNjgvQU9nVEpySWd2L3ZGVWVFQmhzSTlESE1FUGpYeTlIcmJTUHEzVFZ0M2J1ZlJPbGFuYVphamhIeFJTUEhGeXV0L2xnMzhPcXpJRkF2Z2lUN1hqOTUvOUtDVWF2alFnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NTg1MTI4CWZpbGU6dGVzdC50eHQJdmVyc2lvbjoxLjIuMwpiTk9qLzl4OXZGanF0UTZsYjlNWFg2Z0NGRWFodGFFVzJHV3A0VFdaT2w1ZzdQTVRPb2ZXdG5Ub3RFYjkzTEE4U2FGaFFHZktCNGtUbmd5akhUVG9DUT09Cg==";

fn config(endpoint: &str) -> Value {
    json!({ "endpoints": [endpoint], "pubkey": PUBLIC, "requireSignedVersion": true })
}

#[test]
fn channels_reject_mismatches_and_unsafe_options() {
    for (id, endpoint, other) in [
        ("com.cobrario.staging.pos", STAGING, PRODUCTION),
        ("com.point.tienda", PRODUCTION, STAGING),
    ] {
        let raw = config(endpoint);
        let allowed = |v| channel(id, serde_json::from_value(v).unwrap()).is_some();
        assert!(allowed(raw.clone()));
        assert!(!allowed(config(other)));
        for (field, value) in [
            ("endpoints", json!([endpoint, other])),
            ("pubkey", json!(" ")),
            ("dangerousAcceptInvalidCerts", json!(true)),
            ("dangerousAcceptInvalidHostnames", json!(true)),
            ("dangerousInsecureTransportProtocol", json!(true)),
            ("allowDowngrades", json!(true)),
            ("requireSignedVersion", json!(false)),
        ] {
            let mut invalid = raw.clone();
            invalid[field] = value;
            assert!(!allowed(invalid), "{field}");
        }
    }
}

#[test]
fn update_commands_only_accept_the_bundled_main_window() {
    assert!(is_bundle(Path::new(
        "/Applications/Cobrario Staging.app/Contents/MacOS/point"
    )));
    assert!(!is_bundle(Path::new("/tmp/Contents/MacOS/point")));
    assert!(!is_bundle(Path::new("/tmp/target/release/point")));
    let app = Url::parse("tauri://localhost/index.html").unwrap();
    assert!(allowed_window("main", &app));
    assert!(!allowed_window("ticket", &app));
    for url in ["http://localhost:4201", PRODUCTION, "tauri://other/"] {
        assert!(!allowed_window("main", &Url::parse(url).unwrap()));
    }
}

#[test]
fn only_a_newer_signed_bundle_from_the_same_channel_is_accepted() {
    let mut context = mock_context(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config(STAGING));
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .target("darwin-aarch64")
        .build()
        .unwrap();
    let endpoint = Url::parse(STAGING).unwrap();
    let resolve = |version: &str, url: &str| {
        candidate(
            &updater,
            &endpoint,
            json!({
                "version": version,
                "platforms": { "darwin-aarch64": { "url": url, "signature": SIGNED } }
            }),
        )
    };
    let path = "https://app.staging.cobrario.com/desktop/staging/1.2.3/Cobrario.app.tar.gz";
    let update = resolve("1.2.3", path).unwrap().unwrap();
    let bytes = b"Cobrario updater test";
    update.verify(bytes).unwrap();
    assert_eq!(
        install_error(update.verify(b"corrupt").unwrap_err()),
        "verification_failed"
    );
    assert!(resolve("0.1.0", path).unwrap().is_none());
    assert!(resolve("0.0.1", path).unwrap().is_none());
    let forged = resolve("9.9.9", &path.replace("1.2.3", "9.9.9"))
        .unwrap()
        .unwrap();
    assert_eq!(
        install_error(forged.verify(bytes).unwrap_err()),
        "verification_failed"
    );
    assert_eq!(
        install_error(UpdateError::TempDirNotFound),
        "install_failed"
    );
    assert!(resolve("1.2.3-rc", &path.replace("1.2.3", "1.2.3-rc")).is_err());
    for invalid in [
        path.replace("https:", "http:"),
        path.replace("app.staging.", "app."),
        path.replace("/staging/", "/production/"),
        path.replace("1.2.3", "1.2.2"),
        format!("{path}?redirect=1"),
    ] {
        assert!(resolve("1.2.3", &invalid).is_err());
    }
}

#[test]
fn native_archive_must_match_the_host_and_the_announced_version() {
    let platform = if cfg!(target_arch = "aarch64") {
        "darwin-aarch64"
    } else {
        "darwin-x86_64"
    };
    let mut context = mock_context(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config(STAGING));
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app.updater_builder().target(platform).build().unwrap();
    let endpoint = Url::parse(STAGING).unwrap();
    let path = format!(
        "https://app.staging.cobrario.com/desktop/staging/1.2.3/{platform}/Cobrario.app.tar.gz"
    );
    let resolve = |url: &str| {
        candidate(
            &updater,
            &endpoint,
            json!({
                "version": "1.2.3",
                "platforms": { (platform): { "url": "https://app.staging.cobrario.com/desktop/staging/1.2.3/Cobrario.app.tar.gz", "signature": SIGNED } },
                "native": { (platform): { "url": url, "signature": SIGNED } }
            }),
        )
    };
    let update = resolve(&path).unwrap().unwrap();
    assert_eq!(update.download_url.as_str(), path);
    update.verify(b"Cobrario updater test").unwrap();
    for invalid in [
        path.replace(platform, "other"),
        path.replace("1.2.3", "1.2.2"),
        path.replace("app.staging.", "app."),
    ] {
        assert!(resolve(&invalid).is_err());
    }
}

#[test]
fn streaming_stops_at_the_limit_and_never_follows_redirects() {
    tauri::async_runtime::block_on(async {
        let mut progress = Vec::new();
        let read = |status, length| {
            let mut builder = tauri::http::Response::builder().status(status);
            if let Some(n) = length {
                builder = builder.header("Content-Length", n);
            }
            reqwest::Response::from(builder.body("12345").unwrap())
        };
        let data = read_bounded(read(200, Some("5")), 5, |n, total| {
            progress.push((n, total))
        })
        .await
        .unwrap();
        assert_eq!(data, b"12345");
        assert_eq!(progress.last(), Some(&(5, Some(5))));
        assert!(read_bounded(read(302, None), 20, |_, _| {}).await.is_err());
        assert!(read_bounded(read(200, None), 4, |_, _| {}).await.is_err());
    });
}
