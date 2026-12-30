// macOS only. Exercise the real downloader and bundle replacement on a
// temporary directory of text markers. No app binary, restart or OS signing.
use super::*;
use crate::updates::{candidate, install_error, STAGING};
use serde_json::json;
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::{extract_path_from_executable, UpdaterExt};

// A gzip-compressed USTAR containing one regular file, mode 0644:
// Marker.app/Contents/Resources/build.txt with the five bytes "1.2.3".
// Signed via the Tauri CLI with --app-version 1.2.3 and a disposable key.
// Keep all bytes fixed in the test. Never accept a package supplied at runtime.
const PUBLIC: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEFCOTcwMzgxQkU3RjNFOEMKUldTTVBuKytnUU9YcTRyeVlIbzc3V2VQUVRjdHpzdDFJS1A4a2RFMlo1SGVKRjJMM01KV1h0SzQK";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTTVBuKytnUU9YcTh6NnlUNUVqYm95NGZMZG1oTWEzRVc5cVAwbnFZVTJuQU9lRXI5ZU5ydmRNcWNRVCtSNW5IN1BRTHB3WXRmYUVhSUNsQSt4U0lIOGhvT2lXN0Q4UWc0PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NjYzMzMzCWZpbGU6TWFya2VyLmFwcC50YXIuZ3oJdmVyc2lvbjoxLjIuMwpVR0FMc01HaGdieU9oWXdzaFp1VVQzdE5ndHZEenF3Yi8rSWhldUFKY3lwYXRwYkVvMXZYNHJZdFgzTG9LdEFSdk1tZkhCTTVZT0MrSmNnMUdyczBEQT09Cg==";
const ARCHIVE: &[u8] = &[
    31, 139, 8, 0, 0, 0, 0, 0, 2, 255, 237, 205, 65, 10, 194, 48, 20, 132, 225, 119, 20, 79, 144,
    180, 54, 213, 3, 184, 118, 227, 13, 210, 54, 11, 81, 218, 146, 188, 128, 199, 247, 209, 149,
    184, 21, 4, 241, 255, 54, 51, 204, 102, 206, 49, 223, 82, 118, 113, 93, 253, 105, 153, 53, 205,
    90, 252, 37, 149, 165, 230, 49, 21, 63, 212, 235, 125, 114, 250, 80, 249, 68, 99, 14, 33, 108,
    105, 222, 211, 244, 47, 221, 246, 182, 239, 194, 81, 118, 141, 124, 65, 45, 26, 179, 221, 203,
    127, 106, 221, 222, 117, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 248, 53, 79, 228, 188, 134,
    10, 0, 40, 0, 0,
];

#[test]
fn damaged_download_keeps_the_previous_marker_then_a_signed_retry_replaces_it() {
    let root = tempfile::tempdir().unwrap();
    let bundle = root.path().join("Marker.app");
    let marker = bundle.join("Contents/Resources/build.txt");
    fs::create_dir_all(marker.parent().unwrap()).unwrap();
    fs::write(&marker, "1.2.2").unwrap();
    let old = bundle.join("old-only.txt");
    fs::write(&old, "obsolete").unwrap();

    // The plugin must never infer an install path from the test runner.
    let exe = bundle.join("Contents/MacOS/point");
    assert!(!exe.exists());
    assert_eq!(extract_path_from_executable(&exe).unwrap(), bundle);
    assert_eq!(
        bundle.canonicalize().unwrap().parent().unwrap(),
        root.path().canonicalize().unwrap()
    );

    let platform = if cfg!(target_arch = "aarch64") {
        "darwin-aarch64"
    } else {
        "darwin-x86_64"
    };
    let build = |version: &str| {
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = version.parse().unwrap();
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({
                "endpoints":[STAGING],"pubkey":PUBLIC,"requireSignedVersion":true
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        app.updater_builder()
            .target(platform)
            .executable_path(&exe)
            .build()
            .unwrap()
    };
    let older = build("1.2.2");
    let same = build("1.2.3");
    let newer = build("1.2.4");
    run(async {
        // Only the test transport is loopback HTTP. Neither the manifest nor
        // a cache entry can choose the target directory, key or binary.
        let mut origin = Origin::new(ARCHIVE.len()).await;
        let endpoint = origin.url.join("/desktop/staging/latest.json").unwrap();
        origin.url = endpoint
            .join(&format!("1.2.3/{platform}/Cobrario.app.tar.gz"))
            .unwrap();
        let offer = |updater: &tauri_plugin_updater::Updater, version: &str| {
            let url = endpoint
                .join(&format!("{version}/{platform}/Cobrario.app.tar.gz"))
                .unwrap();
            candidate(updater,&endpoint,json!({
                "version":version,"native":{(platform):{"url":url.as_str(),"signature":SIGNATURE}}
            })).unwrap()
        };
        assert!(offer(&same, "1.2.3").is_none());
        assert!(offer(&newer, "1.2.3").is_none());
        let relabeled = offer(&older, "1.2.4").unwrap();
        assert_eq!(
            install_error(relabeled.install(ARCHIVE).unwrap_err()),
            "verification_failed"
        );
        assert_eq!(fs::read_to_string(&marker).unwrap(), "1.2.2");

        let update = offer(&older, "1.2.3").unwrap();
        assert_eq!(update.download_url, origin.url);
        for corrupt in [true, false] {
            origin.data.copy_from_slice(ARCHIVE);
            if corrupt {
                origin.data[10] ^= 1;
            }
            let events = RefCell::default();
            let serve = async {
                origin.answer(0, 0).await;
                origin.answer(0, ARCHIVE.len() - 1).await;
            };
            let (downloaded, ()) = join(origin.download(&update.signature, &events), serve).await;
            let downloaded = downloaded.unwrap();
            assert_eq!(downloaded.bytes, origin.data);
            assert!(!events.borrow()[0].resumed);
            let result = update.install(&downloaded.bytes).map_err(install_error);
            if corrupt {
                assert_eq!(result, Err("verification_failed"));
                assert_eq!(fs::read_to_string(&marker).unwrap(), "1.2.2");
                assert!(old.exists());
            } else {
                result.unwrap();
                assert_eq!(fs::read_to_string(&marker).unwrap(), "1.2.3");
                assert!(!old.exists());
                assert!(!exe.exists());
            }
            downloaded.discard();
        }
    });
}
