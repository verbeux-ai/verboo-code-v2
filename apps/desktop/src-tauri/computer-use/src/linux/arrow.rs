//! The drawn pointer of the agent on X11: a window in the form of the arrow that takes no input.
use super::shares_screens;
use crate::{arrow, engine::Point};
use std::{
    error::Error,
    sync::{Mutex, MutexGuard, PoisonError},
};
use x11rb::{
    connection::Connection,
    protocol::{
        shape::{ConnectionExt as _, SK, SO},
        xproto::{AtomEnum, ClipOrdering, ConfigureWindowAux, ConnectionExt as _, CreateGCAux, CreateWindowAux, ImageFormat, PropMode, Rectangle, StackMode, WindowClass},
    },
    rust_connection::RustConnection,
    wrapper::ConnectionExt as _,
};

struct Drawn {
    connection: RustConnection,
    window: u32,
    scale: f64,
}

static DRAWN: Mutex<Option<Drawn>> = Mutex::new(None);

fn drawn() -> MutexGuard<'static, Option<Drawn>> {
    DRAWN.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Drawn {
    fn new(scale: f64) -> Result<Self, Box<dyn Error>> {
        let (connection, number) = x11rb::connect(None)?;
        let setup = connection.setup();
        let screen = setup.roots.get(number).ok_or("no screen")?;
        let (root, depth, visual) = (screen.root, screen.root_depth, screen.root_visual);
        let little = setup.image_byte_order == x11rb::protocol::xproto::ImageOrder::LSB_FIRST;
        if depth != 24 && depth != 32 {
            return Err("unusual colors".into());
        }
        let picture = arrow::arrow(scale);
        let side = u16::try_from(picture.width)?;
        let (window, pixmap, context) = (connection.generate_id()?, connection.generate_id()?, connection.generate_id()?);
        connection.create_pixmap(depth, pixmap, root, side, side)?;
        connection.create_gc(context, pixmap, &CreateGCAux::new())?;
        let colors: Vec<u8> = picture.data.chunks_exact(4).flat_map(|pixel| {
            let value = u32::from_be_bytes([0xFF, pixel[0], pixel[1], pixel[2]]);
            if little { value.to_le_bytes() } else { value.to_be_bytes() }
        }).collect();
        connection.put_image(ImageFormat::Z_PIXMAP, pixmap, context, side, side, 0, 0, 0, depth, &colors)?;
        let look = CreateWindowAux::new().override_redirect(1).background_pixmap(pixmap);
        connection.create_window(depth, window, root, 0, 0, side, side, 0, WindowClass::INPUT_OUTPUT, visual, &look)?;
        connection.change_property8(PropMode::REPLACE, window, AtomEnum::WM_NAME, AtomEnum::STRING, b"Verboo Code")?;
        // Without a compositor a window cannot be half transparent, so its form is the solid part.
        connection.shape_rectangles(SO::SET, SK::BOUNDING, ClipOrdering::UNSORTED, window, 0, 0, &solid(&picture.data, picture.width))?;
        connection.shape_rectangles(SO::SET, SK::INPUT, ClipOrdering::UNSORTED, window, 0, 0, &[])?;
        connection.free_gc(context)?;
        connection.free_pixmap(pixmap)?.check()?;
        Ok(Self { connection, window, scale })
    }

    fn show(&self, at: Point) -> Result<(), Box<dyn Error>> {
        let place = |value: f64| (value - arrow::TIP * self.scale).round() as i32;
        self.connection.configure_window(self.window, &ConfigureWindowAux::new().x(place(at.x)).y(place(at.y)).stack_mode(StackMode::ABOVE))?;
        self.connection.map_window(self.window)?.check()?;
        Ok(())
    }
}

/// The rows of pixels that are more solid than transparent.
fn solid(data: &[u8], width: usize) -> Vec<Rectangle> {
    let mut rows = Vec::new();
    for (y, row) in (0..).zip(data.chunks_exact(width * 4)) {
        let mut start = None;
        for x in 0..=width {
            let filled = row.get(x * 4 + 3).is_some_and(|opacity| *opacity >= 200);
            match (filled, start) {
                (true, None) => start = Some(x),
                (false, Some(from)) => {
                    rows.push(Rectangle { x: from as i16, y, width: (x - from) as u16, height: 1 });
                    start = None;
                }
                _ => {}
            }
        }
    }
    rows
}

pub(crate) fn show_pointer(at: Point, scale: f64) {
    if shares_screens() {
        return;
    }
    let mut drawn = drawn();
    if drawn.as_ref().is_none_or(|drawn| drawn.scale != scale) {
        // The end of its connection removes an earlier window.
        *drawn = Drawn::new(scale).ok();
    }
    if drawn.as_ref().is_some_and(|drawn| drawn.show(at).is_err()) {
        *drawn = None;
    }
}

pub(crate) fn hide_pointer() {
    if let Some(drawn) = drawn().as_ref() {
        let _ = drawn.connection.unmap_window(drawn.window);
        let _ = drawn.connection.sync();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_the_form_of_the_solid_part() {
        let opacity = |values: &[u8]| values.iter().flat_map(|value| [0, 0, 0, *value]).collect::<Vec<u8>>();
        let rows = solid(&opacity(&[0, 255, 255, 0, 255, 0]), 3);
        let parts: Vec<_> = rows.iter().map(|row| (row.x, row.y, row.width)).collect();
        assert_eq!(parts, [(1, 0, 2), (1, 1, 1)]);
    }
}
