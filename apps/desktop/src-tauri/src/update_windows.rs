use std::fs::File;
use std::io::{self, Read};
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::Path;

use windows_sys::Win32::Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};

/// Only a raw NSIS update has the predictable process name used by the pinned Tauri updater.
/// Other package formats or a missing staged installer cannot establish that it has exited.
pub(super) fn installer_has_exited(
    package: &Path,
    product_name: &str,
    target: &str,
) -> io::Result<bool> {
    let mut signature = [0; 2];
    File::open(package)?.read_exact(&mut signature)?;
    if signature != *b"MZ" {
        return Ok(false);
    }
    let name = format!("{product_name}-{target}-installer.exe");
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // Keep the snapshot alive for the entire walk and close it on every exit path.
    let _owned = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut process = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snapshot, &mut process) } == 0 {
        return Err(io::Error::last_os_error());
    }
    loop {
        let end = process
            .szExeFile
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(process.szExeFile.len());
        if String::from_utf16_lossy(&process.szExeFile[..end]).eq_ignore_ascii_case(&name) {
            return Ok(false);
        }
        if unsafe { Process32NextW(snapshot, &mut process) } == 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                Ok(true)
            } else {
                Err(error)
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::installer_has_exited;
    use std::fs;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    #[test]
    fn raw_nsis_recovery_waits_for_a_live_installer_and_recovers_after_it_exits() {
        let root = tempfile::tempdir().unwrap();
        let package = root.path().join("package");
        fs::write(&package, b"MZ").unwrap();
        let product = format!("Verboo recovery test {}", std::process::id());
        let target = "2.0.0-alpha.1";
        let executable = root
            .path()
            .join(format!("{product}-{target}-installer.exe"));
        let ping = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/ping.exe");
        fs::copy(ping, &executable).unwrap();
        let mut process = Command::new(executable)
            .args(["-t", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let installer_is_active = installer_has_exited(&package, &product, target);
        process.kill().unwrap();
        process.wait().unwrap();
        assert!(!installer_is_active.unwrap());
        assert!(installer_has_exited(&package, &product, target).unwrap());

        fs::write(&package, b"PK").unwrap();
        assert!(!installer_has_exited(&package, &product, target).unwrap());
    }
}
