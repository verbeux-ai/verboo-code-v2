//! The order of checks around every capture and input, the same on each system.
use crate::{
    picture::Pixels,
    policy::{blocked, reserved},
    shared::match_name,
    Fault, Result,
};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::{
    cell::Cell,
    sync::{Mutex, OnceLock, PoisonError},
    time::{Duration, Instant},
};

/// The longest edge keeps small text readable at a size models accept.
const MAX_EDGE: f64 = 1470.0;
/// The pointer moves this often on its way, so that the user can follow it.
const GLIDE_STEP: Duration = Duration::from_millis(8);
/// Steps of a short and of a long way: from about a fifth to half of a second.
const GLIDE_LEAST: f64 = 16.0;
const GLIDE_MOST: f64 = 56.0;
/// Lets an application notice the pointer before the press that follows.
const ARRIVE: Duration = Duration::from_millis(15);
/// Lets the application draw the effect of an action before it is captured.
const SETTLE: Duration = Duration::from_millis(220);
/// How long the system may take to bring a window forward.
const FRONT: Duration = Duration::from_millis(1500);
/// How long an application may take to show its first window.
const LAUNCH: Duration = Duration::from_secs(12);
/// An application that shows nothing new for this long had its window in front already.
const ALREADY_OPEN: Duration = Duration::from_secs(3);
/// The same as `LAUNCH` where the system does not tell which windows exist.
const UNSEEN_LAUNCH: Duration = Duration::from_secs(3);
/// One keyboard event carries at most this many UTF-16 units.
const RUN: usize = 16;

/// Permissions of the operating system.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Access {
    pub capture: bool,
    pub input: bool,
}

/// A visible window, or a whole screen, in desktop coordinates: points on macOS, pixels elsewhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub id: u64,
    pub pid: i32,
    pub app: String,
    pub app_id: String,
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    /// A screen with everything on it. It belongs to no program.
    #[serde(default)]
    pub screen: bool,
}

/// The program that owns a window or receives the keyboard.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Program {
    pub pid: i32,
    pub app: String,
    pub app_id: String,
}

/// Window numbers of every system stay below this, so a screen never shares one.
const SCREENS: u64 = 1 << 40;

impl Window {
    /// Describes a screen. `number` tells it from the other screens.
    pub(crate) fn screen(number: u32, x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            id: SCREENS + u64::from(number), pid: 0, app: String::new(), app_id: String::new(), title: String::new(),
            x, y, width, height, screen: true,
        }
    }

    /// The same window in the same place. A title changes while a document is edited or a page loads.
    fn same_place(&self, other: &Self) -> bool {
        (self.id, self.pid, &self.app, &self.app_id, self.x, self.y, self.width, self.height)
            == (other.id, other.pid, &other.app, &other.app_id, other.x, other.y, other.width, other.height)
    }
}

/// A window with the decision whether it stays with the user.
#[derive(Clone, Debug, Serialize)]
pub struct Listed {
    #[serde(flatten)]
    pub window: Window,
    pub blocked: bool,
}

/// An installed application. `target` is what the system opens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
    pub app: String,
    pub app_id: String,
    pub target: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

/// A position in a capture of the given size.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub size: Size,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Right,
    Middle,
}

/// One input. Positions are pixels of the last capture of the window.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Action {
    Click { at: Frame, button: Button, count: u8 },
    Move { at: Frame },
    Drag { from: Frame, to: Frame },
    Scroll { at: Frame, dx: i32, dy: i32 },
    Keys { keys: Vec<String> },
    Text { text: String },
}

/// A JPEG in base64.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Picture {
    pub data: String,
    pub width: u32,
    pub height: u32,
}

/// A window with its capture. Both are absent when the action closed the window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct View {
    pub window: Option<Window>,
    pub image: Option<Picture>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Point {
    pub x: f64,
    pub y: f64,
}

/// What the product shows to the user while an operation runs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cue {
    /// The pointer of the agent reached this position in desktop coordinates.
    Pointer { x: f64, y: f64 },
    /// A capture starts, where windows of this process would cover the picture.
    Looking,
    /// The capture ended.
    Looked,
}

/// What each operating system provides. Positions are desktop coordinates.
pub(crate) trait Desktop {
    fn access(&self) -> Access;
    /// Normal visible windows, the front one first, and then the screens, the main one first.
    fn windows(&self) -> Result<Vec<Window>>;
    /// Whether `windows` holds more than the screens.
    fn lists_windows(&self) -> bool {
        true
    }
    /// Asks the system to bring a window forward; `focused` tells whether it did.
    fn activate(&self, window: &Window) -> Result<()>;
    fn focused(&self, window: &Window) -> bool;
    /// The program that receives the keyboard, where the system tells.
    fn front(&self) -> Option<Program>;
    /// The program whose window receives a click at a position; none for the desktop itself.
    fn owner_at(&self, at: Point) -> Option<Program>;
    /// Fails when the system would discard input for the window.
    fn reachable(&self, window: &Window) -> Result<()>;
    /// Draws a window and nothing of other applications, or a screen as the user sees it.
    fn capture(&self, window: &Window, width: usize, height: usize) -> Result<Pixels>;
    /// Whether a covered window can be captured as it is.
    fn captures_behind(&self) -> bool;
    /// Pixels for each coordinate unit on the display of the window.
    fn scale(&self, window: &Window) -> f64;
    fn find(&self, name: &str) -> Result<App>;
    fn open(&self, app: &App) -> Result<()>;

    /// Whether the pointer of the agent is drawn apart from the one of the user.
    /// Elsewhere the agent moves the pointer of the user.
    fn own_pointer(&self) -> bool {
        true
    }
    /// Directs the clicks and the scrolling that follow to the program at a position.
    /// True when they arrive there while the pointer of the user stays where it is.
    fn aim(&self, _at: Point) -> bool {
        false
    }
    /// Puts the pointer of the user back where it was.
    fn put_back(&self, at: Point);
    /// Where the pointer of the user is, or where it was sent last when the system does not tell.
    fn pointer(&self) -> Option<Point>;
    /// The time since the last key, button or movement, where the system tells.
    fn idle(&self) -> Option<Duration>;
    fn move_to(&self, at: Point) -> Result<()>;
    fn drag_to(&self, at: Point) -> Result<()>;
    fn button(&self, at: Point, button: Button, down: bool, count: u8) -> Result<()>;
    fn scroll(&self, at: Point, dx: i32, dy: i32) -> Result<()>;
    /// Presses and releases a combination; it refuses names it does not know.
    fn keys(&self, keys: &[String]) -> Result<()>;
    /// Types a run without line breaks or tabs.
    fn text(&self, run: &str) -> Result<()>;
    fn sleep(&self, time: Duration) {
        std::thread::sleep(time);
    }
    /// A clock that only moves forward.
    fn clock(&self) -> Duration {
        static START: OnceLock<Instant> = OnceLock::new();
        START.get_or_init(Instant::now).elapsed()
    }
}

/// Which pointer an input needs.
#[derive(Clone, Copy, PartialEq)]
enum Follows {
    /// An application takes it as an event.
    Agent,
    /// The system itself looks where the pointer is: below a resting pointer and during a drag.
    User,
}

pub(crate) struct Engine<'a> {
    pub(crate) desktop: Box<dyn Desktop + 'a>,
    cue: &'a dyn Fn(Cue),
    /// Where the agent left its pointer; none before its first movement.
    agent: &'a Mutex<Option<Point>>,
}

pub(crate) type Stop<'a> = &'a dyn Fn() -> bool;

pub(crate) fn own(pid: i32) -> bool {
    u32::try_from(pid).is_ok_and(|pid| pid == std::process::id())
}

pub(crate) fn forbidden(window: &Window) -> bool {
    !window.screen && (own(window.pid) || blocked(&window.app, &window.app_id))
}

/// Why input on a screen must not reach a program.
fn refused(program: &Program) -> Option<Fault> {
    if own(program.pid) {
        Some(Fault("own_window"))
    } else if blocked(&program.app, &program.app_id) {
        Some(Fault("app_blocked"))
    } else {
        None
    }
}

impl<'a> Engine<'a> {
    pub fn new(desktop: Box<dyn Desktop + 'a>, cue: &'a dyn Fn(Cue), agent: &'a Mutex<Option<Point>>) -> Self {
        Self { desktop, cue, agent }
    }

    pub fn listed(&self) -> Result<Vec<Listed>> {
        Ok(self
            .desktop
            .windows()?
            .into_iter()
            .map(|window| Listed { blocked: forbidden(&window), window })
            .collect())
    }

    pub fn find(&self, name: &str) -> Result<App> {
        let app = self.desktop.find(name)?;
        if blocked(&app.app, &app.app_id) || blocked(&app.app, &app.target) {
            return Err(Fault("app_blocked"));
        }
        Ok(app)
    }

    /// Returns the window of the application, or the screen it opened on where
    /// the system does not tell which windows exist.
    pub fn open(&self, app: &App, stop: Stop) -> Result<Window> {
        // The name is resolved again, so that an edited request cannot open something else.
        if self.find(&app.app)? != *app {
            return Err(Fault("app_not_found"));
        }
        let front = |list: &[Window]| list.first().filter(|window| !window.screen).cloned();
        let before = front(&self.desktop.windows()?);
        self.desktop.open(app)?;
        if !self.desktop.lists_windows() {
            for _ in 0..UNSEEN_LAUNCH.as_millis() / 100 {
                self.pause(Duration::from_millis(100), stop)?;
            }
            return self.desktop.windows()?.into_iter().find(|window| window.screen).ok_or(Fault("desktop_unavailable"));
        }
        const STEP: Duration = Duration::from_millis(150);
        let mut waited = Duration::ZERO;
        loop {
            self.pause(STEP, stop)?;
            waited += STEP;
            let list = self.desktop.windows()?;
            // Only macOS reports the same identifier for an application and its windows.
            // Elsewhere it is the window that came to the front, or the one that
            // already was there when an application that runs is opened again.
            let found = list.iter().find(|window| !window.app_id.is_empty() && window.app_id == app.app_id).cloned().or_else(|| {
                let changed = |window: &Window| before.as_ref().is_none_or(|before| before.id != window.id);
                let named = |window: &Window| waited >= ALREADY_OPEN && (match_name(&window.app, &app.app) > 0 || match_name(&app.app, &window.app) > 0);
                front(&list).filter(|window| (changed(window) || named(window)) && self.desktop.focused(window))
            });
            if let Some(window) = found {
                if forbidden(&window) {
                    return Err(Fault("app_blocked"));
                }
                // The first window of some applications is a splash screen that moves.
                self.desktop.sleep(SETTLE);
                return self.current(&window).or(Ok(window));
            }
            if waited >= LAUNCH {
                return Err(Fault("app_without_window"));
            }
        }
    }

    pub fn capture(&self, seen: &Window, stop: Stop) -> Result<View> {
        if !self.desktop.access().capture {
            return Err(Fault("capture_not_allowed"));
        }
        let target = if seen.screen || self.desktop.captures_behind() {
            let now = self.current(seen)?;
            if forbidden(&now) {
                return Err(Fault("app_blocked"));
            }
            now
        } else {
            self.prepare(seen, stop)?
        };
        self.observe(target, None)
    }

    pub fn act(&self, seen: &Window, action: &Action, stop: Stop) -> Result<View> {
        let access = self.desktop.access();
        if !access.input {
            return Err(Fault("input_not_allowed"));
        }
        if !access.capture {
            return Err(Fault("capture_not_allowed"));
        }
        if let Action::Keys { keys } = action {
            if reserved(keys) {
                return Err(Fault("keys_reserved"));
            }
        }
        let now = self.current(seen)?;
        if !now.same_place(seen) {
            return Err(Fault("window_changed"));
        }
        let target = self.prepare(&now, stop)?;
        let mark = match action {
            Action::Click { at, button, count } => {
                let at = self.reach(&target, at, stop)?;
                self.hold(at, Follows::Agent, || self.click(at, *button, (*count).clamp(1, 3)))?;
                Some(at)
            }
            Action::Move { at } => {
                let at = self.reach(&target, at, stop)?;
                // What appears below a pointer is gone when the pointer leaves.
                return self.hold(at, Follows::User, || self.effect(&target, Some(at)));
            }
            Action::Drag { from, to } => {
                self.locate(&target, to)?;
                let from = self.reach(&target, from, stop)?;
                let to = self.locate(&target, to)?;
                self.hold(from, Follows::User, || self.drag(from, to, stop))?;
                Some(to)
            }
            Action::Scroll { at, dx, dy } => {
                let at = self.reach(&target, at, stop)?;
                self.hold(at, Follows::Agent, || self.desktop.scroll(at, *dx, *dy))?;
                Some(at)
            }
            Action::Keys { keys } => {
                self.keyboard(&target)?;
                self.desktop.keys(keys)?;
                None
            }
            Action::Text { text } => {
                self.keyboard(&target)?;
                self.write(&target, text, stop)?;
                None
            }
        };
        self.effect(&target, mark)
    }

    /// The window once the application drew what an action did.
    fn effect(&self, target: &Window, mark: Option<Point>) -> Result<View> {
        self.desktop.sleep(SETTLE);
        match self.current(target) {
            Ok(after) => self.observe(after, mark),
            // Closing the window can be the purpose of the action.
            Err(_) => Ok(View { window: None, image: None }),
        }
    }

    pub(crate) fn pause(&self, time: Duration, stop: Stop) -> Result<()> {
        if stop() {
            return Err(Fault("cancelled"));
        }
        self.desktop.sleep(time);
        Ok(())
    }

    /// The window as it is now.
    pub(crate) fn current(&self, window: &Window) -> Result<Window> {
        self.desktop
            .windows()?
            .into_iter()
            .find(|item| item.id == window.id && item.pid == window.pid)
            .ok_or(Fault("window_gone"))
    }

    /// Brings the window forward and returns it only when nothing but its title changed.
    /// A screen is used as it is.
    ///
    /// The user may have answered in the product window, which is then in front:
    /// input sent without this check would reach the wrong application.
    fn prepare(&self, window: &Window, stop: Stop) -> Result<Window> {
        if window.screen {
            return if stop() { Err(Fault("cancelled")) } else { Ok(window.clone()) };
        }
        if forbidden(window) {
            return Err(Fault("app_blocked"));
        }
        self.desktop.reachable(window)?;
        if !self.desktop.focused(window) {
            self.desktop.activate(window)?;
            const STEP: Duration = Duration::from_millis(30);
            let mut waited = Duration::ZERO;
            while !self.desktop.focused(window) {
                if waited >= FRONT {
                    return Err(Fault("window_not_in_front"));
                }
                self.pause(STEP, stop)?;
                waited += STEP;
            }
            // The window finishes its activation drawing and focus changes.
            self.desktop.sleep(Duration::from_millis(80));
        }
        let now = self.current(window)?;
        if !now.same_place(window) {
            return Err(Fault("window_changed"));
        }
        if stop() {
            return Err(Fault("cancelled"));
        }
        Ok(now)
    }

    /// Maps a capture position to the desktop.
    pub(crate) fn map(window: &Window, frame: &Frame) -> Result<Point> {
        let (width, height) = (f64::from(frame.size.width), f64::from(frame.size.height));
        if width < 1.0 || height < 1.0 || !(0.0..=width).contains(&frame.x) || !(0.0..=height).contains(&frame.y) {
            return Err(Fault("outside_window"));
        }
        // A position on the far edge belongs to the last unit inside the window.
        let map = |value: f64, of: f64, start: i32, size: i32| {
            f64::from(start) + (value / of * f64::from(size)).min(f64::from(size) - 1.0)
        };
        Ok(Point {
            x: map(frame.x, width, window.x, window.width),
            y: map(frame.y, height, window.y, window.height),
        })
    }

    /// Maps a capture position and requires the application of the window to own
    /// what is there, which includes its menus and dialogs. On a screen every
    /// program may own it except the ones that stay with the user.
    fn locate(&self, window: &Window, frame: &Frame) -> Result<Point> {
        let at = Self::map(window, frame)?;
        let owner = self.desktop.owner_at(at);
        if window.screen {
            return owner.as_ref().and_then(refused).map_or(Ok(at), Err);
        }
        if owner.is_none_or(|owner| owner.pid != window.pid) {
            return Err(Fault("window_covered"));
        }
        Ok(at)
    }

    /// Input on a screen goes to whatever program is in front, which can be this one.
    fn keyboard(&self, window: &Window) -> Result<()> {
        let program = if window.screen { self.desktop.front() } else { None };
        program.as_ref().and_then(refused).map_or(Ok(()), Err)
    }

    /// Takes the pointer of the agent to a capture position where the user can
    /// follow it. What is there is checked again on arrival, because it can have
    /// changed meanwhile.
    fn reach(&self, window: &Window, frame: &Frame, stop: Stop) -> Result<Point> {
        self.travel(self.locate(window, frame)?, stop)?;
        self.locate(window, frame)
    }

    /// Takes the pointer of the agent to a position without any other input.
    pub(crate) fn travel(&self, to: Point, stop: Stop) -> Result<()> {
        if self.desktop.own_pointer() {
            let from = *self.agent.lock().unwrap_or_else(PoisonError::into_inner);
            self.glide(from.or_else(|| self.desktop.pointer()), to, stop, &|_| Ok(()))
        } else {
            self.glide(self.desktop.pointer(), to, stop, &|at| self.desktop.move_to(at))
        }
    }

    /// Runs pointer input at a position. Where only the pointer of the user does
    /// that, it goes there and comes back.
    fn hold<T>(&self, at: Point, follows: Follows, run: impl FnOnce() -> Result<T>) -> Result<T> {
        if !self.desktop.own_pointer() {
            self.desktop.sleep(ARRIVE);
            return run();
        }
        let back = if follows == Follows::Agent && self.desktop.aim(at) { None } else { self.desktop.pointer() };
        let done = self.desktop.move_to(at).and_then(|()| {
            self.desktop.sleep(ARRIVE);
            run()
        });
        if let Some(back) = back {
            self.desktop.put_back(back);
        }
        done
    }

    /// Tells where the pointer of the agent is now.
    fn point(&self, at: Point) {
        *self.agent.lock().unwrap_or_else(PoisonError::into_inner) = Some(at);
        (self.cue)(Cue::Pointer { x: at.x, y: at.y });
    }

    /// Takes the pointer along a slightly bent path that starts and ends slowly.
    pub(crate) fn glide(&self, from: Option<Point>, to: Point, stop: Stop, go: &dyn Fn(Point) -> Result<()>) -> Result<()> {
        let arrive = || {
            go(to)?;
            self.point(to);
            Ok(())
        };
        let Some(from) = from else { return arrive() };
        let (dx, dy) = (to.x - from.x, to.y - from.y);
        let distance = dx.hypot(dy);
        if distance < 2.0 {
            return arrive();
        }
        let steps = (GLIDE_LEAST + distance.sqrt() * 1.2).min(GLIDE_MOST).round();
        let bend = (distance * 0.05).min(28.0) / distance;
        for n in 1..steps as u32 {
            let time = f64::from(n) / steps;
            let part = time.powi(3) * (time * (time * 6.0 - 15.0) + 10.0);
            let aside = (std::f64::consts::PI * part).sin() * bend;
            let at = Point { x: from.x + dx * part + dy * aside, y: from.y + dy * part - dx * aside };
            // Only the destination has to exist: the path may cross a gap between two screens.
            if go(at).is_ok() {
                self.point(at);
            }
            self.pause(GLIDE_STEP, stop)?;
        }
        arrive()
    }

    fn click(&self, at: Point, button: Button, count: u8) -> Result<()> {
        for n in 1..=count {
            if n > 1 {
                self.desktop.sleep(Duration::from_millis(40));
            }
            let down = self.desktop.button(at, button, true, n);
            self.desktop.sleep(Duration::from_millis(25));
            // Released also when the press was reported as failed.
            let up = self.desktop.button(at, button, false, n);
            down.and(up)?;
        }
        Ok(())
    }

    fn drag(&self, from: Point, to: Point, stop: Stop) -> Result<()> {
        let last = Cell::new(from);
        let moved = self.desktop.button(from, Button::Left, true, 1).and_then(|()| {
            self.desktop.sleep(Duration::from_millis(25));
            self.glide(Some(from), to, stop, &|at| {
                last.set(at);
                self.desktop.drag_to(at)
            })
        });
        // The button is released whatever happened, where the pointer is.
        moved.and(self.desktop.button(last.get(), Button::Left, false, 1))
    }

    /// Types in short runs and stops as soon as another window has the keyboard.
    fn write(&self, window: &Window, text: &str, stop: Stop) -> Result<()> {
        let program = self.desktop.front();
        for run in runs(&text.replace("\r\n", "\n")) {
            if !(if window.screen { self.desktop.front() == program } else { self.desktop.focused(window) }) {
                return Err(Fault("typing_interrupted"));
            }
            match run {
                "\n" | "\r" => self.desktop.keys(&["enter".to_owned()])?,
                "\t" => self.desktop.keys(&["tab".to_owned()])?,
                run => self.desktop.text(run)?,
            }
            self.pause(Duration::from_millis(10), stop)?;
        }
        Ok(())
    }

    pub(crate) fn observe(&self, window: Window, mark: Option<Point>) -> Result<View> {
        let scale = self.desktop.scale(&window);
        let (width, height) = fit(f64::from(window.width) * scale, f64::from(window.height) * scale, MAX_EDGE);
        (self.cue)(Cue::Looking);
        let pixels = self.desktop.capture(&window, width, height);
        (self.cue)(Cue::Looked);
        let mut pixels = pixels?;
        if let Some(mark) = mark {
            let place = |value: f64, start: i32, size: i32, pixels: usize| {
                ((value - f64::from(start)) / f64::from(size) * pixels as f64).round() as i32
            };
            pixels.crosshair(
                place(mark.x, window.x, window.width, pixels.width),
                place(mark.y, window.y, window.height, pixels.height),
            );
        }
        let data = base64::engine::general_purpose::STANDARD.encode(pixels.jpeg()?);
        Ok(View {
            window: Some(window),
            image: Some(Picture { data, width: pixels.width as u32, height: pixels.height as u32 }),
        })
    }
}

/// Limits the longest edge without enlarging a small window.
pub(crate) fn fit(width: f64, height: f64, edge: f64) -> (usize, usize) {
    let ratio = (edge / width.max(height).max(1.0)).min(1.0);
    let size = |value: f64| ((value * ratio).round() as usize).max(2);
    (size(width), size(height))
}

/// Splits text so that no character is cut and line breaks and tabs stand alone.
fn runs(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut start, mut units) = (0, 0);
    for (at, character) in text.char_indices() {
        let alone = matches!(character, '\n' | '\r' | '\t');
        if (alone || units + character.len_utf16() > RUN) && at > start {
            out.push(&text[start..at]);
            (start, units) = (at, 0);
        }
        if alone {
            out.push(&text[at..=at]);
            start = at + 1;
        } else {
            units += character.len_utf16();
        }
    }
    if start < text.len() {
        out.push(&text[start..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wait::Ended;
    use std::cell::RefCell;

    struct Fake {
        list: RefCell<Vec<Window>>,
        front: Cell<u64>,
        activates: bool,
        owner: RefCell<Option<Program>>,
        keyboard: RefCell<Option<Program>>,
        behind: bool,
        log: RefCell<Vec<String>>,
        steals_after: Cell<usize>,
        closes_on_click: bool,
        lists: bool,
        access: Access,
        pointer: Cell<Option<Point>>,
        /// Where the agent left its pointer.
        agent: Mutex<Option<Point>>,
        /// Input reaches a program without the pointer of the user.
        direct: bool,
        /// The agent moves the pointer of the user.
        shared: bool,
        time: Cell<Duration>,
        input: Cell<Duration>,
        /// The brightness of the screen at a time.
        shade: fn(Duration) -> u8,
    }

    fn window() -> Window {
        Window {
            id: 7, pid: 42, app: "Notes".into(), app_id: "com.example.notes".into(), title: "Untitled".into(),
            x: 100, y: 50, width: 400, height: 200, screen: false,
        }
    }

    fn program(pid: i32, app: &str) -> Option<Program> {
        Some(Program { pid, app: app.into(), app_id: String::new() })
    }

    fn fake() -> Fake {
        Fake {
            list: RefCell::new(vec![window()]), front: Cell::new(7), activates: true, owner: RefCell::new(program(42, "Notes")),
            keyboard: RefCell::new(program(42, "Notes")), behind: true,
            log: RefCell::default(), steals_after: Cell::new(usize::MAX), closes_on_click: false, lists: true,
            access: Access { capture: true, input: true }, pointer: Cell::new(None),
            agent: Mutex::new(None), direct: false, shared: false,
            time: Cell::default(), input: Cell::default(), shade: |_| 100,
        }
    }

    impl Fake {
        fn note(&self, text: String) -> Result<()> {
            self.log.borrow_mut().push(text);
            Ok(())
        }
    }

    impl Desktop for &Fake {
        fn access(&self) -> Access { self.access }
        fn windows(&self) -> Result<Vec<Window>> { Ok(self.list.borrow().clone()) }
        fn activate(&self, window: &Window) -> Result<()> {
            if self.activates { self.front.set(window.id); }
            self.note("activate".into())
        }
        fn focused(&self, window: &Window) -> bool { self.front.get() == window.id }
        fn front(&self) -> Option<Program> { self.keyboard.borrow().clone() }
        fn owner_at(&self, _: Point) -> Option<Program> { self.owner.borrow().clone() }
        fn reachable(&self, _: &Window) -> Result<()> { Ok(()) }
        fn capture(&self, _: &Window, width: usize, height: usize) -> Result<Pixels> {
            self.note("capture".into())?;
            Ok(Pixels { width, height, data: vec![(self.shade)(self.time.get()); width * height * 4] })
        }
        fn captures_behind(&self) -> bool { self.behind }
        fn lists_windows(&self) -> bool { self.lists }
        fn scale(&self, _: &Window) -> f64 { 2.0 }
        fn find(&self, name: &str) -> Result<App> {
            Ok(App { app: name.into(), app_id: format!("com.example.{}", name.to_lowercase()), target: "/x".into() })
        }
        fn open(&self, _: &App) -> Result<()> { self.note("open".into()) }
        fn own_pointer(&self) -> bool { !self.shared }
        fn aim(&self, _: Point) -> bool { self.direct }
        fn put_back(&self, at: Point) { self.log.borrow_mut().push(format!("back {} {}", at.x, at.y)); }
        fn pointer(&self) -> Option<Point> { self.pointer.get() }
        fn idle(&self) -> Option<Duration> { Some(self.time.get().saturating_sub(self.input.get())) }
        fn clock(&self) -> Duration { self.time.get() }
        fn move_to(&self, at: Point) -> Result<()> { self.note(format!("move {} {}", at.x, at.y)) }
        fn drag_to(&self, _: Point) -> Result<()> { self.note("drag".into()) }
        fn button(&self, _: Point, button: Button, down: bool, count: u8) -> Result<()> {
            if self.closes_on_click && !down { self.list.borrow_mut().clear(); }
            self.note(format!("{button:?} {} {count}", if down { "down" } else { "up" }))
        }
        fn scroll(&self, at: Point, dx: i32, dy: i32) -> Result<()> { self.note(format!("scroll {dx} {dy} at {} {}", at.x, at.y)) }
        fn keys(&self, keys: &[String]) -> Result<()> { self.note(keys.join("+")) }
        fn text(&self, run: &str) -> Result<()> {
            let left = self.steals_after.get();
            if left == 0 {
                self.front.set(99);
                *self.keyboard.borrow_mut() = program(99, "Mail");
            }
            self.steals_after.set(left.saturating_sub(1));
            self.note(format!("text {run}"))
        }
        fn sleep(&self, time: Duration) { self.time.set(self.time.get() + time); }
    }

    fn engine(fake: &Fake) -> Engine<'_> {
        Engine::new(Box::new(fake), &|_| {}, &fake.agent)
    }

    fn act(fake: &Fake, action: Action) -> Result<View> {
        engine(fake).act(&window(), &action, &|| false)
    }

    fn at(x: f64, y: f64) -> Frame {
        Frame { size: Size { width: 800, height: 400 }, x, y }
    }

    fn click() -> Action {
        Action::Click { at: at(400.0, 200.0), button: Button::Left, count: 1 }
    }

    #[test]
    fn clicks_where_the_capture_shows_and_returns_the_effect() {
        let fake = fake();
        let view = act(&fake, click()).unwrap();
        assert_eq!(*fake.log.borrow(), ["move 300 150", "Left down 1", "Left up 1", "capture"]);
        let image = view.image.unwrap();
        assert_eq!((image.width, image.height), (800, 400));
    }

    #[test]
    fn takes_the_pointer_to_its_target_where_the_user_can_follow_it() {
        let fake = Fake { pointer: Cell::new(Some(Point { x: 0.0, y: 0.0 })), ..fake() };
        let shown = RefCell::new(Vec::new());
        let cue = |cue| shown.borrow_mut().push(cue);
        Engine::new(Box::new(&fake), &cue, &fake.agent).act(&window(), &click(), &|| false).unwrap();
        let shown = shown.borrow();
        let way: Vec<(f64, f64)> = shown.iter().filter_map(|cue| match cue { Cue::Pointer { x, y } => Some((*x, *y)), _ => None }).collect();
        assert!(way.len() > 20, "{}", way.len());
        assert_eq!(way.last(), Some(&(300.0, 150.0)));
        let steps: Vec<f64> = way.windows(2).map(|pair| (pair[1].0 - pair[0].0).hypot(pair[1].1 - pair[0].1)).collect();
        // It starts and ends slowly and never jumps.
        assert!(steps[0] < 2.0 && steps[steps.len() - 1] < 2.0);
        assert!(steps.iter().all(|step| *step < 30.0));
        assert_eq!(shown[shown.len() - 2..], [Cue::Looking, Cue::Looked]);
    }

    const USER: Point = Point { x: 10.0, y: 20.0 };

    fn log(fake: &Fake, action: Action) -> Vec<String> {
        act(fake, action).unwrap();
        fake.log.take()
    }

    #[test]
    fn leaves_the_pointer_of_the_user_alone_where_the_system_can() {
        let fake = Fake { pointer: Cell::new(Some(USER)), direct: true, ..fake() };
        assert_eq!(log(&fake, click()), ["move 300 150", "Left down 1", "Left up 1", "capture"]);
        assert_eq!(log(&fake, Action::Scroll { at: at(400.0, 200.0), dx: 0, dy: 90 }), ["move 300 150", "scroll 0 90 at 300 150", "capture"]);
        // The system looks for the pointer itself during a drag and where it rests.
        let drag = log(&fake, Action::Drag { from: at(400.0, 200.0), to: at(600.0, 200.0) });
        assert_eq!(drag[drag.len() - 2..], ["back 10 20", "capture"]);
        assert_eq!(log(&fake, Action::Move { at: at(400.0, 200.0) }), ["move 300 150", "capture", "back 10 20"]);
    }

    #[test]
    fn puts_the_pointer_of_the_user_back_where_it_has_to_borrow_it() {
        let fake = Fake { pointer: Cell::new(Some(USER)), ..fake() };
        assert_eq!(log(&fake, click()), ["move 300 150", "Left down 1", "Left up 1", "back 10 20", "capture"]);
        // What appears below the pointer is in the picture.
        assert_eq!(log(&fake, Action::Move { at: at(400.0, 200.0) }), ["move 300 150", "capture", "back 10 20"]);
        // Also after a drag that was stopped.
        let stop = || fake.log.borrow().len() > 4;
        let drag = Action::Drag { from: at(400.0, 200.0), to: at(600.0, 200.0) };
        assert_eq!(engine(&fake).act(&window(), &drag, &stop).unwrap_err(), Fault("cancelled"));
        assert_eq!(fake.log.borrow()[fake.log.borrow().len() - 2..], ["Left up 1", "back 10 20"]);
    }

    #[test]
    fn starts_where_the_agent_left_its_pointer() {
        let fake = Fake { pointer: Cell::new(Some(USER)), ..fake() };
        *fake.agent.lock().unwrap() = Some(Point { x: 299.0, y: 150.0 });
        let shown = RefCell::new(0);
        let cue = |cue| if matches!(cue, Cue::Pointer { .. }) { *shown.borrow_mut() += 1 };
        Engine::new(Box::new(&fake), &cue, &fake.agent).act(&window(), &click(), &|| false).unwrap();
        assert_eq!(*shown.borrow(), 1);
    }

    #[test]
    fn moves_the_pointer_of_the_user_where_there_is_no_other() {
        let fake = Fake { pointer: Cell::new(Some(USER)), shared: true, ..fake() };
        let log = log(&fake, click());
        assert!(log.iter().filter(|entry| entry.starts_with("move")).count() > 20);
        assert_eq!(log[log.len() - 4..], ["move 300 150", "Left down 1", "Left up 1", "capture"]);
    }

    #[test]
    fn checks_the_target_again_when_the_pointer_arrives() {
        let fake = Fake { pointer: Cell::new(Some(Point { x: 0.0, y: 0.0 })), ..fake() };
        let cue = |cue| if matches!(cue, Cue::Pointer { x, .. } if x > 200.0) { *fake.owner.borrow_mut() = program(1, "Menu") };
        let clicked = Engine::new(Box::new(&fake), &cue, &fake.agent).act(&window(), &click(), &|| false);
        assert_eq!(clicked.unwrap_err(), Fault("window_covered"));
        assert!(!fake.log.borrow().iter().any(|entry| entry.contains("down")));
    }

    #[test]
    fn stops_on_the_way_to_the_target() {
        let fake = Fake { pointer: Cell::new(Some(Point { x: 0.0, y: 0.0 })), ..fake() };
        let stop = || fake.time.get() > Duration::from_millis(100);
        assert_eq!(engine(&fake).act(&window(), &click(), &stop).unwrap_err(), Fault("cancelled"));
        assert!(!fake.log.borrow().iter().any(|entry| entry.contains("down")));
    }

    #[test]
    fn notices_that_the_user_did_the_step() {
        let (mut fake, screen) = with_screen();
        fake.shade = |time| if time > Duration::from_secs(5) { 200 } else { 100 };
        let waited = engine(&fake).wait(Some(&window()), Some(&at(400.0, 200.0)), &|| false, &|| false).unwrap();
        assert_eq!((waited.ended, waited.view.window), (Ended::Changed, Some(window())));
        assert!(fake.time.get() < Duration::from_secs(9), "{:?}", fake.time.get());
        // The pointer of the agent shows the step; nothing is sent to the application.
        assert_eq!(*fake.agent.lock().unwrap(), Some(Point { x: 300.0, y: 150.0 }));
        assert!(fake.log.borrow().iter().all(|entry| entry == "capture"));
        // The window is gone, so the answer is the screen.
        fake.time.set(Duration::ZERO);
        let gone = Window { id: 8, ..window() };
        assert_eq!(engine(&fake).wait(Some(&gone), None, &|| false, &|| false).unwrap().view.window, Some(screen));
    }

    #[test]
    fn ends_a_wait_for_a_message_a_stop_or_nothing() {
        let (fake, screen) = with_screen();
        let waited = engine(&fake).wait(None, None, &|| fake.time.get() > Duration::from_secs(2), &|| false).unwrap();
        assert_eq!((waited.ended, waited.view.window), (Ended::Message, Some(screen)));
        let stopped = engine(&fake).wait(None, None, &|| false, &|| fake.time.get() > Duration::from_secs(4));
        assert_eq!(stopped.unwrap_err(), Fault("cancelled"));
        let slow = || { fake.time.set(fake.time.get() + Duration::from_secs(20)); false };
        assert_eq!(engine(&fake).wait(None, None, &slow, &|| false).unwrap().ended, Ended::Nothing);
        assert!(fake.time.get() > Duration::from_secs(600));
    }

    #[test]
    fn brings_the_window_forward_before_it_acts() {
        let fake = fake();
        fake.front.set(1);
        act(&fake, Action::Keys { keys: vec!["enter".into()] }).unwrap();
        assert_eq!(*fake.log.borrow(), ["activate", "enter", "capture"]);
    }

    #[test]
    fn sends_nothing_when_a_check_fails() {
        let moved = fake();
        moved.list.borrow_mut()[0].x += 1;
        let covered = fake();
        *covered.owner.borrow_mut() = program(1, "Mail");
        let behind = Fake { activates: false, front: Cell::new(1), ..fake() };
        let gone = fake();
        gone.list.borrow_mut().clear();
        let denied = Fake { access: Access { capture: true, input: false }, ..fake() };
        for (fake, code) in [
            (moved, "window_changed"), (covered, "window_covered"), (behind, "window_not_in_front"),
            (gone, "window_gone"), (denied, "input_not_allowed"),
        ] {
            assert_eq!(act(&fake, click()).unwrap_err(), Fault(code));
            assert!(fake.log.borrow().iter().all(|entry| entry == "activate"), "{code}");
        }
    }

    #[test]
    fn a_new_title_does_not_invalidate_the_window() {
        let fake = fake();
        fake.list.borrow_mut()[0].title = "Untitled, edited".into();
        assert_eq!(act(&fake, click()).unwrap().window.unwrap().title, "Untitled, edited");
    }

    #[test]
    fn refuses_blocked_applications_and_its_own_process() {
        for (pid, app) in [(42, "SecurityAgent"), (std::process::id() as i32, "Anything")] {
            let fake = fake();
            let target = Window { pid, app: app.into(), ..window() };
            *fake.list.borrow_mut() = vec![target.clone()];
            let engine = engine(&fake);
            assert_eq!(engine.act(&target, &click(), &|| false).unwrap_err(), Fault("app_blocked"));
            assert_eq!(engine.capture(&target, &|| false).unwrap_err(), Fault("app_blocked"));
            assert!(engine.listed().unwrap()[0].blocked);
            assert!(fake.log.borrow().is_empty());
        }
    }

    #[test]
    fn refuses_positions_outside_the_capture_and_reserved_keys() {
        let fake = fake();
        for frame in [at(-1.0, 0.0), at(0.0, 401.0), at(f64::NAN, 0.0)] {
            assert_eq!(act(&fake, Action::Move { at: frame }).unwrap_err(), Fault("outside_window"));
        }
        let keys = vec!["ctrl".into(), "space".into()];
        assert_eq!(act(&fake, Action::Keys { keys }).unwrap_err(), Fault("keys_reserved"));
    }

    #[test]
    fn releases_the_button_when_a_drag_is_stopped() {
        let fake = fake();
        let calls = Cell::new(0);
        let stop = || { calls.set(calls.get() + 1); calls.get() > 8 };
        let drag = Action::Drag { from: at(10.0, 10.0), to: at(100.0, 100.0) };
        assert_eq!(engine(&fake).act(&window(), &drag, &stop).unwrap_err(), Fault("cancelled"));
        assert_eq!(fake.log.borrow().last().unwrap(), "Left up 1");
    }

    #[test]
    fn stops_typing_when_another_window_takes_the_keyboard() {
        let fake = fake();
        fake.steals_after.set(1);
        let text = "a".repeat(64);
        assert_eq!(act(&fake, Action::Text { text }).unwrap_err(), Fault("typing_interrupted"));
        assert_eq!(fake.log.borrow().len(), 2);
    }

    #[test]
    fn reports_a_window_that_the_action_closed() {
        let fake = Fake { closes_on_click: true, ..fake() };
        assert_eq!(act(&fake, click()).unwrap(), View { window: None, image: None });
    }

    #[test]
    fn captures_a_covered_window_only_where_the_system_can() {
        let fake = Fake { front: Cell::new(1), ..fake() };
        engine(&fake).capture(&window(), &|| false).unwrap();
        assert_eq!(*fake.log.borrow(), ["capture"]);
        let fake = Fake { front: Cell::new(1), behind: false, ..self::fake() };
        engine(&fake).capture(&window(), &|| false).unwrap();
        assert_eq!(*fake.log.borrow(), ["activate", "capture"]);
    }

    #[test]
    fn opens_the_application_that_was_found() {
        let fake = fake();
        let engine = engine(&fake);
        let app = engine.find("Notes").unwrap();
        assert_eq!(engine.open(&app, &|| false).unwrap(), window());
        let other = App { target: "/other".into(), ..app };
        assert_eq!(engine.open(&other, &|| false).unwrap_err(), Fault("app_not_found"));
        assert_eq!(engine.find("Verboo Code").unwrap_err(), Fault("app_blocked"));
    }

    fn with_screen() -> (Fake, Window) {
        let (fake, screen) = (fake(), Window::screen(1, 0, 0, 800, 400));
        fake.list.borrow_mut().push(screen.clone());
        (fake, screen)
    }

    #[test]
    fn acts_on_a_screen_without_bringing_a_window_forward() {
        let (fake, screen) = with_screen();
        fake.front.set(1);
        *fake.owner.borrow_mut() = None;
        let view = engine(&fake).act(&screen, &click(), &|| false).unwrap();
        assert_eq!(view.window, Some(screen.clone()));
        assert_eq!(*fake.log.borrow(), ["move 400 200", "Left down 1", "Left up 1", "capture"]);
        assert!(!engine(&fake).listed().unwrap()[1].blocked);
    }

    #[test]
    fn keeps_input_on_a_screen_away_from_the_product_and_the_dialogs_of_the_system() {
        let own = std::process::id() as i32;
        let text = || Action::Text { text: "a".into() };
        let keys = || Action::Keys { keys: vec!["enter".into()] };
        for (pid, app, code) in [(own, "Anything", "own_window"), (9, "SecurityAgent", "app_blocked")] {
            let (fake, screen) = with_screen();
            *fake.owner.borrow_mut() = program(pid, app);
            *fake.keyboard.borrow_mut() = program(pid, app);
            for action in [click(), text(), keys()] {
                assert_eq!(engine(&fake).act(&screen, &action, &|| false).unwrap_err(), Fault(code));
            }
            assert!(fake.log.borrow().is_empty());
        }
    }

    #[test]
    fn stops_typing_on_a_screen_when_another_program_takes_the_keyboard() {
        let (fake, screen) = with_screen();
        fake.steals_after.set(1);
        let typed = engine(&fake).act(&screen, &Action::Text { text: "a".repeat(64) }, &|| false);
        assert_eq!(typed.unwrap_err(), Fault("typing_interrupted"));
        assert_eq!(fake.log.borrow().len(), 2);
    }

    #[test]
    fn finds_the_window_of_an_application_that_already_is_in_front() {
        let fake = fake();
        fake.list.borrow_mut()[0].app_id = "/usr/bin/notes".into();
        let engine = engine(&fake);
        assert_eq!(engine.open(&engine.find("Notes").unwrap(), &|| false).unwrap().id, 7);
        assert_eq!(engine.open(&engine.find("Mail").unwrap(), &|| false).unwrap_err(), Fault("app_without_window"));
    }

    #[test]
    fn answers_with_the_screen_where_windows_cannot_be_listed() {
        let screen = Window::screen(1, 0, 0, 800, 400);
        let fake = Fake { lists: false, ..fake() };
        *fake.list.borrow_mut() = vec![screen.clone()];
        let engine = engine(&fake);
        assert_eq!(engine.open(&engine.find("Notes").unwrap(), &|| false).unwrap(), screen);
    }

    #[test]
    fn splits_text_at_line_breaks_without_cutting_characters() {
        assert_eq!(runs("a\n\tb"), ["a", "\n", "\t", "b"]);
        assert_eq!(runs(""), Vec::<&str>::new());
        let faces = "😀".repeat(9);
        assert_eq!(runs(&faces), ["😀".repeat(8).as_str(), "😀"]);
        assert_eq!(runs("aaaaaaaaaaaaaaa😀").len(), 2);
    }

    #[test]
    fn keeps_small_windows_and_limits_large_ones() {
        assert_eq!(fit(800.0, 600.0, MAX_EDGE), (800, 600));
        assert_eq!(fit(2940.0, 1470.0, MAX_EDGE), (1470, 735));
    }
}
