//! Keep one bounded launch failure locally until the current version can open again.
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const FILE: &str = "desktop-startup-diagnostic.json";
const MAX_AGE_SECS: u64 = 24 * 60 * 60;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Runtime,
    Timeout,
    EarlyExit,
    Profile,
    Other,
}

pub fn classify(code: &str) -> Reason {
    match code {
        "runtime_artifact_missing"
        | "runtime_config_unreadable"
        | "runtime_config_invalid"
        | "host_home_unavailable"
        | "host_spawn_failed" => Reason::Runtime,
        "host_ready_timeout" => Reason::Timeout,
        "host_exited_before_ready" | "host_disconnected" => Reason::EarlyExit,
        "host_boot_failed" => Reason::Profile,
        _ => Reason::Other,
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: String,
    reason: Reason,
    timestamp: u64,
}

fn exclusive(root: &Path) -> io::Result<File> {
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("desktop-startup-diagnostic.lock"))?;
    lock.try_lock().map_err(io::Error::from)?;
    Ok(lock)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn record(root: &Path, version: &str, reason: Reason) -> io::Result<()> {
    fs::create_dir_all(root)?;
    let _lock = exclusive(root)?;
    let bytes = serde_json::to_vec(&Record {
        version: version.into(),
        reason,
        timestamp: now(),
    })?;
    let temp = root.join(format!(
        "desktop-startup-diagnostic-{}.tmp",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)?;
    let written = file.write_all(&bytes);
    drop(file);
    let result = written.and_then(|()| fs::rename(&temp, root.join(FILE)));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn take(root: &Path, version: &str) -> io::Result<Option<Reason>> {
    let path = root.join(FILE);
    if !path.is_file() {
        return Ok(None);
    }
    let _lock = exclusive(root)?;
    let mut bytes = Vec::new();
    match File::open(&path) {
        Ok(file) => {
            file.take(512).read_to_end(&mut bytes)?;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    fs::remove_file(path)?;
    Ok(serde_json::from_slice::<Record>(&bytes)
        .ok()
        .and_then(|item| {
            let age = now().checked_sub(item.timestamp)?;
            (item.version == version && age < MAX_AGE_SECS).then_some(item.reason)
        }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_recovers_one_recent_failure_owned_by_the_running_version() {
        let root = std::env::temp_dir().join(format!("verboo-startup-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        assert_eq!(take(&root, "1.0.0").unwrap(), None);
        record(&root, "1.0.0", classify("host_boot_failed")).unwrap();
        record(&root, "1.0.0", classify("host_ready_timeout")).unwrap();
        assert_eq!(take(&root, "1.0.0").unwrap(), Some(Reason::Timeout));
        assert_eq!(take(&root, "1.0.0").unwrap(), None);
        record(&root, "1.0.0", classify("host_exited_before_ready")).unwrap();
        assert_eq!(take(&root, "1.0.1").unwrap(), None);
        let expired = Record {
            version: "1.0.0".into(),
            reason: Reason::Runtime,
            timestamp: now() - MAX_AGE_SECS,
        };
        fs::write(root.join(FILE), serde_json::to_vec(&expired).unwrap()).unwrap();
        assert_eq!(take(&root, "1.0.0").unwrap(), None);
        fs::remove_dir_all(root).unwrap();
    }
}
