//! Select published GitHub releases and persist the user's explicit Beta opt-in.

use semver::Version;
use serde::Deserialize;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const RELEASES_API: &str = "https://api.github.com/repos/verbeux-ai/verboo-code-v2/releases?per_page=30";
const RELEASE_DOWNLOADS: &str = "https://github.com/verbeux-ai/verboo-code-v2/releases/download";
const PREFERENCE: &str = "beta-updates";
const STAGED_CHANNEL: &str = "verbooChannel";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
}

fn beta_versions(releases: Vec<Release>, installed: &Version) -> Vec<String> {
    let mut candidates: Vec<_> = releases
        .into_iter()
        .filter_map(|release| {
            if release.draft
                || !release.prerelease
                || !release
                    .assets
                    .iter()
                    .any(|asset| asset.name == "latest.json" && asset.state == "uploaded")
            {
                return None;
            }
            let version = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
            (version > *installed).then_some((version, release.tag_name))
        })
        .collect();
    candidates.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().map(|(_, tag)| tag).collect()
}

fn read_preference(path: &Path) -> Result<bool, &'static str> {
    match fs::read(path) {
        Ok(value) => Ok(value == b"on"),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err("update_preference_unavailable"),
    }
}

pub(super) fn beta_enabled(app: &AppHandle) -> Result<bool, &'static str> {
    let path =
        super::update::config_file(app, PREFERENCE).ok_or("update_preference_unavailable")?;
    read_preference(&path)
}

#[tauri::command]
pub fn update_get_beta(
    app: AppHandle,
    window: WebviewWindow,
    host: State<'_, std::sync::Arc<crate::HostState>>,
) -> Result<bool, String> {
    crate::owned_window(&window, &host)?;
    Ok(beta_enabled(&app)?)
}

#[tauri::command]
pub fn update_set_beta(
    app: AppHandle,
    window: WebviewWindow,
    host: State<'_, std::sync::Arc<crate::HostState>>,
    enabled: bool,
) -> Result<(), String> {
    crate::owned_window(&window, &host)?;
    let path =
        super::update::config_file(&app, PREFERENCE).ok_or("update_preference_unavailable")?;
    let directory = path.parent().ok_or("update_preference_unavailable")?;
    fs::create_dir_all(directory).map_err(|_| "update_preference_unavailable")?;
    let mut file =
        tempfile::NamedTempFile::new_in(directory).map_err(|_| "update_preference_unavailable")?;
    file.write_all(if enabled { b"on" } else { b"off" })
        .map_err(|_| "update_preference_unavailable")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "update_preference_unavailable")?;
    file.persist(path)
        .map_err(|_| "update_preference_unavailable")?;
    if !enabled {
        super::update::drop_disabled_beta(&app);
    }
    Ok(())
}

async fn check_beta(app: &AppHandle) -> Result<Option<Update>, Error> {
    let client = reqwest::Client::builder()
        .user_agent("Verboo-Code-Desktop")
        .timeout(Duration::from_secs(12))
        .build()?;
    let mut response = client
        .get(RELEASES_API)
        .header("accept", "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?;
    // Public release notes and asset lists can be large. Bound the decoded body.
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len().saturating_add(chunk.len()) > 4 * 1024 * 1024 {
            return Err(Error::ReleaseNotFound);
        }
        body.extend_from_slice(&chunk);
    }
    let candidates = beta_versions(serde_json::from_slice(&body)?, &app.package_info().version);
    for tag in candidates {
        let endpoint = format!("{RELEASE_DOWNLOADS}/{tag}/latest.json").parse()?;
        let updater = app
            .updater_builder()
            .timeout(Duration::from_secs(12))
            .endpoints(vec![endpoint])?
            .build()?;
        match updater.check().await {
            Ok(Some(update)) if format!("v{}", update.version) == tag => return Ok(Some(update)),
            Ok(Some(_)) => return Err(Error::ReleaseNotFound),
            Ok(None) => (),
            Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_)) => (),
            Err(error) => return Err(error),
        }
    }
    Ok(None)
}

fn version(update: &Update) -> Result<Version, Error> {
    Ok(Version::parse(&update.version)?)
}

pub(super) async fn check(app: &AppHandle) -> Result<Option<Update>, Error> {
    let stable = app
        .updater_builder()
        .timeout(Duration::from_secs(12))
        .build()?;
    let production_check = async {
        match stable.check().await {
            Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_) | Error::ReleaseNotFound) => {
                Ok(None)
            }
            result => result,
        }
    };
    let (production, beta) = if beta_enabled(app).unwrap_or(false) {
        tokio::join!(production_check, async {
            tokio::time::timeout(Duration::from_secs(25), check_beta(app))
                .await
                .unwrap_or(Err(Error::ReleaseNotFound))
        })
    } else {
        (production_check.await, Ok(None))
    };
    match (production, beta) {
        (Ok(stable), Ok(Some(candidate))) => {
            if let Some(stable) = stable {
                if version(&stable)? >= version(&candidate)? {
                    return Ok(Some(mark(stable, "production")));
                }
            }
            Ok(Some(mark(candidate, "beta")))
        }
        (Err(_), Ok(Some(candidate))) => Ok(Some(mark(candidate, "beta"))),
        (Ok(stable), Ok(None)) => Ok(stable.map(|update| mark(update, "production"))),
        (Ok(Some(stable)), Err(_)) => Ok(Some(mark(stable, "production"))),
        (Err(error), _) | (Ok(None), Err(error)) => Err(error),
    }
}

fn mark(mut update: Update, channel: &str) -> Update {
    update.raw_json[STAGED_CHANNEL] = serde_json::json!(channel);
    update
}

pub(super) fn is_beta(manifest: &serde_json::Value) -> bool {
    manifest[STAGED_CHANNEL] == "beta"
}

pub(super) fn permits(app: &AppHandle, manifest: &serde_json::Value) -> bool {
    manifest[STAGED_CHANNEL] == "production"
        || is_beta(manifest) && beta_enabled(app).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_published_prereleases_by_version_and_requires_an_uploaded_manifest() {
        let release = |tag: &str, draft, prerelease, uploaded| Release {
            tag_name: tag.into(),
            draft,
            prerelease,
            assets: if uploaded {
                vec![Asset {
                    name: "latest.json".into(),
                    state: "uploaded".into(),
                }]
            } else {
                Vec::new()
            },
        };
        let versions = beta_versions(
            vec![
                release("v0.2.2-alpha.9", false, true, true),
                release("v0.2.2-alpha.11", false, false, true),
                release("v0.2.2-alpha.10", false, true, true),
                release("v0.2.3", true, true, true),
                release("v0.2.4", false, true, false),
                release("dev-123", false, true, true),
                release("v0.2.2-alpha.1", false, true, true),
            ],
            &Version::parse("0.2.2-alpha.2").unwrap(),
        );
        assert_eq!(versions, ["v0.2.2-alpha.10", "v0.2.2-alpha.9"]);
    }

    #[test]
    fn missing_disabled_and_invalid_preferences_default_to_production() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(PREFERENCE);
        assert!(!read_preference(&path).unwrap());
        for (value, enabled) in [("on", true), ("off", false), ("invalid", false)] {
            fs::write(&path, value).unwrap();
            assert_eq!(read_preference(&path), Ok(enabled));
        }
    }
}
