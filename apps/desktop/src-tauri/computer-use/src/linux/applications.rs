//! Installed applications, as the menu of the desktop lists them.
use crate::{engine::App, shared::match_name, Fault, Result};
use std::{
    collections::HashSet,
    env,
    ffi::OsString,
    fs,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

/// What an entry of the menu says about its application.
#[derive(Debug, Default, PartialEq)]
struct Entry {
    names: Vec<String>,
    command: String,
}

/// Reads an entry that a person could choose in the menu.
fn parse(text: &str, language: &str) -> Option<Entry> {
    let mut entry = Entry::default();
    let mut localized = Vec::new();
    let lines = text.lines().skip_while(|line| line.trim() != "[Desktop Entry]").skip(1);
    for line in lines.take_while(|line| !line.starts_with('[')) {
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim(), value.trim());
        match key {
            "Type" if value != "Application" => return None,
            // A command of the terminal has no window of its own.
            "NoDisplay" | "Hidden" | "Terminal" if value == "true" => return None,
            "Name" => entry.names.push(value.to_owned()),
            "Exec" => entry.command = value.to_owned(),
            _ => {
                let tag = key.strip_prefix("Name[").and_then(|key| key.strip_suffix(']'));
                if tag.is_some_and(|tag| !language.is_empty() && (language == tag || language.starts_with(&format!("{tag}_")))) {
                    localized.push(value.to_owned());
                }
            }
        }
    }
    entry.names.splice(0..0, localized);
    (!entry.names.is_empty() && !entry.command.is_empty()).then_some(entry)
}

/// Splits a command line and removes the places for files, which are never given.
fn words(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let (mut word, mut started, mut quoted) = (String::new(), false, false);
    let mut characters = command.chars();
    while let Some(character) = characters.next() {
        match character {
            '"' => (quoted, started) = (!quoted, true),
            '\\' => word.extend(characters.next()),
            '%' => word.extend(characters.next().filter(|code| *code == '%')),
            ' ' if !quoted => {
                if started || !word.is_empty() {
                    out.push(std::mem::take(&mut word));
                }
                started = false;
            }
            character => word.push(character),
        }
    }
    if started || !word.is_empty() {
        out.push(word);
    }
    out
}

fn folders() -> Vec<PathBuf> {
    let variable = |name: &str| env::var_os(name).filter(|value| !value.is_empty());
    let home = env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let personal = variable("XDG_DATA_HOME").map_or_else(|| home.join(".local/share"), PathBuf::from);
    let shared = variable("XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let mut list = vec![personal, home.join(".local/share/flatpak/exports/share")];
    list.extend(env::split_paths(&shared));
    // Present in the session of most distributions, but not in every one.
    list.extend(["/usr/share", "/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop"].map(PathBuf::from));
    let mut seen = HashSet::new();
    list.into_iter().map(|folder| folder.join("applications")).filter(|folder| seen.insert(folder.clone())).collect()
}

fn language() -> String {
    let value = ["LC_ALL", "LC_MESSAGES", "LANG"].into_iter().find_map(|name| env::var(name).ok().filter(|value| !value.is_empty()));
    value.unwrap_or_default().split(['.', '@']).next().unwrap_or_default().to_owned()
}

fn files(folder: &Path, out: &mut Vec<PathBuf>) {
    for item in fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = item.path();
        if path.is_dir() {
            files(&path, out);
        } else if path.extension().is_some_and(|extension| extension == "desktop") {
            out.push(path);
        }
    }
}

/// How well a name fits. An application and its settings share a program, so
/// the last part of the identifier decides between them.
fn score(id: &str, entry: &Entry, name: &str) -> (u8, u8) {
    let words = words(&entry.command);
    let program = words.first().and_then(|word| word.rsplit('/').next()).unwrap_or_default();
    let identifier = match_name(id.rsplit('.').next().unwrap_or(id), name);
    let other = entry.names.iter().map(String::as_str).chain([id, program]).map(|candidate| match_name(candidate, name)).max();
    (identifier.max(other.unwrap_or(0)), identifier)
}

pub(super) fn find(name: &str) -> Result<App> {
    let language = language();
    let mut best: Option<((u8, u8), App)> = None;
    // The first folder with an entry overrides the later ones, as in the menu.
    let mut seen = HashSet::new();
    for folder in folders() {
        let mut list = Vec::new();
        files(&folder, &mut list);
        list.sort();
        for path in list {
            let Some(id) = path.file_stem().map(|stem| stem.to_string_lossy().into_owned()) else { continue };
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(entry) = fs::read_to_string(&path).ok().and_then(|text| parse(&text, &language)) else { continue };
            let score = score(&id, &entry, name);
            if score > best.as_ref().map_or((0, 0), |(score, _)| *score) {
                let app = App { app: entry.names[0].clone(), app_id: id, target: path.to_string_lossy().into_owned() };
                best = Some((score, app));
            }
        }
    }
    best.map(|(_, app)| app).ok_or(Fault("app_not_found"))
}

/// The environment without what the package of this product added for itself,
/// which would make other applications load its libraries.
fn environment(variables: impl Iterator<Item = (OsString, OsString)>, package: Option<&str>) -> Vec<(OsString, OsString)> {
    let Some(package) = package.filter(|package| !package.is_empty()) else { return variables.collect() };
    variables
        .filter_map(|(name, value)| {
            if name == "APPDIR" || name == "APPIMAGE" || name == "GDK_BACKEND" {
                return None;
            }
            let Some(text) = value.to_str().filter(|text| text.contains(package)) else { return Some((name, value)) };
            let kept: Vec<&str> = text.split(':').filter(|part| !part.is_empty() && !part.contains(package)).collect();
            (!kept.is_empty()).then(|| (name, kept.join(":").into()))
        })
        .collect()
}

pub(super) fn open(app: &App) -> Result<()> {
    let failed = Fault("app_not_opened");
    let text = fs::read_to_string(&app.target).map_err(|_| failed)?;
    let words = words(&parse(&text, "").ok_or(failed)?.command);
    let (program, arguments) = words.split_first().ok_or(failed)?;
    let mut child = Command::new(program)
        .args(arguments)
        .env_clear()
        .envs(environment(env::vars_os(), env::var("APPDIR").ok().as_deref()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // The application outlives this product.
        .process_group(0)
        .spawn()
        .map_err(|_| failed)?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTES: &str = "# comment\n[Desktop Entry]\nType=Application\nName=Notes\nName[pt_BR]=Notas\nName[de]=Notizen\nExec=\"/opt/My Notes/notes\" --new %U\n\n[Desktop Action New]\nName=New\nExec=other\n";

    #[test]
    fn reads_the_entries_a_person_can_choose() {
        let entry = parse(NOTES, "pt_BR").unwrap();
        assert_eq!(entry.names, ["Notas", "Notes"]);
        assert_eq!(parse(NOTES, "de_AT").unwrap().names, ["Notizen", "Notes"]);
        assert_eq!(parse(NOTES, "").unwrap().names, ["Notes"]);
        assert_eq!(words(&entry.command), ["/opt/My Notes/notes", "--new"]);
        for line in ["NoDisplay=true", "Hidden=true", "Terminal=true", "Type=Link"] {
            assert_eq!(parse(&NOTES.replace("Name=Notes", &format!("Name=Notes\n{line}")), ""), None, "{line}");
        }
        assert_eq!(parse("[Desktop Entry]\nName=Notes\n", ""), None);
    }

    #[test]
    fn prefers_an_application_to_its_settings() {
        let entry = |name: &str| Entry { names: vec![name.into()], command: "/usr/bin/mousepad --preferences".into() };
        let editor = score("org.xfce.mousepad", &entry("Text Editor"), "Mousepad");
        assert!(editor > score("org.xfce.mousepad-settings", &entry("Text Editor Settings"), "Mousepad"));
        assert_eq!(score("org.gnome.Calculator", &entry("Calculadora"), "calculadora"), (3, 0));
        assert_eq!(score("org.gnome.Maps", &entry("Maps"), "zoom"), (0, 0));
    }

    #[test]
    fn splits_a_command_as_the_menu_does() {
        assert_eq!(words(r#"env A=1 "a \"b\"" 100%% "" %f"#), ["env", "A=1", "a \"b\"", "100%", ""]);
    }

    #[test]
    fn opens_applications_without_the_libraries_of_this_package() {
        let variables = || {
            [("PATH", "/tmp/.mount_v/usr/bin:/usr/bin"), ("LD_LIBRARY_PATH", "/tmp/.mount_v/usr/lib"), ("GDK_BACKEND", "x11"), ("HOME", "/home/a")]
                .map(|(name, value)| (OsString::from(name), OsString::from(value)))
                .into_iter()
        };
        let clean = environment(variables(), Some("/tmp/.mount_v"));
        assert_eq!(clean, [("PATH", "/usr/bin"), ("HOME", "/home/a")].map(|(name, value)| (name.into(), value.into())));
        assert_eq!(environment(variables(), None).len(), 4);
    }
}
