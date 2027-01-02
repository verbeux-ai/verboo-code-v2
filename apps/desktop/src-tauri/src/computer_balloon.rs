//! The pointer of the agent and the balloon beside it, in which the agent tells
//! what it does and asks for what only the user can do. Neither takes clicks or keys.
//!
//! A Wayland desktop does not let an application place a window. The agent uses
//! the pointer of the user there, and the bar shows these texts.

use crate::floating_window::{fit, later, script, FloatingWindow};
use serde_json::json;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, MutexGuard,
    },
    thread,
    time::Duration,
};
use tauri::{webview::Color, AppHandle, Manager, WebviewWindow};
use verboo_computer_use as computer;

const WINDOW: FloatingWindow = FloatingWindow {
    label: "computer-balloon",
    width: 120.0,
    height: 34.0,
    keyboard: false,
    radius: 12.0,
    background: Some(Color(0x15, 0x15, 0x17, 0xff)),
};
/// Distance between the tip of the pointer and the balloon, which leaves the arrow free.
const GAP: f64 = 20.0;
const LARGEST: (f64, f64) = (300.0, 120.0);
/// Longer texts belong to the conversation.
const LONGEST: usize = 240;
/// A question stays until the user had time to answer it.
const QUESTION: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Spoken {
    text: String,
    /// The agent waits for the user.
    asks: bool,
    at: Option<(f64, f64)>,
    /// Size that the page measured for this text; none until it did.
    size: Option<(f64, f64)>,
    /// Changes with every text, so that the size of an earlier one is not used.
    words: u64,
    /// Tells a delayed end whether something was said meanwhile.
    turn: u64,
}

#[derive(Default)]
pub(crate) struct Balloon {
    spoken: Mutex<Spoken>,
    /// The agent uses the computer, and its pointer stays on the screen between two actions.
    pointing: AtomicBool,
    /// A movement waits for the main thread, which then uses the newest position.
    moving: AtomicBool,
}

impl Balloon {
    fn spoken(&self) -> MutexGuard<'_, Spoken> {
        self.spoken.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Whether this desktop shows balloons.
pub(crate) fn available() -> bool {
    !computer::shares_screens()
}

/// Shows a short text beside the pointer until something else is said or it is hidden.
pub(crate) fn say(app: &AppHandle, text: &str, asks: bool) {
    let text: String = text.trim().chars().take(LONGEST).collect();
    if !available() {
        return;
    }
    if text.is_empty() {
        hide(app);
        return;
    }
    {
        let balloon = app.state::<Balloon>();
        let mut spoken = balloon.spoken();
        spoken.turn += 1;
        spoken.at = computer::pointer().or(spoken.at);
        if spoken.text == text && spoken.asks == asks && spoken.size.is_some() {
            return;
        }
        spoken.words += 1;
        (spoken.text, spoken.asks, spoken.size) = (text, asks, None);
    }
    later(app, |app| {
        point(&app);
        if app.get_webview_window(WINDOW.label).is_none() && WINDOW.build(&app).is_err() {
            eprintln!("Verboo Code: computer_balloon_unavailable");
            return;
        }
        present(&app);
    });
}

/// Draws the pointer where the agent has it. Called on the main thread.
fn point(app: &AppHandle) {
    let balloon = app.state::<Balloon>();
    let at = balloon.spoken().at;
    let Some(at) = at.filter(|_| available() && (balloon.pointing.load(Ordering::SeqCst) || !balloon.spoken().text.is_empty())) else { return };
    if let Some(screen) = screen_at(app, at) {
        computer::show_pointer(at.0, at.1, screen.scale);
    }
}

/// Gives the page the text. The page answers with the size that the text needs.
fn present(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW.label) else { return };
    let message = {
        let balloon = app.state::<Balloon>();
        let spoken = balloon.spoken();
        if spoken.text.is_empty() {
            return;
        }
        json!({ "text": spoken.text, "asks": spoken.asks, "words": spoken.words })
    };
    if let Some(script) = script("verboo-computer-balloon", &message) {
        let _ = window.eval(script);
    }
}

/// The last words of a turn. They leave when the user had time to read them, and the pointer with them.
pub(crate) fn conclude(app: &AppHandle, text: &str) {
    say(app, text, false);
    app.state::<Balloon>().pointing.store(false, Ordering::SeqCst);
    let turn = app.state::<Balloon>().spoken().turn;
    let app = app.clone();
    let time = reading_time(text);
    thread::spawn(move || {
        thread::sleep(time);
        let newest = app.state::<Balloon>().spoken().turn == turn;
        if newest {
            hide(&app);
        }
    });
}

fn reading_time(text: &str) -> Duration {
    if text.trim_end().ends_with(['?', '？']) {
        return QUESTION;
    }
    Duration::from_millis(3000 + 60 * text.chars().take(LONGEST).count() as u64)
}

/// The agent ended its use of the computer. Words that the user still reads keep the pointer.
pub(crate) fn finish(app: &AppHandle) {
    let balloon = app.state::<Balloon>();
    balloon.pointing.store(false, Ordering::SeqCst);
    let silent = balloon.spoken().text.is_empty();
    if silent {
        hide(app);
    }
}

/// Takes the words and the pointer away at once.
pub(crate) fn leave(app: &AppHandle) {
    app.state::<Balloon>().pointing.store(false, Ordering::SeqCst);
    hide(app);
}

/// Takes the words away, and the pointer when the agent does not use the computer.
pub(crate) fn hide(app: &AppHandle) {
    {
        let balloon = app.state::<Balloon>();
        let mut spoken = balloon.spoken();
        *spoken = Spoken { words: spoken.words + 1, turn: spoken.turn + 1, at: spoken.at, ..Spoken::default() };
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Something may have been said since.
        if handle.state::<Balloon>().spoken().text.is_empty() {
            if let Some(window) = handle.get_webview_window(WINDOW.label) {
                show(&window, false);
            }
            if !handle.state::<Balloon>().pointing.load(Ordering::SeqCst) {
                computer::hide_pointer();
                computer::forget_pointer();
            }
        }
    });
}

/// Draws the pointer on its way and keeps the balloon beside it.
pub(crate) fn follow(app: &AppHandle, x: f64, y: f64) {
    let balloon = app.state::<Balloon>();
    balloon.pointing.store(true, Ordering::SeqCst);
    balloon.spoken().at = Some((x, y));
    if !available() || balloon.moving.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    let asked = app.run_on_main_thread(move || {
        handle.state::<Balloon>().moving.store(false, Ordering::SeqCst);
        point(&handle);
        place(&handle);
    });
    if asked.is_err() {
        balloon.moving.store(false, Ordering::SeqCst);
    }
}

/// Takes the pointer and the balloon out of a picture where the system cannot
/// leave them out, and brings them back. Called on the thread of an operation.
#[cfg(target_os = "linux")]
pub(crate) fn keep_out_of_picture(app: &AppHandle, out: bool) {
    /// The desktop draws what was below them a moment later.
    const LEAVING: Duration = Duration::from_millis(60);
    let shown = {
        let balloon = app.state::<Balloon>();
        let words = balloon.spoken().size.is_some();
        available() && (words || balloon.pointing.load(Ordering::SeqCst))
    };
    if !shown {
        return;
    }
    let (done, changed) = std::sync::mpsc::channel();
    let handle = app.clone();
    let asked = app.run_on_main_thread(move || {
        if out {
            computer::hide_pointer();
            if let Some(window) = handle.get_webview_window(WINDOW.label) {
                show(&window, false);
            }
        } else {
            point(&handle);
            place(&handle);
        }
        let _ = done.send(());
    });
    if asked.is_ok() && changed.recv_timeout(Duration::from_secs(2)).is_ok() && out {
        thread::sleep(LEAVING);
    }
}

/// Shows or hides the window without taking the keyboard from the application in front.
fn show(window: &WebviewWindow, visible: bool) {
    #[cfg(target_os = "macos")]
    if visible {
        if let Ok(window) = window.ns_window() {
            unsafe { computer::show_quietly(window) };
        }
    } else {
        let _ = window.hide();
    }
    #[cfg(windows)]
    if let Ok(window) = window.hwnd() {
        computer::show_quietly(window.0 as isize, visible);
    }
    #[cfg(target_os = "linux")]
    {
        let _ = if visible { window.show().and_then(|()| window.set_ignore_cursor_events(true)) } else { window.hide() };
    }
}

/// Puts the window where the text belongs and shows it. Called on the main thread.
fn place(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW.label) else { return };
    let (at, size) = {
        let balloon = app.state::<Balloon>();
        let spoken = balloon.spoken();
        let (Some(at), Some(size)) = (spoken.at, spoken.size) else { return };
        (at, size)
    };
    let Some(screen) = screen_at(app, at) else { return };
    let (x, y) = beside(at, size, &screen);
    #[cfg(target_os = "macos")]
    let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    #[cfg(not(target_os = "macos"))]
    let _ = window.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
    if !window.is_visible().unwrap_or(false) {
        show(&window, true);
    }
}

/// A screen in the coordinates of the pointer: points on macOS, pixels elsewhere.
struct Screen {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    /// Coordinates for each unit of the page.
    scale: f64,
}

fn screen_at(app: &AppHandle, (x, y): (f64, f64)) -> Option<Screen> {
    let screens = app.available_monitors().ok()?.into_iter().map(|monitor| {
        let scale = monitor.scale_factor();
        let (at, size) = (monitor.position(), monitor.size());
        let unit = if cfg!(target_os = "macos") { scale } else { 1.0 };
        let (left, top) = (f64::from(at.x) / unit, f64::from(at.y) / unit);
        Screen { left, top, right: left + f64::from(size.width) / unit, bottom: top + f64::from(size.height) / unit, scale: scale / unit }
    });
    let screens: Vec<Screen> = screens.collect();
    let holds = |screen: &Screen| x >= screen.left && x < screen.right && y >= screen.top && y < screen.bottom;
    let index = screens.iter().position(holds).unwrap_or(0);
    screens.into_iter().nth(index)
}

/// Below and to the right of the pointer, or on the other side where the screen ends.
fn beside((x, y): (f64, f64), (width, height): (f64, f64), screen: &Screen) -> (f64, f64) {
    let (width, height, gap) = (width * screen.scale, height * screen.scale, GAP * screen.scale);
    let side = |at: f64, size: f64, start: f64, end: f64| {
        let place = if at + gap + size <= end { at + gap } else { at - gap / 2.0 - size };
        place.max(start).min((end - size).max(start))
    };
    (side(x, width, screen.left, screen.right), side(y, height, screen.top, screen.bottom))
}

/// The page is ready, or it measured a text.
#[tauri::command]
pub(crate) fn computer_balloon_fit(window: WebviewWindow, size: Option<(f64, f64, u64)>) -> Result<(), String> {
    if window.label() != WINDOW.label {
        return Err("desktop_access_denied".into());
    }
    let app = window.app_handle();
    let Some((width, height, words)) = size else {
        present(app);
        return Ok(());
    };
    if !width.is_finite() || !height.is_finite() {
        return Err("computer_balloon_size_invalid".into());
    }
    let size = (width.clamp(WINDOW.height, LARGEST.0).ceil(), height.clamp(WINDOW.height, LARGEST.1).ceil());
    {
        let balloon = app.state::<Balloon>();
        let mut spoken = balloon.spoken();
        if spoken.text.is_empty() || spoken.words != words {
            return Ok(());
        }
        spoken.size = Some(size);
    }
    fit(&window, size.0, size.1).map_err(|_| "computer_balloon_unavailable".to_string())?;
    place(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Screen = Screen { left: 0.0, top: 0.0, right: 1000.0, bottom: 800.0, scale: 1.0 };

    #[test]
    fn stays_beside_the_pointer_and_on_its_screen() {
        assert_eq!(beside((100.0, 100.0), (200.0, 40.0), &SCREEN), (120.0, 120.0));
        assert_eq!(beside((950.0, 790.0), (200.0, 40.0), &SCREEN), (740.0, 740.0));
        // A large scale enlarges the balloon and its distance.
        let fine = Screen { scale: 2.0, ..SCREEN };
        assert_eq!(beside((100.0, 100.0), (200.0, 40.0), &fine), (140.0, 140.0));
        // A screen to the left of the main one has negative positions.
        let left = Screen { left: -1000.0, right: 0.0, ..SCREEN };
        assert_eq!(beside((-50.0, 10.0), (200.0, 40.0), &left), (-260.0, 30.0));
        assert_eq!(beside((-995.0, 10.0), (1200.0, 40.0), &left).0, -1000.0);
    }

    #[test]
    fn leaves_time_to_read_and_more_time_to_answer() {
        assert!(reading_time("Pronto, salvei a nota.") < Duration::from_secs(5));
        assert!(reading_time(&"a".repeat(1000)) < Duration::from_secs(20));
        assert_eq!(reading_time("Posso enviar? "), QUESTION);
    }
}
