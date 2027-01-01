//! Applications and key combinations the agent never controls.
//!
//! These are limits of the product, not preferences: an approval cannot lift them.

/// Names and identifiers, lower case, compared as a whole.
const BLOCKED: &[&str] = &[
    // Terminals run commands outside the command approvals and the sandbox.
    "terminal", "com.apple.terminal", "iterm", "iterm2", "com.googlecode.iterm2", "warp", "ghostty",
    "com.mitchellh.ghostty", "kitty", "net.kovidgoyal.kitty", "alacritty", "org.alacritty", "wezterm",
    "wezterm-gui", "com.github.wez.wezterm", "hyper", "co.zeit.hyper", "tabby", "rio", "cmd", "powershell",
    "powershell_ise", "pwsh", "windowsterminal", "windowsterminalpreview", "windows terminal", "wt", "conhost",
    "openconsole", "mintty", "git-bash", "bash", "wsl", "wslhost", "command prompt", "windows powershell",
    // System settings, credentials and permission requests stay with the user.
    "system settings", "system preferences", "com.apple.systempreferences", "systemsettings",
    "settings", "immersivecontrolpanel", "control", "control panel", "regedit", "registry editor", "taskmgr",
    "task manager", "mmc", "gpedit", "secpol", "consent", "credentialuibroker", "lockapp", "logonui",
    "keychain access", "com.apple.keychainaccess", "passwords", "com.apple.passwords", "securityagent",
    "com.apple.securityagent", "usernotificationcenter", "com.apple.usernotificationcenter",
    "universalaccessauthwarn", "com.apple.accessibility.universalaccessauthwarn", "coreservicesuiagent",
    "com.apple.coreservices.uiagent", "loginwindow", "com.apple.loginwindow", "authenticator",
    // Password managers.
    "1password", "com.1password.1password", "bitwarden", "com.bitwarden.desktop", "lastpass", "dashlane",
    "keeper", "keeper password manager", "keepass", "keepassxc", "org.keepassxc.keepassxc", "enpass",
    "nordpass", "proton pass", "protonpass", "roboform",
    // Other agents, including this one.
    "verboo code", "verboo-code-desktop", "ai.verbeux.verboo-code", "chatgpt", "com.openai.chat", "codex",
    "com.openai.codex", "claude", "com.anthropic.claudefordesktop",
    // A program that cannot be identified cannot be checked.
    "", "unknown",
];

/// Identifiers that also name helpers, beta versions or packages of a blocked application.
const BLOCKED_PREFIXES: &[&str] = &[
    "dev.warp.", "com.1password.", "com.agilebits.", "com.bitwarden.", "com.lastpass.", "com.dashlane.",
    "microsoft.windowsterminal", "microsoft.powershell", "windows.immersivecontrolpanel", "ai.verbeux.",
    "microsoft.sechealthui", "microsoft.windows.sechealthui",
];

/// The last part of a path without the extension of a program.
fn plain(name: &str) -> String {
    let name = name.trim().to_lowercase();
    let base = name.rsplit(['\\', '/']).next().unwrap_or_default();
    base.strip_suffix(".exe").or_else(|| base.strip_suffix(".app")).unwrap_or(base).to_owned()
}

pub(crate) fn blocked(app: &str, app_id: &str) -> bool {
    let name = plain(app);
    if BLOCKED.contains(&name.as_str()) {
        return true;
    }
    if app_id.is_empty() {
        return false;
    }
    let id = plain(app_id);
    BLOCKED.contains(&id.as_str()) || BLOCKED_PREFIXES.iter().any(|prefix| id.starts_with(prefix))
}

const MODIFIERS: &[&str] = &["cmd", "ctrl", "alt", "shift"];

/// Whether a combination leaves the approved application: it changes window,
/// locks or ends the session, opens system panels, or triggers the product.
pub(crate) fn reserved(keys: &[String]) -> bool {
    let Some((last, held)) = keys.split_last() else { return true };
    if held.iter().any(|key| !MODIFIERS.contains(&key.as_str())) || MODIFIERS.contains(&last.as_str()) {
        return true;
    }
    let has = |name: &str| held.iter().any(|key| key == name);
    let (cmd, ctrl, alt, shift) = (has("cmd"), has("ctrl"), has("alt"), has("shift"));
    match last.as_str() {
        "space" => cmd || ctrl || alt,
        "tab" => cmd || alt,
        "escape" => cmd || ctrl || alt,
        "delete" | "backspace" if ctrl && alt => true,
        "f4" => alt,
        "`" => alt,
        "q" => cmd && (ctrl || shift || alt) || ctrl && alt,
        "3" | "4" | "5" | "6" => cmd && shift,
        "d" => cmd && alt,
        "up" | "down" | "left" | "right" if cfg!(target_os = "macos") => ctrl && !cmd && !alt && !shift,
        "f3" | "f11" if cfg!(target_os = "macos") => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(text: &str) -> Vec<String> {
        text.split('+').map(str::to_owned).collect()
    }

    #[test]
    fn refuses_terminals_settings_and_password_managers_by_name_or_identifier() {
        for (app, id) in [
            ("Terminal", "com.apple.Terminal"),
            ("Ajustes do Sistema", "com.apple.systempreferences"),
            ("WindowsTerminal.exe", r"C:\Program Files\WindowsApps\x\WindowsTerminal.exe"),
            ("pwsh.exe", ""),
            ("Terminal", "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"),
            ("1Password", "com.1password.1password"),
            ("Warp", "dev.warp.Warp-Stable"),
            ("unknown", ""),
            ("Verboo Code", "ai.verbeux.verboo-code"),
        ] {
            assert!(blocked(app, id), "{app} {id}");
        }
        for (app, id) in [
            ("Calculator", "com.apple.calculator"),
            ("notepad.exe", r"C:\Windows\System32\notepad.exe"),
            ("Google Chrome", "com.google.Chrome"),
        ] {
            assert!(!blocked(app, id), "{app} {id}");
        }
    }

    #[test]
    fn refuses_combinations_that_leave_the_application() {
        for combination in [
            "cmd+space", "ctrl+space", "cmd+tab", "alt+tab", "ctrl+escape", "ctrl+shift+escape", "ctrl+alt+delete",
            "alt+f4", "cmd+ctrl+q", "cmd+shift+q", "cmd+shift+4", "cmd", "ctrl+shift", "win+r", "a+b",
        ] {
            assert!(reserved(&keys(combination)), "{combination}");
        }
        for combination in ["cmd+c", "ctrl+shift+t", "escape", "enter", "cmd+q", "alt+left", "shift+tab", "ctrl+tab", "f5"] {
            assert!(!reserved(&keys(combination)), "{combination}");
        }
        assert!(reserved(&[]));
    }
}
