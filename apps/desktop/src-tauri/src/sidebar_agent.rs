//! Relay the private Host's sidebar requests to the owned main renderer.

use crate::{host::HostEvent, owned_main_view, HostState};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State, Webview};

#[derive(Default)]
pub(crate) struct SidebarRequests(Mutex<HashMap<String, Instant>>);

fn send_event(app: &AppHandle, host: &HostState, message: &Value) -> Result<(), String> {
    let window = app
        .get_webview("main")
        .ok_or("sidebar_window_unavailable")?;
    owned_main_view(&window, host)?;
    let origin = host.origin.get().ok_or("sidebar_host_unavailable")?;
    let origin = serde_json::to_string(&origin.ascii_serialization())
        .map_err(|_| "sidebar_host_unavailable")?;
    let payload =
        serde_json::to_string(&message.to_string()).map_err(|_| "sidebar_request_invalid")?;
    window.eval(format!(
        "if (location.origin === {origin}) window.dispatchEvent(new CustomEvent('verboo-sidebar-agent', {{ detail: JSON.parse({payload}) }}));",
    )).map_err(|_| "sidebar_window_unavailable".into())
}

fn reply(host: &HostState, id: String, result: Value) -> Result<(), String> {
    host.process
        .lock()
        .map_err(|_| "sidebar_host_unavailable")?
        .as_mut()
        .ok_or("sidebar_host_unavailable")?
        .reply("sidebar-reply", id, result)
}

pub(crate) fn receive(app: &AppHandle, host: &HostState, event: HostEvent) {
    let requests = app.state::<SidebarRequests>();
    match event {
        HostEvent::SidebarRequest {
            id,
            session_id,
            command,
        } => {
            let message =
                json!({ "type": "request", "id": id, "sessionId": session_id, "command": command });
            let accepted = requests.0.lock().is_ok_and(|mut entries| {
                entries.retain(|_, deadline| *deadline > Instant::now());
                if entries.len() >= 24 || entries.contains_key(&id) {
                    return false;
                }
                entries.insert(id.clone(), Instant::now() + Duration::from_secs(15));
                true
            });
            if !accepted || send_event(app, host, &message).is_err() {
                if let Ok(mut entries) = requests.0.lock() {
                    entries.remove(&id);
                }
                let _ = reply(host, id, json!({ "status": "window-unavailable" }));
            }
        }
        HostEvent::SidebarCancel { id } => {
            if let Ok(mut entries) = requests.0.lock() {
                entries.remove(&id);
            }
            let _ = send_event(app, host, &json!({ "type": "cancel", "id": id }));
        }
        _ => {}
    }
}

#[tauri::command]
pub(crate) async fn sidebar_agent_reply(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    requests: State<'_, SidebarRequests>,
    id: String,
    result: Value,
) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    let limit = if result["status"] == "viewport-captured" {
        if !result["image"].as_str().is_some_and(|image| image.len() <= crate::sidebar_browser::MAX_VIEWPORT_BASE64) {
            return Err("sidebar_reply_invalid_image".into());
        }
        crate::sidebar_browser::MAX_VIEWPORT_BASE64 + 8 * 1024
    } else { 48 * 1024 };
    if result.to_string().len() > limit {
        return Err("sidebar_reply_too_large".into());
    }
    let deadline = requests
        .0
        .lock()
        .map_err(|_| "sidebar_host_unavailable")?
        .remove(&id);
    if deadline.is_some_and(|deadline| deadline > Instant::now()) {
        reply(&host, id, result)?;
    }
    Ok(())
}
