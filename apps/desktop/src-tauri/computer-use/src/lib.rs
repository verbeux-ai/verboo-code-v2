//! Shows one application window to the agent and sends it the user's pointer and keyboard.
//!
//! Input goes to the real pointer and keyboard of the computer. Every action
//! therefore brings the approved window forward, checks that it is still where
//! the agent saw it and that its application owns the position, acts, and
//! returns a new capture with a mark where the pointer acted.
//!
//! The observe, act and correct cycle, the input timing and parts of both
//! system clients are derived from MiniSkydive (Apache-2.0).

mod engine;
mod picture;
mod policy;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod system;
#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod system;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[path = "unsupported.rs"]
mod system;

pub use engine::{Access, Action, App, Button, Frame, Listed, Picture, Size, View, Window};

/// A stable code the Host turns into an explanation for the agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fault(pub &'static str);

pub type Result<T> = std::result::Result<T, Fault>;

/// Whether this build can control applications.
pub const SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "windows"));

/// Permissions the system asks the user for. Windows has none.
pub fn access() -> Access {
    engine::Desktop::access(&system::System)
}

/// Normal windows on screen, the front one first.
pub fn windows() -> Result<Vec<Listed>> {
    engine::Engine::new(system::System).listed()
}

/// Captures an approved window as it is now.
pub fn capture(window: &Window, stop: &dyn Fn() -> bool) -> Result<View> {
    engine::Engine::new(system::System).capture(window, stop)
}

/// Sends one input to an approved window and captures the effect.
pub fn act(window: &Window, action: &Action, stop: &dyn Fn() -> bool) -> Result<View> {
    engine::Engine::new(system::System).act(window, action, stop)
}

/// Finds an installed application by the name a person would use.
pub fn find_app(name: &str) -> Result<App> {
    engine::Engine::new(system::System).find(name)
}

/// Opens an application and waits for its window to come forward.
pub fn open_app(app: &App, stop: &dyn Fn() -> bool) -> Result<Window> {
    engine::Engine::new(system::System).open(app, stop)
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

/// Rounds the corners of a window without a frame, where the system supports it.
#[cfg(target_os = "windows")]
pub fn round_corners(window: isize) {
    system::round_corners(window);
}
