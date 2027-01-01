//! The floating bar: a small window of this application over every other one.
//!
//! The page inside it is local and knows nothing about conversations. It relays
//! what the user writes or decides to the main window, which owns the
//! conversation, and shows what the main window sends back.

use crate::{owned_main_view, HostState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::{mpsc, Arc},
    time::Duration,
};
use tauri::{
    ipc::CapabilityBuilder, webview::NewWindowResponse, AppHandle, LogicalSize, Manager, PhysicalPosition, State, Webview,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const LABEL: &str = "computer-bar";
const WIDTH: f64 = 560.0;
const HEIGHT: f64 = 56.0;
const MAX_HEIGHT: f64 = 340.0;
/// Distance between the bar and the bottom of the work area.
const MARGIN: f64 = 72.0;

fn script(event: &str, message: &Value) -> Option<String> {
    let payload = serde_json::to_string(&message.to_string()).ok()?;
    Some(format!("window.dispatchEvent(new CustomEvent('{event}', {{ detail: JSON.parse({payload}) }}));"))
}

/// Sends an event to the main window, and only to the document of this application.
pub(crate) fn tell_main(app: &AppHandle, message: &Value) {
    let host = app.state::<Arc<HostState>>();
    let Some(window) = app.get_webview("main") else { return };
    let (Ok(()), Some(origin)) = (owned_main_view(&window, &host), host.origin.get()) else { return };
    let Ok(origin) = serde_json::to_string(&origin.ascii_serialization()) else { return };
    if let Some(script) = script("verboo-computer-use", message) {
        let _ = window.eval(format!("if (location.origin === {origin}) {script}"));
    }
}

fn build(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let capability = CapabilityBuilder::new("computer-bar")
        .local(true)
        .window(LABEL)
        .permission("computer-bar")
        .permission("core:window:allow-start-dragging");
    app.add_capability(capability)?;
    let bar = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("computer-bar.html".into()))
        .title("Verboo Code")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        // Windows captures the screen, and the bar is not part of the application below it.
        .content_protected(cfg!(windows))
        .on_navigation(|url| {
            let local = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
            local && url.path() == "/computer-bar.html"
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    crate::menu::hide_window_bar(&bar);
    #[cfg(target_os = "macos")]
    unsafe {
        verboo_computer_use::float_panel(bar.ns_window()?);
    }
    #[cfg(windows)]
    verboo_computer_use::round_corners(bar.hwnd()?.0 as isize);
    place(app, &bar);
    Ok(bar)
}

/// Puts the bar at the bottom of the monitor the user is working on.
fn place(app: &AppHandle, bar: &WebviewWindow) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let (area, scale) = (monitor.work_area(), monitor.scale_factor());
    let x = f64::from(area.position.x) + (f64::from(area.size.width) - WIDTH * scale) / 2.0;
    let y = f64::from(area.position.y) + f64::from(area.size.height) - (HEIGHT + MARGIN) * scale;
    let _ = bar.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// Opens the bar ready for typing, or closes it when it is open.
pub(crate) fn toggle(app: &AppHandle) {
    let app = app.clone();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let bar = match handle.get_webview_window(LABEL) {
            Some(bar) => bar,
            None => match build(&handle) {
                Ok(bar) => bar,
                Err(_) => {
                    eprintln!("Verboo Code: computer_bar_unavailable");
                    return;
                }
            },
        };
        if bar.is_visible().unwrap_or(false) && bar.is_focused().unwrap_or(false) {
            let _ = bar.hide();
            return;
        }
        // A monitor that was unplugged takes the position of the bar with it.
        if !matches!(bar.current_monitor(), Ok(Some(_))) {
            place(&handle, &bar);
        }
        #[cfg(target_os = "macos")]
        if let Ok(window) = bar.ns_window() {
            unsafe { verboo_computer_use::show_panel(window) };
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = bar.show();
            let _ = bar.set_focus();
        }
        let _ = bar.eval("window.dispatchEvent(new Event('verboo-computer-bar-open'))");
        tell_main(&handle, &json!({ "type": "opened" }));
    });
}

pub(crate) fn hide(app: &AppHandle) {
    if let Some(bar) = app.get_webview_window(LABEL) {
        let _ = bar.hide();
    }
}

/// Puts the bar back when an operation ended.
pub(crate) struct Aside(Option<WebviewWindow>);

impl Drop for Aside {
    fn drop(&mut self) {
        if let Some(bar) = &self.0 {
            let _ = bar.set_ignore_cursor_events(false);
        }
    }
}

/// Lets clicks through the bar and gives the keyboard back before the agent acts.
/// Called on the thread of an operation; it returns when the change is in effect.
pub(crate) fn step_aside(app: &AppHandle) -> Aside {
    let Some(bar) = app.get_webview_window(LABEL).filter(|bar| bar.is_visible().unwrap_or(false)) else {
        return Aside(None);
    };
    let (done, changed) = mpsc::channel();
    let inner = bar.clone();
    let asked = app.run_on_main_thread(move || {
        let _ = inner.set_ignore_cursor_events(true);
        #[cfg(target_os = "macos")]
        if let Ok(window) = inner.ns_window() {
            unsafe { verboo_computer_use::release_keyboard(window) };
        }
        let _ = done.send(());
    });
    if asked.is_ok() {
        // A busy main thread only means that the checks before the action may refuse it.
        let _ = changed.recv_timeout(Duration::from_secs(2));
    }
    Aside(Some(bar))
}

#[tauri::command]
pub(crate) fn computer_bar_toggle(window: Webview, host: State<'_, Arc<HostState>>) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    toggle(window.app_handle());
    Ok(())
}

/// Shows the state of the conversation in the bar.
#[tauri::command]
pub(crate) fn computer_bar_present(window: Webview, host: State<'_, Arc<HostState>>, view: Value) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    if view.to_string().len() > 32 * 1024 {
        return Err("computer_bar_view_too_large".into());
    }
    let Some(bar) = window.app_handle().get_webview_window(LABEL) else { return Ok(()) };
    let script = script("verboo-computer-bar", &view).ok_or("computer_bar_view_invalid")?;
    bar.eval(script).map_err(|_| "computer_bar_unavailable".into())
}

/// What the user can do in the bar.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(crate) enum Message {
    Ready,
    Submit { text: String },
    Allow { key: String },
    Reject { key: String },
    Stop,
    Show,
    Hide,
}

fn owned_bar(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == LABEL { Ok(()) } else { Err("desktop_access_denied".into()) }
}

#[tauri::command]
pub(crate) fn computer_bar_send(window: WebviewWindow, message: Message) -> Result<(), String> {
    owned_bar(&window)?;
    let app = window.app_handle();
    let relayed = match message {
        Message::Ready => json!({ "type": "opened" }),
        Message::Submit { text } if !text.trim().is_empty() && text.len() <= 16 * 1024 => json!({ "type": "submit", "text": text }),
        Message::Submit { .. } => return Err("computer_bar_text_invalid".into()),
        Message::Allow { key } => json!({ "type": "answer", "key": key, "allowed": true }),
        Message::Reject { key } => json!({ "type": "answer", "key": key, "allowed": false }),
        Message::Stop => json!({ "type": "stop" }),
        Message::Show => {
            if let Some(main) = app.get_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
            return Ok(());
        }
        Message::Hide => {
            hide(app);
            return Ok(());
        }
    };
    tell_main(app, &relayed);
    Ok(())
}

/// Follows the height of the page; the bar grows upwards from where it is.
#[tauri::command]
pub(crate) fn computer_bar_resize(window: WebviewWindow, height: f64) -> Result<(), String> {
    owned_bar(&window)?;
    if !height.is_finite() {
        return Err("computer_bar_height_invalid".into());
    }
    let height = height.clamp(HEIGHT, MAX_HEIGHT);
    let failed = |_| "computer_bar_unavailable".to_string();
    let scale = window.scale_factor().map_err(failed)?;
    let (size, at) = (window.inner_size().map_err(failed)?, window.outer_position().map_err(failed)?);
    let change = (height * scale).round() as i32 - size.height as i32;
    if change == 0 {
        return Ok(());
    }
    window.set_size(LogicalSize::new(WIDTH, height)).map_err(failed)?;
    window.set_position(PhysicalPosition::new(at.x, at.y - change)).map_err(failed)
}
