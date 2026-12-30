// The URL and signature are pinned by the offer. Cached bytes are untrusted until
// Tauri checks the signature over the assembled archive, including its version.
use super::{Client, Result, StatusCode, Url, ARCHIVE_LIMIT, UNAVAILABLE};
use futures_util::{stream, StreamExt, TryStreamExt};
use reqwest::{header, Response};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

const BLOCK: usize = 512 * 1024;
const PARALLEL: usize = 8;
const ATTEMPTS: u32 = 4;
const INTERRUPTED: &str = "download_interrupted";
const STORAGE: &str = "download_storage";

pub(super) struct Archive {
    pub bytes: Vec<u8>,
    directory: PathBuf,
    _lock: File,
}

impl Archive {
    pub fn discard(self) {
        let _ = fs::remove_dir_all(self.directory);
    }
}

fn private_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.recursive(true).create(path).map_err(|_| STORAGE)?;
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()) {
        return Err(STORAGE);
    }
    Ok(())
}

fn open(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).append(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    if let Ok(m) = fs::symlink_metadata(path) {
        if !m.is_file() {
            return Err(STORAGE);
        }
    }
    options.open(path).map_err(|_| STORAGE)
}

fn prepare(root: &Path, url: &Url, signature: &str) -> Result<(File, PathBuf)> {
    private_dir(root)?;
    let lock = open(&root.join("lock"))?;
    lock.try_lock().map_err(|_| UNAVAILABLE)?;
    let mut hash = Sha256::new();
    hash.update(url.as_str());
    hash.update([0]);
    hash.update(signature);
    let id = format!("{:x}", hash.finalize());
    // This dedicated, versioned directory retains at most one pending offer.
    for entry in fs::read_dir(root).map_err(|_| STORAGE)? {
        let entry = entry.map_err(|_| STORAGE)?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name != id
            && name.len() == 64
            && name.bytes().all(|b| b.is_ascii_hexdigit())
            && entry.file_type().is_ok_and(|ty| ty.is_dir())
        {
            fs::remove_dir_all(entry.path()).map_err(|_| STORAGE)?;
        }
    }
    let directory = root.join(id);
    private_dir(&directory)?;
    Ok((lock, directory))
}

#[derive(Clone, Copy, serde::Serialize)]
pub(super) struct Progress {
    downloaded: usize,
    total: usize,
    resumed: bool,
    retrying: bool,
}

struct Meter<F> {
    progress: Mutex<(Progress, Instant)>,
    emit: F,
}

impl<F: Fn(Progress)> Meter<F> {
    fn advance(&self, received: usize, retrying: bool, resumed: bool) {
        let mut guard = self.progress.lock().unwrap();
        let (p, last) = &mut *guard;
        p.downloaded += received;
        if received == 0 || p.downloaded == p.total || last.elapsed() >= Duration::from_millis(100)
        {
            (self.emit)(Progress {
                retrying,
                resumed,
                ..*p
            });
            *last = Instant::now();
        }
    }
}

fn identity(response: &Response) -> bool {
    response
        .headers()
        .get(header::CONTENT_ENCODING)
        .is_none_or(|v| v == "identity")
}

fn validate_range(response: &Response, start: usize, end: usize, total: usize) -> Result<()> {
    let expected = format!("bytes {start}-{end}/{total}");
    if response.status() != StatusCode::PARTIAL_CONTENT
        || !identity(response)
        || response
            .headers()
            .get(header::CONTENT_RANGE)
            .is_none_or(|v| v != expected.as_str())
        || response
            .content_length()
            .is_some_and(|n| n != (end + 1 - start) as u64)
    {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

async fn request(client: &Client, url: &Url, start: usize, end: usize) -> Result<Response> {
    let r = client
        .get(url.clone())
        .header(header::RANGE, format!("bytes={start}-{end}"))
        .header(header::ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|_| INTERRUPTED)?;
    if r.status().is_server_error() || matches!(r.status().as_u16(), 408 | 429) {
        return Err(INTERRUPTED);
    }
    Ok(r)
}

async fn pause(attempt: u32) {
    tokio::time::sleep(Duration::from_millis(350 << attempt)).await;
}

struct Part {
    path: PathBuf,
    start: usize,
    end: usize,
}

impl Part {
    async fn fetch<F: Fn(Progress)>(
        &self,
        client: &Client,
        url: &Url,
        total: usize,
        meter: &Meter<F>,
    ) -> Result<()> {
        let mut next = self.start;
        if next > self.end {
            return Ok(());
        }
        let mut file = open(&self.path)?;
        for attempt in 0..ATTEMPTS {
            if attempt > 0 {
                meter.advance(0, true, false);
                pause(attempt - 1).await;
            }
            let mut response = match request(client, url, next, self.end).await {
                Ok(response) => response,
                Err(INTERRUPTED) => continue,
                Err(err) => return Err(err),
            };
            validate_range(&response, next, self.end, total)?;
            if attempt > 0 {
                meter.advance(0, false, true);
            }
            while let Ok(Some(chunk)) = response.chunk().await {
                if chunk.len() > self.end + 1 - next {
                    return Err(UNAVAILABLE);
                }
                // Unbuffered append: even a process exit retains the precise byte offset.
                file.write_all(&chunk).map_err(|_| STORAGE)?;
                next += chunk.len();
                meter.advance(chunk.len(), false, false);
            }
            if next == self.end + 1 {
                return Ok(());
            }
        }
        Err(INTERRUPTED)
    }
}

pub(super) async fn fetch(
    client: &Client,
    url: &Url,
    signature: &str,
    root: &Path,
    emit: impl Fn(Progress),
) -> Result<Archive> {
    let (lock, directory) = prepare(root, url, signature)?;
    let mut length = open(&directory.join("length"))?;
    let mut saved = String::new();
    (&length)
        .take(16)
        .read_to_string(&mut saved)
        .map_err(|_| STORAGE)?;
    let total = if let Some(n) = saved
        .parse::<usize>()
        .ok()
        .filter(|n| (1..=ARCHIVE_LIMIT).contains(n))
    {
        n
    } else {
        // HEAD doesn't advertise ranges on every proxy. A one-byte probe also
        // supports old hosts returning a full 200 without mixing it with a part.
        let mut probe = request(client, url, 0, 0).await;
        for i in 0..ATTEMPTS - 1 {
            if !matches!(probe, Err(INTERRUPTED)) {
                break;
            }
            pause(i).await;
            probe = request(client, url, 0, 0).await;
        }
        let response = probe.map_err(|_| UNAVAILABLE)?;
        if response.status() == StatusCode::OK && identity(&response) {
            let bytes = super::read_bounded(response, ARCHIVE_LIMIT, |downloaded, size| {
                emit(Progress {
                    downloaded,
                    total: size.unwrap_or(0) as usize,
                    retrying: false,
                    resumed: false,
                });
            })
            .await?;
            return Ok(Archive {
                bytes,
                directory,
                _lock: lock,
            });
        }
        let n = response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("bytes 0-0/"))
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|n| (1..=ARCHIVE_LIMIT).contains(n))
            .ok_or(UNAVAILABLE)?;
        validate_range(&response, 0, 0, n)?;
        drop(response);
        length.set_len(0).map_err(|_| STORAGE)?;
        write!(length, "{n}").map_err(|_| STORAGE)?;
        n
    };

    let mut downloaded = 0;
    let mut parts = Vec::new();
    for offset in (0..total).step_by(BLOCK) {
        let path = directory.join(offset.to_string());
        let count = (total - offset).min(BLOCK);
        let len = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() <= count as u64 => meta.len() as usize,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => 0,
            _ => {
                let _ = fs::remove_dir_all(&directory);
                return Err(STORAGE);
            }
        };
        downloaded += len;
        parts.push(Part {
            path,
            start: offset + len,
            end: offset + count - 1,
        });
    }
    let meter = Meter {
        progress: Mutex::new((
            Progress {
                downloaded,
                total,
                resumed: false,
                retrying: false,
            },
            Instant::now(),
        )),
        emit,
    };
    meter.advance(0, false, downloaded != 0);
    let transfer = stream::iter(0..parts.len())
        .map(|i| parts[i].fetch(client, url, total, &meter))
        .buffer_unordered(PARALLEL)
        .try_collect::<Vec<_>>()
        .await;
    if let Err(error) = transfer {
        if error == INTERRUPTED {
            meter.advance(0, false, false);
        }
        if error == UNAVAILABLE {
            let _ = fs::remove_dir_all(&directory);
        }
        return Err(error);
    }
    let mut bytes = Vec::with_capacity(total);
    for part in parts {
        let mut file = open(&part.path)?.take((part.end + 1 - bytes.len()) as u64);
        file.read_to_end(&mut bytes).map_err(|_| STORAGE)?;
        if bytes.len() != part.end + 1 {
            return Err(STORAGE);
        }
    }
    Ok(Archive {
        bytes,
        directory,
        _lock: lock,
    })
}

#[cfg(test)]
mod tests;
