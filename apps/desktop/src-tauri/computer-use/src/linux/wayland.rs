//! Wayland: the portals of the desktop, which ask the user once to share the
//! screen and its input. They tell nothing about windows, so the agent works on
//! whole screens.
use super::{applications, keys};
use crate::{
    engine::{Access, App, Button, Desktop, Point, Program, Window},
    picture::Pixels,
    shared::notches,
    Fault, Result,
};
use ashpd::{
    desktop::{
        clipboard::{Clipboard, SetSelectionOptions},
        remote_desktop::{Axis, DeviceType, KeyState, RemoteDesktop, SelectDevicesOptions},
        screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType},
        PersistMode, Session,
    },
    zbus::block_on,
};
use futures_util::{future::Either, StreamExt};
use std::{
    ffi::c_int,
    io::Write,
    os::fd::IntoRawFd,
    path::PathBuf,
    pin::pin,
    ptr::NonNull,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::Duration,
};

const SHIFT: u32 = 0xFFE1;
/// Lets the application in front learn about a new keyboard.
const NEW_KEYBOARD: Duration = Duration::from_millis(250);
const BETWEEN_KEYS: Duration = Duration::from_millis(8);
/// Seconds until the first picture of a screen has to be there.
const FIRST_PICTURE: c_int = 8;
/// An application asks for the pasted text at once, or a little later while it still starts.
const PASTE: Duration = Duration::from_secs(4);

#[repr(C)]
struct RawCast {
    _private: [u8; 0],
}

extern "C" {
    fn computer_cast_open(connection: c_int, node: u32) -> *mut RawCast;
    fn computer_cast_size(cast: *mut RawCast, seconds: c_int, width: *mut c_int, height: *mut c_int) -> bool;
    fn computer_cast_read(cast: *mut RawCast, pixels: *mut u8, width: c_int, height: c_int) -> bool;
    fn computer_cast_close(cast: *mut RawCast);
}

/// Pictures of one shared screen.
struct Cast(NonNull<RawCast>);

// The library of the pictures takes its own lock in every call.
unsafe impl Send for Cast {}

impl Cast {
    fn size(&self) -> Option<(usize, usize)> {
        let (mut width, mut height) = (0, 0);
        let found = unsafe { computer_cast_size(self.0.as_ptr(), FIRST_PICTURE, &mut width, &mut height) };
        (found && width > 0 && height > 0).then_some((width as usize, height as usize))
    }

    fn read(&self) -> Option<Pixels> {
        // The size can change between the two calls when the user turns the screen.
        (0..3).find_map(|_| {
            let (width, height) = self.size()?;
            let mut data = vec![0; width * height * 4];
            let read = unsafe { computer_cast_read(self.0.as_ptr(), data.as_mut_ptr(), width as c_int, height as c_int) };
            read.then_some(Pixels { width, height, data })
        })
    }
}

impl Drop for Cast {
    fn drop(&mut self) {
        unsafe { computer_cast_close(self.0.as_ptr()) }
    }
}

struct Screen {
    node: u32,
    window: Window,
    cast: Cast,
}

/// The screens and the input that the user shares now.
struct Shared {
    number: u64,
    remote: RemoteDesktop,
    session: Arc<Session<RemoteDesktop>>,
    clipboard: Option<Clipboard>,
    screens: Vec<Screen>,
}

#[derive(Default)]
struct State {
    shared: Option<Shared>,
    opened: u64,
}

static STATE: Mutex<State> = Mutex::new(State { shared: None, opened: 0 });
/// Held while the desktop asks the user, which can take minutes. The state stays
/// free meanwhile, so that the interface can tell that access is missing.
static OPENING: Mutex<()> = Mutex::new(());
/// Where the pointer was sent last. The desktop does not tell where the user moved it.
static POINTER: Mutex<Option<Point>> = Mutex::new(None);
/// File that lets the desktop restore the choice of the user without asking again.
static CHOICE: OnceLock<PathBuf> = OnceLock::new();
static INTERRUPTED: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Names the file for the choice of the user and who hears that the user ended
/// sharing in the desktop. Called once, when the application starts.
pub(crate) fn prepare(choice: PathBuf, interrupted: Box<dyn Fn() + Send + Sync>) {
    let _ = CHOICE.set(choice);
    let _ = INTERRUPTED.set(interrupted);
}

fn choice() -> Option<String> {
    std::fs::read_to_string(CHOICE.get()?).ok().filter(|text| !text.is_empty())
}

fn keep_choice(token: Option<&str>) {
    let Some(file) = CHOICE.get() else { return };
    let Some(token) = token else {
        let _ = std::fs::remove_file(file);
        return;
    };
    use std::os::unix::fs::OpenOptionsExt;
    let opened = std::fs::OpenOptions::new().create(true).truncate(true).write(true).mode(0o600).open(file);
    if opened.and_then(|mut file| file.write_all(token.as_bytes())).is_err() {
        eprintln!("Verboo Code: computer_use_choice_unavailable");
    }
}

/// Asks the desktop for the screen and its input. The desktop shows a question
/// unless it can restore the choice.
async fn share(number: u64) -> std::result::Result<Shared, ashpd::Error> {
    let (remote, screens) = (RemoteDesktop::new().await?, Screencast::new().await?);
    let session = remote.create_session(Default::default()).await?;
    let wanted = DeviceType::KEYBOARD | DeviceType::POINTER;
    let mut devices = SelectDevicesOptions::default().set_devices(wanted);
    if remote.version() >= 2 {
        devices = devices.set_persist_mode(PersistMode::ExplicitlyRevoked).set_restore_token(choice().as_deref());
    }
    remote.select_devices(&session, devices).await?.response()?;
    let hides_pointer = screens.available_cursor_modes().await.is_ok_and(|modes| modes.contains(CursorMode::HIDDEN));
    let sources = SelectSourcesOptions::default()
        .set_multiple(true)
        .set_sources(SourceType::MONITOR)
        .set_cursor_mode(if hides_pointer { CursorMode::HIDDEN } else { CursorMode::EMBEDDED });
    screens.select_sources(&session, sources).await?.response()?;
    let clipboard = match Clipboard::new().await {
        Ok(clipboard) => clipboard.request(&session, Default::default()).await.is_ok().then_some(clipboard),
        Err(_) => None,
    };
    let answer = remote.start(&session, None, Default::default()).await?.response()?;
    if !answer.devices().contains(wanted) || answer.streams().is_empty() {
        let _ = session.close().await;
        return Err(ashpd::Error::NoResponse);
    }
    keep_choice(answer.restore_token());
    let mut shared = Shared { number, remote, session: Arc::new(session), clipboard: clipboard.filter(|_| answer.is_clipboard_enabled()), screens: Vec::new() };
    // Desktops count positions and sizes in different units when a screen is
    // enlarged, so the screens stand side by side here, the main one first.
    let mut streams: Vec<_> = (0..).zip(answer.streams()).collect();
    streams.sort_by_key(|(_, stream)| stream.position().unwrap_or_default() != (0, 0));
    let mut left = 0;
    for (index, stream) in streams {
        let connection = screens.open_pipe_wire_remote(&shared.session, Default::default()).await?;
        // The C side owns the connection from here on, also when it fails.
        let cast = NonNull::new(unsafe { computer_cast_open(connection.into_raw_fd(), stream.pipe_wire_node_id()) }).map(Cast);
        let Some((cast, (wide, high))) = cast.and_then(|cast| cast.size().map(|size| (cast, size))) else {
            let _ = shared.session.close().await;
            return Err(ashpd::Error::NoResponse);
        };
        let (width, height) = stream.size().unwrap_or((wide as i32, high as i32));
        shared.screens.push(Screen { node: stream.pipe_wire_node_id(), window: Window::screen(index, left, 0, width, height), cast });
        left += width;
    }
    // The desktop creates its keyboard with the first key, and the application in
    // front loses what is typed until it knows that keyboard.
    for state in [KeyState::Pressed, KeyState::Released] {
        shared.remote.notify_keyboard_keysym(&shared.session, SHIFT as i32, state, Default::default()).await?;
    }
    async_io::Timer::after(NEW_KEYBOARD).await;
    Ok(shared)
}

/// Waits for an item for a limited time.
pub(super) fn next<T>(stream: &mut (impl futures_util::Stream<Item = T> + Unpin), wait: Duration) -> Option<T> {
    block_on(async {
        match futures_util::future::select(stream.next(), pin!(async_io::Timer::after(wait))).await {
            Either::Left((item, _)) => item,
            Either::Right(_) => None,
        }
    })
}

/// Notices that the user ended sharing in the desktop.
fn watch(number: u64, session: Arc<Session<RemoteDesktop>>) {
    std::thread::spawn(move || {
        let Ok(mut closed) = block_on(session.receive_closed()).map(Box::pin) else { return };
        let current = |state: &State| state.shared.as_ref().is_some_and(|shared| shared.number == number);
        while next(&mut closed, Duration::from_secs(2)).is_none() {
            // This program closed the session, or an operation uses it now.
            if STATE.try_lock().is_ok_and(|state| !current(&state)) {
                return;
            }
        }
        let mut state = state();
        if current(&state) {
            state.shared = None;
            drop(state);
            if let Some(interrupted) = INTERRUPTED.get() {
                interrupted();
            }
        }
    });
}

fn open() -> Result<()> {
    if state().shared.is_some() {
        return Ok(());
    }
    let _opening = OPENING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let number = {
        let mut state = state();
        // Another request opened it while this one waited.
        if state.shared.is_some() {
            return Ok(());
        }
        state.opened += 1;
        state.opened
    };
    let shared = block_on(share(number)).map_err(|error| {
        // A refusal is the answer of the user, and the next request asks again.
        if matches!(error, ashpd::Error::Response(_)) {
            keep_choice(None);
        }
        Fault("capture_not_allowed")
    })?;
    let session = shared.session.clone();
    state().shared = Some(shared);
    watch(number, session);
    Ok(())
}

/// Shows the question of the desktop and waits for the answer.
pub(crate) fn request_access() -> bool {
    open().is_ok()
}

/// Ends sharing, which also removes the sign of the desktop. The next use
/// restores it; a desktop that cannot do that would ask again, so it stays.
pub(crate) fn release() {
    let mut state = state();
    if choice().is_some() {
        if let Some(shared) = state.shared.take() {
            let _ = block_on(shared.session.close());
        }
    }
}

/// Whether the desktop offers both portals.
fn available() -> bool {
    block_on(async {
        let (remote, screens) = (RemoteDesktop::new().await?, Screencast::new().await?);
        let devices = remote.available_device_types().await?;
        let sources = screens.available_source_types().await?;
        Ok::<_, ashpd::Error>(devices.contains(DeviceType::KEYBOARD | DeviceType::POINTER) && sources.contains(SourceType::MONITOR))
    })
    .unwrap_or(false)
}

pub(super) struct Wayland;

impl Wayland {
    pub fn open() -> Option<Self> {
        static AVAILABLE: OnceLock<bool> = OnceLock::new();
        AVAILABLE.get_or_init(available).then_some(Self)
    }

    /// Runs with what the user shares. Without an earlier answer it does not ask:
    /// the question belongs to the moment in which the user turns control on.
    fn with<T>(&self, run: impl FnOnce(&Shared) -> Result<T>) -> Result<T> {
        if choice().is_none() && state().shared.is_none() {
            return Err(Fault("capture_not_allowed"));
        }
        open()?;
        let state = state();
        run(state.shared.as_ref().ok_or(Fault("desktop_unavailable"))?)
    }

    fn symbol(&self, shared: &Shared, symbol: u32, down: bool) -> Result<()> {
        let state = if down { KeyState::Pressed } else { KeyState::Released };
        block_on(shared.remote.notify_keyboard_keysym(&shared.session, symbol as i32, state, Default::default())).map_err(|_| Fault("input_failed"))
    }

    fn combination(&self, shared: &Shared, symbols: &[u32]) -> Result<()> {
        let mut outcome = Ok(());
        let mut pressed = Vec::new();
        for symbol in symbols {
            outcome = self.symbol(shared, *symbol, true);
            // Released also when the press was reported as failed.
            pressed.push(*symbol);
            if outcome.is_err() {
                break;
            }
            self.sleep(BETWEEN_KEYS);
        }
        for symbol in pressed.into_iter().rev() {
            outcome = outcome.and(self.symbol(shared, symbol, false));
        }
        outcome
    }

    /// Hands over text that the keyboard of the user does not print, as another
    /// program would paste it. Desktops refuse symbols outside their keyboard.
    fn paste(&self, shared: &Shared, clipboard: &Clipboard, text: &str) -> Result<()> {
        const TYPES: [&str; 4] = ["text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "STRING"];
        let failed = |_| Fault("input_failed");
        let mut asked = Box::pin(block_on(clipboard.receive_selection_transfer::<RemoteDesktop>()).map_err(failed)?);
        block_on(clipboard.set_selection(&shared.session, SetSelectionOptions::default().set_mime_types(&TYPES))).map_err(failed)?;
        self.combination(shared, &[0xFFE3, 0x76])?;
        let mut wait = PASTE;
        let mut given = false;
        // An application can ask for several types, the last of them shortly after the first.
        while let Some((_, _, serial)) = next(&mut asked, wait) {
            let written = block_on(clipboard.selection_write(&shared.session, serial)).is_ok_and(|pipe| {
                std::fs::File::from(std::os::fd::OwnedFd::from(pipe)).write_all(text.as_bytes()).is_ok()
            });
            let _ = block_on(clipboard.selection_write_done(&shared.session, serial, written));
            given |= written;
            wait = Duration::from_millis(150);
        }
        if given { Ok(()) } else { Err(Fault("input_failed")) }
    }
}

impl Desktop for Wayland {
    fn access(&self) -> Access {
        let allowed = choice().is_some() || state().shared.is_some();
        Access { capture: allowed, input: allowed }
    }

    fn windows(&self) -> Result<Vec<Window>> {
        self.with(|shared| Ok(shared.screens.iter().map(|screen| screen.window.clone()).collect()))
    }

    fn lists_windows(&self) -> bool {
        false
    }

    fn activate(&self, _: &Window) -> Result<()> {
        Err(Fault("window_not_in_front"))
    }

    fn focused(&self, window: &Window) -> bool {
        window.screen
    }

    fn front(&self) -> Option<Program> {
        None
    }

    fn owner_at(&self, _: Point) -> Option<Program> {
        None
    }

    fn reachable(&self, _: &Window) -> Result<()> {
        Ok(())
    }

    fn capture(&self, window: &Window, width: usize, height: usize) -> Result<Pixels> {
        self.with(|shared| {
            let screen = shared.screens.iter().find(|screen| screen.window.id == window.id).ok_or(Fault("window_gone"))?;
            Ok(screen.cast.read().ok_or(Fault("capture_failed"))?.shrink(width, height))
        })
    }

    fn captures_behind(&self) -> bool {
        false
    }

    fn scale(&self, window: &Window) -> f64 {
        let wide = self.with(|shared| {
            let screen = shared.screens.iter().find(|screen| screen.window.id == window.id);
            screen.and_then(|screen| screen.cast.size()).ok_or(Fault("window_gone"))
        });
        wide.map_or(1.0, |(wide, _)| wide as f64 / f64::from(window.width.max(1)))
    }

    fn find(&self, name: &str) -> Result<App> {
        applications::find(name)
    }

    fn open(&self, app: &App) -> Result<()> {
        applications::open(app)
    }

    /// The desktop shares its only pointer and does not tell where the user moved it.
    fn own_pointer(&self) -> bool {
        false
    }

    fn put_back(&self, _: Point) {}

    fn pointer(&self) -> Option<Point> {
        *POINTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn idle(&self) -> Option<Duration> {
        None
    }

    fn move_to(&self, at: Point) -> Result<()> {
        self.with(|shared| {
            let holds = |screen: &&Screen| {
                let (x, y) = (at.x - f64::from(screen.window.x), at.y - f64::from(screen.window.y));
                x >= 0.0 && y >= 0.0 && x < f64::from(screen.window.width) && y < f64::from(screen.window.height)
            };
            let screen = shared.screens.iter().find(holds).ok_or(Fault("outside_window"))?;
            let (x, y) = (at.x - f64::from(screen.window.x), at.y - f64::from(screen.window.y));
            block_on(shared.remote.notify_pointer_motion_absolute(&shared.session, screen.node, x, y, Default::default()))
                .map_err(|_| Fault("input_failed"))
        })?;
        *POINTER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(at);
        Ok(())
    }

    fn drag_to(&self, at: Point) -> Result<()> {
        self.move_to(at)
    }

    fn button(&self, _: Point, button: Button, down: bool, _: u8) -> Result<()> {
        // Codes of the Linux input system.
        let code = match button {
            Button::Left => 0x110,
            Button::Right => 0x111,
            Button::Middle => 0x112,
        };
        let state = if down { KeyState::Pressed } else { KeyState::Released };
        self.with(|shared| {
            block_on(shared.remote.notify_pointer_button(&shared.session, code, state, Default::default())).map_err(|_| Fault("input_failed"))
        })
    }

    fn scroll(&self, _: Point, dx: i32, dy: i32) -> Result<()> {
        for (axis, steps) in [(Axis::Vertical, notches(dy)), (Axis::Horizontal, notches(dx))] {
            for _ in 0..steps.abs() {
                self.with(|shared| {
                    let turned = shared.remote.notify_pointer_axis_discrete(&shared.session, axis, steps.signum(), Default::default());
                    block_on(turned).map_err(|_| Fault("input_failed"))
                })?;
                self.sleep(BETWEEN_KEYS);
            }
        }
        Ok(())
    }

    fn keys(&self, names: &[String]) -> Result<()> {
        let symbols = names.iter().map(|name| keys::named(name)).collect::<Option<Vec<_>>>().ok_or(Fault("unknown_key"))?;
        self.with(|shared| self.combination(shared, &symbols))
    }

    fn text(&self, run: &str) -> Result<()> {
        self.with(|shared| match &shared.clipboard {
            Some(clipboard) if !run.is_ascii() => self.paste(shared, clipboard, run),
            _ => run.chars().try_for_each(|character| {
                let symbol = keys::printed(character);
                let typed = self.symbol(shared, symbol, true);
                self.sleep(BETWEEN_KEYS);
                typed.and(self.symbol(shared, symbol, false))
            }),
        })
    }
}
