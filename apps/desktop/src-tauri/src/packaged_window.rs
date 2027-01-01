//! Later windows that show a page packaged with the application, on Linux.
//!
//! The main window is private there, and Tauri then registers the application
//! protocol only for it: a later window that shares its browser state loads nothing.
use tauri::{AppHandle, Manager, WebviewWindowBuilder, Wry};

/// Gives the window its own private browser state; nothing is written to the directory.
pub(crate) fn own_state<'a, M: Manager<Wry>>(
    builder: WebviewWindowBuilder<'a, Wry, M>,
    app: &AppHandle,
    label: &str,
) -> tauri::Result<WebviewWindowBuilder<'a, Wry, M>> {
    Ok(builder.incognito(true).data_directory(app.path().app_cache_dir()?.join(label)))
}
