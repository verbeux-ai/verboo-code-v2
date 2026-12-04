//! Unprivileged child webviews for the conversation's right sidebar.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager, State, Webview, WebviewUrl};
use url::{Host, Origin, Url};

mod area_capture;
mod downloads;
pub(crate) use area_capture::MAX_VIEWPORT_BASE64;
#[cfg(target_os = "windows")]
mod windows_guest;
#[cfg(target_os = "macos")]
mod mac_guest;

#[derive(Clone, Default, Serialize)]
pub(crate) struct BrowserSnapshot {
    url: Option<String>,
    title: String,
    loading: bool,
    blocked: bool,
    visible: bool,
    downloads: Vec<downloads::Download>,
    #[serde(skip)]
    download_serial: u32,
    #[serde(skip)]
    agent_paused: bool,
    #[serde(skip)]
    agent_epoch: u32,
    #[serde(skip)]
    navigation_generation: u64,
    #[serde(skip)]
    failed_resources: Vec<FailedResource>,
    #[serde(skip)]
    profile: Option<PathBuf>,
}

#[derive(Clone, PartialEq, Serialize)]
pub(crate) struct FailedResource {
    url: String,
    status: Option<u32>,
}

type Page = Arc<Mutex<BrowserSnapshot>>;

#[derive(Default)]
pub(crate) struct BrowserGuests(Mutex<HashMap<String, Page>>);

impl BrowserGuests {
    pub(crate) fn profile_view(&self, app: &tauri::AppHandle, id: &str, directory: &Path) -> Result<Webview, String> {
        if !valid_id(id) { return Err("browser_profile_tab_unavailable".into()); }
        let label = format!("sidebar-browser-{id}");
        let pages = self.0.lock().map_err(|_| "sidebar_browser_state_unavailable")?;
        let matches = pages.get(&label).and_then(|page| page.lock().ok())
            .is_some_and(|page| page.visible && page.profile.as_deref() == Some(directory));
        if !matches { return Err("browser_profile_tab_unavailable".into()); }
        app.get_webview(&label).ok_or_else(|| "browser_profile_tab_unavailable".into())
    }
}

pub(crate) fn close_guests(app: &tauri::AppHandle) {
    let guests = app.state::<BrowserGuests>();
    let labels = match guests.0.lock() {
        Ok(mut pages) => pages.drain().map(|(label, _)| label).collect::<Vec<_>>(),
        Err(_) => return,
    };
    for label in labels {
        if let Some(guest) = app.get_webview(&label) {
            if guest.close().is_err() {
                eprintln!("Verboo Code: sidebar_browser_close_failed");
            }
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Bounds {
    fn valid(&self) -> bool {
        [self.x, self.y, self.width, self.height]
            .iter()
            .all(|value| (0.0..=32768.0).contains(value))
            && self.width > 0.0
            && self.height > 0.0
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum BrowserAction {
    Open { url: String, bounds: Bounds, workspace: Option<String> },
    Navigate { url: String },
    Bounds { bounds: Option<Bounds> },
    Control { epoch: u32, paused: bool },
    Reload,
    Snapshot,
    RevealDownload { index: u32 },
    Close,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum GuestCommand {
    Observe,
    Screenshot { observation_ref: String },
    Selection { expected_url: String, after: u64 },
    InspectPreview { expected_url: String, expected_text: Option<String> },
    Diagnostics { expected_url: String },
    Picker {
        id: String,
        expected_url: String,
        phase: PickerPhase,
        #[serde(skip_serializing_if = "Option::is_none")]
        mode: Option<PickerMode>,
    },
    CheckStyles { url: String, selector: String, styles: BTreeMap<String, String> },
    Verify { expected_text: String, origin: String },
    Act {
        observation_ref: String,
        action: GuestAction,
        expected_text: Option<String>,
    },
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PickerPhase {
    Start,
    Check,
    Cancel,
    Capture,
    ValidateCapture,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PickerMode {
    Area,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum GuestAction {
    Click { target_ref: String },
    Type { target_ref: String, text: String },
    Select { target_ref: String, value: String },
}

impl GuestCommand {
    fn requires_agent_epoch(&self) -> bool {
        matches!(self, Self::Observe | Self::Screenshot { .. } | Self::Verify { .. } | Self::Act { .. } | Self::CheckStyles { .. })
    }

    fn cancels_picker(&self) -> bool {
        matches!(self, Self::Picker { phase: PickerPhase::Cancel, .. })
    }

    fn valid(&self) -> bool {
        if let Self::Screenshot { observation_ref } = self {
            return (1..=80).contains(&observation_ref.len());
        }
        if let Self::Selection { expected_url, .. } | Self::Diagnostics { expected_url } = self {
            return !expected_url.is_empty() && expected_url.len() <= 16 * 1024;
        }
        if let Self::Picker { id, expected_url, .. } = self {
            return valid_id(id) && !expected_url.is_empty() && expected_url.len() <= 16 * 1024;
        }
        if let Self::CheckStyles { url, selector, styles } = self {
            return (1..=512).contains(&selector.len()) && url.len() <= 16 * 1024
                && Url::parse(url).is_ok_and(|target| matches!(target.scheme(), "http" | "https")
                    && target.username().is_empty() && target.password().is_none()
                    && target.query().is_none() && target.fragment().is_none())
                && !styles.is_empty() && valid_visual_styles(styles);
        }
        if let Self::InspectPreview { expected_url, expected_text } = self {
            return expected_url.len() <= 1024 && Url::parse(expected_url).is_ok_and(|url| {
                url.scheme() == "http" && url.host_str() == Some("127.0.0.1")
                    && url.username().is_empty() && url.password().is_none()
            }) && expected_text.as_ref().is_none_or(|text| !text.trim().is_empty() && text.len() <= 512);
        }
        if let Self::Verify { expected_text, origin } = self {
            return valid_evidence_text(expected_text)
                && origin.len() <= 512
                && Url::parse(origin).is_ok_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && url.origin().ascii_serialization() == *origin
                });
        }
        let Self::Act {
            observation_ref,
            action,
            expected_text,
        } = self
        else {
            return true;
        };
        if observation_ref.len() > 80 {
            return false;
        }
        if expected_text.as_deref().is_some_and(|text| {
            !matches!(action, GuestAction::Click { .. }) || !valid_evidence_text(text)
        }) {
            return false;
        }
        let (target, value) = match action {
            GuestAction::Click { target_ref } => (target_ref, None),
            GuestAction::Type { target_ref, text } => (target_ref, Some(text)),
            GuestAction::Select { target_ref, value } => (target_ref, Some(value)),
        };
        !target.is_empty() && target.len() <= 32 && value.is_none_or(|text| text.len() <= 8_000)
    }
}

fn valid_visual_styles(styles: &BTreeMap<String, String>) -> bool {
    styles.len() <= 6 && styles.iter().all(|(property, value)| match property.as_str() {
        "padding" | "width" | "height" | "font-size" => {
            value.strip_suffix("px").is_some_and(|number| (1..=8).contains(&number.len())
                && number.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.')
                && number.parse::<f64>().is_ok_and(|value| (0.0..=4096.0).contains(&value)))
        }
        "color" | "background-color" => value.len() == 7 && value.starts_with('#')
            && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit),
        _ => false,
    })
}

fn valid_evidence_text(text: &str) -> bool {
    (8..=512).contains(&text.trim().len())
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => {
            name.trim_end_matches('.').eq_ignore_ascii_case("localhost")
                || name.trim_end_matches('.').ends_with(".localhost")
        }
        Some(Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(Host::Ipv6(ip)) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip
                    .to_ipv4_mapped()
                    .is_some_and(|ip| ip.is_loopback() || ip.is_unspecified())
        }
        None => false,
    }
}

fn browseable(url: &Url, app_origin: &Origin, app_port: Option<u16>) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && !url
            .host_str()
            .is_some_and(|host| host.trim_end_matches('.') == "tauri.localhost")
        && &url.origin() != app_origin
        && !(loopback(url) && url.port_or_known_default() == app_port)
        && url.as_str().len() <= 16_384
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|value| value.is_ascii_hexdigit() || value == b'-')
}

fn target(value: &str, app_origin: &Origin, app_port: Option<u16>) -> Result<Url, &'static str> {
    let url = Url::parse(value).map_err(|_| "browser_address_invalid")?;
    browseable(&url, app_origin, app_port)
        .then_some(url)
        .ok_or("browser_address_blocked")
}

fn start_loading(page: &Page) -> Result<(), &'static str> {
    let mut state = page
        .lock()
        .map_err(|_| "sidebar_browser_state_unavailable")?;
    state.loading = true;
    state.blocked = false;
    Ok(())
}

#[tauri::command]
pub(crate) async fn sidebar_browser(
    webview: Webview,
    host: State<'_, Arc<crate::HostState>>,
    guests: State<'_, BrowserGuests>,
    id: String,
    action: BrowserAction,
) -> Result<Option<BrowserSnapshot>, String> {
    let error = |_: tauri::Error| "sidebar_browser_operation_failed".to_string();
    if webview.label() != "main" || !valid_id(&id) {
        return Err("sidebar_browser_caller_invalid".into());
    }
    let origin = host
        .origin
        .get()
        .ok_or("sidebar_browser_host_unavailable")?;
    let owner = webview.url().map_err(error)?;
    if &owner.origin() != origin {
        return Err("sidebar_browser_caller_invalid".into());
    }
    let port = owner.port_or_known_default();
    let app = webview.app_handle();
    let label = format!("sidebar-browser-{id}");

    if let BrowserAction::Open { url, bounds, workspace } = action {
        if !bounds.valid() {
            return Err("sidebar_browser_bounds_invalid".into());
        }
        let url = target(&url, origin, port)?;
        let profile = crate::browser_profile::storage(app, workspace.as_deref())?;
        let page = Arc::new(Mutex::new(BrowserSnapshot {
            url: Some(url.to_string()),
            loading: true,
            visible: true,
            profile: profile.clone(),
            ..Default::default()
        }));
        {
            let mut pages = guests
                .0
                .lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?;
            if pages.len() >= 24 || pages.contains_key(&label) {
                return Err("sidebar_browser_tab_unavailable".into());
            }
            pages.insert(label.clone(), page.clone());
        }
        let owned_origin = origin.clone();
        let navigation = page.clone();
        let loading = page.clone();
        let diagnostics = page.clone();
        let downloads_page = page.clone();
        let download_origin = origin.clone();
        let builder = WebviewBuilder::new(label.clone(), WebviewUrl::External("about:blank".parse().expect("fixed blank URL")))
            .incognito(profile.is_none())
            .devtools(false);
        let builder = crate::browser_profile::apply(builder, profile);
        let builder = builder.auto_resize();
        #[cfg(target_os = "macos")]
        let builder = builder.allow_link_preview(false);
        let builder = builder
            .on_navigation(move |url| {
                let allowed = browseable(url, &owned_origin, port);
                if let Ok(mut state) = navigation.lock() {
                    state.blocked = !allowed;
                }
                allowed
            })
            .on_page_load(move |_webview, payload| {
                if payload.url().scheme() == "about" { return; }
                if let Ok(mut state) = loading.lock() {
                    state.url = Some(payload.url().to_string());
                    state.loading = matches!(payload.event(), PageLoadEvent::Started);
                    if state.loading {
                        state.navigation_generation = state.navigation_generation.wrapping_add(1);
                        state.failed_resources.clear();
                    }
                }
            })
            .on_document_title_changed(move |_webview, title| {
                if let Ok(mut state) = page.lock() {
                    state.title = title.chars().take(256).collect();
                }
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(move |guest, event| downloads::event(guest, &downloads_page, &download_origin, port, event))
            .on_permission_request(|_, _| PermissionResponse::Deny);
        let guest = webview.window().add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width, bounds.height),
        );
        let opened = match guest.map_err(error) {
            Ok(guest) => match prepare_guest(&guest, diagnostics).await
                .and_then(|()| position_guest(&guest, bounds))
                .and_then(|()| guest.navigate(url).map_err(error)) {
                Ok(()) => Ok(()),
                Err(cause) => {
                    let _ = guest.close();
                    Err(cause)
                }
            },
            Err(cause) => Err(cause),
        };
        if let Err(cause) = opened {
            guests
                .0
                .lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?
                .remove(&label);
            return Err(cause);
        }
        return Ok(None);
    }

    let page = guests
        .0
        .lock()
        .map_err(|_| "sidebar_browser_state_unavailable")?
        .get(&label)
        .cloned();
    let Some(page) = page else {
        return if matches!(action, BrowserAction::Close) {
            Ok(None)
        } else {
            Err("sidebar_browser_tab_unavailable".into())
        };
    };
    let guest = app
        .get_webview(&label)
        .ok_or("sidebar_browser_tab_unavailable")?;
    match action {
        BrowserAction::Bounds {
            bounds: Some(bounds),
        } if bounds.valid() => {
            position_guest(&guest, bounds)?;
            guest.show().map_err(error)?;
            page.lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?
                .visible = true;
        }
        BrowserAction::Bounds { bounds: None } => {
            page.lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?
                .visible = false;
            guest.hide().map_err(error)?;
        }
        BrowserAction::Bounds { .. } => return Err("sidebar_browser_bounds_invalid".into()),
        BrowserAction::Control { epoch, paused } => {
            let mut state = page
                .lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?;
            if epoch <= state.agent_epoch {
                return Err("sidebar_browser_control_outdated".into());
            }
            state.agent_epoch = epoch;
            state.agent_paused = paused;
        }
        BrowserAction::Navigate { url } => {
            let url = target(&url, origin, port)?;
            start_loading(&page)?;
            guest.navigate(url).map_err(error)?;
        }
        BrowserAction::Reload => {
            start_loading(&page)?;
            guest.reload().map_err(error)?;
        }
        BrowserAction::Snapshot => {
            let mut state = page
                .lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?
                .clone();
            if let Ok(url) = guest.url() {
                if browseable(&url, origin, port) {
                    state.url = Some(url.into());
                }
            }
            return Ok(Some(state));
        }
        BrowserAction::RevealDownload { index } => downloads::reveal(&guest, &page, index)?,
        BrowserAction::Close => {
            guest.close().map_err(error)?;
            guests
                .0
                .lock()
                .map_err(|_| "sidebar_browser_state_unavailable")?
                .remove(&label);
        }
        BrowserAction::Open { .. } => unreachable!(),
    }
    Ok(None)
}

#[tauri::command]
pub(crate) async fn sidebar_guest_command(
    window: Webview,
    host: State<'_, Arc<crate::HostState>>,
    guests: State<'_, BrowserGuests>,
    id: String,
    command: GuestCommand,
    epoch: Option<u32>,
) -> Result<serde_json::Value, String> {
    crate::owned_main_view(&window, &host)?;
    if !valid_id(&id) || !command.valid() {
        return Err("sidebar_guest_invalid_request".into());
    }
    if command.requires_agent_epoch() != epoch.is_some() {
        return Err("sidebar_guest_invalid_request".into());
    }
    let label = format!("sidebar-browser-{id}");
    let page = guests
        .0
        .lock()
        .map_err(|_| "sidebar_browser_state_unavailable")?
        .get(&label)
        .cloned()
        .ok_or("sidebar_browser_tab_unavailable")?;
    {
        let state = page
            .lock()
            .map_err(|_| "sidebar_browser_state_unavailable")?;
        if !state.visible && !command.cancels_picker() {
            return Err("sidebar_browser_tab_hidden".into());
        }
        if state.loading && !command.cancels_picker() {
            return Ok(serde_json::json!({ "status": "settling", "dispatched": false }));
        }
        if state.blocked {
            return Err("sidebar_browser_address_blocked".into());
        }
        if let Some(status) = blocked_agent_command(&state, epoch) {
            return Ok(serde_json::json!({ "status": status, "dispatched": false }));
        }
    }
    let guest = window
        .app_handle()
        .get_webview(&label)
        .ok_or("sidebar_browser_tab_unavailable")?;
    if let GuestCommand::Diagnostics { expected_url } = &command {
        let expected_url = expected_url.clone();
        let generation = page.lock().map_err(|_| "sidebar_browser_state_unavailable")?.navigation_generation;
        let mut response = run_guest(guest, page.clone(), command, epoch).await?;
        let state = page.lock().map_err(|_| "sidebar_browser_state_unavailable")?;
        if state.navigation_generation != generation || state.url.as_deref() != Some(expected_url.as_str()) {
            return Ok(serde_json::json!({ "status": "stale" }));
        }
        if response.get("status").and_then(serde_json::Value::as_str) == Some("diagnostics") {
            if !state.failed_resources.is_empty() {
                response["resources"] = serde_json::json!(state.failed_resources);
            }
        }
        return Ok(response);
    }
    if let GuestCommand::Screenshot { observation_ref } = command {
        return area_capture::capture_viewport(guest, page, observation_ref, epoch).await;
    }
    if let GuestCommand::Picker { id, expected_url, phase: PickerPhase::Capture, .. } = command {
        return area_capture::capture(guest, page, id, expected_url).await;
    }
    run_guest(guest, page, command, epoch).await
}

fn blocked_agent_command(state: &BrowserSnapshot, epoch: Option<u32>) -> Option<&'static str> {
    let epoch = epoch?;
    if state.agent_paused {
        Some("paused")
    } else if state.agent_epoch != epoch {
        Some("interrupted")
    } else {
        None
    }
}
const GUEST_SCRIPT: &str = include_str!("../../tauri/sidebar-guest.js");
const GUEST_WORLD: &str = "verboo-sidebar-agent";
const GUEST_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_GUEST_REPLY: usize = 48 * 1024;
const UNKNOWN: &str = "sidebar_guest_outcome_unknown";
type GuestValue = serde_json::Value;
type GuestReply = Result<GuestValue, &'static str>;

struct GuestFence {
    page: Page,
    generation: u64,
    epoch: Option<u32>,
    cancels_picker: bool,
    deadline: Instant,
}

impl GuestFence {
    fn dispatch<T>(&self, run: impl FnOnce() -> T) -> Result<T, GuestValue> {
        let stale = || serde_json::json!({ "status": "stale", "dispatched": false });
        let state = self.page.lock().map_err(|_| stale())?;
        if let Some(status) = blocked_agent_command(&state, self.epoch) {
            return Err(serde_json::json!({ "status": status, "dispatched": false }));
        }
        if Instant::now() >= self.deadline || state.navigation_generation != self.generation
            || ((!state.visible || state.loading || state.blocked) && !self.cancels_picker)
        {
            return Err(stale());
        }
        // Acknowledging an explicit pause fences commands that have not reached the native engine.
        Ok(run())
    }
}

async fn wait_reply<T>(receiver: oneshot::Receiver<Result<T, &'static str>>) -> Result<T, String> {
    tokio::time::timeout(GUEST_TIMEOUT, receiver)
        .await.map_err(|_| UNKNOWN)?
        .map_err(|_| UNKNOWN)?
        .map_err(str::to_string)
}

fn parse_guest_reply(value: &str) -> GuestReply {
    if value.len() > MAX_GUEST_REPLY { return Err(UNKNOWN); }
    serde_json::from_str(value).map_err(|_| UNKNOWN)
}

async fn run_guest(guest: Webview, page: Page, command: GuestCommand, epoch: Option<u32>) -> Result<GuestValue, String> {
    let generation = page.lock().map_err(|_| "sidebar_browser_tab_unavailable")?.navigation_generation;
    let fence = GuestFence {
        page, generation, epoch, cancels_picker: command.cancels_picker(),
        deadline: Instant::now() + GUEST_TIMEOUT,
    };
    let selection = matches!(command, GuestCommand::Selection { .. });
    let command = serde_json::to_string(&command).map_err(|_| "sidebar_guest_invalid_request")?;
    let epoch = epoch.map_or_else(|| "null".to_owned(), |value| value.to_string());
    let script = if selection {
        // The guest script is installed at document start. Selection is polled, so send only the command.
        format!("JSON.stringify(window.verbooSidebarGuest?.({command}) ?? {{status:'empty'}})")
    } else {
        format!("{GUEST_SCRIPT}; JSON.stringify(window.verbooSidebarGuest({command}, {epoch}))")
    };
    evaluate_guest(guest, fence, script).await
}

#[cfg(target_os = "linux")]
async fn prepare_guest(guest: &Webview, page: Page) -> Result<(), String> {
    use webkit2gtk::{
        UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
        WebViewExt,
    };
    let (send, receive) = oneshot::channel();
    guest.with_webview(move |platform| {
        let webview = platform.inner();
        collect_resource_failures(&webview, page);
        let result = webview.user_content_manager().ok_or("sidebar_guest_unavailable").map(|manager| {
            manager.add_script(&UserScript::for_world(
                GUEST_SCRIPT, UserContentInjectedFrames::TopFrame, UserScriptInjectionTime::Start,
                GUEST_WORLD, &[], &[],
            ));
        });
        let _ = send.send(result);
    }).map_err(|_| "sidebar_guest_unavailable")?;
    wait_reply(receive).await
}

#[cfg(target_os = "macos")]
use mac_guest::{prepare_guest, evaluate_guest};
#[cfg(target_os = "windows")]
use windows_guest::{prepare_guest, evaluate_guest};

#[cfg(target_os = "linux")]
fn collect_resource_failures(webview: &webkit2gtk::WebView, page: Page) {
    use webkit2gtk::{URIResponseExt, WebResourceExt, WebViewExt};
    webview.connect_resource_load_started(move |_, resource, _| {
        let Ok(state) = page.lock() else { return };
        let generation = state.navigation_generation;
        drop(state);
        let record = {
            let page = page.clone();
            move |resource: &webkit2gtk::WebResource, status: Option<u32>| {
                let Some(mut url) = resource.uri().and_then(|uri| Url::parse(uri.as_str()).ok()) else { return };
                if !matches!(url.scheme(), "http" | "https") { return; }
                let _ = url.set_username("");
                let _ = url.set_password(None);
                url.set_query(None);
                url.set_fragment(None);
                let failure = FailedResource { url: url.as_str().chars().take(256).collect(), status };
                if let Ok(mut state) = page.lock() {
                    if state.navigation_generation != generation || state.failed_resources.contains(&failure) { return; }
                    if state.failed_resources.len() == 20 { state.failed_resources.remove(0); }
                    state.failed_resources.push(failure);
                }
            }
        };
        let record_failed = record.clone();
        resource.connect_failed(move |resource, error| {
            if !error.matches(webkit2gtk::NetworkError::Cancelled) {
                record_failed(resource, None);
            }
        });
        resource.connect_finished(move |resource| {
            if let Some(status) = resource.response().map(|response| response.status_code()).filter(|status| *status >= 400) {
                record(resource, Some(status));
            }
        });
    });
}

#[cfg(target_os = "linux")]
async fn evaluate_guest(guest: Webview, fence: GuestFence, script: String) -> Result<GuestValue, String> {
    use javascriptcore::ValueExt;
    use webkit2gtk::WebViewExt;

    let (send, receive) = oneshot::channel();
    guest.with_webview(move |platform| {
        let mut send = Some(send);
        let dispatch = fence.dispatch(|| {
            let Some(send) = send.take() else { return };
            platform.inner().evaluate_javascript(
                &script, Some(GUEST_WORLD), None, None::<&gtk::gio::Cancellable>,
                move |result| {
                    let reply = result
                        .map_err(|_| UNKNOWN)
                        .and_then(|value| parse_guest_reply(&value.to_str()));
                    let _ = send.send(reply);
                },
            );
        });
        if let (Err(blocked), Some(send)) = (dispatch, send) {
            let _ = send.send(Ok(blocked));
        }
    }).map_err(|_| UNKNOWN)?;
    wait_reply(receive).await
}

#[cfg(not(target_os = "linux"))]
fn position_guest(guest: &Webview, bounds: Bounds) -> Result<(), String> {
    guest
        .set_bounds(tauri::Rect {
            position: LogicalPosition::new(bounds.x, bounds.y).into(),
            size: LogicalSize::new(bounds.width, bounds.height).into(),
        })
        .map_err(|_| "sidebar_browser_bounds_failed".into())
}

#[cfg(target_os = "linux")]
fn position_guest(guest: &Webview, bounds: Bounds) -> Result<(), String> {
    use gtk::prelude::*;
    use std::{sync::mpsc, time::Duration};

    fn place(guest: &webkit2gtk::WebView, bounds: Bounds) -> Result<(), &'static str> {
        let parent = guest.parent().ok_or("sidebar_browser_parent_missing")?;
        if !parent.is::<gtk::Overlay>() {
            // Wry adds child webviews to a vertical GtkBox on Wayland and X11.
            // Keep the app as the primary widget and layer guests in the right viewport.
            let container = parent
                .downcast::<gtk::Box>()
                .map_err(|_| "sidebar_browser_parent_invalid")?;
            let overlay = if let Some(overlay) =
                container.children().into_iter().find_map(|child| {
                    child
                        .downcast::<gtk::Overlay>()
                        .ok()
                        .filter(|overlay| overlay.widget_name() == "verboo-sidebar-browser")
                }) {
                overlay
            } else {
                let main = container
                    .children()
                    .into_iter()
                    .find(|child| {
                        child.is::<webkit2gtk::WebView>()
                            && child != guest.upcast_ref::<gtk::Widget>()
                    })
                    .ok_or("sidebar_browser_main_missing")?;
                let overlay = gtk::Overlay::new();
                overlay.set_widget_name("verboo-sidebar-browser");
                container.remove(&main);
                overlay.add(&main);
                container.pack_start(&overlay, true, true, 0);
                overlay.show();
                overlay
            };
            container.remove(guest);
            overlay.add_overlay(guest);
            guest.set_halign(gtk::Align::Start);
            guest.set_valign(gtk::Align::Start);
        }
        guest.set_margin_start(bounds.x as i32);
        guest.set_margin_top(bounds.y as i32);
        guest.set_size_request(bounds.width as i32, bounds.height as i32);
        Ok(())
    }

    let (sender, receiver) = mpsc::sync_channel(1);
    guest
        .with_webview(move |platform| {
            let _ = sender.send(place(&platform.inner(), bounds));
        })
        .map_err(|_| "sidebar_browser_bounds_failed")?;
    receiver
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| "sidebar_browser_bounds_timeout")?
        .map_err(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_fences_an_evaluation_waiting_for_its_isolated_world() {
        let page = Arc::new(Mutex::new(BrowserSnapshot {
            visible: true, navigation_generation: 2, agent_epoch: 3, ..Default::default()
        }));
        let fence = GuestFence {
            page, generation: 1, epoch: Some(3), cancels_picker: false,
            deadline: Instant::now() + GUEST_TIMEOUT,
        };
        assert_eq!(
            fence.dispatch(|| panic!("old evaluation reached the new page")),
            Err::<(), _>(serde_json::json!({ "status": "stale", "dispatched": false }))
        );
    }

    #[test]
    fn manual_control_blocks_old_commands_after_release_but_leaves_user_selection_available() {
        let mut state = BrowserSnapshot::default();
        assert_eq!(blocked_agent_command(&state, Some(0)), None);
        state.agent_paused = true;
        state.agent_epoch = 1;
        assert_eq!(blocked_agent_command(&state, Some(0)), Some("paused"));
        assert_eq!(blocked_agent_command(&state, Some(1)), Some("paused"));
        assert_eq!(blocked_agent_command(&state, None), None);
        state.agent_paused = false;
        state.agent_epoch = 2;
        assert_eq!(blocked_agent_command(&state, Some(0)), Some("interrupted"));
        assert_eq!(blocked_agent_command(&state, Some(2)), None);
    }

    #[test]
    fn blocks_the_desktop_host_across_loopback_aliases_and_rejects_privileged_schemes() {
        let owner = Url::parse("http://127.0.0.1:31501").unwrap().origin();
        for value in [
            "http://127.0.0.1:31501/",
            "http://localhost.:31501/",
            "http://[::ffff:127.0.0.1]:31501/",
            "http://0.0.0.0:31501/",
            "http://tauri.localhost./",
            "tauri://localhost/",
            "file:///tmp/example",
            "https://test:secret@example.com/",
        ] {
            assert!(target(value, &owner, Some(31501)).is_err(), "{value}");
        }
        for value in ["http://127.0.0.1:46831/", "https://example.com/"] {
            assert!(target(value, &owner, Some(31501)).is_ok(), "{value}");
        }
    }
}
