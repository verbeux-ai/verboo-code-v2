//! Shows a window or a screen to the agent and sends it pointer and keyboard input.
//!
//! The agent has a pointer of its own, which this product draws, and the one of
//! the user stays where it is. macOS delivers clicks and scrolling to one
//! application. Windows and X11 only have the pointer of the user for that, and so
//! has macOS for a drag, for a pointer that rests on something, for open menus, and
//! for parts of the system such as the Dock: the pointer goes there for that moment
//! and comes back. On a Wayland desktop the agent moves the pointer of the user.
//!
//! The keyboard is the one of the computer. An action on a window therefore
//! brings it forward, checks that it is still where the agent saw it and that its
//! application owns the position, acts, and returns a new capture with a mark
//! where the pointer acted. An action on a screen goes to whatever is there,
//! except to this product and the dialogs of the system.
//!
//! The observe, act and correct cycle, the input timing and parts of both
//! system clients are derived from MiniSkydive (Apache-2.0).

mod arrow;
mod engine;
mod picture;
mod policy;
mod shared;
mod wait;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod system;
#[cfg(target_os = "windows")]
#[path = "windows/mod.rs"]
mod system;
#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod system;
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod system {
    pub(crate) fn desktop() -> Option<Box<dyn crate::engine::Desktop>> {
        None
    }
    pub(crate) fn show_pointer(_: crate::engine::Point, _: f64) {}
    pub(crate) fn hide_pointer() {}
}

use engine::{Engine, Point};
use std::sync::{Mutex, OnceLock, PoisonError};

pub use engine::{Access, Action, App, Button, Cue, Frame, Listed, Picture, Size, View, Window};
pub use wait::{Ended, Waited};

/// A stable code the Host turns into an explanation for the agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fault(pub &'static str);

pub type Result<T> = std::result::Result<T, Fault>;

/// Where the agent left its pointer; none while it does not use the computer.
static AGENT: Mutex<Option<Point>> = Mutex::new(None);

fn engine(cue: &dyn Fn(Cue)) -> Result<Engine<'_>> {
    system::desktop().map(|desktop| Engine::new(desktop, cue, &AGENT)).ok_or(Fault("desktop_unavailable"))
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
    engine(&|_| {})?.listed()
}

/// Captures a window or a screen as it is now.
pub fn capture(window: &Window, stop: &dyn Fn() -> bool, cue: &dyn Fn(Cue)) -> Result<View> {
    engine(cue)?.capture(window, stop)
}

/// Sends one input to a window or a screen and captures the effect.
pub fn act(window: &Window, action: &Action, stop: &dyn Fn() -> bool, cue: &dyn Fn(Cue)) -> Result<View> {
    engine(cue)?.act(window, action, stop)
}

/// Waits until the user did a step that was asked of them, and notices that by
/// itself. The pointer of the agent shows `at`, a position in the last capture of `window`.
/// `answered` tells that the user wrote a message instead.
pub fn wait(
    window: Option<&Window>, at: Option<&Frame>, answered: &dyn Fn() -> bool, stop: &dyn Fn() -> bool, cue: &dyn Fn(Cue),
) -> Result<Waited> {
    engine(cue)?.wait(window, at, answered, stop)
}

/// Where the pointer of the agent is in desktop coordinates. It starts at the one of the user.
pub fn pointer() -> Option<(f64, f64)> {
    let mut agent = AGENT.lock().unwrap_or_else(PoisonError::into_inner);
    if agent.is_none() {
        *agent = system::desktop()?.pointer();
    }
    agent.map(|at| (at.x, at.y))
}

/// Draws the pointer of the agent over everything, with its tip at a position in
/// desktop coordinates. It takes neither clicks nor keys. `scale` enlarges it
/// where coordinates are pixels. Called on the main thread. A Wayland desktop
/// does not let an application place a window, and nothing is drawn there.
pub fn show_pointer(x: f64, y: f64, scale: f64) {
    system::show_pointer(Point { x, y }, scale);
}

/// Removes the drawn pointer until it is shown again. Called on the main thread.
pub fn hide_pointer() {
    system::hide_pointer();
}

/// The agent ended its use of the computer. Its pointer starts at the one of the user again.
pub fn forget_pointer() {
    *AGENT.lock().unwrap_or_else(PoisonError::into_inner) = None;
}

/// Finds an installed application by the name a person would use.
pub fn find_app(name: &str) -> Result<App> {
    engine(&|_| {})?.find(name)
}

/// Opens an application and waits for its window to come forward.
pub fn open_app(app: &App, stop: &dyn Fn() -> bool) -> Result<Window> {
    engine(&|_| {})?.open(app, stop)
}

/// Keeps a window over the other applications without activating the product.
/// With `keyboard` it can receive the keys while the application behind it stays in front.
///
/// # Safety
/// `window` is a live `NSWindow`, and the caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn float_panel(window: *mut std::ffi::c_void, keyboard: bool, radius: f64) {
    system::float_panel(window, keyboard, radius);
}

/// Shows a floating window that never receives the keyboard.
///
/// # Safety
/// `window` was given to [`float_panel`], and the caller is on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn show_quietly(window: *mut std::ffi::c_void) {
    system::show_quietly(window);
}

/// Shows or hides a window over the others without giving it the keyboard.
#[cfg(target_os = "windows")]
pub fn show_quietly(window: isize, visible: bool) {
    system::show_quietly(window, visible);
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

/// Whether the desktop shares whole screens and tells nothing about windows. The
/// windows of this application are then part of what the agent sees and reaches.
pub fn shares_screens() -> bool {
    #[cfg(target_os = "linux")]
    return system::shares_screens();
    #[cfg(not(target_os = "linux"))]
    false
}

/// Whether a Wayland desktop hands combinations of keys to applications.
pub fn listens() -> bool {
    #[cfg(target_os = "linux")]
    return system::listens();
    #[cfg(not(target_os = "linux"))]
    false
}

/// Names the file that keeps the answer of the user for a shared screen, and who
/// hears that the user ended sharing in the desktop.
#[cfg(target_os = "linux")]
pub fn prepare(choice: std::path::PathBuf, interrupted: Box<dyn Fn() + Send + Sync>) {
    system::prepare(choice, interrupted);
}

/// Shows the question of the desktop and waits for the answer of the user.
#[cfg(target_os = "linux")]
pub fn request_access() -> bool {
    system::request_access()
}

#[cfg(target_os = "linux")]
pub use system::Listening;

/// Lets the desktop call `pressed` for a combination such as `ctrl+space`, until the result is dropped.
#[cfg(target_os = "linux")]
pub fn listen(description: &str, shortcut: &str, pressed: Box<dyn Fn() + Send>) -> Listening {
    system::listen(description, shortcut, pressed)
}

#[cfg(target_os = "linux")]
pub use system::take_keyboard;

/// Ends sharing until the next use.
#[cfg(target_os = "linux")]
pub fn release() {
    system::release();
}

/// Rounds the corners of a window without a frame, where the system supports it.
#[cfg(target_os = "windows")]
pub fn round_corners(window: isize) {
    system::round_corners(window);
}
