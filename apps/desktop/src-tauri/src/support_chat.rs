use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

const SHELL_PATH: &str = "/support-chat.html";
const CLOSE_PATH: &str = "/support-chat/close";
const WINDOW_PREFIX: &str = "support-chat-";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SupportPresentation {
    operation: String,
    sso_token: String,
    title: String,
    loading: String,
    unavailable: String,
}

fn window_label(operation: &str) -> Result<String, String> {
    if operation.len() != 36
        || !operation
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return Err("support_chat_invalid".into());
    }
    Ok(format!("{WINDOW_PREFIX}{operation}"))
}

fn local_path(url: &Url, path: &str, dev_origin: Option<&Url>) -> bool {
    ((url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none())
        || (matches!(url.scheme(), "https" | "http")
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none())
        || dev_origin.is_some_and(|origin| url.origin() == origin.origin()))
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == path
        && url.query().is_none()
        && url.fragment().is_none()
}

fn widget_frame(url: &Url) -> bool {
    url.origin().ascii_serialization() == "https://verboo.quackback.io"
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/widget"
}

fn valid_token(token: &str) -> bool {
    token.len() <= 4096
        && token.split('.').count() == 3
        && token.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
}

/// Present support in an ephemeral child without the Host's native capabilities.
#[tauri::command]
pub(crate) async fn open_support_chat(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, Arc<crate::HostState>>,
    presentation: SupportPresentation,
) -> Result<(), String> {
    crate::owned_window(&window, &state)?;
    let label = window_label(&presentation.operation)?;
    if !valid_token(&presentation.sso_token) {
        return Err("support_chat_invalid".into());
    }
    let (send, mut result) = tauri::async_runtime::channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.try_send(build_dialog(&handle, &window, label, presentation));
    })
    .map_err(|_| "support_chat_unavailable")?;
    result
        .recv()
        .await
        .unwrap_or_else(|| Err("support_chat_unavailable".into()))
}

fn build_dialog(
    app: &AppHandle,
    parent: &WebviewWindow,
    label: String,
    presentation: SupportPresentation,
) -> Result<(), String> {
    if let Some(dialog) = app.get_webview_window(&label) {
        return dialog
            .set_focus()
            .map_err(|_| "support_chat_unavailable".into());
    }
    for (name, dialog) in app.webview_windows() {
        if name.starts_with(WINDOW_PREFIX) {
            let _ = dialog.close();
        }
    }

    let title = presentation.title.clone();
    let bootstrap = serde_json::to_string(&presentation).map_err(|_| "support_chat_invalid")?;
    let init = Mutex::new(Some(format!(
        "window.startVerbooSupportChat?.({bootstrap});"
    )));
    let navigation_app = app.clone();
    let navigation_label = label.clone();
    let popup_app = app.clone();
    // Tauri's development launcher serves frontendDist on its configured loopback port.
    let dev_origin = if cfg!(debug_assertions) {
        app.config().build.dev_url.clone().filter(|url| {
            url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        })
    } else {
        None
    };
    let load_origin = dev_origin.clone();

    WebviewWindowBuilder::new(app, &label, WebviewUrl::App("support-chat.html".into()))
        .parent(parent)
        .map_err(|_| "support_chat_unavailable")?
        .title(title)
        .inner_size(472.0, 640.0)
        .background_color(tauri::window::Color(21, 21, 23, 255))
        .resizable(false)
        .center()
        .skip_taskbar(true)
        .incognito(true)
        .on_new_window(move |url, _| {
            if url.scheme() == "https" && url.username().is_empty() && url.password().is_none() {
                crate::open_externally(&popup_app, &url);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_navigation(move |url| {
            if local_path(url, CLOSE_PATH, dev_origin.as_ref()) {
                let app = navigation_app.clone();
                let label = navigation_label.clone();
                let _ = navigation_app.run_on_main_thread(move || {
                    if let Some(dialog) = app.get_webview_window(&label) {
                        let _ = dialog.close();
                    }
                });
                return false;
            }
            local_path(url, SHELL_PATH, dev_origin.as_ref())
                || widget_frame(url)
                || url.as_str() == "about:blank"
        })
        .on_page_load(move |dialog, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if !local_path(payload.url(), SHELL_PATH, load_origin.as_ref()) {
                let _ = dialog.close();
                return;
            }
            if let Some(script) = init.lock().ok().and_then(|mut script| script.take()) {
                let _ = dialog.eval(script);
            }
        })
        .build()
        .map_err(|_| "support_chat_unavailable")?;
    Ok(())
}

#[tauri::command]
pub(crate) fn close_support_chat(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, Arc<crate::HostState>>,
    operation: String,
) -> Result<(), String> {
    crate::owned_window(&window, &state)?;
    if let Some(dialog) = app.get_webview_window(&window_label(&operation)?) {
        dialog.close().map_err(|_| "support_chat_unavailable")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_admits_the_support_shell_and_its_widget_frame() {
        let shell = Url::parse("tauri://localhost/support-chat.html").unwrap();
        let windows_shell = Url::parse("http://tauri.localhost/support-chat.html").unwrap();
        let frame = Url::parse("https://verboo.quackback.io/widget?locale=en").unwrap();
        assert!(local_path(&shell, SHELL_PATH, None));
        assert!(local_path(&windows_shell, SHELL_PATH, None));
        assert!(widget_frame(&frame));
        let dev_origin = Url::parse("http://127.0.0.1:1430").unwrap();
        let dev_shell = dev_origin.join(SHELL_PATH).unwrap();
        assert!(local_path(&dev_shell, SHELL_PATH, Some(&dev_origin)));
        assert!(!local_path(&dev_shell, SHELL_PATH, None));
        for url in [
            "https://verboo.quackback.io/admin",
            "https://verboo.quackback.io.invalid/widget",
            "https://verboo.quackback.io:444/widget",
            "http://verboo.quackback.io/widget",
            "https://user@verboo.quackback.io/widget",
        ] {
            assert!(!widget_frame(&Url::parse(url).unwrap()));
        }
        for url in [
            "https://example.com/support-chat.html",
            "http://tauri.localhost:8080/support-chat.html",
            "http://tauri.localhost/support-chat.html?token=fixture",
        ] {
            assert!(!local_path(&Url::parse(url).unwrap(), SHELL_PATH, None));
        }
    }

    #[test]
    fn validates_the_token_and_window_name_before_bootstrapping() {
        assert!(valid_token("header.payload.signature"));
        assert!(!valid_token("header.payload."));
        assert!(!valid_token("header.payload.sig;unsafe"));
        assert!(!valid_token("header.payload.signature.trailing"));
        assert!(window_label("2481bbd6-fef7-4c91-9e9c-7bc67ad3a945").is_ok());
        assert!(window_label("../main").is_err());
    }
}
