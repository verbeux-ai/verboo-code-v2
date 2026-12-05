//! Interruptible update transfer. Only the updater may verify and stage the result.

use reqwest::header::{ACCEPT, ACCEPT_ENCODING, CONTENT_RANGE, ETAG, IF_RANGE, RANGE};
use reqwest::{Client, Response, StatusCode};
use std::fs::File;
use std::future::Future;
use std::io::{Seek, SeekFrom, Write};
use std::time::Duration;
use tauri_plugin_updater::Update;
use tokio::sync::watch;

/// Renderer actions only control the current in-memory transfer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum DownloadControl {
    Running,
    Paused,
    Cancelled,
}

fn client(update: &Update) -> Result<Client, &'static str> {
    let mut builder = Client::builder()
        .user_agent(concat!("Verboo-Code/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(update.timeout.unwrap_or(Duration::from_secs(30)));
    if update.no_proxy {
        builder = builder.no_proxy();
    } else if let Some(proxy) = &update.proxy {
        builder = builder.proxy(reqwest::Proxy::all(proxy.as_str()).map_err(|_| "network")?);
    }
    builder.build().map_err(|_| "network")
}

async fn while_running<T>(
    control: &mut watch::Receiver<DownloadControl>,
    operation: impl Future<Output = T>,
) -> Option<T> {
    tokio::select! {
        biased;
        _ = control.wait_for(|mode| *mode != DownloadControl::Running) => None,
        result = operation => Some(result),
    }
}

/// Validate the offset and length before appending a resumed response.
fn response_size(response: &Response, received: u64) -> Result<(u64, Option<u64>), &'static str> {
    if response.status() == StatusCode::OK {
        // An origin can ignore Range or replace an artifact after If-Range.
        return Ok((0, response.content_length()));
    }
    if response.status() != StatusCode::PARTIAL_CONTENT || received == 0 {
        return Err("network");
    }
    let range = response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("bytes "))
        .ok_or("update_range_invalid")?;
    let (bounds, total) = range.split_once('/').ok_or("update_range_invalid")?;
    let (start, end) = bounds.split_once('-').ok_or("update_range_invalid")?;
    let (start, end, total) = (
        start.parse::<u64>().map_err(|_| "update_range_invalid")?,
        end.parse::<u64>().map_err(|_| "update_range_invalid")?,
        total.parse::<u64>().map_err(|_| "update_range_invalid")?,
    );
    if start != received
        || start > end
        || end.checked_add(1) != Some(total)
        || response
            .content_length()
            .is_some_and(|length| length != total - start)
    {
        return Err("update_range_invalid");
    }
    Ok((start, Some(total)))
}

/// Fill a temporary file, closing the HTTP response on pause or cancellation.
/// A completed transfer still requires signature verification by the caller.
pub(super) async fn transfer(
    update: &Update,
    file: &mut File,
    limit: u64,
    control: &mut watch::Receiver<DownloadControl>,
    mut progress: impl FnMut(&'static str, Option<u8>),
) -> Result<bool, &'static str> {
    use DownloadControl::{Cancelled, Paused, Running};

    let client = client(update)?;
    let mut headers = update.headers.clone();
    headers
        .entry(ACCEPT)
        .or_insert(reqwest::header::HeaderValue::from_static(
            "application/octet-stream",
        ));
    headers.insert(
        ACCEPT_ENCODING,
        reqwest::header::HeaderValue::from_static("identity"),
    );
    let mut received = 0u64;
    let mut total = None;
    let mut validator = None::<reqwest::header::HeaderValue>;
    let percent = |received, total| {
        super::logic::ratio_of(received as usize, total)
            .map(|ratio| super::logic::percent_of(ratio) as u8)
    };
    loop {
        let mode = *control.borrow_and_update();
        if mode == Paused {
            progress("paused", percent(received, total));
        }
        let mode = control
            .wait_for(|mode| *mode != Paused)
            .await
            .map(|mode| *mode)
            .unwrap_or(Cancelled);
        if mode != Running {
            return Ok(false);
        }
        progress("downloading", percent(received, total));
        if total == Some(received) {
            return Ok(true);
        }
        let mut request = client
            .get(update.download_url.clone())
            .headers(headers.clone());
        if received != 0 {
            request = request.header(RANGE, format!("bytes={received}-"));
            if let Some(tag) = &validator {
                request = request.header(IF_RANGE, tag.clone());
            }
        }
        let Some(response) = while_running(control, request.send()).await else {
            continue;
        };
        let mut response = response.map_err(|_| "network")?;
        let (offset, size) = response_size(&response, received)?;
        if size.is_some_and(|size| size > limit) {
            return Err("update_cache_too_large");
        }
        if offset != 0 && total.is_some() && size != total {
            return Err("update_range_invalid");
        }
        if offset == 0 {
            if received != 0 {
                file.set_len(0).map_err(|_| "update_cache_unavailable")?;
                file.seek(SeekFrom::Start(0))
                    .map_err(|_| "update_cache_unavailable")?;
                received = 0;
            }
            validator = response
                .headers()
                .get(ETAG)
                .filter(|tag| tag.as_bytes().starts_with(b"\""))
                .cloned();
        } else if let (Some(expected), Some(actual)) = (&validator, response.headers().get(ETAG)) {
            if expected != actual {
                return Err("update_range_invalid");
            }
        }
        total = size;
        progress("downloading", percent(received, total));
        while let Some(chunk) = while_running(control, response.chunk()).await {
            let Some(chunk) = chunk.map_err(|_| "network")? else {
                return if total.is_none() || total == Some(received) {
                    Ok(true)
                } else {
                    Err("network")
                };
            };
            let next = received
                .checked_add(chunk.len() as u64)
                .ok_or("update_cache_too_large")?;
            if next > limit {
                return Err("update_cache_too_large");
            }
            if total.is_some_and(|total| next > total) {
                return Err("update_range_invalid");
            }
            file.write_all(&chunk)
                .map_err(|_| "update_cache_unavailable")?;
            received = next;
            progress("downloading", percent(received, total));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{transfer, DownloadControl};
    use std::io::{BufRead, BufReader, Read, Seek, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;
    use std::time::{Duration, Instant};
    use tauri_plugin_updater::UpdaterExt;
    use tokio::sync::watch;

    const SOCKET_TIMEOUT: Duration = Duration::from_secs(5);

    fn request(listener: &TcpListener) -> (TcpStream, String) {
        let deadline = Instant::now() + SOCKET_TIMEOUT;
        let stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "download did not connect");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("download fixture could not accept: {error}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(SOCKET_TIMEOUT)).unwrap();
        stream.set_write_timeout(Some(SOCKET_TIMEOUT)).unwrap();
        let mut reader = BufReader::new(stream);
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            assert_ne!(reader.read_line(&mut line).unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            headers.push_str(&line);
        }
        (reader.into_inner(), headers.to_ascii_lowercase())
    }

    fn pause_transfer(resumed_response: Option<&'static [u8]>) -> Vec<u8> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/package", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (mut stream, headers) = request(&listener);
            assert!(!headers.contains("\r\nrange:"));
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 12\r\nETag: \"v1\"\r\n\r\nabcd")
                .unwrap();
            // The first response stays incomplete until the client aborts it.
            match stream.read(&mut [0]) {
                Ok(0) => (),
                Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => (),
                result => panic!("pause left the first transfer open: {result:?}"),
            }
            if let Some(response) = resumed_response {
                let (mut stream, headers) = request(&listener);
                assert!(headers.contains("\r\nrange: bytes=4-\r\n"));
                assert!(headers.contains("\r\nif-range: \"v1\"\r\n"));
                stream.write_all(response).unwrap();
            } else {
                assert!(
                    matches!(listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
                );
            }
        });
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({"pubkey": "", "dangerousInsecureTransportProtocol": true}),
        );
        let app = tauri::test::mock_builder()
            .plugin(
                tauri_plugin_updater::Builder::new()
                    .target("test-target")
                    .build(),
            )
            .build(context)
            .unwrap();
        let update = app
            .updater_builder()
            .no_proxy()
            .endpoints(vec![url.parse().unwrap()])
            .unwrap()
            .build()
            .unwrap()
            .restore_update(serde_json::json!({
                "version": "2.0.0",
                "platforms": { "test-target": { "url": url, "signature": "fixture" } }
            }))
            .unwrap()
            .unwrap();
        let mut file = tempfile::tempfile().unwrap();
        let (sender, mut control) = watch::channel(DownloadControl::Running);
        let mut paused = false;
        let completed = tauri::async_runtime::block_on(transfer(
            &update,
            &mut file,
            12,
            &mut control,
            |phase, percent| match (phase, percent) {
                ("downloading", Some(33)) if !paused => {
                    sender.send(DownloadControl::Paused).unwrap()
                }
                ("paused", Some(33)) => {
                    paused = true;
                    let next = if resumed_response.is_some() {
                        DownloadControl::Running
                    } else {
                        DownloadControl::Cancelled
                    };
                    sender.send(next).unwrap();
                }
                _ => (),
            },
        ))
        .unwrap();
        server.join().unwrap();
        assert!(paused);
        assert_eq!(completed, resumed_response.is_some());
        file.rewind().unwrap();
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn pause_closes_the_response_and_resume_requests_the_remaining_bytes() {
        let bytes = pause_transfer(Some(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 8\r\nContent-Range: bytes 4-11/12\r\nETag: \"v1\"\r\n\r\nefghijkl"));
        assert_eq!(bytes, b"abcdefghijkl");
    }

    #[test]
    fn a_full_response_after_resume_replaces_the_partial_file() {
        let bytes = pause_transfer(Some(
            b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nnewpackage",
        ));
        assert_eq!(bytes, b"newpackage");
    }

    #[test]
    fn cancelling_a_paused_transfer_returns_without_a_complete_package() {
        assert_eq!(pause_transfer(None), b"abcd");
    }
}
