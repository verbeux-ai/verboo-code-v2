//! Wayland desktops, which share whole screens and tell nothing about windows.
//!
//! The desktop asks the user for the screen, shows a sign while it is shared and
//! lets the user end it there, which is how the agent is stopped: a program
//! cannot watch the keyboard. Nothing tells where the windows of this application
//! are, so they leave the screen while the agent acts.

use crate::{computer_bar, computer_use::ComputerUse};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use verboo_computer_use as computer;

/// The desktop draws the screen without the windows a moment later.
const LEAVING: Duration = Duration::from_millis(350);

#[derive(Default)]
pub(crate) struct SharedScreen {
    asking: AtomicBool,
    /// The main window and the bar that left the screen for the agent.
    main_left: AtomicBool,
    bar_left: AtomicBool,
    shortcut: Mutex<Option<computer::Listening>>,
}

/// Called once, before anything asks for the screen.
pub(crate) fn prepare(app: &AppHandle) {
    let Ok(data) = app.path().app_data_dir() else { return };
    let handle = app.clone();
    computer::prepare(data.join("computer-use-screen"), Box::new(move || {
        handle.state::<ComputerUse>().cancel_all();
        computer_bar::tell_main(&handle, &serde_json::json!({ "type": "stop" }));
        come_back(&handle);
    }));
}

/// Shows the question of the desktop when the user has not answered it yet.
pub(crate) fn ask(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let screen = app.state::<SharedScreen>();
        if computer::access().capture || screen.asking.swap(true, Ordering::SeqCst) {
            return;
        }
        computer::request_access();
        screen.asking.store(false, Ordering::SeqCst);
        computer_bar::tell_main(&app, &serde_json::json!({ "type": "access" }));
        // The sign of the desktop stays away until the agent uses the screen.
        computer::release();
    });
}

/// Takes the windows of this application off the screen. Called on the thread of an operation.
pub(crate) fn leave(app: &AppHandle) {
    let screen = app.state::<SharedScreen>();
    let bar = computer_bar::leave(app);
    let main = app.get_window("main").is_some_and(|main| {
        main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(false) && main.hide().is_ok()
    });
    screen.bar_left.fetch_or(bar, Ordering::SeqCst);
    screen.main_left.fetch_or(main, Ordering::SeqCst);
    if bar || main {
        thread::sleep(LEAVING);
    }
}

/// Shows the bar alone, which tells what the user has to do. The main window
/// stays away from the applications.
pub(crate) fn ask_in_bar(app: &AppHandle) {
    // The picture that the wait compares with already holds the bar and its text.
    let drawn = if computer_bar::exists(app) { LEAVING * 3 } else { LEAVING * 8 };
    computer_bar::open(app, false);
    thread::sleep(drawn);
}

/// Brings back the windows that left for the agent.
pub(crate) fn come_back(app: &AppHandle) {
    let screen = app.state::<SharedScreen>();
    if screen.main_left.swap(false, Ordering::SeqCst) {
        if let Some(main) = app.get_window("main") {
            let _ = main.show();
            // Showing the window also shows its menu.
            let _ = main.hide_menu();
        }
    }
    if screen.bar_left.swap(false, Ordering::SeqCst) {
        computer_bar::come_back(app);
    }
}

/// Lets the desktop call the bar with a combination of keys, where it offers
/// that. The desktop asks the user and may assign another combination.
pub(crate) fn listen(app: &AppHandle, shortcut: Option<&str>) {
    let screen = app.state::<SharedScreen>();
    let mut current = screen.shortcut.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    // The earlier one ends before the next one starts.
    *current = None;
    let Some(shortcut) = shortcut else { return };
    let handle = app.clone();
    *current = Some(computer::listen("Verboo Code", shortcut, Box::new(move || computer_bar::toggle(&handle))));
}
