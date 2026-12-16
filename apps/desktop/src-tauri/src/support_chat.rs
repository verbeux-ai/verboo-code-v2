use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use url::Url;

use crate::support_shell::{SupportShell, SHELL_PATH};

const EVENT_PATH: &str = "/support-chat/event/";
const WINDOW_PREFIX: &str = "support-chat-";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SupportPresentation {
    operation: String,
    sso_token: String,
    title: String,
    loading: String,
    unavailable: String,
    show: bool,
    conversation_id: Option<String>,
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

fn local_path(url: &Url, path: &str, origin: &Url) -> bool {
    url.origin() == origin.origin()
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

#[derive(Debug, PartialEq, Eq)]
enum SupportEvent {
    Hide,
    Activity { unread: Option<u32>, reply: bool },
}

fn shell_event(url: &Url, operation: &str, origin: &Url) -> Option<SupportEvent> {
    let path = url.path();
    if !local_path(url, path, origin) {
        return None;
    }
    let (sender, event) = path.strip_prefix(EVENT_PATH)?.split_once('/')?;
    if sender != operation {
        return None;
    }
    match event {
        "hide" => Some(SupportEvent::Hide),
        activity => {
            let (count, reply) = activity.strip_prefix("activity/")?.split_once('/')?;
            let unread = if count == "-" {
                None
            } else {
                let count = count.parse::<u32>().ok()?;
                (count <= 999).then_some(Some(count))?
            };
            let reply = match reply {
                "0" => false,
                "1" => true,
                _ => return None,
            };
            Some(SupportEvent::Activity { unread, reply })
        }
    }
}

fn apply_event(app: &AppHandle, label: &str, operation: &str, event: SupportEvent) {
    let Some(dialog) = app.get_webview_window(label) else {
        return;
    };
    let changes = match event {
        SupportEvent::Hide => {
            let _ = dialog.hide();
            return;
        }
        SupportEvent::Activity { unread, reply } => {
            let reply = reply && !dialog.is_focused().unwrap_or(false);
            if unread.is_none() && !reply {
                return;
            }
            serde_json::json!({ "operation": operation, "unread": unread, "reply": reply })
        }
    };
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('verboo-support-update', {{ detail: {changes} }}));"
        ));
    }
}

/// Present support in an ephemeral child without the Host's native capabilities.
#[tauri::command]
pub(crate) async fn open_support_chat(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, Arc<crate::HostState>>,
    shell: tauri::State<'_, SupportShell>,
    presentation: SupportPresentation,
) -> Result<(), String> {
    crate::owned_window(&window, &state)?;
    let label = window_label(&presentation.operation)?;
    if !valid_token(&presentation.sso_token)
        || presentation.conversation_id.as_deref().is_some_and(|id| {
            !id.strip_prefix("conversation_").is_some_and(|suffix| {
                suffix.len() == 26
                    && suffix
                        .bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
            })
        })
    {
        return Err("support_chat_invalid".into());
    }
    let origin = shell.origin().await?;
    let (send, mut result) = tauri::async_runtime::channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.try_send(build_dialog(&handle, &window, label, presentation, origin));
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
    origin: Url,
) -> Result<(), String> {
    if let Some(dialog) = app.get_webview_window(&label) {
        if !presentation.show {
            return Ok(());
        }
        let token =
            serde_json::to_string(&presentation.sso_token).map_err(|_| "support_chat_invalid")?;
        let conversation = serde_json::to_string(&presentation.conversation_id)
            .map_err(|_| "support_chat_invalid")?;
        dialog.show().map_err(|_| "support_chat_unavailable")?;
        dialog
            .unminimize()
            .map_err(|_| "support_chat_unavailable")?;
        dialog.set_focus().map_err(|_| "support_chat_unavailable")?;
        dialog
            .eval(format!(
                "window.showVerbooSupportChat?.({token}, {conversation});"
            ))
            .map_err(|_| "support_chat_unavailable")?;
        return Ok(());
    }
    for (name, dialog) in app.webview_windows() {
        if name.starts_with(WINDOW_PREFIX) {
            let _ = dialog.destroy();
        }
    }

    let title = presentation.title.clone();
    let show = presentation.show;
    let operation = presentation.operation.clone();
    let bootstrap = serde_json::to_string(&presentation).map_err(|_| "support_chat_invalid")?;
    let init = Mutex::new(Some(bootstrap));
    let navigation_app = app.clone();
    let navigation_label = label.clone();
    let popup_app = app.clone();
    let shell_url = origin
        .join(SHELL_PATH)
        .map_err(|_| "support_chat_unavailable")?;
    let load_origin = origin.clone();

    let dialog = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(shell_url))
        .parent(parent)
        .map_err(|_| "support_chat_unavailable")?
        .title(title)
        .visible(show)
        .focused(show)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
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
            if let Some(event) = shell_event(url, &operation, &origin) {
                let app = navigation_app.clone();
                let label = navigation_label.clone();
                let sender = operation.clone();
                let _ = navigation_app.run_on_main_thread(move || {
                    apply_event(&app, &label, &sender, event);
                });
                return false;
            }
            local_path(url, SHELL_PATH, &origin)
                || widget_frame(url)
                || url.as_str() == "about:blank"
        })
        .on_page_load(move |dialog, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if !local_path(payload.url(), SHELL_PATH, &load_origin) {
                if payload.url().as_str() != "about:blank" {
                    let _ = dialog.destroy();
                }
                return;
            }
            if let Some(bootstrap) = init.lock().ok().and_then(|mut script| script.take()) {
                let shown = dialog.is_visible().unwrap_or(false);
                let _ = dialog.eval(format!(
                    "window.startVerbooSupportChat?.({bootstrap}, {shown});"
                ));
            }
        })
        .build()
        .map_err(|_| "support_chat_unavailable")?;
    let child = dialog.clone();
    dialog.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = child.hide();
            let _ = child.eval("window.hideVerbooSupportChat?.();");
        }
    });
    if show {
        dialog.set_focus().map_err(|_| "support_chat_unavailable")?;
    }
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
        dialog.destroy().map_err(|_| "support_chat_unavailable")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_admits_the_support_shell_and_its_widget_frame() {
        let origin = Url::parse("http://127.0.0.1:48925").unwrap();
        let shell = origin.join(SHELL_PATH).unwrap();
        let frame = Url::parse("https://verboo.quackback.io/widget?locale=en").unwrap();
        assert!(local_path(&shell, SHELL_PATH, &origin));
        assert!(widget_frame(&frame));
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
            "tauri://localhost/support-chat.html",
            "http://127.0.0.1:1430/support-chat.html",
            "http://127.0.0.1:48925/support-chat.html?token=fixture",
        ] {
            assert!(!local_path(&Url::parse(url).unwrap(), SHELL_PATH, &origin));
        }
    }

    #[test]
    fn ignores_events_outside_the_owned_support_shell_and_caps_badge_counts() {
        let operation = "2481bbd6-fef7-4c91-9e9c-7bc67ad3a945";
        let shell = |source: &str, suffix: &str| {
            Url::parse(&format!("{source}{EVENT_PATH}{operation}/{suffix}")).unwrap()
        };
        let app = "http://127.0.0.1:48925";
        let origin = Url::parse(app).unwrap();
        assert_eq!(
            shell_event(&shell(app, "activity/2/1"), operation, &origin),
            Some(SupportEvent::Activity {
                unread: Some(2),
                reply: true
            })
        );
        assert_eq!(
            shell_event(&shell(app, "activity/1000/1"), operation, &origin),
            None
        );
        assert_eq!(
            shell_event(&shell(app, "activity/-/1"), "another-operation", &origin),
            None
        );
        assert_eq!(
            shell_event(
                &shell("https://verboo.quackback.io", "activity/-/1"),
                operation,
                &origin
            ),
            None
        );
        assert_eq!(
            shell_event(&shell(app, "hide?token=fixture"), operation, &origin),
            None
        );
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
