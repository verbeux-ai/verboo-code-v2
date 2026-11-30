//! Native downloads stay in an application-owned directory below the user's download folder.

use super::{browseable, Page};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{webview::DownloadEvent, Manager, Webview};
use tauri_plugin_opener::OpenerExt;
use url::{Origin, Url};

#[derive(Clone, Serialize)]
pub(super) struct Download {
    id: u32,
    name: String,
    status: Status,
    #[serde(skip)]
    url: Url,
    #[serde(skip)]
    path: PathBuf,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Downloading,
    Complete,
    Failed,
}

fn filename(path: &Path) -> String {
    let name: String = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download")
        .chars()
        .take(100)
        .map(|ch| {
            if ch.is_alphanumeric() || matches!(ch, '-' | '_' | ' ' | '.') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let name = name.trim_matches(|ch: char| ch == '.' || ch.is_whitespace());
    if name.is_empty() {
        return "download".into();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
    {
        return format!("_{name}");
    }
    name.into()
}

pub(super) fn event(
    guest: Webview,
    page: &Page,
    app_origin: &Origin,
    port: Option<u16>,
    event: DownloadEvent<'_>,
) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            if !browseable(&url, app_origin, port) {
                return false;
            }
            let Ok(mut state) = page.lock() else {
                return false;
            };
            if !state.visible
                || state.blocked
                || state
                    .downloads
                    .iter()
                    .filter(|entry| entry.status == Status::Downloading)
                    .count()
                    >= 4
            {
                return false;
            }
            let id = state.download_serial.saturating_add(1);
            let name = filename(destination);
            let root = match guest.path().download_dir() {
                Ok(root) => root,
                Err(_) => return false,
            };
            let parent = root.join("Verboo Code");
            if fs::create_dir_all(&parent).is_err()
                || !fs::canonicalize(&parent)
                    .ok()
                    .zip(fs::canonicalize(&root).ok())
                    .is_some_and(|(parent, root)| parent.parent() == Some(root.as_path()))
            {
                return false;
            }
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |value| value.as_millis());
            let directory = parent.join(format!(
                "{stamp}-{}-{id}",
                guest.label().trim_start_matches("sidebar-browser-")
            ));
            // A fresh directory gives the OS browser an unused filename while preserving the extension.
            if fs::create_dir(&directory).is_err() {
                return false;
            }
            let path = directory.join(&name);
            *destination = path.clone();
            state.download_serial = id;
            state.downloads.retain(|entry| {
                entry.status == Status::Downloading || entry.id > id.saturating_sub(24)
            });
            state.downloads.push(Download {
                id,
                name,
                status: Status::Downloading,
                url,
                path,
            });
            true
        }
        DownloadEvent::Finished { url, path, success } => {
            let Ok(mut state) = page.lock() else {
                return false;
            };
            let found = state.downloads.iter_mut().find(|entry| {
                entry.status == Status::Downloading
                    && entry.url == url
                    && path.as_ref().is_none_or(|candidate| {
                        candidate == &entry.path
                            || Url::from_file_path(&entry.path)
                                .ok()
                                .is_some_and(|file_url| {
                                    candidate.to_str() == Some(file_url.as_str())
                                })
                    })
            });
            if let Some(entry) = found {
                entry.status = if success && entry.path.is_file() {
                    Status::Complete
                } else {
                    Status::Failed
                };
            }
            true
        }
        _ => false,
    }
}

pub(super) fn reveal(guest: &Webview, page: &Page, index: u32) -> Result<(), String> {
    let path = page
        .lock()
        .map_err(|_| "sidebar_download_unavailable")?
        .downloads
        .iter()
        .find(|entry| entry.id == index && entry.status == Status::Complete && entry.path.is_file())
        .map(|entry| entry.path.clone())
        .ok_or("sidebar_download_unavailable")?;
    guest
        .opener()
        .reveal_item_in_dir(path)
        .map_err(|_| "sidebar_download_reveal_failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filenames_preserve_extensions_without_using_untrusted_path_segments() {
        assert_eq!(
            filename(Path::new("/ignore/Relatório 02.pdf")),
            "Relatório 02.pdf"
        );
        assert_eq!(filename(Path::new("/ignore/CON.txt")), "_CON.txt");
        assert_eq!(filename(Path::new("/ignore/.file<>.html")), "file__.html");
    }
}
