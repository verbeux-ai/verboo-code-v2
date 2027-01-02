//! Linux: X11 sessions directly, and Wayland sessions through the portals of the desktop.
mod applications;
mod arrow;
mod keys;
mod shortcut;
mod wayland;
mod x11;

use crate::engine::Desktop;

pub(crate) use arrow::{hide_pointer, show_pointer};
pub use shortcut::Listening;
pub(crate) use shortcut::{listen, listens};
pub(crate) use wayland::{prepare, release, request_access};
pub use x11::take_keyboard;

/// Whether the session shares whole screens and hides which windows exist. A
/// Wayland session usually offers X11 as well, which shows only old applications.
pub(crate) fn shares_screens() -> bool {
    let set = |name| std::env::var_os(name).filter(|value| !value.is_empty());
    set("WAYLAND_DISPLAY").is_some() || set("XDG_SESSION_TYPE").is_some_and(|kind| kind == "wayland")
}

/// Connects to the desktop of the session, or none when it offers no way to control it.
pub(crate) fn desktop() -> Option<Box<dyn Desktop>> {
    if shares_screens() {
        wayland::Wayland::open().map(|desktop| Box::new(desktop) as Box<dyn Desktop>)
    } else {
        x11::X11::open().map(|desktop| Box::new(desktop) as Box<dyn Desktop>)
    }
}
