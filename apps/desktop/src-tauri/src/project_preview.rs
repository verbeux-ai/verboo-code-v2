//! Start one local development server per canonical project and check its preview route.
use crate::{owned_main_view, HostState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{State, Webview};

const ADDRESS: &str = "127.0.0.1";
const START_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Default)]
pub(crate) struct ProjectPreviews(Mutex<HashMap<PathBuf, Running>>);

pub(crate) fn stop_all(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Ok(mut previews) = app.state::<ProjectPreviews>().0.lock() {
        previews.clear();
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Config {
    port: Option<u16>,
    path: Option<String>,
    expected_text: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Action {
    Inspect,
    Start { command: String },
    Stop,
    Check,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    status: &'static str,
    command: Option<String>,
    url: Option<String>,
    expected_text: Option<String>,
    http_status: Option<u16>,
}

impl Snapshot {
    fn new(status: &'static str, command: Option<String>) -> Self {
        Self {
            status,
            command,
            url: None,
            expected_text: None,
            http_status: None,
        }
    }
}

struct Plan {
    manager: &'static str,
    script: &'static str,
    framework: Option<&'static str>,
    config: Config,
}

struct Running {
    child: Child,
    command: String,
    url: url::Url,
    expected_text: Option<String>,
    started: Instant,
    connected: bool,
}

impl Drop for Running {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            // The dev server and package manager share a dedicated process group.
            let group = -(self.child.id() as i32);
            unsafe { libc::kill(group, libc::SIGKILL) };
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill.exe")
                .args(["/PID", &self.child.id().to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn read_json<T: serde::de::DeserializeOwned>(
    path: &Path,
    max: u64,
) -> Result<Option<T>, &'static str> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("config-error"),
    };
    if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
        return Err("config-error");
    }
    let mut text = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut text)
        .map_err(|_| "config-error")?;
    if text.len() as u64 > max {
        return Err("config-error");
    }
    serde_json::from_slice(&text)
        .map(Some)
        .map_err(|_| "config-error")
}

fn plan(root: &Path) -> Result<Plan, &'static str> {
    let package: Value = read_json(&root.join("package.json"), 1024 * 1024)?.ok_or("no-script")?;
    let scripts = package.get("scripts").ok_or("no-script")?;
    let (script, source) = ["dev", "start"]
        .into_iter()
        .find_map(|key| {
            let value = scripts.get(key)?.as_str()?.trim();
            (!value.is_empty()).then_some((key, value))
        })
        .ok_or("no-script")?;
    let config: Config = read_json(&root.join(".verboo/preview.json"), 4096)?.unwrap_or_default();
    let path = config.path.as_deref().unwrap_or("/");
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['\\', '\r', '\n', '#'])
        || path.len() > 512
        || config.port == Some(0)
        || config
            .expected_text
            .as_ref()
            .is_some_and(|value| value.trim().is_empty() || value.len() > 512)
    {
        return Err("config-error");
    }
    let supported = ["pnpm", "yarn", "bun", "npm"];
    let manager = package
        .get("packageManager")
        .and_then(Value::as_str)
        .and_then(|value| value.split('@').next())
        .and_then(|value| supported.into_iter().find(|item| *item == value))
        .or_else(|| {
            [
                ("pnpm", "pnpm-lock.yaml"),
                ("yarn", "yarn.lock"),
                ("bun", "bun.lock"),
                ("bun", "bun.lockb"),
            ]
            .into_iter()
            .find_map(|(manager, lock)| root.join(lock).is_file().then_some(manager))
        })
        .unwrap_or("npm");
    let mut tokens = source.split_whitespace();
    let framework = match (tokens.next(), tokens.next()) {
        (Some("vite"), Some("preview" | "build" | "optimize")) => None,
        (Some("vite"), _) if !source.contains(['&', '|', ';']) => Some("vite"),
        (Some("next"), Some("dev" | "start")) if !source.contains(['&', '|', ';']) => Some("next"),
        _ => None,
    };
    Ok(Plan {
        manager,
        script,
        framework,
        config,
    })
}

impl Plan {
    fn label(&self) -> String {
        format!("{} run {}", self.manager, self.script)
    }

    fn start(self, root: &Path, host_port: Option<u16>) -> Result<Running, &'static str> {
        let port = {
            let listener = TcpListener::bind((ADDRESS, self.config.port.unwrap_or(0)))
                .map_err(|_| "port-busy")?;
            listener.local_addr().map_err(|_| "port-busy")?.port()
        };
        if Some(port) == host_port {
            return Err("port-busy");
        }
        let origin =
            url::Url::parse(&format!("http://{ADDRESS}:{port}/")).map_err(|_| "config-error")?;
        let path = self.config.path.as_deref().unwrap_or("/");
        let url = origin.join(path).map_err(|_| "config-error")?;
        if url.origin() != origin.origin() {
            return Err("config-error");
        }
        let port_arg = port.to_string();
        #[cfg(windows)]
        let executable = if self.manager == "bun" {
            "bun.exe".into()
        } else {
            format!("{}.cmd", self.manager)
        };
        #[cfg(not(windows))]
        let executable = self.manager;
        let mut command = Command::new(executable);
        command
            .current_dir(root)
            .args(["run", self.script])
            .env("HOST", ADDRESS)
            .env("HOSTNAME", ADDRESS)
            .env("PORT", &port_arg)
            .env("BROWSER", "none")
            .env_remove("VERBOO_TAURI_RUNTIME_CONFIG")
            .env_remove("DSH_HOME")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(framework) = self.framework {
            if self.manager == "npm" {
                command.arg("--");
            }
            command.args([
                if framework == "vite" {
                    "--host"
                } else {
                    "--hostname"
                },
                ADDRESS,
                "--port",
                &port_arg,
            ]);
            if framework == "vite" {
                command.arg("--strictPort");
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let child = command.spawn().map_err(|_| "spawn-error")?;
        Ok(Running {
            child,
            command: self.label(),
            url,
            expected_text: self.config.expected_text,
            started: Instant::now(),
            connected: false,
        })
    }
}

async fn request(url: &url::Url) -> Option<u16> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpStream;
    // Only the owned loopback HTTP server is checked. Read a bounded status line
    // and never follow redirects or accept browser credentials.
    tokio::time::timeout(Duration::from_secs(2), async {
        let port = url.port_or_known_default()?;
        let mut stream = TcpStream::connect((ADDRESS, port)).await.ok()?;
        let target = &url[url::Position::BeforePath..url::Position::AfterQuery];
        let head =
            format!("GET {target} HTTP/1.1\r\nHost: {ADDRESS}:{port}\r\nConnection: close\r\n\r\n");
        stream.write_all(head.as_bytes()).await.ok()?;
        let mut line = String::new();
        BufReader::new(stream)
            .take(512)
            .read_line(&mut line)
            .await
            .ok()?;
        if !line.ends_with("\r\n") {
            return None;
        }
        let mut parts = line.split_ascii_whitespace();
        if !matches!(parts.next(), Some("HTTP/1.0" | "HTTP/1.1")) {
            return None;
        }
        let code: u16 = parts.next()?.parse().ok()?;
        (100..=599).contains(&code).then_some(code)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub(crate) async fn project_preview(
    window: Webview,
    host: State<'_, Arc<HostState>>,
    previews: State<'_, ProjectPreviews>,
    workspace: String,
    action: Action,
) -> Result<Snapshot, String> {
    owned_main_view(&window, &host)?;
    let canonical = dunce::canonicalize(Path::new(&workspace))
        .ok()
        .filter(|path| path.is_dir());
    let Some(root) = canonical else {
        return Ok(Snapshot::new("workspace-unavailable", None));
    };
    let (url, pid) = {
        let mut running = previews.0.lock().map_err(|_| "preview_state_unavailable")?;
        if matches!(action, Action::Stop) {
            running.remove(&root);
            return Ok(Snapshot::new("stopped", None));
        }
        if let Some(server) = running.get_mut(&root) {
            if !matches!(server.child.try_wait(), Ok(None)) {
                let command = server.command.clone();
                running.remove(&root);
                if !matches!(action, Action::Start { .. }) {
                    return Ok(Snapshot::new("server-exited", Some(command)));
                }
            }
        }
        if let Action::Start { command } = action {
            if !running.contains_key(&root) {
                let plan = match plan(&root) {
                    Ok(plan) if plan.label() == command => plan,
                    Ok(_) => return Ok(Snapshot::new("config-changed", None)),
                    Err(status) => return Ok(Snapshot::new(status, None)),
                };
                if running.len() >= 8 {
                    return Ok(Snapshot::new("server-limit", None));
                }
                match plan.start(
                    &root,
                    host.origin
                        .get()
                        .and_then(|origin| origin.ascii_serialization().parse::<url::Url>().ok())
                        .and_then(|url| url.port_or_known_default()),
                ) {
                    Ok(server) => {
                        running.insert(root.clone(), server);
                    }
                    Err(status) => return Ok(Snapshot::new(status, Some(command))),
                }
            }
        }
        let Some(server) = running.get(&root) else {
            return Ok(match plan(&root) {
                Ok(plan) => Snapshot::new("idle", Some(plan.label())),
                Err(status) => Snapshot::new(status, None),
            });
        };
        (server.url.clone(), server.child.id())
    };
    let code = request(&url).await;
    let mut running = previews.0.lock().map_err(|_| "preview_state_unavailable")?;
    let Some(server) = running
        .get_mut(&root)
        .filter(|server| server.child.id() == pid)
    else {
        return Ok(Snapshot::new("stopped", None));
    };
    let status = match code {
        Some(200..=299) => "ready",
        Some(_) => "http-error",
        None if server.connected => "server-unreachable",
        None if server.started.elapsed() >= START_TIMEOUT => "timed-out",
        None => "starting",
    };
    if status == "timed-out" {
        let command = server.command.clone();
        running.remove(&root);
        return Ok(Snapshot::new(status, Some(command)));
    }
    server.connected |= code.is_some();
    Ok(Snapshot {
        status,
        command: Some(server.command.clone()),
        url: Some(url.to_string()),
        expected_text: server.expected_text.clone(),
        http_status: code,
    })
}
