//! Shows a window or a screen to the agent and sends it the user's pointer and keyboard.
//!
//! Input goes to the real pointer and keyboard of the computer. An action on a
//! window therefore brings it forward, checks that it is still where the agent
//! saw it and that its application owns the position, acts, and returns a new
//! capture with a mark where the pointer acted. An action on a screen goes to
//! whatever is there, except to this product and the dialogs of the system.
//!
//! The observe, act and correct cycle, the input timing and parts of both
//! system clients are derived from MiniSkydive (Apache-2.0).

mod engine;
mod picture;
mod policy;
mod shared;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod system;
#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod system;
#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod system;
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod system {
    pub(crate) fn desktop() -> Option<Box<dyn crate::engine::Desktop>> {
        None
    }
}

use engine::Engine;
use std::sync::OnceLock;

pub use engine::{Access, Action, App, Button, Frame, Listed, Picture, Size, View, Window};

/// A stable code the Host turns into an explanation for the agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fault(pub &'static str);

pub type Result<T> = std::result::Result<T, Fault>;

fn engine() -> Result<Engine<'static>> {
    system::desktop().map(Engine::new).ok_or(Fault("desktop_unavailable"))
}

/// Whether the session of the user can be controlled at all.
pub fn supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| system::desktop().is_some())
}

/// What the system lets this process do. Only some systems ask the user.
pub fn access() -> Access {
    system::desktop().map_or(Access { capture: false, input: false }, |desktop| desktop.access())
}

/// Normal windows on screen, the front one first, and then the screens.
pub fn windows() -> Result<Vec<Listed>> {
    engine()?.listed()
}

/// Captures a window or a screen as it is now.
pub fn capture(window: &Window, stop: &dyn Fn() -> bool) -> Result<View> {
    engine()?.capture(window, stop)
}

/// Sends one input to a window or a screen and captures the effect.
pub fn act(window: &Window, action: &Action, stop: &dyn Fn() -> bool) -> Result<View> {
    engine()?.act(window, action, stop)
}

/// Finds an installed application by the name a person would use.
pub fn find_app(name: &str) -> Result<App> {
    engine()?.find(name)
}

/// Opens an application and waits for its window to come forward.
pub fn open_app(app: &App, stop: &dyn Fn() -> bool) -> Result<Window> {
    engine()?.open(app, stop)
}

/// Turns a window into one that takes the keyboard while the application behind it stays in front.
///
/// # Safety
/// `window` is a live `NSWindow`, and the caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn float_panel(window: *mut std::ffi::c_void) {
    system::float_panel(window);
}

/// Shows a floating window and gives it the keyboard without activating the product.
///
/// # Safety
/// `window` was given to [`float_panel`], and the caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn show_panel(window: *mut std::ffi::c_void) {
    system::show_panel(window);
}

/// Gives the keyboard back to the application in front and keeps the floating window on screen.
///
/// # Safety
/// `window` was given to [`float_panel`], and the caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn release_keyboard(window: *mut std::ffi::c_void) {
    system::release_keyboard(window);
}

/// Records that screen recording was allowed while this process ran. The system
/// tells that only to processes that start later.
#[cfg(target_os = "macos")]
pub fn confirm_capture() {
    system::confirm_capture();
}

/// Shows a card beside the privacy page of System Settings, from which the user
/// drags this application into the list. It answers false outside a bundle.
///
/// # Safety
/// The caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn show_guide(text: &str) -> bool {
    system::show_guide(text)
}

/// Closes the card of [`show_guide`].
///
/// # Safety
/// The caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn hide_guide() {
    system::hide_guide();
}

/// Whether the card still waits. The user can close it or System Settings.
#[cfg(target_os = "macos")]
pub fn guide_open() -> bool {
    system::guide_open()
}

/// Rounds the corners of a window without a frame, where the system supports it.
#[cfg(target_os = "windows")]
pub fn round_corners(window: isize) {
    system::round_corners(window);
}
