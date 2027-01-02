//! Lets the agent of a conversation see and control the computer.
//!
//! This module is the authority for the switch, which is the user's permission
//! for the whole computer: while it is off, and after it was turned off and on
//! again, earlier requests of the Host are refused. Every
//! operation runs on its own thread; the main thread never waits for one.
//! On Linux the commands of the interface also leave the main thread, because
//! they ask the desktop and may wait for its answer.

use crate::{computer_balloon, computer_bar, host::HostEvent, owned_main_view, HostState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use verboo_computer_use as computer;

/// Combinations the user can choose to open the bar. The first one is the default.
const SHORTCUTS: [&str; 4] = ["ctrl+space", "alt+space", "ctrl+shift+space", "ctrl+alt+space"];
const STOP: &str = "escape";
/// Esc returns to the applications when the agent did nothing for this long.
const RELEASE_STOP: Duration = Duration::from_secs(90);
/// The main window returns when the agent thinks for longer than this, so that
/// the user sees a question of the conversation.
#[cfg(target_os = "linux")]
const COME_BACK: Duration = Duration::from_secs(12);

#[derive(Clone, Deserialize, Serialize)]
struct Preferences {
    on: bool,
    shortcut: String,
}

impl Default for Preferences {
    fn default() -> Self {
        Self { on: false, shortcut: SHORTCUTS[0].into() }
    }
}

#[derive(Default)]
struct Switch {
    preferences: Preferences,
    /// Another program owns the chosen combination.
    shortcut_taken: bool,
}

#[derive(Default)]
pub(crate) struct ComputerUse {
    switch: Mutex<Switch>,
    /// The combination registered now. Registering waits for the main thread, so
    /// nothing that the main thread needs is locked meanwhile.
    registered: Mutex<Option<String>>,
    /// Changes whenever control is turned on or off, which ends every earlier request.
    epoch: AtomicU64,
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// There is one keyboard, and the agent has one pointer.
    desktop: Mutex<()>,
    stop_armed: AtomicBool,
    /// Counts operations, so that a delayed release of Esc notices newer ones.
    operations: AtomicU64,
    /// Counts messages of the user, which end a wait for them.
    answers: AtomicU64,
    /// The count when the last operation ended. The agent reads those messages before its next one.
    heard: AtomicU64,
}

/// What the interface shows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    supported: bool,
    on: bool,
    shortcut: String,
    /// Empty where a program cannot take a combination of keys for itself.
    shortcuts: &'static [&'static str],
    /// What stops the agent: the key `escape`, or the sign of the `desktop` for a shared screen.
    stop: &'static str,
    shortcut_taken: bool,
    capture_allowed: bool,
    input_allowed: bool,
    /// Whether the words of the agent appear beside the pointer; otherwise the bar shows them.
    balloons: bool,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Command {
    State,
    Windows { epoch: u64 },
    Find { epoch: u64, name: String },
    Open { epoch: u64, app: computer::App },
    Capture { epoch: u64, window: computer::Window },
    Act { epoch: u64, window: computer::Window, action: computer::Action },
    /// Ends when the user did the step that the words ask for.
    Wait { epoch: u64, window: Option<computer::Window>, at: Option<computer::Frame> },
}

/// A command with what the agent says about it.
#[derive(Deserialize)]
struct Request {
    #[serde(default)]
    say: String,
    #[serde(flatten)]
    command: Command,
}

impl ComputerUse {
    fn switch(&self) -> MutexGuard<'_, Switch> {
        // The fields stay usable after a panic elsewhere, and turning off must always work.
        self.switch.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn running(&self) -> MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        self.running.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn admitted(&self, epoch: u64) -> bool {
        self.switch().preferences.on && self.epoch.load(Ordering::SeqCst) == epoch
    }

    pub(crate) fn cancel_all(&self) {
        for cancelled in self.running().values() {
            cancelled.store(true, Ordering::SeqCst);
        }
    }

    fn snapshot(&self) -> Snapshot {
        let access = computer::access();
        let switch = self.switch();
        Snapshot {
            supported: computer::supported(),
            on: switch.preferences.on,
            shortcut: switch.preferences.shortcut.clone(),
            shortcuts: if computer::shares_screens() && !computer::listens() { &[] } else { &SHORTCUTS },
            stop: if computer::shares_screens() { "desktop" } else { STOP },
            shortcut_taken: switch.shortcut_taken,
            capture_allowed: access.capture,
            input_allowed: access.input,
            balloons: computer_balloon::available(),
        }
    }
}

fn preferences_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|root| root.join("computer-use.json"))
}

fn save(app: &AppHandle, preferences: &Preferences) -> Result<(), String> {
    let file = preferences_file(app).ok_or("computer_use_storage_unavailable")?;
    let text = serde_json::to_vec(preferences).map_err(|_| "computer_use_storage_unavailable")?;
    let parent = file.parent().ok_or("computer_use_storage_unavailable")?;
    std::fs::create_dir_all(parent)
        .and_then(|()| std::fs::write(&file, text))
        .map_err(|_| "computer_use_storage_unavailable".into())
}

/// Applies the saved choice when the application starts.
pub(crate) fn restore(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    {
        crate::shared_screen::prepare(app);
        // The services of the desktop may take a while to answer after a login.
        let app = app.clone();
        thread::spawn(move || apply_saved(&app));
    }
    #[cfg(not(target_os = "linux"))]
    apply_saved(app);
}

fn apply_saved(app: &AppHandle) {
    if !computer::supported() {
        return;
    }
    let saved = preferences_file(app)
        .and_then(|file| std::fs::read(file).ok())
        .and_then(|bytes| serde_json::from_slice::<Preferences>(&bytes).ok())
        .filter(|saved| SHORTCUTS.contains(&saved.shortcut.as_str()))
        .unwrap_or_default();
    app.state::<ComputerUse>().switch().preferences = saved;
    register_shortcut(app);
}

/// Keeps the global combination registered exactly while control is on.
fn register_shortcut(app: &AppHandle) {
    let control = app.state::<ComputerUse>();
    let mut registered = control.registered.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let wanted = {
        let switch = control.switch();
        switch.preferences.on.then(|| switch.preferences.shortcut.clone())
    };
    if *registered == wanted {
        return;
    }
    if let Some(old) = registered.take().filter(|_| !computer::shares_screens()) {
        let _ = app.global_shortcut().unregister(old.as_str());
    }
    control.switch().shortcut_taken = false;
    #[cfg(target_os = "linux")]
    if computer::shares_screens() {
        crate::shared_screen::listen(app, wanted.as_deref());
        *registered = wanted;
        return;
    }
    let Some(wanted) = wanted else { return };
    let accepted = app.global_shortcut().on_shortcut(wanted.as_str(), |app, _, event| {
        if event.state == ShortcutState::Pressed {
            computer_bar::toggle(app);
        }
    });
    if accepted.is_ok() {
        *registered = Some(wanted);
    } else {
        control.switch().shortcut_taken = true;
        eprintln!("Verboo Code: computer_use_shortcut_unavailable");
    }
}

/// Makes Esc stop the agent, whatever application is in front.
fn arm_stop(app: &AppHandle, control: &ComputerUse) {
    if control.stop_armed.swap(true, Ordering::SeqCst) || computer::shares_screens() {
        return;
    }
    let armed = app.global_shortcut().on_shortcut(STOP, |app, _, event| {
        if event.state == ShortcutState::Pressed {
            app.state::<ComputerUse>().cancel_all();
            computer_balloon::leave(app);
            computer_bar::tell_main(app, &json!({ "type": "stop" }));
        }
    });
    if armed.is_err() {
        control.stop_armed.store(false, Ordering::SeqCst);
        eprintln!("Verboo Code: computer_use_stop_key_unavailable");
    }
}

fn disarm_stop(app: &AppHandle, control: &ComputerUse) {
    if control.stop_armed.swap(false, Ordering::SeqCst) {
        #[cfg(target_os = "linux")]
        if computer::shares_screens() {
            computer::release();
            crate::shared_screen::come_back(app);
            return;
        }
        let _ = app.global_shortcut().unregister(STOP);
    }
}

/// Asks for what the system still withholds, one permission after the other.
/// Called when the user turns control on, opens the bar or gives a task that needs it.
#[cfg(target_os = "macos")]
pub(crate) fn ask_missing(app: &AppHandle) {
    if !computer::guide_open() {
        crate::mac_permissions::guide(app, &[Permission::Input, Permission::Capture]);
    }
}

/// A Wayland desktop asks for the screen; X11 and Windows ask nothing.
#[cfg(target_os = "linux")]
pub(crate) fn ask_missing(app: &AppHandle) {
    crate::shared_screen::ask(app);
}

#[cfg(target_os = "windows")]
pub(crate) fn ask_missing(_: &AppHandle) {}

/// Ends every operation; used when control is turned off and when the application exits.
pub(crate) fn stop(app: &AppHandle) {
    let control = app.state::<ComputerUse>();
    control.epoch.fetch_add(1, Ordering::SeqCst);
    control.cancel_all();
}

fn run(app: &AppHandle, command: Command, cancelled: &AtomicBool) -> computer::Result<Value> {
    let control = app.state::<ComputerUse>();
    let encode = |value: serde_json::Result<Value>| value.map_err(|_| computer::Fault("desktop_unavailable"));
    let epoch = match &command {
        Command::State => {
            let switch = control.switch();
            return Ok(json!({
                "supported": computer::supported(),
                "on": switch.preferences.on,
                "epoch": control.epoch.load(Ordering::SeqCst),
                "shortcut": switch.preferences.shortcut,
            }));
        }
        Command::Windows { epoch } | Command::Find { epoch, .. } | Command::Open { epoch, .. }
        | Command::Capture { epoch, .. } | Command::Act { epoch, .. } | Command::Wait { epoch, .. } => *epoch,
    };
    let stop = || cancelled.load(Ordering::SeqCst) || !control.admitted(epoch);
    let _desktop = control.desktop.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let refused = || computer::Fault(if control.admitted(epoch) { "cancelled" } else { "turned_off" });
    if stop() {
        return Err(refused());
    }
    // An earlier operation must not release Esc in the middle of this one.
    control.operations.fetch_add(1, Ordering::SeqCst);
    #[cfg(target_os = "linux")]
    let asks = matches!(command, Command::Wait { .. });
    #[cfg(target_os = "linux")]
    if computer::shares_screens() && computer::access().capture && !matches!(command, Command::Find { .. } | Command::Windows { .. }) {
        crate::shared_screen::leave(app);
        if asks {
            crate::shared_screen::ask_in_bar(app);
        }
    }
    let cue = |cue: computer::Cue| match cue {
        computer::Cue::Pointer { x, y } => computer_balloon::follow(app, x, y),
        #[cfg(target_os = "linux")]
        computer::Cue::Looking | computer::Cue::Looked => {
            if asks && computer::shares_screens() {
                crate::shared_screen::leave(app);
            }
            computer_balloon::keep_out_of_picture(app, cue == computer::Cue::Looking);
        }
        #[cfg(not(target_os = "linux"))]
        computer::Cue::Looking | computer::Cue::Looked => {}
    };
    let result = match command {
        Command::State => unreachable!("answered above"),
        Command::Windows { .. } => encode(computer::windows().map(|windows| serde_json::to_value(json!({ "windows": windows })))?),
        Command::Find { name, .. } => encode(serde_json::to_value(computer::find_app(&name)?)),
        Command::Open { app: target, .. } => {
            arm_stop(app, &control);
            computer::open_app(&target, &stop).and_then(|window| encode(serde_json::to_value(window)))
        }
        Command::Capture { window, .. } => {
            arm_stop(app, &control);
            computer::capture(&window, &stop, &cue).and_then(|view| encode(serde_json::to_value(view)))
        }
        Command::Act { window, action, .. } => {
            // A registered Esc would stop the agent instead of reaching the application.
            let escape = !computer::shares_screens() && matches!(&action, computer::Action::Keys { keys } if keys.iter().any(|key| key == STOP));
            if escape {
                disarm_stop(app, &control);
            } else {
                arm_stop(app, &control);
            }
            // The bar lies over the applications and must take neither the click nor the text.
            let yielded = computer_bar::step_aside(app);
            let view = computer::act(&window, &action, &stop, &cue);
            drop(yielded);
            if escape {
                arm_stop(app, &control);
            }
            view.and_then(|view| encode(serde_json::to_value(view)))
        }
        Command::Wait { window, at, .. } => {
            arm_stop(app, &control);
            let heard = control.heard.load(Ordering::SeqCst);
            let answered = || control.answers.load(Ordering::SeqCst) != heard;
            let waited = computer::wait(window.as_ref(), at.as_ref(), &answered, &stop, &cue);
            computer_balloon::hide(app);
            waited.and_then(|waited| encode(serde_json::to_value(waited)))
        }
    };
    control.heard.store(control.answers.load(Ordering::SeqCst), Ordering::SeqCst);
    release_stop_later(app, &control);
    if matches!(&result, Err(computer::Fault("capture_not_allowed" | "input_not_allowed"))) {
        ask_missing(app);
    }
    result.map_err(|fault| if fault.0 == "cancelled" { refused() } else { fault })
}

/// Returns Esc to the applications when the interface did not report the end of the task.
fn release_stop_later(app: &AppHandle, control: &ComputerUse) {
    if !control.stop_armed.load(Ordering::SeqCst) {
        return;
    }
    let operation = control.operations.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    thread::spawn(move || {
        let control = app.state::<ComputerUse>();
        #[cfg(target_os = "linux")]
        if computer::shares_screens() {
            thread::sleep(COME_BACK);
            if control.operations.load(Ordering::SeqCst) == operation {
                crate::shared_screen::come_back(&app);
            }
        }
        thread::sleep(RELEASE_STOP);
        if control.operations.load(Ordering::SeqCst) == operation {
            disarm_stop(&app, &control);
            computer_balloon::leave(&app);
        }
    });
}

fn answer(app: &AppHandle, id: String, result: Value) {
    let host = app.state::<Arc<HostState>>();
    let sent = host.process.lock().ok().and_then(|mut process| process.as_mut().map(|process| process.reply("computer-reply", id, result)));
    if !matches!(sent, Some(Ok(()))) {
        eprintln!("Verboo Code: computer_use_reply_unavailable");
    }
}

/// Accepts a request of the Host without blocking its event stream.
pub(crate) fn receive(app: &AppHandle, event: HostEvent) {
    let control = app.state::<ComputerUse>();
    match event {
        HostEvent::ComputerRequest { id, session_id, command } => {
            let Ok(Request { say, command }) = serde_json::from_value::<Request>(command) else {
                answer(app, id, json!({ "error": "invalid_request" }));
                return;
            };
            let cancelled = Arc::new(AtomicBool::new(false));
            control.running().insert(id.clone(), cancelled.clone());
            let asks = matches!(command, Command::Wait { .. });
            if !matches!(command, Command::State) && (asks || !say.is_empty() || !matches!(command, Command::Windows { .. } | Command::Find { .. })) {
                let kind = if asks { "asked" } else { "active" };
                computer_bar::tell_main(app, &json!({ "type": kind, "sessionId": session_id, "text": say }));
            }
            let speaks = !say.is_empty() && match &command {
                Command::State => false,
                Command::Windows { epoch } | Command::Find { epoch, .. } | Command::Open { epoch, .. }
                | Command::Capture { epoch, .. } | Command::Act { epoch, .. } | Command::Wait { epoch, .. } => control.admitted(*epoch),
            };
            if speaks {
                computer_balloon::say(app, &say, asks);
            }
            let app = app.clone();
            thread::spawn(move || {
                let result = run(&app, command, &cancelled).unwrap_or_else(|fault| json!({ "error": fault.0 }));
                app.state::<ComputerUse>().running().remove(&id);
                answer(&app, id, result);
            });
        }
        HostEvent::ComputerCancel { id } => {
            if let Some(cancelled) = control.running().get(&id) {
                cancelled.store(true, Ordering::SeqCst);
            }
        }
        _ => {}
    }
}

#[cfg_attr(target_os = "linux", tauri::command(async))]
#[cfg_attr(not(target_os = "linux"), tauri::command)]
pub(crate) fn computer_use_snapshot(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    control: State<'_, ComputerUse>,
) -> Result<Snapshot, String> {
    owned_main_view(&window, &host)?;
    Ok(control.snapshot())
}

/// Turns control on or off. Turning it off ends every operation at once.
#[cfg_attr(target_os = "linux", tauri::command(async))]
#[cfg_attr(not(target_os = "linux"), tauri::command)]
pub(crate) fn computer_use_set(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    control: State<'_, ComputerUse>,
    on: bool,
) -> Result<Snapshot, String> {
    owned_main_view(&window, &host)?;
    if on && !computer::supported() {
        return Err("computer_use_unsupported".into());
    }
    let app = window.app_handle();
    control.switch().preferences.on = on;
    stop(app);
    register_shortcut(app);
    if on {
        ask_missing(app);
    } else {
        disarm_stop(app, &control);
        computer_bar::hide(app);
        computer_balloon::leave(app);
    }
    let preferences = control.switch().preferences.clone();
    save(app, &preferences)?;
    Ok(control.snapshot())
}

#[cfg_attr(target_os = "linux", tauri::command(async))]
#[cfg_attr(not(target_os = "linux"), tauri::command)]
pub(crate) fn computer_use_shortcut(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    control: State<'_, ComputerUse>,
    shortcut: String,
) -> Result<Snapshot, String> {
    owned_main_view(&window, &host)?;
    if !SHORTCUTS.contains(&shortcut.as_str()) {
        return Err("computer_use_shortcut_invalid".into());
    }
    let preferences = {
        let mut switch = control.switch();
        switch.preferences.shortcut = shortcut;
        switch.preferences.clone()
    };
    register_shortcut(window.app_handle());
    save(window.app_handle(), &preferences)?;
    Ok(control.snapshot())
}

/// Asks macOS for one of the two permissions, or a Wayland desktop for both.
#[tauri::command]
pub(crate) fn computer_use_permission(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    permission: Permission,
) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    #[cfg(target_os = "macos")]
    crate::mac_permissions::guide(window.app_handle(), &[permission]);
    #[cfg(not(target_os = "macos"))]
    {
        let (Permission::Input | Permission::Capture) = permission;
        ask_missing(window.app_handle());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) use crate::mac_permissions::Permission;

/// Accepted everywhere so that the interface does not depend on the system.
#[cfg(not(target_os = "macos"))]
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Permission {
    Input,
    Capture,
}

/// The turn that used the computer ended, so Esc belongs to the applications again.
#[cfg_attr(target_os = "linux", tauri::command(async))]
#[cfg_attr(not(target_os = "linux"), tauri::command)]
pub(crate) fn computer_use_finished(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    control: State<'_, ComputerUse>,
) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    disarm_stop(window.app_handle(), &control);
    computer_balloon::finish(window.app_handle());
    Ok(())
}

/// The conversation received a message of the user, which ends a wait for them.
#[tauri::command]
pub(crate) fn computer_use_answered(window: Webview, host: State<'_, Arc<HostState>>, control: State<'_, ComputerUse>) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    control.answers.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

/// Shows words of the conversation beside the pointer. Those of a turn that
/// ended leave by themselves; without words the balloon leaves at once.
#[tauri::command]
pub(crate) fn computer_use_say(window: Webview, host: State<'_, Arc<HostState>>, text: String, ended: bool) -> Result<(), String> {
    owned_main_view(&window, &host)?;
    let app = window.app_handle();
    if ended { computer_balloon::conclude(app, &text) } else { computer_balloon::say(app, &text, true) }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_off_and_refuses_requests_from_before_a_change() {
        let control = ComputerUse::default();
        assert!(!control.admitted(0));
        control.switch().preferences.on = true;
        assert!(control.admitted(0));
        control.epoch.fetch_add(1, Ordering::SeqCst);
        assert!(!control.admitted(0));
        assert!(control.admitted(1));
    }

    #[test]
    fn cancels_everything_that_runs() {
        let control = ComputerUse::default();
        let flag = Arc::new(AtomicBool::new(false));
        control.running().insert("a".into(), flag.clone());
        control.cancel_all();
        assert!(flag.load(Ordering::SeqCst));
    }

    #[test]
    fn reads_the_commands_of_the_provider() {
        let window = json!({ "id": 7, "pid": 1, "app": "Notes", "appId": "x", "title": "t", "x": -5, "y": 0, "width": 10, "height": 10 });
        let at = json!({ "size": { "width": 10, "height": 10 }, "x": 1, "y": 2.5 });
        for command in [
            json!({ "type": "state" }),
            json!({ "type": "windows", "epoch": 1 }),
            json!({ "type": "find", "epoch": 1, "name": "Notes" }),
            json!({ "type": "open", "epoch": 1, "app": { "app": "Notes", "appId": "x", "target": "/x" } }),
            json!({ "type": "capture", "epoch": 1, "window": window }),
            json!({ "type": "act", "epoch": 1, "window": window, "action": { "kind": "click", "at": at, "button": "left", "count": 2 } }),
            json!({ "type": "act", "epoch": 1, "window": window, "action": { "kind": "drag", "from": at, "to": at } }),
            json!({ "type": "act", "epoch": 1, "window": window, "action": { "kind": "scroll", "at": at, "dx": 0, "dy": -360 } }),
            json!({ "type": "act", "epoch": 1, "window": window, "action": { "kind": "keys", "keys": ["cmd", "c"] } }),
            json!({ "type": "act", "epoch": 1, "window": window, "action": { "kind": "text", "text": "Olá" } }),
            json!({ "type": "act", "epoch": 1, "window": window, "action": { "kind": "move", "at": at }, "say": "Abrindo o menu" }),
            json!({ "type": "wait", "epoch": 1, "window": window, "at": at, "say": "Digite sua senha" }),
            json!({ "type": "wait", "epoch": 1, "say": "Digite sua senha" }),
        ] {
            let request = serde_json::from_value::<Request>(command.clone());
            assert!(request.is_ok_and(|request| request.say == command["say"].as_str().unwrap_or_default()), "{command}");
        }
        assert!(serde_json::from_value::<Request>(json!({ "type": "act", "epoch": 1 })).is_err());
    }

    #[test]
    fn every_offered_shortcut_is_valid() {
        for shortcut in SHORTCUTS.into_iter().chain([STOP]) {
            assert!(shortcut.parse::<tauri_plugin_global_shortcut::Shortcut>().is_ok(), "{shortcut}");
        }
    }
}
