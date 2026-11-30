//! Isolated JavaScript execution inside the sidebar's WebView2 controller.

use super::{
    parse_guest_reply, wait_reply, GuestFence, GuestReply, GuestValue, Page, GUEST_SCRIPT,
    GUEST_WORLD, UNKNOWN,
};
use tauri::Webview;
use tokio::sync::oneshot;
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2,
};
use windows_core::{HSTRING, PCWSTR};

pub(super) async fn prepare_guest(guest: &Webview, page: Page) -> Result<(), String> {
    let profile = page
        .lock()
        .map_err(|_| "browser_profile_storage_unavailable")?
        .profile
        .clone();
    if let Some(directory) = profile {
        crate::browser_profile::verify_guest_storage(guest, directory).await?;
    }
    devtools(
        guest,
        "Page.addScriptToEvaluateOnNewDocument",
        serde_json::json!({
            "source": format!("if (window === window.top) {{ {GUEST_SCRIPT} }}"),
            "worldName": GUEST_WORLD,
        }),
        None,
    )
    .await?;
    Ok(())
}

pub(super) async fn evaluate_guest(
    guest: Webview,
    fence: GuestFence,
    script: String,
) -> Result<GuestValue, String> {
    let tree = devtools(&guest, "Page.getFrameTree", serde_json::json!({}), None).await?;
    let frame = tree
        .pointer("/frameTree/frame/id")
        .and_then(GuestValue::as_str)
        .ok_or(UNKNOWN)?;
    let world = devtools(
        &guest,
        "Page.createIsolatedWorld",
        serde_json::json!({
            "frameId": frame, "worldName": GUEST_WORLD,
        }),
        None,
    )
    .await?;
    let context = world
        .get("executionContextId")
        .and_then(GuestValue::as_i64)
        .ok_or(UNKNOWN)?;
    let response = devtools(
        &guest,
        "Runtime.evaluate",
        serde_json::json!({
            "expression": script, "contextId": context, "returnByValue": true,
        }),
        Some(fence),
    )
    .await?;
    if response.get("dispatched").and_then(GuestValue::as_bool) == Some(false) {
        return Ok(response);
    }
    if response.get("exceptionDetails").is_some() {
        return Err(UNKNOWN.into());
    }
    let value = response
        .pointer("/result/value")
        .and_then(GuestValue::as_str)
        .ok_or(UNKNOWN)?;
    parse_guest_reply(value).map_err(str::to_string)
}

async fn devtools(
    guest: &Webview,
    method: &str,
    params: GuestValue,
    fence: Option<GuestFence>,
) -> Result<GuestValue, String> {
    let method = HSTRING::from(method);
    let params = HSTRING::from(params.to_string());
    let (send, receive) = oneshot::channel();
    guest
        .with_webview(move |platform| {
            let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
                let _ = send.send(Err(UNKNOWN));
                return;
            };
            let mut send = Some(send);
            let mut evaluate = || {
                if let Some(send) = send.take() {
                    dispatch(&core, &method, &params, send);
                }
            };
            if let Some(fence) = fence {
                if let (Err(blocked), Some(send)) = (fence.dispatch(evaluate), send) {
                    let _ = send.send(Ok(blocked));
                }
            } else {
                evaluate();
            }
        })
        .map_err(|_| UNKNOWN)?;
    wait_reply(receive).await
}

fn dispatch(
    core: &ICoreWebView2,
    method: &HSTRING,
    params: &HSTRING,
    send: oneshot::Sender<GuestReply>,
) {
    let callback =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            let reply = result.map_err(|_| UNKNOWN).and_then(|()| {
                if json.len() > 2 * super::MAX_GUEST_REPLY + 1024 {
                    return Err(UNKNOWN);
                }
                serde_json::from_str(&json).map_err(|_| UNKNOWN)
            });
            let _ = send.send(reply);
            Ok(())
        }));
    // If COM rejects the call synchronously it drops the callback, closing the reply channel.
    let _ = unsafe {
        core.CallDevToolsProtocolMethod(PCWSTR(method.as_ptr()), PCWSTR(params.as_ptr()), &callback)
    };
}

pub(super) async fn snapshot(guest: &Webview, fence: GuestFence) -> Result<Vec<u8>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let response = devtools(
        guest,
        "Page.captureScreenshot",
        serde_json::json!({ "format": "png", "fromSurface": true, "captureBeyondViewport": false }),
        Some(fence),
    ).await?;
    let image = response["data"].as_str().ok_or("sidebar_area_capture_failed")?;
    STANDARD.decode(image).map_err(|_| "sidebar_area_capture_failed".into())
}
