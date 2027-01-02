//! Gives the development build its own macOS permissions.
//!
//! macOS assigns the permissions of a program started in a terminal to that
//! terminal, so a development build would neither ask for them nor show what a
//! new user sees. It therefore runs from a small application bundle and as its
//! own responsible process. Installed builds do not contain this module.

use std::{
    collections::HashMap,
    env,
    ffi::{c_char, c_int, c_short, c_void, CString},
    fs, io,
    os::unix::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    process::Command,
};

const NAME: &str = "Verboo Code Dev";
const IDENTIFIER: &str = "ai.verbeux.verboo-code.dev";
const REGISTER: &str =
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

extern "C" {
    /// Private to the system, and the only way to leave the identity of the terminal.
    fn responsibility_spawnattrs_setdisclaim(attributes: *mut libc::posix_spawnattr_t, disclaim: c_int) -> c_int;
}

/// Paths that the launcher passes to the application.
const LAUNCH: [&str; 3] = ["VERBOO_TAURI_RUNTIME_CONFIG", "VERBOO_BROWSER_NATIVE_HOST", "VERBOO_TAURI_CLOUD_FILES"];

/// Continues as the application bundle. It returns when the process already is
/// the bundle, was not started by the launcher, or cannot be replaced.
pub(crate) fn adopt_identity() {
    let Ok(executable) = env::current_exe() else { return };
    let launched = env::var_os(LAUNCH[0]).is_some();
    let root = executable.ancestors().find(|part| part.as_os_str().as_bytes().ends_with(b".app"));
    if let Some(root) = root {
        if !launched {
            restore_launch(&root.with_extension("json"));
        }
        return;
    }
    if !launched {
        return;
    }
    let replaced = bundle(&executable).and_then(|inner| {
        save_launch(&executable.with_file_name(format!("{NAME}.json")))?;
        replace(&inner)
    });
    if let Err(error) = replaced {
        eprintln!("Verboo Code: development_identity_unavailable {error}");
    }
}

/// Keeps what the launcher passed, because macOS reopens the application itself
/// after the user allows screen recording.
fn save_launch(file: &Path) -> io::Result<()> {
    let paths = LAUNCH.iter().filter_map(|name| Some((*name, env::var(name).ok()?))).collect::<HashMap<_, _>>();
    fs::write(file, serde_json::to_vec(&paths)?)
}

fn restore_launch(file: &Path) {
    let Some(paths) = fs::read(file).ok().and_then(|bytes| serde_json::from_slice::<HashMap<String, String>>(&bytes).ok()) else { return };
    for name in LAUNCH {
        if let Some(path) = paths.get(name) {
            env::set_var(name, path);
        }
    }
}

/// Builds the bundle next to the executable and returns the executable inside it.
/// An unchanged build keeps its bundle, and with it the permissions of the user.
fn bundle(executable: &Path) -> io::Result<PathBuf> {
    let name = executable.file_name().ok_or(io::ErrorKind::NotFound)?;
    let root = executable.with_file_name(format!("{NAME}.app"));
    let contents = root.join("Contents");
    let inner = contents.join("MacOS").join(name);
    let built = fs::metadata(executable)?;
    let source = format!("{}:{:?}", built.len(), built.modified()?);
    let marker = contents.join("Resources/source");
    if inner.exists() && fs::read_to_string(&marker).is_ok_and(|known| known == source) {
        return Ok(inner);
    }
    if root.exists() {
        fs::remove_dir_all(&root)?;
    }
    fs::create_dir_all(contents.join("MacOS"))?;
    fs::create_dir_all(contents.join("Resources"))?;
    fs::copy(executable, &inner)?;
    fs::write(contents.join("Resources/icon.icns"), include_bytes!("../icons/icon.icns"))?;
    fs::write(contents.join("Info.plist"), information(&name.to_string_lossy()))?;
    fs::write(&marker, source)?;
    let signed = Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-", "--identifier", IDENTIFIER])
        .arg(&root)
        .output()?;
    if !signed.status.success() {
        return Err(io::Error::other("codesign"));
    }
    // macOS keeps a permission for the exact build. What it remembers of the
    // previous one would look granted in its settings and have no effect. It
    // forgets that only for an application it knows, which a new bundle is not.
    let _ = Command::new(REGISTER).arg("-f").arg(&root).output();
    for service in ["Accessibility", "ScreenCapture"] {
        let reset = Command::new("/usr/bin/tccutil").args(["reset", service, IDENTIFIER]).output();
        if !reset.is_ok_and(|reset| reset.status.success()) {
            eprintln!("Verboo Code: development_permission_reset_failed");
        }
    }
    Ok(inner)
}

fn information(executable: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>{NAME}</string>
  <key>CFBundleExecutable</key><string>{executable}</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundleIdentifier</key><string>{IDENTIFIER}</string>
  <key>CFBundleName</key><string>{NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
"#
    )
}

/// Replaces this process, which keeps its number, its streams and its environment.
fn replace(executable: &Path) -> io::Result<()> {
    let text = |value: Vec<u8>| CString::new(value).map_err(io::Error::other);
    let path = text(executable.as_os_str().as_bytes().to_vec())?;
    let arguments = std::iter::once(Ok(path.clone()))
        .chain(env::args_os().skip(1).map(|argument| text(argument.into_vec())))
        .collect::<io::Result<Vec<_>>>()?;
    let variables = env::vars_os()
        .map(|(name, value)| text([name.into_vec(), b"=".to_vec(), value.into_vec()].concat()))
        .collect::<io::Result<Vec<_>>>()?;
    let pointers = |list: &[CString]| list.iter().map(|item| item.as_ptr().cast_mut()).chain([std::ptr::null_mut()]).collect::<Vec<*mut c_char>>();
    let (arguments_list, variables_list) = (pointers(&arguments), pointers(&variables));
    let mut attributes: libc::posix_spawnattr_t = std::ptr::null_mut::<c_void>();
    let check = |code: c_int| if code == 0 { Ok(()) } else { Err(io::Error::from_raw_os_error(code)) };
    // The lists end with a null pointer and outlive the call, which returns only when it failed.
    unsafe {
        check(libc::posix_spawnattr_init(&mut attributes))?;
        let started = check(libc::posix_spawnattr_setflags(&mut attributes, libc::POSIX_SPAWN_SETEXEC as c_short))
            .and_then(|()| check(responsibility_spawnattrs_setdisclaim(&mut attributes, 1)))
            .and_then(|()| {
                check(libc::posix_spawn(
                    std::ptr::null_mut(), path.as_ptr(), std::ptr::null(), &attributes, arguments_list.as_ptr(), variables_list.as_ptr(),
                ))
            });
        libc::posix_spawnattr_destroy(&mut attributes);
        started
    }
}
