//! Windows: GDI capture and `SendInput`.
//!
//! Input events, their timing, the key table and the integrity check are
//! derived from MiniSkydive's Python client (Apache-2.0), translated to Rust.
use crate::{
    engine::{Access, App, Button, Desktop, Point, Program, Window},
    picture::{Area, Pixels},
    shared::{match_name, notches},
    Fault, Result,
};
use serde::Deserialize;
use std::{
    ffi::c_void,
    mem::{size_of, zeroed},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    ptr::null_mut,
    time::Duration,
};
use windows_sys::{
    core::BOOL,
    Win32::{
        Foundation::{CloseHandle, HANDLE, HWND, LPARAM, POINT, RECT},
        Graphics::{
            Dwm::{
                DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
                DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            },
            Gdi::{
                BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC,
                ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HDC, HMONITOR,
                SRCCOPY,
            },
        },
        Security::{
            GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel, TOKEN_MANDATORY_LABEL,
            TOKEN_QUERY,
        },
        System::{
            SystemInformation::GetTickCount,
            Threading::{
                AttachThreadInput, GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
                QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::{
            HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
            Input::KeyboardAndMouse::{
                GetLastInputInfo, LASTINPUTINFO, SendInput, VkKeyScanW, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
                KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
                MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
                MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT,
            },
            WindowsAndMessaging::{
                BringWindowToTop, EnumChildWindows, EnumWindows, GetAncestor, GetClassNameW, GetCursorPos, GetForegroundWindow,
                GetSystemMetrics, GetWindowLongW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
                SetCursorPos, SetForegroundWindow, SetWindowPos, ShowWindow, WindowFromPoint, GA_ROOT, GWL_EXSTYLE, HWND_TOPMOST, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
                SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, WHEEL_DELTA, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
                WS_EX_TRANSPARENT,
            },
        },
    },
};

mod arrow;

pub(crate) use arrow::{hide_pointer, show_pointer};

struct System;

pub(crate) fn desktop() -> Option<Box<dyn Desktop>> {
    Some(Box::new(System))
}

/// Every position is a physical pixel, whatever the scaling of each monitor.
struct Physical(DPI_AWARENESS_CONTEXT);

impl Physical {
    fn new() -> Self {
        Self(unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) })
    }
}

impl Drop for Physical {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { SetThreadDpiAwarenessContext(self.0) };
        }
    }
}

pub(crate) fn show_quietly(window: isize, visible: bool) {
    let window = window as HWND;
    unsafe {
        ShowWindow(window, if visible { SW_SHOWNOACTIVATE } else { SW_HIDE });
        if visible {
            SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
        }
    }
}

pub(crate) fn round_corners(window: isize) {
    let preference = DWMWCP_ROUND;
    // Windows 10 does not know this attribute and keeps square corners.
    unsafe {
        DwmSetWindowAttribute(
            window as HWND,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            (&raw const preference).cast(),
            size_of_val(&preference) as u32,
        );
    }
}

fn handle(window: &Window) -> HWND {
    window.id as usize as HWND
}

fn attribute<T>(window: HWND, name: i32) -> Option<T> {
    // `T` is the plain structure the attribute is documented to fill.
    unsafe {
        let mut value: T = zeroed();
        (DwmGetWindowAttribute(window, name as u32, (&raw mut value).cast(), size_of::<T>() as u32) == 0).then_some(value)
    }
}

fn style(window: HWND) -> u32 {
    unsafe { GetWindowLongW(window, GWL_EXSTYLE) as u32 }
}

/// The visible frame of a top-level window that is on this desktop.
fn shown(window: HWND) -> Option<RECT> {
    if unsafe { IsWindowVisible(window) == 0 || IsIconic(window) != 0 } {
        return None;
    }
    if attribute::<u32>(window, DWMWA_CLOAKED).is_some_and(|cloaked| cloaked != 0) {
        return None;
    }
    attribute::<RECT>(window, DWMWA_EXTENDED_FRAME_BOUNDS).filter(|area| area.right > area.left && area.bottom > area.top)
}

unsafe extern "system" fn collect(window: HWND, list: LPARAM) -> BOOL {
    (*(list as *mut Vec<HWND>)).push(window);
    1
}

/// Top-level windows, the front one first.
fn top_level() -> Vec<HWND> {
    let mut list = Vec::new();
    unsafe { EnumWindows(Some(collect), &raw mut list as LPARAM) };
    list
}

unsafe extern "system" fn collect_screen(_: HMONITOR, _: HDC, area: *mut RECT, list: LPARAM) -> BOOL {
    (*(list as *mut Vec<RECT>)).push(*area);
    1
}

/// The screens, the main one first. Its corner is the origin of the desktop.
fn screens() -> Vec<Window> {
    let mut list: Vec<RECT> = Vec::new();
    unsafe { EnumDisplayMonitors(null_mut(), null_mut(), Some(collect_screen), &raw mut list as LPARAM) };
    list.sort_by_key(|area| ((area.left, area.top) != (0, 0), area.left, area.top));
    (0..)
        .zip(list)
        .map(|(number, area)| Window::screen(number, area.left, area.top, area.right - area.left, area.bottom - area.top))
        .collect()
}

fn wide(text: &[u16]) -> String {
    let end = text.iter().position(|unit| *unit == 0).unwrap_or(text.len());
    String::from_utf16_lossy(&text[..end])
}

fn class(window: HWND) -> String {
    let mut name = [0; 256];
    unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) };
    wide(&name)
}

fn title(window: HWND) -> String {
    let mut text = [0; 512];
    unsafe { GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32) };
    wide(&text)
}

fn process(window: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

/// Closes the handle whatever happened while it was used.
fn with_process<T>(pid: u32, read: impl FnOnce(HANDLE) -> Option<T>) -> Option<T> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let value = read(process);
        CloseHandle(process);
        value
    }
}

fn program(pid: u32) -> Option<String> {
    with_process(pid, |process| {
        let mut name = [0; 1024];
        let mut size = name.len() as u32;
        (unsafe { QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size) } != 0).then(|| wide(&name))
    })
}

/// The program that shows a window, named as its file is.
fn owner(window: HWND) -> Program {
    let pid = application(window);
    let app_id = program(pid).unwrap_or_else(|| "unknown".into());
    let app = app_id.rsplit('\\').next().unwrap_or_default();
    let app = app.strip_suffix(".exe").or_else(|| app.strip_suffix(".EXE")).unwrap_or(app).to_owned();
    Program { pid: pid as i32, app, app_id }
}

struct Inner {
    frame: u32,
    found: u32,
}

unsafe extern "system" fn find_inner(window: HWND, search: LPARAM) -> BOOL {
    let search = &mut *(search as *mut Inner);
    let pid = process(window);
    if pid != 0 && pid != search.frame && class(window) == "Windows.UI.Core.CoreWindow" {
        search.found = pid;
        return 0;
    }
    1
}

/// The process a window belongs to. Store applications are drawn inside a frame
/// of a shared system process, which would hide what they are.
fn application(window: HWND) -> u32 {
    let pid = process(window);
    if class(window) != "ApplicationFrameWindow" {
        return pid;
    }
    let mut search = Inner { frame: pid, found: pid };
    unsafe { EnumChildWindows(window, Some(find_inner), &raw mut search as LPARAM) };
    search.found
}

/// The integrity level of a process; a higher one ignores input from a lower one.
fn integrity(process: HANDLE) -> Option<u32> {
    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        // The label holds pointers, so the storage has their alignment.
        let mut storage = [0u64; 16];
        let mut size = 0;
        let read = GetTokenInformation(token, TokenIntegrityLevel, storage.as_mut_ptr().cast(), size_of_val(&storage) as u32, &mut size);
        CloseHandle(token);
        if read == 0 {
            return None;
        }
        let sid = (*storage.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        let count = *GetSidSubAuthorityCount(sid);
        Some(*GetSidSubAuthority(sid, u32::from(count).checked_sub(1)?))
    }
}

fn mouse(flags: u32, dx: i32, dy: i32, data: i32) -> INPUT {
    let event = MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 };
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: event } }
}

fn key(code: u16, scan: u16, flags: u32) -> INPUT {
    let event = KEYBDINPUT { wVk: code, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: event } }
}

fn send(events: &[INPUT]) -> Result<()> {
    let count = unsafe { SendInput(events.len() as u32, events.as_ptr(), size_of::<INPUT>() as i32) };
    if count as usize == events.len() { Ok(()) } else { Err(Fault("input_failed")) }
}

/// Moves the pointer, counted from 0 to 65535 over all monitors, and acts there.
/// Windows does not put a movement of the user between the two.
fn place(at: Point, then: &[INPUT]) -> Result<()> {
    let _physical = Physical::new();
    let metric = |index| f64::from(unsafe { GetSystemMetrics(index) });
    let (width, height) = (metric(SM_CXVIRTUALSCREEN), metric(SM_CYVIRTUALSCREEN));
    if width < 2.0 || height < 2.0 {
        return Err(Fault("input_failed"));
    }
    let part = |value: f64, size: f64| (value * 65535.0 / (size - 1.0)).clamp(0.0, 65535.0).round() as i32;
    let movement = mouse(
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        part(at.x.round() - metric(SM_XVIRTUALSCREEN), width),
        part(at.y.round() - metric(SM_YVIRTUALSCREEN), height),
        0,
    );
    send(&[&[movement], then].concat())
}

fn key_code(name: &str) -> Option<u16> {
    const CODES: &[(&str, u16)] = &[
        ("ctrl", 0x11), ("cmd", 0x11), ("alt", 0x12), ("shift", 0x10), ("super", 0x5B),
        ("enter", 0x0D), ("tab", 0x09), ("space", 0x20), ("backspace", 0x08), ("delete", 0x2E), ("escape", 0x1B),
        ("pageup", 0x21), ("pagedown", 0x22), ("end", 0x23), ("home", 0x24),
        ("left", 0x25), ("up", 0x26), ("right", 0x27), ("down", 0x28),
        ("f1", 0x70), ("f2", 0x71), ("f3", 0x72), ("f4", 0x73), ("f5", 0x74), ("f6", 0x75),
        ("f7", 0x76), ("f8", 0x77), ("f9", 0x78), ("f10", 0x79), ("f11", 0x7A), ("f12", 0x7B),
    ];
    if let Some((_, code)) = CODES.iter().find(|(key, _)| *key == name) {
        return Some(*code);
    }
    let [byte] = name.as_bytes() else { return None };
    match byte {
        b'a'..=b'z' => Some(u16::from(byte.to_ascii_uppercase())),
        b'0'..=b'9' => Some(u16::from(*byte)),
        // Punctuation sits on different keys in each keyboard layout.
        b'!'..=b'~' => match unsafe { VkKeyScanW(u16::from(*byte)) } {
            -1 => None,
            found => Some(found as u16 & 0xFF),
        },
        _ => None,
    }
}

/// The navigation keys share a code with the numeric keypad and need to be told apart.
fn extended(code: u16) -> u32 {
    if matches!(code, 0x21..=0x28 | 0x2E | 0x5B) { KEYEVENTF_EXTENDEDKEY } else { 0 }
}

/// What other applications draw over the window. Overlays that let clicks
/// through are left alone, since the user sees the window through them.
fn above(window: &Window) -> Vec<Area> {
    let mut covering = Vec::new();
    for other in top_level() {
        if other == handle(window) {
            break;
        }
        let Some(area) = shown(other) else { continue };
        let overlaps = area.left < window.x + window.width
            && area.right > window.x
            && area.top < window.y + window.height
            && area.bottom > window.y;
        if !overlaps || application(other) as i32 == window.pid {
            continue;
        }
        if style(other) & (WS_EX_TRANSPARENT | WS_EX_LAYERED) == WS_EX_TRANSPARENT | WS_EX_LAYERED {
            continue;
        }
        covering.push(Area {
            left: area.left - window.x,
            top: area.top - window.y,
            right: area.right - window.x,
            bottom: area.bottom - window.y,
        });
    }
    covering
}

#[derive(Deserialize)]
struct Start {
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "AppID")]
    id: String,
}

/// Runs without opening a console window.
fn hidden(program: &str) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stderr(Stdio::null());
    command
}

/// Entries of the Start menu, which include programs and store applications.
fn start_menu() -> Result<Vec<Start>> {
    let root = std::env::var("SystemRoot").map_err(|_| Fault("desktop_unavailable"))?;
    let output = hidden(&format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"))
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg("[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress @(Get-StartApps | Select-Object Name,AppID)")
        .output()
        .map_err(|_| Fault("desktop_unavailable"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str(text.trim().trim_start_matches('\u{feff}')).map_err(|_| Fault("desktop_unavailable"))
}

impl Desktop for System {
    /// A decision of the user only on macOS. Windows refuses per window; see `reachable`.
    fn access(&self) -> Access {
        Access { capture: true, input: true }
    }

    fn windows(&self) -> Result<Vec<Window>> {
        let _physical = Physical::new();
        let mut list = Vec::new();
        for window in top_level() {
            let Some(area) = shown(window) else { continue };
            let (width, height) = (area.right - area.left, area.bottom - area.top);
            let title = title(window);
            if width < 40
                || height < 40
                || title.is_empty()
                || style(window) & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0
                || class(window) == "Progman"
            {
                continue;
            }
            let Program { pid, app, app_id } = owner(window);
            list.push(Window {
                id: window as usize as u64, pid, app, app_id, title, x: area.left, y: area.top, width, height, screen: false,
            });
        }
        list.extend(screens());
        Ok(list)
    }

    /// Follows the order least visible to the user. Windows only lets the process
    /// that received the last input change the front window.
    fn activate(&self, window: &Window) -> Result<()> {
        let target = handle(window);
        unsafe {
            SetForegroundWindow(target);
            if self.focused(window) {
                return Ok(());
            }
            let own = GetCurrentThreadId();
            let front = GetForegroundWindow();
            if !front.is_null() {
                let other = GetWindowThreadProcessId(front, null_mut());
                if other != 0 && other != own {
                    AttachThreadInput(own, other, 1);
                    BringWindowToTop(target);
                    SetForegroundWindow(target);
                    AttachThreadInput(own, other, 0);
                }
            }
            if self.focused(window) {
                return Ok(());
            }
            // A pointer event without movement makes this process the last one with input.
            send(&[mouse(MOUSEEVENTF_MOVE, 0, 0, 0)])?;
            SetForegroundWindow(target);
        }
        Ok(())
    }

    /// Accepts the window and the dialogs of the same application over it.
    fn focused(&self, window: &Window) -> bool {
        let _physical = Physical::new();
        let front = unsafe { GetForegroundWindow() };
        if front.is_null() {
            return false;
        }
        front == handle(window)
            || application(front) as i32 == window.pid
                && shown(front).is_some_and(|area| {
                    area.left >= window.x
                        && area.top >= window.y
                        && area.right <= window.x + window.width
                        && area.bottom <= window.y + window.height
                })
    }

    fn front(&self) -> Option<Program> {
        let front = unsafe { GetForegroundWindow() };
        (!front.is_null()).then(|| owner(front))
    }

    fn owner_at(&self, at: Point) -> Option<Program> {
        let _physical = Physical::new();
        let hit = unsafe { WindowFromPoint(POINT { x: at.x.round() as i32, y: at.y.round() as i32 }) };
        if hit.is_null() {
            return None;
        }
        let root = unsafe { GetAncestor(hit, GA_ROOT) };
        Some(owner(if root.is_null() { hit } else { root }))
    }

    /// Refuses a program that runs as administrator: Windows would discard the
    /// input without telling this process.
    fn reachable(&self, window: &Window) -> Result<()> {
        let Some(own) = integrity(unsafe { GetCurrentProcess() }) else { return Ok(()) };
        match with_process(window.pid as u32, integrity) {
            Some(level) if level <= own => Ok(()),
            _ => Err(Fault("window_elevated")),
        }
    }

    fn capture(&self, window: &Window, width: usize, height: usize) -> Result<Pixels> {
        let _physical = Physical::new();
        let failed = Fault("capture_failed");
        let (wide, high) = (window.width, window.height);
        let mut pixels = unsafe {
            let screen = GetDC(null_mut());
            if screen.is_null() {
                return Err(failed);
            }
            let memory = CreateCompatibleDC(screen);
            let mut header: BITMAPINFO = zeroed();
            header.bmiHeader = BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: wide,
                // Negative: the first row is the top one.
                biHeight: -high,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..zeroed()
            };
            let mut bits: *mut c_void = null_mut();
            let bitmap = CreateDIBSection(memory, &header, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let mut data = None;
            if !memory.is_null() && !bitmap.is_null() && !bits.is_null() {
                let previous = SelectObject(memory, bitmap);
                if BitBlt(memory, 0, 0, wide, high, screen, window.x, window.y, SRCCOPY | CAPTUREBLT) != 0 {
                    let source = std::slice::from_raw_parts(bits.cast::<u8>(), wide as usize * high as usize * 4);
                    data = Some(source.chunks_exact(4).flat_map(|pixel| [pixel[2], pixel[1], pixel[0], 255]).collect());
                }
                SelectObject(memory, previous);
            }
            DeleteObject(bitmap);
            DeleteDC(memory);
            ReleaseDC(null_mut(), screen);
            Pixels { width: wide as usize, height: high as usize, data: data.ok_or(failed)? }
        };
        if !window.screen {
            for area in above(window) {
                pixels.fill(area, [128; 3]);
            }
        }
        Ok(pixels.shrink(width, height))
    }

    fn captures_behind(&self) -> bool {
        false
    }

    fn scale(&self, _: &Window) -> f64 {
        1.0
    }

    fn find(&self, name: &str) -> Result<App> {
        let mut best = None;
        for entry in start_menu()? {
            let score = match_name(&entry.name, name);
            if score > best.as_ref().map_or(0, |(score, _)| *score) {
                best = Some((score, entry));
            }
        }
        let (_, entry) = best.ok_or(Fault("app_not_found"))?;
        Ok(App { app: entry.name, app_id: entry.id.clone(), target: entry.id })
    }

    fn open(&self, app: &App) -> Result<()> {
        let root = std::env::var("SystemRoot").map_err(|_| Fault("app_not_opened"))?;
        // Explorer opens the entry as the Start menu does and always reports an error status.
        hidden(&format!(r"{root}\explorer.exe"))
            .arg(format!(r"shell:AppsFolder\{}", app.target))
            .stdout(Stdio::null())
            .spawn()
            .map(drop)
            .map_err(|_| Fault("app_not_opened"))
    }

    fn put_back(&self, at: Point) {
        let _physical = Physical::new();
        unsafe { SetCursorPos(at.x as i32, at.y as i32) };
    }

    fn pointer(&self) -> Option<Point> {
        let _physical = Physical::new();
        let mut at = POINT { x: 0, y: 0 };
        (unsafe { GetCursorPos(&mut at) } != 0).then(|| Point { x: at.x.into(), y: at.y.into() })
    }

    fn idle(&self) -> Option<Duration> {
        let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        // Both clocks start again together after 49 days.
        (unsafe { GetLastInputInfo(&mut last) } != 0)
            .then(|| Duration::from_millis(unsafe { GetTickCount() }.wrapping_sub(last.dwTime).into()))
    }

    fn move_to(&self, at: Point) -> Result<()> {
        place(at, &[])
    }

    fn drag_to(&self, at: Point) -> Result<()> {
        place(at, &[])
    }

    fn button(&self, at: Point, button: Button, down: bool, _: u8) -> Result<()> {
        let (press, release) = match button {
            Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            Button::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        };
        place(at, &[mouse(if down { press } else { release }, 0, 0, 0)])
    }

    fn scroll(&self, at: Point, dx: i32, dy: i32) -> Result<()> {
        let mut events = Vec::new();
        // A positive wheel turns away from the user, which shows what is above.
        if dy != 0 {
            events.push(mouse(MOUSEEVENTF_WHEEL, 0, 0, -notches(dy) * WHEEL_DELTA as i32));
        }
        if dx != 0 {
            events.push(mouse(MOUSEEVENTF_HWHEEL, 0, 0, notches(dx) * WHEEL_DELTA as i32));
        }
        if events.is_empty() { Ok(()) } else { place(at, &events) }
    }

    fn keys(&self, keys: &[String]) -> Result<()> {
        let codes = keys.iter().map(|name| key_code(name)).collect::<Option<Vec<_>>>().ok_or(Fault("unknown_key"))?;
        let mut pressed = Vec::new();
        let mut outcome = Ok(());
        for code in codes {
            outcome = send(&[key(code, 0, extended(code))]);
            if outcome.is_err() {
                break;
            }
            pressed.push(code);
            self.sleep(Duration::from_millis(10));
        }
        // Whatever was pressed is released, in the opposite order.
        for code in pressed.into_iter().rev() {
            outcome = outcome.and(send(&[key(code, 0, extended(code) | KEYEVENTF_KEYUP)]));
        }
        outcome
    }

    fn text(&self, run: &str) -> Result<()> {
        let events: Vec<INPUT> = run
            .encode_utf16()
            .flat_map(|unit| [key(0, unit, KEYEVENTF_UNICODE), key(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)])
            .collect();
        send(&events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_named_and_printed_keys() {
        assert_eq!(key_code("enter"), Some(0x0D));
        assert_eq!(key_code("a"), Some(0x41));
        assert_eq!(key_code("7"), Some(0x37));
        assert_eq!(key_code("hyper"), None);
        assert_eq!(extended(0x25), KEYEVENTF_EXTENDEDKEY);
    }
}
