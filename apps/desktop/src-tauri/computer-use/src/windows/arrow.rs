//! The drawn pointer of the agent on Windows: a layered window that takes no input.
use super::Physical;
use crate::{arrow, engine::Point};
use std::{
    cell::Cell,
    ffi::c_void,
    mem::{size_of, zeroed},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, SIZE},
    Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS,
    },
    UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, RegisterClassW, SetWindowDisplayAffinity, SetWindowPos, ShowWindow, UpdateLayeredWindow,
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, ULW_ALPHA, WDA_EXCLUDEFROMCAPTURE, WNDCLASSW,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    },
};

thread_local! {
    /// The window with the scale of its picture. It belongs to the main thread.
    static WINDOW: Cell<(HWND, f64)> = const { Cell::new((null_mut(), 0.0)) };
}

fn create() -> HWND {
    let class: Vec<u16> = "VerbooAgentPointer\0".encode_utf16().collect();
    unsafe {
        let mut kind: WNDCLASSW = zeroed();
        kind.lpfnWndProc = Some(DefWindowProcW);
        kind.lpszClassName = class.as_ptr();
        RegisterClassW(&kind);
        let style = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
        let title: Vec<u16> = "Verboo Code\0".encode_utf16().collect();
        let window = CreateWindowExW(style, class.as_ptr(), title.as_ptr(), WS_POPUP, 0, 0, 1, 1, null_mut(), null_mut(), null_mut(), null());
        if !window.is_null() {
            // Windows versions before 2004 cannot leave a window out of captures and keep the arrow in them.
            SetWindowDisplayAffinity(window, WDA_EXCLUDEFROMCAPTURE);
        }
        window
    }
}

/// Gives the window the picture of the arrow for a scale.
fn draw(window: HWND, scale: f64) -> bool {
    let picture = arrow::arrow(scale);
    let side = picture.width as i32;
    unsafe {
        let memory = CreateCompatibleDC(null_mut());
        let mut header: BITMAPINFO = zeroed();
        header.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: side,
            // Negative: the first row is the top one.
            biHeight: -side,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..zeroed()
        };
        let mut bits: *mut c_void = null_mut();
        let bitmap = CreateDIBSection(memory, &header, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut drawn = false;
        if !memory.is_null() && !bitmap.is_null() && !bits.is_null() {
            let target = std::slice::from_raw_parts_mut(bits.cast::<u8>(), picture.data.len());
            for (pixel, source) in target.chunks_exact_mut(4).zip(picture.data.chunks_exact(4)) {
                pixel.copy_from_slice(&[source[2], source[1], source[0], source[3]]);
            }
            let previous = SelectObject(memory, bitmap);
            let (size, start) = (SIZE { cx: side, cy: side }, POINT { x: 0, y: 0 });
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8,
            };
            drawn = UpdateLayeredWindow(window, null_mut(), null(), &size, memory, &start, 0, &blend, ULW_ALPHA) != 0;
            SelectObject(memory, previous);
        }
        DeleteObject(bitmap);
        DeleteDC(memory);
        drawn
    }
}

pub(crate) fn show_pointer(at: Point, scale: f64) {
    let _physical = Physical::new();
    let (mut window, drawn) = WINDOW.get();
    if window.is_null() {
        window = create();
        if window.is_null() {
            return;
        }
        WINDOW.set((window, 0.0));
    }
    if drawn != scale && draw(window, scale) {
        WINDOW.set((window, scale));
    }
    let (x, y) = (at.x - arrow::TIP * scale, at.y - arrow::TIP * scale);
    unsafe {
        SetWindowPos(window, HWND_TOPMOST, x.round() as i32, y.round() as i32, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }
}

pub(crate) fn hide_pointer() {
    let (window, _) = WINDOW.get();
    if !window.is_null() {
        unsafe { ShowWindow(window, SW_HIDE) };
    }
}
