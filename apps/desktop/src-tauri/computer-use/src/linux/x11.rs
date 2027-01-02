//! X11: the window list of the window manager, pictures of the root window and `XTEST` input.
//!
//! The order of the input events and their timing are derived from MiniSkydive's
//! Linux client (Apache-2.0), which runs external programs for the same requests.
use super::{applications, keys};
use crate::{
    engine::{Access, App, Button, Desktop, Point, Program, Window},
    picture::{Area, Pixels},
    shared::notches,
    Fault, Result,
};
use std::{cell::RefCell, collections::HashMap, error::Error, time::Duration};
use x11rb::{
    connection::Connection,
    protocol::{
        randr::ConnectionExt as _,
        res::{ClientIdMask, ClientIdSpec, ConnectionExt as _},
        screensaver::ConnectionExt as _,
        shape::{ConnectionExt as _, SK},
        xkb::{ConnectionExt as _, ID},
        xproto::{
            AtomEnum, ClientMessageEvent, ConnectionExt as _, EventMask, ImageFormat, KeyButMask, MapState, WindowClass,
            BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, KEY_PRESS_EVENT, KEY_RELEASE_EVENT, MOTION_NOTIFY_EVENT,
        },
        xtest::ConnectionExt as _,
    },
    rust_connection::RustConnection,
    wrapper::ConnectionExt as _,
};

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        UTF8_STRING,
        _GTK_FRAME_EXTENTS,
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_CLIENT_LIST_STACKING,
        _NET_CURRENT_DESKTOP,
        _NET_FRAME_EXTENTS,
        _NET_WM_DESKTOP,
        _NET_WM_NAME,
        _NET_WM_PID,
        _NET_WM_STATE,
        _NET_WM_STATE_ABOVE,
        _NET_WM_STATE_HIDDEN,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_DESKTOP,
        _NET_WM_WINDOW_TYPE_DOCK,
    }
}

/// Lets an application read a changed keyboard before its keys arrive.
const KEYBOARD_CHANGE: Duration = Duration::from_millis(40);
const BETWEEN_KEYS: Duration = Duration::from_millis(6);
const EVERY_DESKTOP: u32 = u32::MAX;

type Reply<T> = std::result::Result<T, Box<dyn Error>>;

pub(super) struct X11 {
    connection: RustConnection,
    root: u32,
    /// Red, green and blue bits of a pixel.
    masks: [u32; 3],
    atoms: Atoms,
    /// Unused keys that print a character for now, by symbol.
    borrowed: RefCell<Vec<(u32, u8)>>,
}

/// The keyboard as it is when a run of text starts.
struct Keyboard {
    first: u8,
    /// Symbols of each key.
    columns: usize,
    symbols: Vec<u32>,
    /// Layout in use, counted from 0.
    group: usize,
    capitals: bool,
}

impl Keyboard {
    /// The key for a symbol and whether it needs Shift.
    fn find(&self, symbol: u32) -> Option<(u8, bool)> {
        self.symbols.chunks_exact(self.columns).enumerate().find_map(|(index, row)| {
            let level = (0..2).find(|level| row.get(self.group * 2 + level) == Some(&symbol))?;
            // Caps lock exchanges the two levels of a letter.
            let letter = char::from_u32(symbol).is_some_and(|character| character.is_alphabetic() && symbol < 0x100);
            Some((self.first.checked_add(u8::try_from(index).ok()?)?, (level == 1) != (letter && self.capitals)))
        })
    }

    fn unused(&self) -> impl Iterator<Item = u8> + '_ {
        let free = self.symbols.chunks_exact(self.columns).enumerate().filter(|(_, row)| row.iter().all(|symbol| *symbol == 0));
        free.filter_map(|(index, _)| self.first.checked_add(u8::try_from(index).ok()?))
    }
}

/// Scales the bits of one color to a byte.
fn channel(pixel: u32, mask: u32) -> u8 {
    let value = (pixel & mask) >> mask.trailing_zeros().min(31);
    let bits = mask.count_ones();
    if bits > 8 { (value >> (bits - 8)) as u8 } else { (value << (8 - bits)) as u8 }
}

fn modifier(name: &str) -> bool {
    matches!(name, "ctrl" | "cmd" | "shift" | "alt" | "super")
}

/// Gives the keyboard to a window of this application that the user just opened
/// with the shortcut. Window managers refuse it to a program in the background.
/// Waits for the window to appear, so it does not belong on the main thread.
pub fn take_keyboard(window: u32) {
    /// The window manager did not show the window yet, or is about to answer.
    const PAUSE: Duration = Duration::from_millis(40);
    let Some(desktop) = X11::open() else { return };
    let mut asked = 0;
    for _ in 0..25 {
        if desktop.active() == Some(window) {
            return;
        }
        if asked < 3 && desktop.clients().contains(&window) {
            asked += 1;
            let _ = desktop.front_for_user(window);
        }
        std::thread::sleep(PAUSE);
    }
}

impl X11 {
    /// Connects to the display of the session; none when there is no usable one.
    pub fn open() -> Option<Self> {
        let (connection, number) = x11rb::connect(None).ok()?;
        let screen = connection.setup().roots.get(number)?;
        let (root, depth) = (screen.root, screen.root_depth);
        let wide = connection.setup().pixmap_formats.iter().any(|format| format.depth == depth && format.bits_per_pixel == 32);
        let visual = screen.allowed_depths.iter().flat_map(|depth| &depth.visuals).find(|visual| visual.visual_id == screen.root_visual)?;
        let masks = [visual.red_mask, visual.green_mask, visual.blue_mask];
        let atoms = Atoms::new(&connection).ok()?.reply().ok()?;
        connection.xtest_get_version(2, 2).ok()?.reply().ok()?;
        (wide && masks.iter().all(|mask| *mask != 0)).then_some(Self { connection, root, masks, atoms, borrowed: RefCell::default() })
    }

    /// Asks the window manager for the keyboard as the user does.
    fn front_for_user(&self, window: u32) -> Reply<()> {
        // 2 marks a request of the user, which window managers do not refuse.
        let event = ClientMessageEvent::new(32, window, self.atoms._NET_ACTIVE_WINDOW, [2, 0, 0, 0, 0]);
        self.connection.send_event(false, self.root, EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY, event)?.check()?;
        Ok(())
    }

    fn numbers(&self, window: u32, name: u32) -> Vec<u32> {
        let read = || -> Reply<Vec<u32>> {
            let reply = self.connection.get_property(false, window, name, AtomEnum::ANY, 0, 65_536)?.reply()?;
            Ok(reply.value32().map(Iterator::collect).unwrap_or_default())
        };
        // A window can close between two requests.
        read().unwrap_or_default()
    }

    fn text_of(&self, window: u32, name: u32) -> String {
        let read = || -> Reply<String> {
            let reply = self.connection.get_property(false, window, name, AtomEnum::ANY, 0, 1024)?.reply()?;
            Ok(String::from_utf8_lossy(&reply.value).into_owned())
        };
        read().unwrap_or_default()
    }

    /// The windows of applications, the front one last.
    fn clients(&self) -> Vec<u32> {
        let stacked = self.numbers(self.root, self.atoms._NET_CLIENT_LIST_STACKING);
        if stacked.is_empty() { self.numbers(self.root, self.atoms._NET_CLIENT_LIST) } else { stacked }
    }

    /// The process that opened the connection of a window. What the window says
    /// about itself is a number of another system for a packaged application.
    fn process(&self, window: u32) -> i32 {
        let ask = || -> Reply<Option<u32>> {
            let wanted = ClientIdSpec { client: window, mask: ClientIdMask::LOCAL_CLIENT_PID };
            let reply = self.connection.res_query_client_ids(&[wanted])?.reply()?;
            Ok(reply.ids.iter().find_map(|id| id.value.first().copied()))
        };
        let known = ask().ok().flatten().filter(|pid| *pid != 0);
        let pid = known.or_else(|| self.numbers(window, self.atoms._NET_WM_PID).first().copied());
        // Without a process the window still has to be told from others.
        pid.and_then(|pid| i32::try_from(pid).ok()).unwrap_or_else(|| -i32::try_from(window).unwrap_or(i32::MAX))
    }

    fn program(&self, window: u32) -> Program {
        let pid = self.process(window);
        let file = std::fs::read_link(format!("/proc/{pid}/exe")).map(|path| path.to_string_lossy().into_owned()).unwrap_or_default();
        let class = self.text_of(window, AtomEnum::WM_CLASS.into());
        let name = class.split('\0').filter(|part| !part.is_empty()).last().or_else(|| file.rsplit('/').next());
        Program { pid, app: name.unwrap_or_default().to_owned(), app_id: file }
    }

    /// Where the contents of a window are on the screen.
    fn contents(&self, window: u32) -> Option<Area> {
        let read = || -> Reply<Area> {
            let size = self.connection.get_geometry(window)?.reply()?;
            let at = self.connection.translate_coordinates(window, self.root, 0, 0)?.reply()?;
            let (left, top) = (i32::from(at.dst_x), i32::from(at.dst_y));
            Ok(Area { left, top, right: left + i32::from(size.width), bottom: top + i32::from(size.height) })
        };
        read().ok()
    }

    /// The window as the user sees it: with its title bar and without the shadow it draws itself.
    fn frame(&self, window: u32) -> Option<Area> {
        let area = self.contents(window)?;
        let edges = |name, sign: i32| match self.numbers(window, name).as_slice() {
            [left, right, top, bottom] if left | right | top | bottom != 0 => {
                Some([*left, *right, *top, *bottom].map(|edge| sign * i32::try_from(edge).unwrap_or(0)))
            }
            _ => None,
        };
        let edges = edges(self.atoms._GTK_FRAME_EXTENTS, -1).or_else(|| edges(self.atoms._NET_FRAME_EXTENTS, 1)).unwrap_or_default();
        let [left, right, top, bottom] = edges;
        Some(Area { left: area.left - left, top: area.top - top, right: area.right + right, bottom: area.bottom + bottom })
    }

    /// Whether the user can see the window now.
    fn shown(&self, window: u32) -> bool {
        let viewable = || -> Reply<bool> {
            Ok(self.connection.get_window_attributes(window)?.reply()?.map_state == MapState::VIEWABLE)
        };
        let current = self.numbers(self.root, self.atoms._NET_CURRENT_DESKTOP).first().copied();
        let desktop = self.numbers(window, self.atoms._NET_WM_DESKTOP).first().copied();
        let here = desktop.is_none_or(|desktop| desktop == EVERY_DESKTOP || current.is_none_or(|current| current == desktop));
        here && !self.numbers(window, self.atoms._NET_WM_STATE).contains(&self.atoms._NET_WM_STATE_HIDDEN) && viewable().unwrap_or(false)
    }

    /// Panels and the desktop itself are part of the screen and not windows of applications.
    fn furniture(&self, window: u32) -> bool {
        let kinds = self.numbers(window, self.atoms._NET_WM_WINDOW_TYPE);
        kinds.iter().any(|kind| [self.atoms._NET_WM_WINDOW_TYPE_DESKTOP, self.atoms._NET_WM_WINDOW_TYPE_DOCK].contains(kind))
    }

    /// The ancestor of a window directly on the screen, which window managers add.
    fn outermost(&self, window: u32) -> u32 {
        let mut current = window;
        while let Some(parent) = self.connection.query_tree(current).ok().and_then(|asked| asked.reply().ok()).map(|tree| tree.parent) {
            if parent == self.root || parent == x11rb::NONE {
                break;
            }
            current = parent;
        }
        current
    }

    /// The windows of applications by their outermost ancestor.
    fn owners(&self) -> HashMap<u32, u32> {
        self.clients().into_iter().map(|window| (self.outermost(window), window)).collect()
    }

    /// Windows that only draw over others let every click through.
    fn clickable(&self, window: u32) -> bool {
        let ask = || -> Reply<bool> { Ok(!self.connection.shape_get_rectangles(window, SK::INPUT)?.reply()?.rectangles.is_empty()) };
        ask().unwrap_or(true)
    }

    /// Visible windows directly on the screen from the lowest to the highest.
    fn outer(&self) -> Vec<u32> {
        let ask = || -> Reply<Vec<u32>> { Ok(self.connection.query_tree(self.root)?.reply()?.children) };
        let drawn = |window: &u32| -> bool {
            let ask = || -> Reply<bool> {
                let attributes = self.connection.get_window_attributes(*window)?.reply()?;
                Ok(attributes.map_state == MapState::VIEWABLE && attributes.class == WindowClass::INPUT_OUTPUT)
            };
            ask().unwrap_or(false)
        };
        ask().unwrap_or_default().into_iter().filter(drawn).collect()
    }

    /// What has to be hidden in a picture: other applications over a window, and
    /// the floating bar of this product, which lets clicks through while the agent acts.
    fn covering(&self, window: &Window) -> Vec<Area> {
        let owners = self.owners();
        let own = i32::try_from(std::process::id()).unwrap_or(0);
        let outer = self.outer();
        let start = if window.screen { 0 } else {
            let outermost = self.outermost(u32::try_from(window.id).unwrap_or(0));
            outer.iter().position(|item| *item == outermost).map_or(0, |index| index + 1)
        };
        let hides = |item: &u32| {
            let client = owners.get(item).copied().unwrap_or(*item);
            let process = self.process(client);
            if window.screen {
                return process == own && self.numbers(client, self.atoms._NET_WM_STATE).contains(&self.atoms._NET_WM_STATE_ABOVE);
            }
            process == own || process != window.pid && self.clickable(*item)
        };
        outer[start..].iter().filter(|item| hides(item)).filter_map(|item| {
            owners.get(item).and_then(|client| self.frame(*client)).or_else(|| self.contents(*item))
        }).collect()
    }

    /// A part of the screen. What lies outside the screen stays black.
    fn picture(&self, window: &Window) -> Reply<Pixels> {
        let screen = self.connection.get_geometry(self.root)?.reply()?;
        let (wide, high) = (usize::try_from(window.width)?, usize::try_from(window.height)?);
        let mut data = vec![0; wide * high * 4];
        for pixel in data.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        let (left, top) = (window.x.max(0), window.y.max(0));
        let right = (window.x + window.width).min(i32::from(screen.width));
        let bottom = (window.y + window.height).min(i32::from(screen.height));
        if right <= left || bottom <= top {
            return Err("outside the screen".into());
        }
        let (columns, rows) = (u16::try_from(right - left)?, u16::try_from(bottom - top)?);
        let image = self.connection.get_image(ImageFormat::Z_PIXMAP, self.root, i16::try_from(left)?, i16::try_from(top)?, columns, rows, u32::MAX)?.reply()?;
        let (shift, skip) = (usize::try_from(left - window.x)?, usize::try_from(top - window.y)?);
        let little = self.connection.setup().image_byte_order == x11rb::protocol::xproto::ImageOrder::LSB_FIRST;
        for (row, line) in image.data.chunks_exact(usize::from(columns) * 4).enumerate() {
            let start = ((row + skip) * wide + shift) * 4;
            for (pixel, source) in data[start..].chunks_exact_mut(4).zip(line.chunks_exact(4)) {
                let bytes = [source[0], source[1], source[2], source[3]];
                let value = if little { u32::from_le_bytes(bytes) } else { u32::from_be_bytes(bytes) };
                for (byte, mask) in pixel.iter_mut().zip(self.masks) {
                    *byte = channel(value, mask);
                }
            }
        }
        Ok(Pixels { width: wide, height: high, data })
    }

    fn active(&self) -> Option<u32> {
        self.numbers(self.root, self.atoms._NET_ACTIVE_WINDOW).first().copied().filter(|window| *window != x11rb::NONE)
    }

    fn event(&self, kind: u8, detail: u8, at: Option<Point>) -> Result<()> {
        let part = |value: f64| value.round().clamp(f64::from(i16::MIN), f64::from(i16::MAX)) as i16;
        let (root, x, y) = at.map_or((x11rb::NONE, 0, 0), |at| (self.root, part(at.x), part(at.y)));
        let send = || -> Reply<()> {
            self.connection.xtest_fake_input(kind, detail, 0, root, x, y, 0)?.check()?;
            Ok(())
        };
        send().map_err(|_| Fault("input_failed"))
    }

    fn keyboard(&self) -> Reply<Keyboard> {
        let setup = self.connection.setup();
        let (first, last) = (setup.min_keycode, setup.max_keycode);
        let map = self.connection.get_keyboard_mapping(first, last - first + 1)?.reply()?;
        self.connection.xkb_use_extension(1, 0)?.reply()?;
        let group = u8::from(self.connection.xkb_get_state(ID::USE_CORE_KBD.into())?.reply()?.group);
        let capitals = self.connection.query_pointer(self.root)?.reply()?.mask.contains(KeyButMask::LOCK);
        // The plain list of symbols holds two layouts; the others share the first one.
        let columns = usize::from(map.keysyms_per_keycode).max(1);
        let group = if group < 2 && columns >= 4 { usize::from(group) } else { 0 };
        Ok(Keyboard { first, columns, symbols: map.keysyms, group, capitals })
    }

    fn assign(&self, key: u8, symbol: u32) -> Reply<()> {
        // The same symbol in both layouts, with and without Shift.
        self.connection.change_keyboard_mapping(1, key, 4, &[symbol; 4])?.check()?;
        Ok(())
    }

    /// Lets an unused key print a symbol that the keyboard of the user lacks.
    fn borrow(&self, keyboard: &Keyboard, symbol: u32) -> Result<u8> {
        let failed = |_| Fault("input_failed");
        let mut borrowed = self.borrowed.borrow_mut();
        if let Some((_, key)) = borrowed.iter().find(|(known, _)| *known == symbol) {
            return Ok(*key);
        }
        let free = keyboard.unused().find(|key| !borrowed.iter().any(|(_, used)| used == key));
        let key = match free {
            Some(key) => key,
            // The oldest one is used again once the application read what it typed.
            None if !borrowed.is_empty() => {
                self.sleep(KEYBOARD_CHANGE * 4);
                borrowed.remove(0).1
            }
            None => return Err(Fault("input_failed")),
        };
        self.assign(key, symbol).map_err(failed)?;
        borrowed.push((symbol, key));
        self.sleep(KEYBOARD_CHANGE);
        Ok(key)
    }

    fn strike(&self, symbol: u32, keyboard: &Keyboard, shifted: bool) -> Result<()> {
        let (key, shift) = match keyboard.find(symbol) {
            Some(found) => found,
            None => (self.borrow(keyboard, symbol)?, false),
        };
        let hold = if shift && !shifted { keyboard.find(0xFFE1).map(|(key, _)| key) } else { None };
        let down = hold.map_or(Ok(()), |key| self.event(KEY_PRESS_EVENT, key, None)).and_then(|()| self.event(KEY_PRESS_EVENT, key, None));
        self.sleep(BETWEEN_KEYS);
        // Released also when the press was reported as failed.
        let up = self.event(KEY_RELEASE_EVENT, key, None);
        let free = hold.map_or(Ok(()), |key| self.event(KEY_RELEASE_EVENT, key, None));
        down.and(up).and(free)
    }
}

impl Drop for X11 {
    /// Gives the borrowed keys back; the capture after an action left the application time to read them.
    fn drop(&mut self) {
        for (_, key) in self.borrowed.take() {
            let _ = self.assign(key, 0);
        }
        let _ = self.connection.sync();
    }
}

impl Desktop for X11 {
    fn access(&self) -> Access {
        Access { capture: true, input: true }
    }

    fn windows(&self) -> Result<Vec<Window>> {
        let mut list = Vec::new();
        for id in self.clients().into_iter().rev().filter(|id| self.shown(*id) && !self.furniture(*id)) {
            let Some(area) = self.frame(id) else { continue };
            let (width, height) = (area.right - area.left, area.bottom - area.top);
            if width < 40 || height < 40 {
                continue;
            }
            let Program { pid, app, app_id } = self.program(id);
            let title = self.text_of(id, self.atoms._NET_WM_NAME);
            let title = if title.is_empty() { self.text_of(id, AtomEnum::WM_NAME.into()) } else { title };
            list.push(Window { id: id.into(), pid, app, app_id, title, x: area.left, y: area.top, width, height, screen: false });
        }
        let mut screens = self
            .connection
            .randr_get_monitors(self.root, true)
            .ok()
            .and_then(|asked| asked.reply().ok())
            .ok_or(Fault("desktop_unavailable"))?
            .monitors;
        screens.sort_by_key(|screen| (!screen.primary, screen.x, screen.y));
        list.extend((0..).zip(screens).map(|(number, screen)| {
            Window::screen(number, screen.x.into(), screen.y.into(), screen.width.into(), screen.height.into())
        }));
        Ok(list)
    }

    fn activate(&self, window: &Window) -> Result<()> {
        let asked = u32::try_from(window.id).map_err(Into::into).and_then(|id| self.front_for_user(id));
        asked.map_err(|_| Fault("window_not_in_front"))
    }

    /// Accepts the window and the dialogs of the same application over it.
    fn focused(&self, window: &Window) -> bool {
        self.active().is_some_and(|active| {
            u64::from(active) == window.id
                || self.process(active) == window.pid
                    && self.frame(active).is_some_and(|area| {
                        area.left >= window.x
                            && area.top >= window.y
                            && area.right <= window.x + window.width
                            && area.bottom <= window.y + window.height
                    })
        })
    }

    fn front(&self) -> Option<Program> {
        self.active().map(|window| self.program(window))
    }

    fn owner_at(&self, at: Point) -> Option<Program> {
        let ask = || -> Reply<u32> {
            Ok(self.connection.translate_coordinates(self.root, self.root, at.x.round() as i16, at.y.round() as i16)?.reply()?.child)
        };
        let outermost = ask().ok().filter(|window| *window != x11rb::NONE)?;
        Some(self.program(self.owners().get(&outermost).copied().unwrap_or(outermost)))
    }

    fn reachable(&self, _: &Window) -> Result<()> {
        Ok(())
    }

    fn capture(&self, window: &Window, width: usize, height: usize) -> Result<Pixels> {
        let mut pixels = self.picture(window).map_err(|_| Fault("capture_failed"))?;
        for area in self.covering(window) {
            let area = Area {
                left: area.left - window.x, top: area.top - window.y, right: area.right - window.x, bottom: area.bottom - window.y,
            };
            pixels.fill(area, [128; 3]);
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
        applications::find(name)
    }

    fn open(&self, app: &App) -> Result<()> {
        applications::open(app)
    }

    fn put_back(&self, at: Point) {
        let _ = self.move_to(at);
    }

    fn pointer(&self) -> Option<Point> {
        let at = self.connection.query_pointer(self.root).ok()?.reply().ok()?;
        Some(Point { x: at.root_x.into(), y: at.root_y.into() })
    }

    fn idle(&self) -> Option<Duration> {
        let asked = self.connection.screensaver_query_info(self.root).ok()?.reply().ok()?;
        Some(Duration::from_millis(asked.ms_since_user_input.into()))
    }

    fn move_to(&self, at: Point) -> Result<()> {
        self.event(MOTION_NOTIFY_EVENT, 0, Some(at))
    }

    fn drag_to(&self, at: Point) -> Result<()> {
        self.move_to(at)
    }

    /// Names the position again, because the user may have moved the pointer meanwhile.
    fn button(&self, at: Point, button: Button, down: bool, _: u8) -> Result<()> {
        let number = match button {
            Button::Left => 1,
            Button::Middle => 2,
            Button::Right => 3,
        };
        self.move_to(at)?;
        self.event(if down { BUTTON_PRESS_EVENT } else { BUTTON_RELEASE_EVENT }, number, None)
    }

    fn scroll(&self, at: Point, dx: i32, dy: i32) -> Result<()> {
        for (steps, back, forward) in [(notches(dy), 4, 5), (notches(dx), 6, 7)] {
            for _ in 0..steps.abs() {
                let wheel = if steps < 0 { back } else { forward };
                self.move_to(at)?;
                self.event(BUTTON_PRESS_EVENT, wheel, None).and(self.event(BUTTON_RELEASE_EVENT, wheel, None))?;
                self.sleep(BETWEEN_KEYS);
            }
        }
        Ok(())
    }

    fn keys(&self, names: &[String]) -> Result<()> {
        let keyboard = self.keyboard().map_err(|_| Fault("input_failed"))?;
        let symbols = names.iter().map(|name| keys::named(name)).collect::<Option<Vec<_>>>().ok_or(Fault("unknown_key"))?;
        let (last, held) = symbols.split_last().ok_or(Fault("unknown_key"))?;
        let held = held.iter().map(|symbol| keyboard.find(*symbol).map(|(key, _)| key)).collect::<Option<Vec<_>>>().ok_or(Fault("unknown_key"))?;
        let mut outcome = Ok(());
        let mut pressed = Vec::new();
        for key in held {
            outcome = self.event(KEY_PRESS_EVENT, key, None);
            if outcome.is_err() {
                break;
            }
            pressed.push(key);
            self.sleep(BETWEEN_KEYS);
        }
        let shifted = names.iter().rev().skip(1).any(|name| name == "shift") || names.last().is_some_and(|name| modifier(name));
        outcome = outcome.and_then(|()| self.strike(*last, &keyboard, shifted));
        // Whatever was pressed is released, in the opposite order.
        for key in pressed.into_iter().rev() {
            outcome = outcome.and(self.event(KEY_RELEASE_EVENT, key, None));
        }
        outcome
    }

    fn text(&self, run: &str) -> Result<()> {
        let keyboard = self.keyboard().map_err(|_| Fault("input_failed"))?;
        for character in run.chars() {
            self.strike(keys::printed(character), &keyboard, false)?;
            self.sleep(BETWEEN_KEYS);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keyboard(capitals: bool) -> Keyboard {
        // Key 8 is unused, 9 prints a and A, 10 prints 1 and !, and ж in the second layout.
        let symbols = vec![0, 0, 0, 0, 0x61, 0x41, 0, 0, 0x31, 0x21, 0x0100_0436, 0];
        Keyboard { first: 8, columns: 4, symbols, group: 0, capitals }
    }

    #[test]
    fn finds_keys_with_shift_and_caps_lock() {
        assert_eq!(keyboard(false).find(0x61), Some((9, false)));
        assert_eq!(keyboard(false).find(0x41), Some((9, true)));
        assert_eq!(keyboard(true).find(0x41), Some((9, false)));
        assert_eq!(keyboard(true).find(0x21), Some((10, true)));
        assert_eq!(keyboard(false).find(0x0100_0436), None);
        assert_eq!(Keyboard { group: 1, ..keyboard(false) }.find(0x0100_0436), Some((10, false)));
        assert_eq!(keyboard(false).unused().collect::<Vec<_>>(), [8]);
    }

    #[test]
    fn reads_colors_of_eight_and_ten_bits() {
        assert_eq!([0x00FF_0000, 0x0000_FF00, 0x0000_00FF].map(|mask| channel(0x0012_3456, mask)), [0x12, 0x34, 0x56]);
        assert_eq!(channel(0x3FF0_0000, 0x3FF0_0000), 0xFF);
        assert_eq!(channel(0xF800, 0xF800), 0xF8);
    }
}
