//! Use the notification backend through owned Rust commands only.
use tauri::{
    plugin::{Plugin, TauriPlugin},
    AppHandle, Runtime,
};

pub(crate) struct NativeNotifications<R: Runtime>(TauriPlugin<R>);

impl<R: Runtime> NativeNotifications<R> {
    pub(crate) fn new() -> Self {
        Self(tauri_plugin_notification::init())
    }
}

impl<R: Runtime> Plugin<R> for NativeNotifications<R> {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(
        &mut self,
        app: &AppHandle<R>,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        // The product's owned commands use NotificationExt directly. The plugin's
        // JS shim would replace Notification in ordinary website guests.
        self.0.initialize(app, config)
    }
}
