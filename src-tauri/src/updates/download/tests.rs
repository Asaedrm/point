use super::*;
use futures_util::future::{join, select, Either};
use std::{cell::RefCell, future::Future};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};

#[cfg(target_os = "macos")]
#[path = "signed_marker.rs"]
mod signed_marker;

fn run(test: impl Future<Output = ()>) {
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(12), test)
            .await
            .expect("unexpected HTTP request or stalled download");
    });
}

// Drive the actual downloader and a private origin together. No detached server
// threads, external hosts, system proxies or sleeps to simulate a disconnect.
struct Origin {
    socket: TcpListener,
    client: Client,
    cache: tempfile::TempDir,
    url: Url,
    data: Vec<u8>,
}

impl Origin {
    async fn new(size: usize) -> Self {
        // reqwest's rustls-no-provider build expects the configured provider
        // to be initialized even when the test only connects over loopback.
        let _ = rustls::ClientConfig::builder();
        let socket = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = format!("http://{}/bundle", socket.local_addr().unwrap());
        Self {
            socket,
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap(),
            cache: tempfile::tempdir().unwrap(),
            url: Url::parse(&url).unwrap(),
            data: (0..size).map(|i| (i % 251) as u8).collect(),
        }
    }

    async fn download(&self, signature: &str, events: &RefCell<Vec<Progress>>) -> Result<Archive> {
        fetch(&self.client, &self.url, signature, self.cache.path(), |p| {
            events.borrow_mut().push(p)
        })
        .await
    }

    async fn request(&self) -> ((usize, usize), TcpStream) {
        let mut reader = BufReader::new(self.socket.accept().await.unwrap().0);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert_ne!(reader.read_line(&mut headers).await.unwrap(), 0);
        }
        let headers = headers.to_ascii_lowercase();
        assert!(headers.starts_with(&format!(
            "get {} http/1.1\r\n",
            self.url.path().to_ascii_lowercase()
        )));
        assert!(headers.contains("\r\naccept-encoding: identity\r\n"));
        let (start, end) = headers
            .lines()
            .find_map(|s| s.strip_prefix("range: bytes="))
            .unwrap()
            .split_once('-')
            .unwrap();
        (
            (start.parse().unwrap(), end.parse().unwrap()),
            reader.into_inner(),
        )
    }

    async fn send(&self, stream: &mut TcpStream, (start, end): (usize, usize), n: usize) {
        let response = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            self.data.len(),
            end + 1 - start,
        );
        stream.write_all(response.as_bytes()).await.unwrap();
        stream
            .write_all(&self.data[start..start + n])
            .await
            .unwrap();
    }

    async fn answer(&self, start: usize, end: usize) {
        let (range, mut stream) = self.request().await;
        assert_eq!(range, (start, end));
        self.send(&mut stream, range, end + 1 - start).await;
    }
}

#[test]
fn automatic_retry_requests_only_the_missing_suffix() {
    run(async {
        let origin = Origin::new(BLOCK).await;
        let events = RefCell::default();
        let cut = BLOCK / 2 + 37;
        let serve = async {
            origin.answer(0, 0).await;
            let (range, mut stream) = origin.request().await;
            assert_eq!(range, (0, BLOCK - 1));
            origin.send(&mut stream, range, cut).await;
            stream.shutdown().await.unwrap();
            origin.answer(cut, BLOCK - 1).await;
        };
        let (archive, ()) = join(origin.download("A", &events), serve).await;
        assert_eq!(archive.unwrap().bytes, origin.data);
        let events = events.into_inner();
        assert!(events.iter().any(|p| p.retrying && p.downloaded == cut));
        assert!(events.iter().any(|p| p.resumed && p.downloaded == cut));
        assert!(events
            .windows(2)
            .all(|w| w[0].downloaded <= w[1].downloaded));
        assert_eq!(events.last().unwrap().downloaded, BLOCK);
    });
}

#[test]
fn manual_retry_resumes_after_all_automatic_retries_were_interrupted() {
    run(async {
        let origin = Origin::new(65536).await;
        let end = origin.data.len() - 1;
        let events = RefCell::default();
        let chunk = 3001;
        let cut = ATTEMPTS as usize * chunk;
        let serve = async {
            origin.answer(0, 0).await;
            for start in (0..cut).step_by(chunk) {
                let (range, mut stream) = origin.request().await;
                assert_eq!(range, (start, end));
                origin.send(&mut stream, range, chunk).await;
                stream.shutdown().await.unwrap();
            }
        };
        let (failed, ()) = join(origin.download("A", &events), serve).await;
        assert!(matches!(failed, Err(INTERRUPTED)));
        events.borrow_mut().clear();
        let (archive, ()) = join(origin.download("A", &events), origin.answer(cut, end)).await;
        assert_eq!(archive.unwrap().bytes, origin.data);
        let first = events.borrow()[0];
        assert!(first.resumed);
        assert_eq!(first.downloaded, cut);
    });
}

#[test]
fn cancelling_and_restarting_skips_complete_parts_and_resumes_at_the_exact_byte() {
    run(async {
        let origin = Origin::new(BLOCK + 8192).await;
        let end = origin.data.len() - 1;
        let cut = 3011;
        let events = RefCell::default();
        let (_, directory) = prepare(origin.cache.path(), &origin.url, "A").unwrap();
        let interrupt = async {
            origin.answer(0, 0).await;
            // Parallel requests may arrive in either order. Leave the second
            // part open mid-body, then cancel only after both writes landed.
            let mut held = None;
            for _ in 0..2 {
                let (range, mut stream) = origin.request().await;
                match range {
                    (0, last) if last == BLOCK - 1 => origin.send(&mut stream, range, BLOCK).await,
                    (BLOCK, last) if last == end => {
                        origin.send(&mut stream, range, cut).await;
                        held = Some(stream);
                    }
                    _ => panic!("unexpected range {range:?}"),
                }
            }
            for (offset, count) in [(0, BLOCK), (BLOCK, cut)] {
                let file = directory.join(offset.to_string());
                while !fs::metadata(&file).is_ok_and(|m| m.len() == count as u64) {
                    tokio::task::yield_now().await;
                }
            }
            held.unwrap()
        };
        match select(Box::pin(interrupt), Box::pin(origin.download("A", &events))).await {
            Either::Left((_connection, pending)) => drop(pending),
            Either::Right(_) => panic!("download completed with a partial body"),
        }
        events.borrow_mut().clear();
        let (archive, ()) = join(
            origin.download("A", &events),
            origin.answer(BLOCK + cut, end),
        )
        .await;
        let archive = archive.unwrap();
        assert_eq!(archive.bytes, origin.data);
        let events = events.into_inner();
        assert!(events[0].resumed);
        assert_eq!(events[0].downloaded, BLOCK + cut);
        assert_eq!(events.last().unwrap().downloaded, origin.data.len());
        archive.discard();
        assert!(!directory.exists());
    });
}

#[test]
fn signature_change_invalidates_even_a_complete_cache_at_the_same_url() {
    run(async {
        let mut origin = Origin::new(1024).await;
        for signature in ["A", "B"] {
            let events = RefCell::default();
            let serve = async {
                origin.answer(0, 0).await;
                origin.answer(0, 1023).await;
            };
            let (archive, ()) = join(origin.download(signature, &events), serve).await;
            assert_eq!(archive.unwrap().bytes, origin.data);
            assert!(!events.borrow()[0].resumed);
            origin.data.fill(17);
        }
    });
}

#[test]
fn wrong_range_size_encoding_or_full_body_cannot_be_appended_to_a_part() {
    run(async {
        for (headers, body) in [
            ("206 Partial Content\r\nContent-Range: bytes 1-4/4", "body"),
            ("206 Partial Content\r\nContent-Range: bytes 0-3/9", "body"),
            (
                "206 Partial Content\r\nContent-Range: bytes 0-3/4",
                "too many",
            ),
            (
                "206 Partial Content\r\nContent-Range: bytes 0-3/4\r\nContent-Encoding: gzip",
                "body",
            ),
            ("206 Partial Content", "body"),
            ("200 OK", "body"),
        ] {
            let origin = Origin::new(4).await;
            let events = RefCell::default();
            let serve = async {
                origin.answer(0, 0).await;
                let (range, mut stream) = origin.request().await;
                assert_eq!(range, (0, 3));
                let response = format!(
                    "HTTP/1.1 {headers}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            };
            let (archive, ()) = join(origin.download("A", &events), serve).await;
            assert!(matches!(archive, Err(UNAVAILABLE)), "{headers}");
            assert!(events.borrow().iter().all(|p| p.downloaded == 0));
        }
    });
}
