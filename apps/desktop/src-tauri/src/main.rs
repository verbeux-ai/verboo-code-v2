#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod card_setup;
mod computer_balloon;
mod computer_bar;
mod computer_use;
mod floating_window;
mod host;
mod locale;
mod layout_storage;
#[cfg(target_os = "macos")]
mod mac_permissions;
#[cfg(all(target_os = "macos", debug_assertions))]
mod mac_development;
mod menu;
mod native_messaging;
mod notifications;
#[cfg(target_os = "linux")]
mod shared_screen;
mod sidebar_browser;
mod sidebar_agent;
#[cfg(target_os = "linux")]
mod packaged_window;
mod project_preview;
mod browser_profile;
mod startup_diagnostics;
mod update;
mod update_logic;
mod update_channel;

use host::{authenticated_url, startup_preview_url, HostEvent, HostProcess, QuitReservation, RuntimeConfig, STARTUP_DEADLINE};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    thread,
    time::Instant,
};
use tauri::{
    ipc::CapabilityBuilder, webview::NewWindowResponse, Manager, RunEvent, WebviewUrl,
    Webview, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

mod navigation;

use navigation::{navigation_decision, NavigationDecision, StartupAction, StartupPage};

const MAIN_WINDOW_SIZE: (f64, f64) = (1320.0, 860.0);
const MAIN_WINDOW_MIN_SIZE: (f64, f64) = (900.0, 600.0);

#[cfg(any(target_os = "windows", test))]
fn windows_main_window_sizes(
    work_size: (f64, f64),
) -> ((f64, f64), (f64, f64)) {
    // The work area excludes the taskbar. Leave space for the native window
    // border, title and menu so the restored window also fits.
    let available = ((work_size.0 - 24.0).max(1.0), (work_size.1 - 64.0).max(1.0));
    (
        (MAIN_WINDOW_SIZE.0.min(available.0), MAIN_WINDOW_SIZE.1.min(available.1)),
        (MAIN_WINDOW_MIN_SIZE.0.min(available.0), MAIN_WINDOW_MIN_SIZE.1.min(available.1)),
    )
}

#[derive(Default)]
struct HostState {
    process: Mutex<Option<HostProcess>>,
    origin: OnceLock<url::Origin>,
    startup_page: Mutex<StartupPage>,
    quitting: AtomicBool,
    client_ready: AtomicBool,
    quit_confirmation: AtomicBool,
    exit_ready: AtomicBool,
    quit_response: Mutex<Option<mpsc::Sender<bool>>>,
    host_disconnected: AtomicBool,
    failure_reported: AtomicBool,
    startup_retry_allowed: AtomicBool,
    // 0 = finished, 1 = installation/setup protected, 2 = waiting for another instance, 3 = cancelled.
    startup_install_phase: AtomicU8,
}

fn claim_install_start(phase: &AtomicU8) -> bool {
    phase.load(Ordering::SeqCst) == 1 || phase.compare_exchange(2, 1, Ordering::SeqCst, Ordering::SeqCst).is_ok()
}

fn cancel_install_wait(phase: &AtomicU8) -> bool {
    phase.compare_exchange(2, 3, Ordering::SeqCst, Ordering::SeqCst).is_ok()
}

impl HostState {
    fn stop(&self) -> Result<(), String> {
        let process = self
            .process
            .lock()
            .map_err(|_| "host_state_poisoned")?
            .take();
        match process {
            Some(mut process) => process.stop(),
            None => Ok(()),
        }
    }

    fn reserve_idle(&self) -> Result<QuitReservation, String> {
        let mut process = self.process.lock().map_err(|_| "host_state_poisoned")?;
        match process.as_mut() {
            Some(process) => process.reserve_idle().map_err(str::to_string),
            None => Ok(QuitReservation::Confirm),
        }
    }

    fn finalize_idle(&self, lease: u64) -> Result<bool, String> {
        let mut process = self.process.lock().map_err(|_| "host_state_poisoned")?;
        process.as_mut().ok_or("quit_host_unavailable")?.finalize_idle(lease).map_err(str::to_string)
    }

    fn cancel_idle(&self, lease: u64) -> Result<(), String> {
        let mut process = self.process.lock().map_err(|_| "host_state_poisoned")?;
        process.as_mut().ok_or("quit_host_unavailable")?.cancel_idle(lease).map_err(str::to_string)
    }
}

fn owned_window(window: &WebviewWindow, state: &HostState) -> Result<(), String> {
    owned_main_view(window.as_ref(), state)
}

fn owned_main_view(window: &Webview, state: &HostState) -> Result<(), String> {
    let origin = window.url().map_err(|_| "window_url_unavailable")?.origin();
    if window.label() != "main" || state.origin.get() != Some(&origin) {
        return Err("desktop_access_denied".into());
    }
    Ok(())
}

fn authenticate_from_preview(window: &Webview, state: &HostState, url: &url::Url) {
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    // The same-origin exchange preserves Strict cookies on the redirect.
    let target = serde_json::to_string(url.as_str()).expect("URL is serializable");
    if window.eval(format!("window.location.replace({target})")).is_err() {
        startup_failure(window.app_handle(), state, "desktop_authentication_failed");
    }
}

#[tauri::command]
fn desktop_notification_permission(window: Webview, state: tauri::State<'_, Arc<HostState>>) -> Result<bool, String> {
    use tauri_plugin_notification::NotificationExt;
    owned_main_view(&window, &state)?;
    let permission = window.app_handle().notification().request_permission().map_err(|_| "notification_unavailable")?;
    Ok(permission == tauri::plugin::PermissionState::Granted)
}

#[tauri::command]
fn desktop_notification_send(window: Webview, state: tauri::State<'_, Arc<HostState>>, title: String, body: String) -> Result<bool, String> {
    use tauri_plugin_notification::NotificationExt;
    owned_main_view(&window, &state)?;
    if title.is_empty() || title.len() > 160 || body.is_empty() || body.len() > 320 {
        return Err("notification_invalid".into());
    }
    if window.window().is_focused().map_err(|_| "notification_focus_unavailable")? { return Ok(false); }
    window.app_handle().notification().builder().title(title).body(body).show().map_err(|_| "notification_unavailable")?;
    Ok(true)
}

#[tauri::command]
fn quit_after_hold(
    window: Webview,
    state: tauri::State<'_, Arc<HostState>>,
) -> Result<(), String> {
    owned_main_view(&window, &state)?;
    eprintln!("Verboo Code: quit_hold_confirmed");
    window.app_handle().exit(0);
    Ok(())
}

#[tauri::command]
fn quit_confirmation_response(
    window: Webview,
    state: tauri::State<'_, Arc<HostState>>,
    confirmed: bool,
) -> Result<(), String> {
    owned_main_view(&window, &state)?;
    let sender = state.quit_response.lock().map_err(|_| "quit_state_unavailable")?.take()
        .ok_or("quit_confirmation_not_pending")?;
    sender.send(confirmed).map_err(|_| "quit_confirmation_expired".into())
}

#[tauri::command]
async fn pick_directory(
    window: Webview,
    state: tauri::State<'_, Arc<HostState>>,
) -> Result<Option<String>, String> {
    owned_main_view(&window, &state)?;
    let app = window.app_handle().clone();
    let parent = window.window();
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&parent)
            .blocking_pick_folder()
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|_| "directory_path_invalid".to_string())
            })
            .transpose()
    })
    .await
    .map_err(|_| "directory_picker_failed".to_string())?
}

#[tauri::command]
fn desktop_info(
    window: Webview,
    state: tauri::State<'_, Arc<HostState>>,
) -> Result<String, String> {
    owned_main_view(&window, &state)?;
    eprintln!("Verboo Code: native_bridge_ready");
    Ok(format!(
        "Verboo Code / Tauri 2 / {} / {}",
        std::env::consts::OS,
        std::env::consts::ARCH
    ))
}

#[tauri::command]
fn desktop_layout_read(window: Webview, state: tauri::State<'_, Arc<HostState>>) -> Result<std::collections::BTreeMap<String, String>, String> {
    owned_main_view(&window, &state)?;
    let root = window.app_handle().path().app_data_dir().map_err(|_| "layout_storage_unavailable")?;
    layout_storage::read(&root).map_err(str::to_owned)
}

#[tauri::command]
fn desktop_layout_write(window: Webview, state: tauri::State<'_, Arc<HostState>>, key: String, value: Option<String>) -> Result<(), String> {
    owned_main_view(&window, &state)?;
    let root = window.app_handle().path().app_data_dir().map_err(|_| "layout_storage_unavailable")?;
    layout_storage::write(&root, &key, value).map_err(str::to_owned)
}

#[tauri::command]
fn desktop_set_zoom(window: Webview, state: tauri::State<'_, Arc<HostState>>, percent: u16) -> Result<(), String> {
    owned_main_view(&window, &state)?;
    if !(50..=300).contains(&percent) || percent % 10 != 0 {
        return Err("desktop_zoom_invalid".into());
    }
    window.set_zoom(f64::from(percent) / 100.0).map_err(|_| "desktop_zoom_unavailable".into())
}

#[tauri::command]
fn client_ready(
    window: Webview,
    state: tauri::State<'_, Arc<HostState>>,
) -> Result<(), String> {
    owned_main_view(&window, &state)?;
    if !state.client_ready.swap(true, Ordering::SeqCst) {
        eprintln!("Verboo Code: native_client_ready");
    }
    Ok(())
}

#[tauri::command]
fn desktop_startup_take_diagnostic(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<HostState>>,
) -> Result<Option<startup_diagnostics::Reason>, String> {
    owned_window(&window, &state)?;
    if std::env::var_os("VERBOO_TAURI_RUNTIME_CONFIG").is_some() {
        return Ok(None);
    }
    let app = window.app_handle();
    let root = app.path().app_data_dir().map_err(|_| "startup_diagnostic_unavailable")?;
    startup_diagnostics::take(&root, &app.package_info().version.to_string())
        .map_err(|_| "startup_diagnostic_unavailable".into())
}

#[derive(serde::Deserialize, serde::Serialize)]
struct ClientFrame {
    asset: String,
    line: u32,
    column: u32,
}

#[tauri::command]
fn client_diagnostic(
    window: Webview,
    state: tauri::State<'_, Arc<HostState>>,
    frames: Vec<ClientFrame>,
    entries: Vec<String>,
) -> Result<(), String> {
    owned_main_view(&window, &state)?;
    if frames.len() > 5
        || frames.iter().any(|frame| {
            frame.asset.len() > 160
                || !frame
                    .asset
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"/._-".contains(&byte))
        })
    {
        return Err("client_diagnostic_invalid".into());
    }
    if entries.len() > 32
        || entries.iter().any(|entry| {
            entry.len() > 120
                || !entry
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"/@._-".contains(&byte))
        })
    {
        return Err("client_diagnostic_invalid".into());
    }
    eprintln!(
        "Verboo Code: client_script_error {}",
        serde_json::json!({ "frames": frames, "entries": entries })
    );
    Ok(())
}

fn startup_failure(app: &tauri::AppHandle, state: &HostState, code: &str) {
    if state.failure_reported.swap(true, Ordering::SeqCst) { return; }
    eprintln!("Verboo Code: {code}");
    if !state.client_ready.load(Ordering::SeqCst) && std::env::var_os("VERBOO_TAURI_RUNTIME_CONFIG").is_none() {
        if let Ok(root) = app.path().app_data_dir() {
            let _ = startup_diagnostics::record(&root, &app.package_info().version.to_string(), startup_diagnostics::classify(code));
        }
    }
    state.quitting.store(true, Ordering::SeqCst);
    if let Ok(mut pending) = state.quit_response.lock() {
        if let Some(sender) = pending.take() { let _ = sender.send(false); }
    }
    let app = app.clone();
    let state = Arc::clone(&app.state::<Arc<HostState>>());
    let code = code.to_owned();
    thread::spawn(move || {
        let stopped = match state.stop() {
            Ok(()) => true,
            Err(code) => { eprintln!("Verboo Code: {code}"); false }
        };
        state.startup_retry_allowed.store(stopped, Ordering::SeqCst);
        state.exit_ready.store(true, Ordering::SeqCst);
        let capability = CapabilityBuilder::new("startup-recovery")
            .local(true).window("startup-error").permission("startup-recovery");
        let safe_code = match code.as_str() {
            "runtime_artifact_missing" | "host_home_unavailable" | "host_spawn_failed"
            | "host_ready_timeout" | "host_exited_before_ready" | "host_boot_failed"
            | "host_disconnected" | "desktop_authentication_failed" | "desktop_navigation_failed"
            | "update_lock_unavailable" | "update_recovery_unavailable" => code.as_str(),
            _ => "startup_failed",
        };
        let config = serde_json::json!({ "code": safe_code, "canRetry": stopped });
        let script = format!("window.__VERBOO_STARTUP_ERROR__ = {config};");
        let development = app.config().build.dev_url.clone();
        let recovery = app.add_capability(capability).and_then(|_| {
            let recovery = WebviewWindowBuilder::new(&app, "startup-error", WebviewUrl::App("startup-error.html".into()))
                .title("Verboo Code")
                .inner_size(720.0, 600.0)
                .min_inner_size(480.0, 500.0)
                .initialization_script(&script)
                .on_navigation(move |url| navigation::packaged_page(url, "/startup-error.html", development.as_ref()))
                .on_new_window(|_, _| NewWindowResponse::Deny);
            #[cfg(target_os = "linux")]
            let recovery = packaged_window::own_state(recovery, &app, "startup-error")?;
            recovery.build()
        });
        if let Ok(recovery) = recovery {
            menu::hide_window_bar(&recovery);
            if let Some(main) = app.get_window("main") { let _ = main.hide(); }
        } else {
            app.dialog().message(locale::startup_failure()).title("Verboo Code").blocking_show();
            app.exit(1);
        }
    });
}

/// Restart only the local recovery window after the Host was safely stopped.
#[tauri::command]
fn startup_retry(app: tauri::AppHandle, window: WebviewWindow, state: tauri::State<'_, Arc<HostState>>) -> Result<(), String> {
    if window.label() != "startup-error" || !state.failure_reported.load(Ordering::SeqCst)
        || !state.startup_retry_allowed.load(Ordering::SeqCst) {
        return Err("startup_retry_denied".into());
    }
    app.request_restart();
    Ok(())
}

/// A failed admission exchange never authorizes shutdown or claims the Host is available.
fn quit_check_failure(app: &tauri::AppHandle, code: &str) {
    eprintln!("Verboo Code: {code}");
    let dialog = app.dialog().message(locale::quit_check_failure()).title("Verboo Code");
    let dialog = match app.get_window("main") {
        Some(window) => dialog.parent(&window),
        None => dialog,
    };
    dialog.blocking_show();
}

/// Hand one destination to the system browser, reporting a failed handoff.
///
/// A refused handoff leaves the click with no visible effect, so it is logged
/// for the same native diagnostics the client reports through.
fn open_externally(app: &tauri::AppHandle, url: &url::Url) {
    if app.opener().open_url(url.as_str(), None::<&str>).is_err() {
        eprintln!("Verboo Code: external_link_failed");
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    mac_permissions::answer_check();
    #[cfg(all(target_os = "macos", debug_assertions))]
    mac_development::adopt_identity();
    let state = Arc::new(HostState::default());
    let setup_state = state.clone();
    let window_state = state.clone();
    let app = tauri::Builder::default()
        .menu(menu::build)
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            if mac_permissions::handle(app, event.id().as_ref()) { return; }
            if event.id().as_ref() == menu::QUIT {
                app.exit(0);
                return;
            }
            let (script, failure) = match event.id().as_ref() {
                menu::CLOSE_PANE => ("window.dispatchEvent(new Event('verboo-close-pane'))", "close_pane_failed"),
                menu::VIEW_TOUR => ("window.dispatchEvent(new Event('verboo-view-tour'))", "view_tour_failed"),
                _ => return,
            };
            if let Some(window) = app.get_webview("main") {
                if window.eval(script).is_err() {
                    eprintln!("Verboo Code: {failure}");
                }
            }
        })
        .on_window_event(move |window, event| {
            if window.label() == "startup-error" {
                if matches!(event, tauri::WindowEvent::CloseRequested { .. }) { window.app_handle().exit(1); }
                return;
            }
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !window_state.exit_ready.load(Ordering::SeqCst) {
                    api.prevent_close();
                    window.app_handle().exit(0);
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(notifications::NativeNotifications::new())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(state.clone())
        .manage(sidebar_browser::BrowserGuests::default())
        .manage(sidebar_agent::SidebarRequests::default())
        .manage(project_preview::ProjectPreviews::default())
        .manage(computer_use::ComputerUse::default())
        .manage(computer_bar::Growth::default())
        .manage(computer_balloon::Balloon::default())
        .invoke_handler(tauri::generate_handler![
            sidebar_browser::sidebar_browser,
            sidebar_browser::sidebar_guest_command,
            sidebar_agent::sidebar_agent_reply,
            project_preview::project_preview,
            browser_profile::project_browser_profile,
            pick_directory,
            desktop_info,
            desktop_notification_permission,
            desktop_notification_send,
            client_ready,
            desktop_layout_read,
            desktop_layout_write,
            desktop_set_zoom,
            desktop_startup_take_diagnostic,
            client_diagnostic,
            card_setup::open_card_setup,
            card_setup::close_card_setup,
            update::update_install,
            update::update_close,
            update::update_snapshot,
            update_channel::update_get_beta,
            update_channel::update_set_beta,
            update::update_set_paused,
            update::update_cancel,
            update::update_restart,
            update::update_retry,
            startup_retry,
            quit_after_hold,
            quit_confirmation_response,
            computer_use::computer_use_snapshot,
            computer_use::computer_use_set,
            computer_use::computer_use_shortcut,
            computer_use::computer_use_permission,
            computer_use::computer_use_finished,
            computer_use::computer_use_say,
            computer_use::computer_use_answered,
            computer_balloon::computer_balloon_fit,
            computer_bar::computer_bar_toggle,
            computer_bar::computer_bar_present,
            computer_bar::computer_bar_send,
            computer_bar::computer_bar_resize
        ])
        .setup(move |app| {
            update::install(&app.handle());
            #[cfg(target_os = "linux")]
            app.manage(shared_screen::SharedScreen::default());
            computer_use::restore(app.handle());
            if let Err(code) = native_messaging::register(&app.handle()) {
                eprintln!("Verboo Code: {code}");
            }
            setup_state.startup_install_phase.store(1, Ordering::SeqCst);
            #[cfg(target_os = "macos")]
            let main_view = WebviewWindowBuilder::from_config(app, &tauri::utils::config::WindowConfig {
                label: "main".into(),
                url: WebviewUrl::App("index.html".into()),
                title_bar_style: tauri::TitleBarStyle::Overlay,
                hidden_title: true,
                traffic_light_position: Some(tauri::utils::config::LogicalPosition { x: 14.0, y: 25.0 }),
                ..Default::default()
            })?;
            #[cfg(not(target_os = "macos"))]
            let main_view = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));
            // The main view connects to a new loopback origin each time. Linux
            // WebKit must not reuse its old disk state for this private view.
            // The native app profile and project browser stores own their own data.
            #[cfg(target_os = "linux")]
            let main_view = main_view.incognito(true);
            let window = main_view
                    .title("Verboo Code")
                    .zoom_hotkeys_enabled(false)
                    .inner_size(MAIN_WINDOW_SIZE.0, MAIN_WINDOW_SIZE.1)
                    .min_inner_size(MAIN_WINDOW_MIN_SIZE.0, MAIN_WINDOW_MIN_SIZE.1)
                    // The document canvas before the page paints: a native
                    // window defaults to white, so a repaint that lands ahead
                    // of the boot style (a reopened window, a resumed view)
                    // flashed white behind the dark document. This matches the
                    // dark boot colour in the theme sheet.
                    .background_color(tauri::window::Color(21, 21, 23, 255))
                    // Keep the view live while it is hidden: the default policy
                    // unloads a backgrounded view, and bringing it forward then
                    // repaints from scratch. Unsupported on Linux, where the
                    // boot style alone owns the first frame.
                    .background_throttling(
                        tauri::utils::config::BackgroundThrottlingPolicy::Disabled,
                    )
                    .initialization_script(format!(
                        "(() => {{ const sidebarProfileAvailable = {}; const developmentRuntime = {}; const overlayTitlebar = {}; \n{}\n}})();",
                        browser_profile::supported(),
                        std::env::var_os("VERBOO_TAURI_RUNTIME_CONFIG").is_some(),
                        cfg!(target_os = "macos"),
                        include_str!("../../tauri/bridge.js")
                    ))
                    .disable_drag_drop_handler()
                    .on_page_load({
                        let state = setup_state.clone();
                        move |window, payload| {
                            if payload.event() == tauri::webview::PageLoadEvent::Started {
                                sidebar_browser::close_guests(window.app_handle());
                            }
                            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                                return;
                            }
                            let preview = state.startup_page.lock().ok().and_then(|mut page| {
                                page.is_preview(payload.url()).then(|| page.loaded())
                            });
                            if let Some(bootstrap) = preview {
                                eprintln!("Verboo Code: native_startup_preview_loaded");
                                if let Some(url) = bootstrap {
                                    authenticate_from_preview(window.as_ref(), &state, &url);
                                }
                                return;
                            }
                            if state.origin.get() != Some(&payload.url().origin()) {
                                return;
                            }
                            // A navigation invalidates any renderer-owned confirmation. Cancel it
                            // rather than leaving the native exit worker waiting on a lost dialog.
                            if let Ok(mut pending) = state.quit_response.lock() {
                                if let Some(sender) = pending.take() { let _ = sender.send(false); }
                            }
                            eprintln!("Verboo Code: native_page_loaded");
                            let _title = window.set_title("Verboo Code");
                        }
                    })
                    .on_navigation({
                        let state = setup_state.clone();
                        let app = app.handle().clone();
                        move |url| {
                            if state.startup_page.lock().is_ok_and(|page| page.is_preview(url)) {
                                return true;
                            }
                            match navigation_decision(url, state.origin.get()) {
                                NavigationDecision::NavigateHere => true,
                                NavigationDecision::OpenExternally => {
                                    open_externally(&app, url);
                                    false
                                }
                                NavigationDecision::Deny => false,
                            }
                        }
                    })
                    .on_new_window({
                        let state = setup_state.clone();
                        let app = app.handle().clone();
                        move |url, _features| {
                            // Navigation cannot create another product window.
                            // The isolated card dialog has its own explicit command.
                            match navigation_decision(&url, state.origin.get()) {
                                NavigationDecision::OpenExternally => open_externally(&app, &url),
                                NavigationDecision::NavigateHere | NavigationDecision::Deny => {
                                    eprintln!("Verboo Code: new_window_denied");
                                }
                            }
                            NewWindowResponse::Deny
                        }
                    });
            #[cfg(target_os = "windows")]
            let window = match app.primary_monitor() {
                Ok(Some(monitor)) => {
                    let work_area = monitor.work_area().size.to_logical::<f64>(monitor.scale_factor());
                    let (size, minimum) = windows_main_window_sizes((work_area.width, work_area.height));
                    window
                        .inner_size(size.0, size.1)
                        .min_inner_size(minimum.0, minimum.1)
                        .maximized(size != MAIN_WINDOW_SIZE)
                }
                _ => window,
            };
            let window = window.build()?;
            menu::hide_window_bar(&window);
            let app = app.handle().clone();
            let setup_state = setup_state.clone();
            thread::spawn(move || {
                let wait_window = window.clone();
                let wait_state = setup_state.clone();
                let proceed_state = setup_state.clone();
                let result = update::install_pending(&app, move || {
                    wait_state.startup_install_phase.store(2, Ordering::SeqCst);
                    let text = serde_json::to_string(locale::update_install_wait()).expect("localized text serializes");
                    let _ = wait_window.eval(format!("(()=>{{window.__verbooInstallWait=true;const show=()=>{{if(!window.__verbooInstallWait)return;let p=document.getElementById('install-wait');if(!p){{p=document.createElement('p');p.id='install-wait';p.style.cssText='color:#c9c2cf;text-align:center;font:14px system-ui;margin-top:28px';document.querySelector('main')?.appendChild(p)}}if(p)p.textContent={text}}};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show,{{once:true}});else show()}})()"));
                }, move || {
                    claim_install_start(&proceed_state.startup_install_phase)
                });
                let _ = window.eval("window.__verbooInstallWait=false;document.getElementById('install-wait')?.remove()");
                setup_state.startup_install_phase.store(0, Ordering::SeqCst);
                match result {
                    Ok(true) => return,
                    Err(code) => { startup_failure(&app, &setup_state, code); return; }
                    Ok(false) => (),
                }
                if setup_state.quitting.load(Ordering::SeqCst) { return; }
                update::show_applied(&app);
                let startup = || -> Result<(), String> {
            let config_file = match std::env::var_os("VERBOO_TAURI_RUNTIME_CONFIG") {
                Some(path) => PathBuf::from(path),
                None => app.path().resource_dir().map_err(|_| "runtime_config_unreadable")?.join("runtime/manifest.json"),
            };
            let config = RuntimeConfig::read(&config_file)?;
            let home = match std::env::var_os("DSH_HOME").map(PathBuf::from).or(config.home.clone()) {
                Some(home) => home,
                None => app.path().app_data_dir().map_err(|_| "host_home_unavailable")?.join("home"),
            };
            let (process, events) =
                HostProcess::start(&config, &home, &app.package_info().version.to_string())?;
            eprintln!("Verboo Code: native_host_spawned");
            *setup_state
                .process
                .lock()
                .map_err(|_| "host_state_poisoned")? = Some(process);
            let app = app.clone();
            let state = setup_state.clone();
            thread::spawn(move || {
                let deadline = Instant::now() + STARTUP_DEADLINE;
                let ready = loop {
                    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                        break Err("host_ready_timeout".into());
                    };
                    match events.recv_timeout(remaining) {
                        Ok(HostEvent::StartupPreview { origin }) => {
                            if state.quitting.load(Ordering::SeqCst) {
                                continue;
                            }
                            if let Some(preview) = startup_preview_url(&origin) {
                                let requested = state.startup_page.lock()
                                    .is_ok_and(|mut page| page.request_preview(preview.clone()));
                                if requested && window.navigate(preview).is_err() {
                                    if let Ok(mut page) = state.startup_page.lock() {
                                        page.preview_failed();
                                    }
                                } else if requested {
                                    eprintln!("Verboo Code: native_startup_preview_requested");
                                }
                            }
                        }
                        Ok(HostEvent::Ready { url }) => break authenticated_url(&url),
                        Ok(HostEvent::Fatal { code }) => break Err(code),
                        Ok(HostEvent::SidebarRequest { .. } | HostEvent::SidebarCancel { .. }
                            | HostEvent::ComputerRequest { .. } | HostEvent::ComputerCancel { .. }) => {
                            break Err("host_startup_failed".into());
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => break Err("host_ready_timeout".into()),
                        Ok(HostEvent::Stopped) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                            break Err("host_exited_before_ready".into());
                        }
                    }
                };
                let url = match ready {
                    Ok(url) => url,
                    Err(code) => {
                        if !state.quitting.load(Ordering::SeqCst) {
                            startup_failure(&app, &state, &code);
                        }
                        return;
                    }
                };
                if state.quitting.load(Ordering::SeqCst) {
                    return;
                }
                eprintln!("Verboo Code: native_host_ready");
                if state.origin.set(url.origin()).is_err() {
                    startup_failure(&app, &state, "host_origin_already_set");
                    return;
                }
                let capability = CapabilityBuilder::new("desktop-host")
                    .local(false)
                    .webview("main")
                    .remote(format!("{}/*", url.origin().ascii_serialization()))
                    .permission("desktop-native")
                    .permission("core:window:allow-start-dragging")
                    .permission("core:window:allow-internal-toggle-maximize")
                    .permission("opener:allow-open-url")
                    .permission("opener:allow-default-urls");
                if app.add_capability(capability).is_err() {
                    startup_failure(&app, &state, "desktop_navigation_failed");
                    return;
                }
                let startup = state.startup_page.lock().expect("Host startup lock").authenticate(url);
                match startup {
                    StartupAction::Navigate(preview) => {
                        if window.navigate(preview).is_err() {
                            startup_failure(&app, &state, "desktop_navigation_failed");
                            return;
                        }
                    }
                    StartupAction::Authenticate(url) => authenticate_from_preview(window.as_ref(), &state, &url),
                    StartupAction::WaitForPreview => {}
                }
                eprintln!("Verboo Code: tauri_host_ready");
                update::spawn(&app);
                for event in events {
                    match event {
                        HostEvent::ComputerRequest { .. } | HostEvent::ComputerCancel { .. } => computer_use::receive(&app, event),
                        event => sidebar_agent::receive(&app, &state, event),
                    }
                }
                state.host_disconnected.store(true, Ordering::SeqCst);
                if !state.quitting.load(Ordering::SeqCst) {
                    startup_failure(&app, &state, "host_disconnected");
                }
            });
                    Ok(())
                };
                if let Err(code) = startup() {
                    if !setup_state.quitting.load(Ordering::SeqCst) {
                        startup_failure(&app, &setup_state, &code);
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Verboo Code: native application initialization failed");
    app.run(move |app, event| {
        if matches!(event, RunEvent::Exit) {
            computer_use::stop(app);
            project_preview::stop_all(app);
            return;
        }
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if !state.exit_ready.load(Ordering::SeqCst) {
                api.prevent_exit();
                if code != Some(tauri::RESTART_EXIT_CODE) {
                    let phase = &state.startup_install_phase;
                    if cancel_install_wait(phase) {
                        state.exit_ready.store(true, Ordering::SeqCst);
                        app.exit(0);
                        return;
                    }
                    if phase.load(Ordering::SeqCst) != 0 { return; }
                }
                if state.quitting.load(Ordering::SeqCst) {
                    return;
                }
                if state.quit_confirmation.swap(true, Ordering::SeqCst) {
                    return;
                }
                let app = app.clone();
                let state = state.clone();
                thread::spawn(move || {
                    let mut finalized_idle = false;
                    if code != Some(tauri::RESTART_EXIT_CODE) {
                        match state.reserve_idle() {
                            Ok(QuitReservation::Reserved(lease)) => {
                                if state.quitting.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                                    let _ = state.cancel_idle(lease);
                                    state.quit_confirmation.store(false, Ordering::SeqCst);
                                    return;
                                }
                                match state.finalize_idle(lease) {
                                    Ok(true) => finalized_idle = true,
                                    Ok(false) => state.quitting.store(false, Ordering::SeqCst),
                                    Err(error) => {
                                        // Finalization may already have started; do not force a Host shutdown.
                                        let own_report = !state.failure_reported.swap(true, Ordering::SeqCst);
                                        state.quitting.store(false, Ordering::SeqCst);
                                        state.quit_confirmation.store(false, Ordering::SeqCst);
                                        if own_report { quit_check_failure(&app, &error); }
                                        if state.host_disconnected.load(Ordering::SeqCst) {
                                            state.exit_ready.store(true, Ordering::SeqCst);
                                            app.exit(1);
                                        } else if own_report {
                                            state.failure_reported.store(false, Ordering::SeqCst);
                                            // A disconnection between the read and resetting the report is still reported.
                                            if state.host_disconnected.load(Ordering::SeqCst) {
                                                startup_failure(&app, &state, "host_disconnected");
                                            }
                                        }
                                        return;
                                    }
                                }
                            }
                            Ok(QuitReservation::Confirm) => (),
                            Err(error) => {
                                state.quit_confirmation.store(false, Ordering::SeqCst);
                                quit_check_failure(&app, &error);
                                return;
                            }
                        }
                    }
                    if code != Some(tauri::RESTART_EXIT_CODE) && !finalized_idle {
                        eprintln!("Verboo Code: quit_confirmation_requested");
                        let confirmed = if state.client_ready.load(Ordering::SeqCst) {
                            if let Some(window) = app.get_webview("main") {
                                let (sender, receiver) = mpsc::channel();
                                if let Ok(mut pending) = state.quit_response.lock() {
                                    *pending = Some(sender);
                                } else {
                                    state.quit_confirmation.store(false, Ordering::SeqCst);
                                    return;
                                }
                                if window.eval("window.dispatchEvent(new Event('verboo-quit-confirmation'))").is_err() {
                                    if let Ok(mut pending) = state.quit_response.lock() { pending.take(); }
                                    false
                                } else {
                                    receiver.recv().unwrap_or(false)
                                }
                            } else { false }
                        } else {
                            // Before the product UI is ready, retain a safe native fallback.
                            app.dialog().message(locale::quit_message()).title(locale::quit_title())
                                .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom(
                                    locale::quit_confirm().to_string(), locale::quit_cancel().to_string(),
                                )).blocking_show()
                        };
                        if !confirmed {
                            eprintln!("Verboo Code: quit_cancelled");
                            state.quit_confirmation.store(false, Ordering::SeqCst);
                            return;
                        }
                    }
                    eprintln!("Verboo Code: quit_confirmed");
                    if !finalized_idle && state.quitting.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                        state.quit_confirmation.store(false, Ordering::SeqCst);
                        return;
                    }
                    let code = match state.stop() {
                        Ok(()) => {
                            eprintln!("Verboo Code: host_shutdown_complete");
                            code.unwrap_or(0)
                        }
                        Err(code) => {
                            eprintln!("Verboo Code: {code}");
                            1
                        }
                    };
                    state.exit_ready.store(true, Ordering::SeqCst);
                    app.exit(code);
                });
            }
        }
    });
}

#[cfg(test)]
mod main_window_size_tests {
    use super::{windows_main_window_sizes, MAIN_WINDOW_MIN_SIZE, MAIN_WINDOW_SIZE};

    #[test]
    fn retains_regular_bounds_when_the_default_window_fits() {
        assert_eq!(
            windows_main_window_sizes((1920.0, 1040.0)),
            (MAIN_WINDOW_SIZE, MAIN_WINDOW_MIN_SIZE)
        );
    }

    #[test]
    fn constrains_default_and_minimum_to_the_logical_windows_work_area() {
        assert_eq!(
            windows_main_window_sizes((1280.0, 752.0)),
            ((1256.0, 688.0), MAIN_WINDOW_MIN_SIZE)
        );
        assert_eq!(
            windows_main_window_sizes((853.0, 501.0)),
            ((829.0, 437.0), (829.0, 437.0))
        );
    }
}

#[cfg(test)]
mod startup_install_tests {
    use super::{cancel_install_wait, claim_install_start};
    use std::sync::{atomic::{AtomicU8, Ordering}, Arc, Barrier};
    use std::thread;

    #[test]
    fn installation_and_wait_cancellation_are_mutually_exclusive() {
        for _ in 0..100 {
            let phase = Arc::new(AtomicU8::new(2));
            let barrier = Arc::new(Barrier::new(2));
            let worker_phase = phase.clone();
            let worker_barrier = barrier.clone();
            let worker = thread::spawn(move || {
                worker_barrier.wait();
                claim_install_start(&worker_phase)
            });
            barrier.wait();
            let cancelled = cancel_install_wait(&phase);
            let installing = worker.join().unwrap();
            assert_ne!(cancelled, installing);
            assert_eq!(phase.load(Ordering::SeqCst), if cancelled { 3 } else { 1 });
        }
    }
}
