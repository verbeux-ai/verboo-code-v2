//! User-initiated macOS permission setup for Computer Use.

use std::ffi::c_void;
use tauri::{
    menu::{MenuItem, Submenu},
    AppHandle, Wry,
};
use tauri_plugin_opener::OpenerExt;

const ACCESSIBILITY: &str = "verboo.computer-use.accessibility";
const CAPTURE: &str = "verboo.computer-use.capture";

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: *const c_void;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: *const c_void;
    fn CFDictionaryCreate(
        allocator: *const c_void,
        keys: *const *const c_void,
        values: *const *const c_void,
        size: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> *const c_void;
    fn CFRelease(value: *const c_void);
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

pub(crate) fn menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let (accessibility, capture) = match crate::locale::language().as_str() {
        "pt" => ("Permitir acessibilidade", "Permitir captura de tela"),
        "es" => ("Permitir accesibilidad", "Permitir captura de pantalla"),
        "fr" => ("Autoriser l’accessibilité", "Autoriser la capture d’écran"),
        "de" => ("Bedienungshilfen erlauben", "Bildschirmaufnahme erlauben"),
        "ja" => ("アクセシビリティを許可", "画面収録を許可"),
        "zh" => ("允许辅助功能", "允许屏幕录制"),
        "ru" => ("Разрешить универсальный доступ", "Разрешить запись экрана"),
        _ => ("Allow accessibility", "Allow screen capture"),
    };
    Submenu::with_items(
        app,
        "Computer Use",
        true,
        &[
            &MenuItem::with_id(app, ACCESSIBILITY, accessibility, true, None::<&str>)?,
            &MenuItem::with_id(app, CAPTURE, capture, true, None::<&str>)?,
        ],
    )
}

pub(crate) fn handle(app: &AppHandle, id: &str) -> bool {
    match id {
        ACCESSIBILITY => request(app, Permission::Input),
        CAPTURE => request(app, Permission::Capture),
        _ => return false,
    }
    true
}

/// One of the two decisions macOS keeps for the user.
#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Permission {
    Input,
    Capture,
}

/// Shows the question of macOS, which has its own button for the settings.
pub(crate) fn ask(permission: Permission) -> bool {
    match permission {
        Permission::Input => request_accessibility(),
        // Queried only when the user wants to use it.
        Permission::Capture => unsafe { CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() },
    }
}

/// Asks for a permission, and opens its settings page when macOS does not ask again.
pub(crate) fn request(app: &AppHandle, permission: Permission) {
    let settings = match permission {
        Permission::Input => "Privacy_Accessibility",
        Permission::Capture => "Privacy_ScreenCapture",
    };
    if !ask(permission)
        && app
            .opener()
            .open_url(
                format!("x-apple.systempreferences:com.apple.preference.security?{settings}"),
                None::<&str>,
            )
            .is_err()
    {
        eprintln!("Verboo Code: computer_use_permission_settings_unavailable");
    }
}

fn request_accessibility() -> bool {
    // The one dictionary entry is backed by framework-owned global constants.
    unsafe {
        if AXIsProcessTrustedWithOptions(std::ptr::null()) {
            return true;
        }
        let options = CFDictionaryCreate(
            std::ptr::null(),
            &kAXTrustedCheckOptionPrompt,
            &kCFBooleanTrue,
            1,
            std::ptr::null(),
            std::ptr::null(),
        );
        if options.is_null() {
            return false;
        }
        let allowed = AXIsProcessTrustedWithOptions(options);
        CFRelease(options);
        allowed
    }
}
