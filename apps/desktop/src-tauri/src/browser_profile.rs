//! Device-local browser preferences and isolated storage per canonical project.
use crate::{layout_storage, owned_main_view, sidebar_browser::BrowserGuests, HostState};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{AppHandle, Manager, State, Webview};

struct Profile {
    root: PathBuf,
    key: String,
    directory: PathBuf,
}

impl Profile {
    fn resolve(app: &AppHandle, workspace: &str) -> Result<Self, String> {
        let directory = dunce::canonicalize(Path::new(workspace))
            .ok()
            .filter(|path| path.is_dir())
            .ok_or("browser_profile_project_unavailable")?;
        let digest = format!(
            "{:x}",
            Sha256::digest(directory.as_os_str().as_encoded_bytes())
        );
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "browser_profile_storage_unavailable")?;
        Ok(Self {
            key: format!("dsh.browser-profile.v1.{digest}"),
            directory: root.join("browser-profiles").join(digest),
            root,
        })
    }

    fn enabled(&self) -> Result<bool, String> {
        Ok(layout_storage::read(&self.root)?
            .get(&self.key)
            .is_some_and(|value| value == "on"))
    }

    fn create_storage(&self) -> Result<(), String> {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .create(&self.directory)
            .map_err(|_| "browser_profile_storage_unavailable".into())
    }
}

/// A persistent WebKit store identifier requires macOS 14 or newer.
pub(crate) fn supported() -> bool {
    #[cfg(target_os = "macos")]
    { objc2::available!(macos = 14) }
    #[cfg(target_os = "windows")]
    { std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none_or(|path| path.is_empty()) }
    #[cfg(target_os = "linux")]
    { true }
}

pub(crate) fn apply(builder: tauri::webview::WebviewBuilder<tauri::Wry>, directory: Option<PathBuf>)
    -> tauri::webview::WebviewBuilder<tauri::Wry>
{
    let Some(directory) = directory else { return builder };
    #[cfg(target_os = "macos")]
    {
        let digest = Sha256::digest(directory.as_os_str().as_encoded_bytes());
        let mut identifier = [0u8; 16];
        identifier.copy_from_slice(&digest[..16]);
        builder.data_store_identifier(identifier)
    }
    #[cfg(not(target_os = "macos"))]
    { builder.data_directory(directory) }
}

/// Resolve storage only when the user has opted their project in.
pub(crate) fn storage(app: &AppHandle, workspace: Option<&str>) -> Result<Option<PathBuf>, String> {
    if !supported() {
        return Ok(None);
    }
    let Some(workspace) = workspace else {
        return Ok(None);
    };

    let profile = match Profile::resolve(app, workspace) {
        Ok(profile) => profile,
        Err(code) if code == "browser_profile_project_unavailable" => return Ok(None),
        Err(code) => return Err(code),
    };
    if !profile.enabled()? {
        return Ok(None);
    }
    profile.create_storage()?;
    Ok(Some(profile.directory))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Action {
    Get,
    Remember { enabled: bool },
    Clear { id: String },
}

#[tauri::command]
pub(crate) async fn project_browser_profile(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    guests: State<'_, BrowserGuests>,
    workspace: String,
    action: Action,
) -> Result<bool, String> {
    owned_main_view(&window, &host)?;
    if !supported() {
        return Err("browser_profile_unavailable".into());
    }
    let app = window.app_handle();
    let profile = Profile::resolve(app, &workspace)?;
    match action {
        Action::Get => profile.enabled(),
        Action::Remember { enabled } => {
            if enabled {
                profile.create_storage()?;
            }
            layout_storage::write(
                &profile.root,
                &profile.key,
                enabled.then(|| "on".to_owned()),
            )?;
            Ok(enabled)
        }
        Action::Clear { id } => {
            let guest = guests.profile_view(app, &id, &profile.directory)?;
            clear_data(guest, profile.directory.clone()).await?;
            profile.enabled()
        }
    }
}

#[cfg(target_os = "linux")]
async fn clear_data(guest: Webview, _: PathBuf) -> Result<(), String> {
    use webkit2gtk::{WebViewExt, WebsiteDataManagerExtManual, WebsiteDataTypes};
    let (send, receive) = tokio::sync::oneshot::channel();
    guest
        .with_webview(move |platform| {
            let Some(manager) = platform.inner().website_data_manager() else {
                let _ = send.send(false);
                return;
            };
            manager.clear(
                WebsiteDataTypes::ALL,
                gtk::glib::TimeSpan::from_seconds(0),
                None::<&gtk::gio::Cancellable>,
                move |result| {
                    let _ = send.send(result.is_ok());
                },
            );
        })
        .map_err(|_| "browser_profile_clear_failed")?;
    wait_for_clear(receive).await
}

async fn wait_for_clear(receive: tokio::sync::oneshot::Receiver<bool>) -> Result<(), String> {
    if matches!(
        tokio::time::timeout(std::time::Duration::from_secs(8), receive).await,
        Ok(Ok(true))
    ) {
        Ok(())
    } else {
        Err("browser_profile_clear_failed".into())
    }
}

#[cfg(target_os = "windows")]
fn windows_profile(
    platform: &tauri::webview::PlatformWebview, directory: &Path,
) -> Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Profile> {
    use std::os::windows::ffi::OsStringExt;
    use webview2_com::{CoTaskMemPWSTR, Microsoft::Web::WebView2::Win32::ICoreWebView2_13};
    use windows_core::{Interface, PWSTR};
    let (profile, path) = unsafe {
        let profile = platform.controller().CoreWebView2().ok()?.cast::<ICoreWebView2_13>().ok()?.Profile().ok()?;
        let mut path = PWSTR::null();
        profile.ProfilePath(&mut path).ok()?;
        if path.is_null() { return None; }
        (profile, CoTaskMemPWSTR::from(path))
    };
    let path_guard = path.as_ref();
    let path = unsafe { path_guard.as_pcwstr().as_wide() };
    let actual = dunce::canonicalize(std::ffi::OsString::from_wide(path)).ok()?;
    let expected = dunce::canonicalize(directory).ok()?;
    actual.starts_with(expected).then_some(profile)
}

#[cfg(target_os = "windows")]
pub(crate) async fn verify_guest_storage(guest: &Webview, directory: PathBuf) -> Result<(), String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    guest.with_webview(move |platform| {
        let _ = send.send(windows_profile(&platform, &directory).is_some());
    }).map_err(|_| "browser_profile_storage_unavailable")?;
    if matches!(tokio::time::timeout(std::time::Duration::from_secs(5), receive).await, Ok(Ok(true))) {
        Ok(())
    } else {
        Err("browser_profile_storage_unavailable".into())
    }
}

#[cfg(target_os = "windows")]
async fn clear_data(guest: Webview, directory: PathBuf) -> Result<(), String> {
    use webview2_com::{ClearBrowsingDataCompletedHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2Profile2};
    use windows_core::Interface;
    let (send, receive) = tokio::sync::oneshot::channel();
    guest.with_webview(move |platform| {
        let Some(profile) = windows_profile(&platform, &directory).and_then(|profile| profile.cast::<ICoreWebView2Profile2>().ok())
        else { return };
        let callback = ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
            let _ = send.send(result.is_ok());
            Ok(())
        }));
        let _ = unsafe { profile.ClearBrowsingDataAll(&callback) };
    }).map_err(|_| "browser_profile_clear_failed")?;
    wait_for_clear(receive).await
}

#[cfg(target_os = "macos")]
async fn clear_data(guest: Webview, _: PathBuf) -> Result<(), String> {
    use objc2::MainThreadMarker;
    use objc2_foundation::NSDate;
    use objc2_web_kit::{WKWebView, WKWebsiteDataStore};
    let (send, receive) = tokio::sync::oneshot::channel();
    guest.with_webview(move |platform| {
        let Some(main) = MainThreadMarker::new() else { return };
        // Tauri owns the live WebView and runs this closure on the UI thread.
        let view = unsafe { &*platform.inner().cast::<WKWebView>() };
        let send = std::cell::RefCell::new(Some(send));
        let callback = block2::RcBlock::new(move || {
            if let Some(send) = send.borrow_mut().take() {
                let _ = send.send(true);
            }
        });
        unsafe {
            view.configuration().websiteDataStore().removeDataOfTypes_modifiedSince_completionHandler(
                &WKWebsiteDataStore::allWebsiteDataTypes(main),
                &NSDate::dateWithTimeIntervalSince1970(0.0),
                &callback,
            );
        }
    }).map_err(|_| "browser_profile_clear_failed")?;
    wait_for_clear(receive).await
}
