//! The floating bar: a small window of this application over every other one.
//!
//! The page inside it is local and knows nothing about conversations. It relays
//! what the user writes to the main window, which owns the conversation, and
//! shows what the main window sends back.

use crate::{
    computer_balloon,
    floating_window::{fit, later, script, FloatingWindow},
    owned_main_view, HostState,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};
use tauri::{webview::Color, AppHandle, Manager, PhysicalPosition, State, Theme, Webview, WebviewWindow};

const LABEL: &str = "computer-bar";
const WIDTH: f64 = 380.0;
const HEIGHT: f64 = 44.0;
/// Room for a short text over the field.
const MAX_HEIGHT: f64 = 132.0;
const WINDOW: FloatingWindow = FloatingWindow { label: LABEL, width: WIDTH, height: HEIGHT, keyboard: true, radius: 14.0, background: None };
/// Distance between the bar and the bottom of the work area.
const MARGIN: f64 = 72.0;
/// A new bar appears after this time even if nothing told its page what to show.
const DRAWING: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(crate) struct Bar {
    /// Whether the open bar grows towards the bottom of the screen. It is decided
    /// while the bar has its smallest height, so that closing an answer undoes the
    /// movement that opening it caused.
    grows_down: AtomicBool,
    /// The bar was built and waits for its page before it appears.
    drawing: AtomicBool,
}

/// The surface of the page in each theme, seen where the page did not draw yet.
fn surface(dark: bool) -> Color {
    if dark { Color(0x15, 0x15, 0x17, 0xff) } else { Color(0xff, 0xff, 0xff, 0xff) }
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
    open(app, true);
}

/// Opens the bar; `closes` hides it when the user already writes in it.
pub(crate) fn open(app: &AppHandle, closes: bool) {
    later(app, move |handle| {
        let Some(bar) = handle.get_webview_window(LABEL) else {
            build(&handle);
            return;
        };
        if handle.state::<Bar>().drawing.load(Ordering::SeqCst) {
            return;
        }
        if bar.is_visible().unwrap_or(false) && bar.is_focused().unwrap_or(false) {
            // The page takes its text off first, so that it does not come back with the bar.
            if closes && bar.eval("window.dispatchEvent(new Event('verboo-computer-bar-close'))").is_err() {
                let _ = bar.hide();
            }
            return;
        }
        show(&handle, &bar);
    });
}

/// Builds the bar, which appears once its page has the theme and the texts of the application.
fn build(app: &AppHandle) {
    let dark = app.get_webview_window("main").is_some_and(|main| matches!(main.theme(), Ok(Theme::Dark)));
    let Ok(bar) = (FloatingWindow { background: Some(surface(dark)), ..WINDOW }).build(app) else {
        eprintln!("Verboo Code: computer_bar_unavailable");
        return;
    };
    place(app, &bar);
    app.state::<Bar>().drawing.store(true, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(DRAWING);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || drawn(&handle));
    });
}

/// Shows a new bar. Called on the main thread.
fn drawn(app: &AppHandle) {
    if !app.state::<Bar>().drawing.swap(false, Ordering::SeqCst) {
        return;
    }
    if let Some(bar) = app.get_webview_window(LABEL) {
        show(app, &bar);
    }
}

/// Brings the bar to the front with the keyboard. Called on the main thread.
fn show(app: &AppHandle, bar: &WebviewWindow) {
    // A monitor that was unplugged takes the position of the bar with it.
    if !matches!(bar.current_monitor(), Ok(Some(_))) {
        place(app, bar);
    }
    #[cfg(target_os = "macos")]
    if let Ok(window) = bar.ns_window() {
        unsafe { verboo_computer_use::show_panel(window) };
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bar.show();
        let _ = bar.set_focus();
        // Windows gives the keyboard to the window, and the page in it gets it only from here.
        #[cfg(windows)]
        let _ = AsRef::<Webview>::as_ref(bar).set_focus();
    }
    #[cfg(target_os = "linux")]
    if !verboo_computer_use::shares_screens() {
        take_keyboard(bar.clone());
    }
    let _ = bar.eval("window.dispatchEvent(new Event('verboo-computer-bar-open'))");
    tell_main(app, &json!({ "type": "opened" }));
    crate::computer_use::ask_missing(app);
}

#[cfg(target_os = "linux")]
pub(crate) fn exists(app: &AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some()
}

/// X11 window managers leave the keyboard where it was when a shortcut opens a window.
#[cfg(target_os = "linux")]
fn take_keyboard(bar: WebviewWindow) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    std::thread::spawn(move || {
        let id = bar.window_handle().ok().and_then(|handle| match handle.as_raw() {
            RawWindowHandle::Xlib(window) => u32::try_from(window.window).ok(),
            _ => None,
        });
        if let Some(id) = id {
            verboo_computer_use::take_keyboard(id);
        }
    });
}

pub(crate) fn hide(app: &AppHandle) {
    app.state::<Bar>().drawing.store(false, Ordering::SeqCst);
    if let Some(bar) = app.get_webview_window(LABEL) {
        let _ = bar.hide();
    }
}

/// Takes an open bar off a shared screen and tells whether it was open.
#[cfg(target_os = "linux")]
pub(crate) fn leave(app: &AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some_and(|bar| bar.is_visible().unwrap_or(false) && bar.hide().is_ok())
}

/// Brings the bar back without opening it anew.
#[cfg(target_os = "linux")]
pub(crate) fn come_back(app: &AppHandle) {
    if let Some(bar) = app.get_webview_window(LABEL) {
        let _ = bar.show();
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
    // Only the page: behind its rounded corners the window stays clear.
    let _ = AsRef::<Webview>::as_ref(&bar).set_background_color(Some(surface(view["dark"] == true)));
    bar.eval(script).map_err(|_| "computer_bar_unavailable".into())
}

/// What the user can do in the bar.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(crate) enum Message {
    Ready,
    /// The page has its theme and its texts for the first time.
    Drawn,
    Submit { text: String },
    Stop,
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
        Message::Drawn => {
            drawn(app);
            return Ok(());
        }
        Message::Submit { text } if !text.trim().is_empty() && text.len() <= 16 * 1024 => {
            computer_balloon::hide(app);
            json!({ "type": "submit", "text": text })
        }
        Message::Submit { .. } => return Err("computer_bar_text_invalid".into()),
        Message::Stop => {
            computer_balloon::leave(app);
            json!({ "type": "stop" })
        }
        Message::Hide => {
            hide(app);
            return Ok(());
        }
    };
    tell_main(app, &relayed);
    Ok(())
}

fn in_upper_half(top: i32, height: u32, screen_top: i32, screen_height: u32) -> bool {
    (top - screen_top) * 2 + (height as i32) < screen_height as i32
}

/// Follows the height of the page and answers whether the bar grows downwards.
#[tauri::command]
pub(crate) fn computer_bar_resize(window: WebviewWindow, state: State<'_, Bar>, height: f64) -> Result<bool, String> {
    owned_bar(&window)?;
    if !height.is_finite() {
        return Err("computer_bar_height_invalid".into());
    }
    let height = height.clamp(HEIGHT, MAX_HEIGHT);
    let failed = |_| "computer_bar_unavailable".to_string();
    let scale = window.scale_factor().map_err(failed)?;
    let (size, at) = (window.inner_size().map_err(failed)?, window.outer_position().map_err(failed)?);
    if size.height as i32 <= (HEIGHT * scale).round() as i32 {
        let monitor = window.current_monitor().map_err(failed)?;
        state.grows_down.store(monitor.is_some_and(|monitor| in_upper_half(at.y, size.height, monitor.position().y, monitor.size().height)), Ordering::SeqCst);
    }
    let down = state.grows_down.load(Ordering::SeqCst);
    let change = (height * scale).round() as i32 - size.height as i32;
    if change != 0 {
        fit(&window, WIDTH, height).map_err(failed)?;
        if !down {
            window.set_position(PhysicalPosition::new(at.x, at.y - change)).map_err(failed)?;
        }
    }
    Ok(down)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grows_away_from_the_nearest_edge_of_its_screen() {
        assert!(in_upper_half(100, 44, 0, 900));
        assert!(!in_upper_half(772, 44, 0, 900));
        // A screen above the main one has negative positions.
        assert!(in_upper_half(-1000, 44, -1080, 1080));
        assert!(!in_upper_half(-200, 44, -1080, 1080));
    }
}
