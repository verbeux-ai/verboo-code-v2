//! macOS: ScreenCaptureKit, accessibility and Quartz events, called through `macos.m`.
use crate::{
    arrow,
    engine::{Access, App, Button, Desktop, Point, Program, Window},
    picture::Pixels,
    Fault, Result,
};
use std::{
    cell::Cell,
    ffi::{c_char, c_int, c_void, CStr, CString},
    sync::OnceLock,
    time::Duration,
};

extern "C" {
    fn computer_access(capture: *mut bool, input: *mut bool);
    fn computer_confirm_capture();
    fn computer_guide_show(text: *const c_char) -> bool;
    fn computer_guide_hide();
    fn computer_guide_open() -> bool;
    fn computer_windows() -> *mut c_char;
    fn computer_activate(pid: c_int, x: f64, y: f64, width: f64, height: f64, title: *const c_char);
    fn computer_screens() -> *mut c_char;
    fn computer_front() -> *mut c_char;
    fn computer_owner_at(x: f64, y: f64) -> *mut c_char;
    fn computer_scale(x: f64, y: f64, width: f64, height: f64) -> f64;
    fn computer_capture(pid: c_int, x: f64, y: f64, width: f64, height: f64, pixels_wide: c_int, pixels_high: c_int) -> *mut u8;
    fn computer_aim(x: f64, y: f64, target: *mut Target) -> bool;
    fn computer_pointer(target: *const Target, event: c_int, x: f64, y: f64, button: c_int, count: c_int) -> bool;
    fn computer_scroll(target: *const Target, x: f64, y: f64, dx: c_int, dy: c_int) -> bool;
    fn computer_pointer_at(x: *mut f64, y: *mut f64) -> bool;
    fn computer_pointer_back(x: f64, y: f64);
    fn computer_arrow_show(pixels: *const u8, side: c_int, x: f64, y: f64, width: f64);
    fn computer_arrow_hide();
    fn computer_idle() -> f64;
    fn computer_key(code: u16, flags: u64) -> bool;
    fn computer_text(text: *const u16, length: usize) -> bool;
    fn computer_find_app(name: *const c_char) -> *mut c_char;
    fn computer_open_app(path: *const c_char) -> bool;
    fn computer_float_panel(window: *mut c_void, keyboard: bool, radius: f64);
    fn computer_show_quietly(window: *mut c_void);
    fn computer_show_panel(window: *mut c_void);
    fn computer_release_keyboard(window: *mut c_void);
    fn free(pointer: *mut c_void);
}

// The values of `pointer_event` in macos.h.
const MOVE: c_int = 0;
const DRAG: c_int = 1;
const DOWN: c_int = 2;
const UP: c_int = 3;

/// The window that receives pointer input; `pointer_target` in macos.h.
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Target {
    pid: c_int,
    window: i64,
    x: f64,
    y: f64,
    height: f64,
}

#[derive(Default)]
struct System {
    /// None while input goes through the pointer of the user.
    target: Cell<Option<Target>>,
}

impl System {
    fn pointer_event(&self, event: c_int, at: Point, button: c_int, count: c_int) -> Result<()> {
        let target = self.target.get();
        let target = target.as_ref().map_or(std::ptr::null(), std::ptr::from_ref);
        sent(unsafe { computer_pointer(target, event, at.x, at.y, button, count) })
    }
}

pub(crate) fn show_pointer(at: Point, _: f64) {
    /// Sharp on every display.
    const DETAIL: f64 = 3.0;
    static ARROW: OnceLock<Pixels> = OnceLock::new();
    let arrow = ARROW.get_or_init(|| arrow::arrow(DETAIL));
    unsafe { computer_arrow_show(arrow.data.as_ptr(), arrow.width as c_int, at.x - arrow::TIP, at.y - arrow::TIP, arrow::SIDE) }
}

pub(crate) fn hide_pointer() {
    unsafe { computer_arrow_hide() }
}

pub(crate) fn confirm_capture() {
    unsafe { computer_confirm_capture() }
}

pub(crate) unsafe fn show_guide(text: &str) -> bool {
    CString::new(text).is_ok_and(|text| computer_guide_show(text.as_ptr()))
}

pub(crate) unsafe fn hide_guide() {
    computer_guide_hide();
}

pub(crate) fn guide_open() -> bool {
    unsafe { computer_guide_open() }
}

pub(crate) fn desktop() -> Option<Box<dyn Desktop>> {
    Some(Box::new(System::default()))
}

pub(crate) unsafe fn float_panel(window: *mut c_void, keyboard: bool, radius: f64) {
    computer_float_panel(window, keyboard, radius);
}

pub(crate) unsafe fn show_quietly(window: *mut c_void) {
    computer_show_quietly(window);
}

pub(crate) unsafe fn show_panel(window: *mut c_void) {
    computer_show_panel(window);
}

pub(crate) unsafe fn release_keyboard(window: *mut c_void) {
    computer_release_keyboard(window);
}

#[derive(serde::Deserialize)]
struct Screen {
    number: u32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

fn sent(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(Fault("input_failed")) }
}

fn text(value: &str) -> Result<CString> {
    CString::new(value).map_err(|_| Fault("invalid_request"))
}

/// Reads JSON that the system side allocated, and releases it.
fn take<T: serde::de::DeserializeOwned>(pointer: *mut c_char) -> Option<T> {
    if pointer.is_null() {
        return None;
    }
    // The system side returns one terminated string and gives up its ownership.
    unsafe {
        let value = serde_json::from_slice(CStr::from_ptr(pointer).to_bytes()).ok();
        free(pointer.cast());
        value
    }
}

fn place(window: &Window) -> (f64, f64, f64, f64) {
    (f64::from(window.x), f64::from(window.y), f64::from(window.width), f64::from(window.height))
}

/// Whether another window, such as a dialog, lies completely over this one.
fn holds(outer: &Window, inner: &Window) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.x + inner.width <= outer.x + outer.width
        && inner.y + inner.height <= outer.y + outer.height
}

impl Desktop for System {
    fn access(&self) -> Access {
        let (mut capture, mut input) = (false, false);
        unsafe { computer_access(&mut capture, &mut input) };
        Access { capture, input }
    }

    fn windows(&self) -> Result<Vec<Window>> {
        let read = || {
            let mut list: Vec<Window> = take(unsafe { computer_windows() })?;
            let screens: Vec<Screen> = take(unsafe { computer_screens() })?;
            list.extend(screens.iter().map(|screen| Window::screen(screen.number, screen.x, screen.y, screen.width, screen.height)));
            Some(list)
        };
        read().ok_or(Fault("desktop_unavailable"))
    }

    fn activate(&self, window: &Window) -> Result<()> {
        let title = text(&window.title.replace('\0', ""))?;
        let (x, y, width, height) = place(window);
        unsafe { computer_activate(window.pid, x, y, width, height, title.as_ptr()) };
        Ok(())
    }

    /// Requires the application in front and, among its windows, this one first. A dialog inside the window belongs to it.
    fn focused(&self, window: &Window) -> bool {
        self.front().is_some_and(|front| front.pid == window.pid)
            && self.windows().is_ok_and(|list| {
                list.iter()
                    .find(|item| item.pid == window.pid)
                    .is_some_and(|item| item.id == window.id || holds(window, item))
            })
    }

    fn front(&self) -> Option<Program> {
        take(unsafe { computer_front() })
    }

    fn owner_at(&self, at: Point) -> Option<Program> {
        take(unsafe { computer_owner_at(at.x, at.y) })
    }

    fn reachable(&self, _: &Window) -> Result<()> {
        Ok(())
    }

    fn capture(&self, window: &Window, width: usize, height: usize) -> Result<Pixels> {
        let (x, y, wide, high) = place(window);
        let size = |value: usize| c_int::try_from(value).map_err(|_| Fault("capture_failed"));
        let pixels = unsafe { computer_capture(window.pid, x, y, wide, high, size(width)?, size(height)?) };
        if pixels.is_null() {
            return Err(Fault("capture_failed"));
        }
        // The system side allocated exactly these rows and gives up their ownership.
        let data = unsafe {
            let data = std::slice::from_raw_parts(pixels, width * height * 4).to_vec();
            free(pixels.cast());
            data
        };
        Ok(Pixels { width, height, data })
    }

    fn captures_behind(&self) -> bool {
        true
    }

    fn scale(&self, window: &Window) -> f64 {
        let (x, y, width, height) = place(window);
        unsafe { computer_scale(x, y, width, height) }
    }

    fn find(&self, name: &str) -> Result<App> {
        let name = text(name)?;
        take(unsafe { computer_find_app(name.as_ptr()) }).ok_or(Fault("app_not_found"))
    }

    fn open(&self, app: &App) -> Result<()> {
        let path = text(&app.target)?;
        if unsafe { computer_open_app(path.as_ptr()) } { Ok(()) } else { Err(Fault("app_not_opened")) }
    }

    fn pointer(&self) -> Option<Point> {
        let (mut x, mut y) = (0.0, 0.0);
        unsafe { computer_pointer_at(&mut x, &mut y) }.then_some(Point { x, y })
    }

    fn idle(&self) -> Option<Duration> {
        Duration::try_from_secs_f64(unsafe { computer_idle() }).ok()
    }

    /// A drag can start one of the system, which follows the pointer of the user.
    fn aim(&self, at: Point, drag: bool) -> bool {
        let mut target = Target::default();
        self.target.set((!drag && unsafe { computer_aim(at.x, at.y, &mut target) }).then_some(target));
        self.target.get().is_some()
    }

    fn put_back(&self, at: Point) {
        unsafe { computer_pointer_back(at.x, at.y) }
    }

    fn move_to(&self, at: Point) -> Result<()> {
        self.pointer_event(MOVE, at, 0, 1)
    }

    fn drag_to(&self, at: Point) -> Result<()> {
        self.pointer_event(DRAG, at, 0, 1)
    }

    fn button(&self, at: Point, button: Button, down: bool, count: u8) -> Result<()> {
        let number = match button {
            Button::Left => 0,
            Button::Right => 1,
            Button::Middle => 2,
        };
        self.pointer_event(if down { DOWN } else { UP }, at, number, c_int::from(count))
    }

    fn scroll(&self, at: Point, dx: i32, dy: i32) -> Result<()> {
        let target = self.target.get();
        let target = target.as_ref().map_or(std::ptr::null(), std::ptr::from_ref);
        sent(unsafe { computer_scroll(target, at.x, at.y, dx, dy) })
    }

    fn keys(&self, keys: &[String]) -> Result<()> {
        let (last, held) = keys.split_last().ok_or(Fault("unknown_key"))?;
        let mut flags = 0;
        for key in held {
            flags |= match key.as_str() {
                "cmd" | "super" => 1 << 20,
                "ctrl" => 1 << 18,
                "alt" => 1 << 19,
                "shift" => 1 << 17,
                _ => return Err(Fault("unknown_key")),
            };
        }
        sent(unsafe { computer_key(key_code(last).ok_or(Fault("unknown_key"))?, flags) })
    }

    fn text(&self, run: &str) -> Result<()> {
        let units: Vec<u16> = run.encode_utf16().collect();
        sent(unsafe { computer_text(units.as_ptr(), units.len()) })
    }
}

/// The virtual key codes of HIToolbox.
fn key_code(name: &str) -> Option<u16> {
    const CODES: &[(&str, u16)] = &[
        ("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9),
        ("b", 11), ("q", 12), ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17),
        ("1", 18), ("2", 19), ("3", 20), ("4", 21), ("6", 22), ("5", 23), ("=", 24), ("9", 25), ("7", 26),
        ("-", 27), ("8", 28), ("0", 29), ("]", 30), ("o", 31), ("u", 32), ("[", 33), ("i", 34), ("p", 35),
        ("enter", 36), ("l", 37), ("j", 38), ("'", 39), ("k", 40), (";", 41), ("\\", 42),
        (",", 43), ("/", 44), ("n", 45), ("m", 46), (".", 47), ("tab", 48), ("space", 49), ("`", 50),
        ("backspace", 51), ("escape", 53),
        ("f1", 122), ("f2", 120), ("f3", 99), ("f4", 118), ("f5", 96), ("f6", 97),
        ("f7", 98), ("f8", 100), ("f9", 101), ("f10", 109), ("f11", 103), ("f12", 111),
        ("home", 115), ("pageup", 116), ("delete", 117), ("end", 119), ("pagedown", 121),
        ("left", 123), ("right", 124), ("down", 125), ("up", 126),
    ];
    CODES.iter().find(|(key, _)| *key == name).map(|(_, code)| *code)
}
