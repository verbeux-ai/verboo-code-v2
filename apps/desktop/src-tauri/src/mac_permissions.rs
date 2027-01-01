//! User-initiated macOS permission setup for Computer Use.

use crate::computer_bar;
use std::{
    ffi::c_void,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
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
        ACCESSIBILITY => guide(app, &[Permission::Input]),
        CAPTURE => guide(app, &[Permission::Capture]),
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

/// Argument that makes this program answer whether it may record the screen.
const CHECK: &str = "--verboo-screen-recording";
/// Time to answer before the card closes.
const ANSWER: Duration = Duration::from_secs(300);
/// Counts requests, so that a newer one ends the one before.
static REQUEST: AtomicU64 = AtomicU64::new(0);

/// Answers [`allowed_since_start`] and exits; called before anything else starts.
pub(crate) fn answer_check() {
    if std::env::args_os().nth(1).is_some_and(|argument| argument == CHECK) {
        std::process::exit(if unsafe { CGPreflightScreenCaptureAccess() } { 0 } else { 1 });
    }
}

/// macOS answers a running process about screen recording as when it started, so
/// a new process of this application asks.
fn allowed_since_start() -> bool {
    let asked = std::env::current_exe().and_then(|program| std::process::Command::new(program).arg(CHECK).status());
    let allowed = asked.is_ok_and(|status| status.success());
    if allowed {
        verboo_computer_use::confirm_capture();
    }
    allowed
}

fn missing(permission: Permission) -> bool {
    let access = verboo_computer_use::access();
    match permission {
        Permission::Input => !access.input,
        Permission::Capture => !access.capture && !allowed_since_start(),
    }
}

/// Opens the privacy page for each missing permission, with a card from which
/// the user drags the application into the list, and waits for the answer.
pub(crate) fn guide(app: &AppHandle, permissions: &[Permission]) {
    let request = REQUEST.fetch_add(1, Ordering::SeqCst) + 1;
    let (app, permissions) = (app.clone(), permissions.to_vec());
    thread::spawn(move || {
        let current = || REQUEST.load(Ordering::SeqCst) == request;
        for permission in permissions.into_iter().filter(|permission| missing(*permission)) {
            let (shown, started) = mpsc::channel();
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let guided = unsafe { verboo_computer_use::show_guide(instruction(permission)) };
                if guided { open_settings(&handle, permission) } else { ask(permission) }
                let _ = shown.send(guided);
            });
            if !matches!(started.recv(), Ok(true)) {
                return;
            }
            let asked = Instant::now();
            while current() && missing(permission) {
                if !verboo_computer_use::guide_open() || asked.elapsed() > ANSWER {
                    break;
                }
                thread::sleep(Duration::from_secs(1));
            }
            if !current() {
                return;
            }
            computer_bar::tell_main(&app, &serde_json::json!({ "type": "access" }));
            if missing(permission) {
                break;
            }
        }
        let _ = app.run_on_main_thread(move || {
            if REQUEST.load(Ordering::SeqCst) == request {
                unsafe { verboo_computer_use::hide_guide() };
            }
        });
    });
}

fn instruction(permission: Permission) -> &'static str {
    let (input, capture) = match crate::locale::language().as_str() {
        "pt" => (
            "Para usar seu mouse e teclado, arraste o Verboo para a lista acima e ative.",
            "Para ver a tela, arraste o Verboo para a lista acima e ative.",
        ),
        "es" => (
            "Para usar tu ratón y teclado, arrastra Verboo a la lista de arriba y actívalo.",
            "Para ver la pantalla, arrastra Verboo a la lista de arriba y actívalo.",
        ),
        "fr" => (
            "Pour utiliser votre souris et votre clavier, faites glisser Verboo dans la liste ci-dessus et activez-le.",
            "Pour voir l’écran, faites glisser Verboo dans la liste ci-dessus et activez-le.",
        ),
        "de" => (
            "Ziehe Verboo in die Liste oben und aktiviere es, damit es Maus und Tastatur verwenden kann.",
            "Ziehe Verboo in die Liste oben und aktiviere es, damit es den Bildschirm sehen kann.",
        ),
        "ja" => (
            "マウスとキーボードを使うには、Verbooを上のリストにドラッグしてオンにしてください。",
            "画面を見るには、Verbooを上のリストにドラッグしてオンにしてください。",
        ),
        "zh" => (
            "若要使用鼠标和键盘，请将 Verboo 拖到上方列表中并开启。",
            "若要查看屏幕，请将 Verboo 拖到上方列表中并开启。",
        ),
        "ru" => (
            "Чтобы использовать мышь и клавиатуру, перетащите Verboo в список выше и включите.",
            "Чтобы видеть экран, перетащите Verboo в список выше и включите.",
        ),
        _ => (
            "To use your mouse and keyboard, drag Verboo to the list above and turn it on.",
            "To see the screen, drag Verboo to the list above and turn it on.",
        ),
    };
    match permission {
        Permission::Input => input,
        Permission::Capture => capture,
    }
}

/// Shows the question of macOS, which has its own button for the settings.
fn ask(permission: Permission) {
    match permission {
        Permission::Input => request_accessibility(),
        Permission::Capture => unsafe { CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() },
    };
}

fn open_settings(app: &AppHandle, permission: Permission) {
    let page = match permission {
        Permission::Input => "Privacy_Accessibility",
        Permission::Capture => "Privacy_ScreenCapture",
    };
    let address = format!("x-apple.systempreferences:com.apple.preference.security?{page}");
    if app.opener().open_url(address, None::<&str>).is_err() {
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
