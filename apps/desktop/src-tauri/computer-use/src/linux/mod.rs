//! Linux: X11 sessions.
mod applications;
mod keys;
mod x11;

use crate::engine::Desktop;

/// Connects to the desktop of the session, or none when it offers no way to control it.
pub(crate) fn desktop() -> Option<Box<dyn Desktop>> {
    x11::X11::open().map(|desktop| Box::new(desktop) as Box<dyn Desktop>)
}
