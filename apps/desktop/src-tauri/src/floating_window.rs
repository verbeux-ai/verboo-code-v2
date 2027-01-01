//! Small windows of this application over every other one: the bar and the balloon.

use crate::navigation::packaged_page;
use tauri::{ipc::CapabilityBuilder, webview::{Color, NewWindowResponse}, AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(crate) struct FloatingWindow {
    /// The label of the window, its page without the extension, and its permission.
    pub label: &'static str,
    pub width: f64,
    pub height: f64,
    /// Whether the user writes in it. The others only show something.
    pub keyboard: bool,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub radius: f64,
    /// Seen where the page did not draw yet; none for the color of the system.
    pub background: Option<Color>,
}

impl FloatingWindow {
    /// Builds the window without showing it. Called on the main thread.
    pub(crate) fn build(&self, app: &AppHandle) -> tauri::Result<WebviewWindow> {
        let mut capability = CapabilityBuilder::new(self.label).local(true).window(self.label).permission(self.label);
        if self.keyboard {
            capability = capability.permission("core:window:allow-start-dragging");
        }
        app.add_capability(capability)?;
        let development = app.config().build.dev_url.clone();
        let page = format!("/{}.html", self.label);
        let window = WebviewWindowBuilder::new(app, self.label, WebviewUrl::App(page[1..].into()))
            .title("Verboo Code")
            .inner_size(self.width, self.height)
            // GTK gives a window without resizing the size that its page prefers.
            .resizable(cfg!(target_os = "linux"))
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            // GTK refuses the keyboard to a window that starts without it until the window was drawn.
            .focused(cfg!(target_os = "linux") && self.keyboard)
            .focusable(self.keyboard)
            .accept_first_mouse(true)
            // Windows captures the screen, and this is not part of the application below it.
            .content_protected(cfg!(windows))
            .on_navigation(move |url| packaged_page(url, &page, development.as_ref()))
            .on_new_window(|_, _| NewWindowResponse::Deny);
        let window = if let Some(color) = self.background { window.background_color(color) } else { window };
        #[cfg(target_os = "linux")]
        let window = crate::packaged_window::own_state(window, app, self.label)?;
        let window = window.build()?;
        fit(&window, self.width, self.height)?;
        // Linux shows a hidden menu again together with its window.
        #[cfg(target_os = "linux")]
        window.remove_menu()?;
        #[cfg(not(target_os = "linux"))]
        crate::menu::hide_window_bar(&window);
        #[cfg(target_os = "macos")]
        unsafe {
            verboo_computer_use::float_panel(window.ns_window()?, self.keyboard, self.radius);
        }
        #[cfg(windows)]
        verboo_computer_use::round_corners(window.hwnd()?.0 as isize);
        // GTK lets clicks through only after the window was shown.
        #[cfg(not(target_os = "linux"))]
        if !self.keyboard {
            window.set_ignore_cursor_events(true)?;
        }
        Ok(window)
    }
}

/// Runs on the main thread after the command or event that is handled there now.
/// Windows would wait forever for a window that is built inside a command.
pub(crate) fn later(app: &AppHandle, work: impl FnOnce(AppHandle) + Send + 'static) {
    let app = app.clone();
    std::thread::spawn(move || {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || work(handle));
    });
}

/// Gives a floating window its only possible size.
pub(crate) fn fit(window: &WebviewWindow, width: f64, height: f64) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    {
        let (width, height) = (Some(tauri::PixelUnit::Logical(width.into())), Some(tauri::PixelUnit::Logical(height.into())));
        window.set_size_constraints(tauri::WindowSizeConstraints { min_width: width, min_height: height, max_width: width, max_height: height })?;
    }
    window.set_size(LogicalSize::new(width, height))
}

/// Calls the page of a floating window with a message.
pub(crate) fn script(event: &str, message: &serde_json::Value) -> Option<String> {
    let payload = serde_json::to_string(&message.to_string()).ok()?;
    Some(format!("window.dispatchEvent(new CustomEvent('{event}', {{ detail: JSON.parse({payload}) }}));"))
}
