//! A combination of keys that a Wayland desktop hands to this application.
use super::wayland::next;
use ashpd::{
    desktop::global_shortcuts::{GlobalShortcuts, NewShortcut},
    zbus::block_on,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};

/// Ends with its value.
pub struct Listening(Arc<AtomicBool>);

impl Drop for Listening {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// Whether the desktop can hand over combinations of keys.
pub(crate) fn listens() -> bool {
    static LISTENS: OnceLock<bool> = OnceLock::new();
    *LISTENS.get_or_init(|| block_on(GlobalShortcuts::new()).is_ok_and(|desktop| desktop.version() > 0))
}

/// Writes a combination such as `ctrl+space` the way desktops read it.
fn trigger(shortcut: &str) -> String {
    let part = |key: &str| if matches!(key, "ctrl" | "alt" | "shift") { key.to_uppercase() } else { key.to_owned() };
    shortcut.split('+').map(part).collect::<Vec<_>>().join("+")
}

pub(crate) fn listen(description: &str, shortcut: &str, pressed: Box<dyn Fn() + Send>) -> Listening {
    let ended = Arc::new(AtomicBool::new(false));
    let (description, trigger, over) = (description.to_owned(), trigger(shortcut), ended.clone());
    std::thread::spawn(move || {
        if !listens() {
            return;
        }
        let bound = block_on(async {
            let desktop = GlobalShortcuts::new().await?;
            let activated = desktop.receive_activated().await?;
            let session = desktop.create_session(Default::default()).await?;
            let wanted = NewShortcut::new("open-bar", description).preferred_trigger(trigger.as_str());
            desktop.bind_shortcuts(&session, &[wanted], None, Default::default()).await?.response()?;
            Ok::<_, ashpd::Error>((session, activated))
        });
        let Ok((session, activated)) = bound else {
            eprintln!("Verboo Code: computer_use_shortcut_unavailable");
            return;
        };
        let mut activated = Box::pin(activated);
        while !over.load(Ordering::SeqCst) {
            if next(&mut activated, Duration::from_secs(1)).is_some() {
                pressed();
            }
        }
        let _ = block_on(session.close());
    });
    Listening(ended)
}

#[cfg(test)]
mod tests {
    #[test]
    fn writes_combinations_as_desktops_read_them() {
        assert_eq!(super::trigger("ctrl+space"), "CTRL+space");
        assert_eq!(super::trigger("ctrl+shift+space"), "CTRL+SHIFT+space");
    }
}
