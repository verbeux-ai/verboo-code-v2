//! What stays with the user while the agent controls the whole computer.
//!
//! The list holds only what would defeat the switch or the system: this product,
//! whose questions and settings the agent must not answer, and the dialogs in
//! which the system asks a person for a password or a permission.

/// Names of this product, lower case, compared as a whole.
const PRODUCT: &[&str] = &["verboo code", "verboo-code-desktop"];

/// Identifiers that also name development and preview versions of this product.
const PRODUCT_PREFIXES: &[&str] = &["ai.verbeux."];

/// Names and identifiers of the dialogs of the system, compared in the same way.
const DIALOGS: &[&str] = &[
    // macOS: passwords, permissions, opening unknown software, the lock screen.
    "securityagent", "com.apple.securityagent", "com.apple.localauthentication.uiagent",
    "usernotificationcenter", "com.apple.usernotificationcenter", "universalaccessauthwarn",
    "com.apple.accessibility.universalaccessauthwarn", "coreservicesuiagent", "com.apple.coreservices.uiagent",
    "loginwindow", "com.apple.loginwindow",
    // Windows: administrator consent, credentials, the lock screen.
    "consent", "credentialuibroker", "lockapp", "logonui",
    // Linux: administrator passwords, the keyring, screen lockers.
    "polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "polkit-mate-authentication-agent-1",
    "lxpolkit", "xfce-polkit", "gcr-prompter", "kwalletd5", "kwalletd6", "kscreenlocker_greet", "xscreensaver",
    "mate-screensaver", "xfce4-screensaver", "light-locker", "i3lock", "swaylock",
];

/// The last part of a path without the extension of a program.
fn plain(name: &str) -> String {
    let name = name.trim().to_lowercase();
    let base = name.rsplit(['\\', '/']).next().unwrap_or_default();
    base.strip_suffix(".exe").or_else(|| base.strip_suffix(".app")).unwrap_or(base).to_owned()
}

/// Whether a program asks for a password or a permission of the system.
pub(crate) fn dialog(app: &str, app_id: &str) -> bool {
    [app, app_id].into_iter().map(plain).any(|name| DIALOGS.contains(&name.as_str()))
}

pub(crate) fn blocked(app: &str, app_id: &str) -> bool {
    let product = |name: String| PRODUCT.contains(&name.as_str()) || PRODUCT_PREFIXES.iter().any(|prefix| name.starts_with(prefix));
    dialog(app, app_id) || [app, app_id].into_iter().map(plain).any(product)
}

const MODIFIERS: &[&str] = &["cmd", "ctrl", "alt", "shift", "super"];

/// Whether a combination opens the bar of this product, or locks or ends the
/// session of the user, after which nobody could watch or stop the agent.
pub(crate) fn reserved(keys: &[String]) -> bool {
    const MAC: bool = cfg!(target_os = "macos");
    let Some((last, held)) = keys.split_last() else { return true };
    if held.iter().any(|key| !MODIFIERS.contains(&key.as_str())) {
        return true;
    }
    let has = |name: &str| held.iter().any(|key| key == name);
    // One name covers the main modifier of every system.
    let (cmd, ctrl) = if MAC { (has("cmd") || has("super"), has("ctrl")) } else { (false, has("ctrl") || has("cmd")) };
    let (alt, shift) = (has("alt"), has("shift"));
    match last.as_str() {
        "space" => !cmd && (ctrl || alt),
        "q" => cmd && (ctrl || shift),
        "l" => !MAC && (has("super") || ctrl && alt),
        "delete" | "backspace" => ctrl && alt,
        // These leave the desktop for a text console.
        "f1" | "f2" | "f3" | "f4" | "f5" | "f6" | "f7" | "f8" | "f9" | "f10" | "f11" | "f12" => {
            cfg!(target_os = "linux") && ctrl && alt
        }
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
    fn leaves_only_the_product_and_the_dialogs_of_the_system_to_the_user() {
        for (app, id) in [
            ("Verboo Code", "ai.verbeux.verboo-code"),
            ("Anything", "ai.verbeux.verboo-code.dev"),
            ("verboo-code-desktop.exe", r"C:\Program Files\Verboo Code\verboo-code-desktop.exe"),
            ("SecurityAgent", "com.apple.SecurityAgent"),
            ("consent.exe", r"C:\Windows\System32\consent.exe"),
            ("gcr-prompter", "/usr/libexec/gcr-prompter"),
        ] {
            assert!(blocked(app, id), "{app} {id}");
            assert_eq!(dialog(app, id), !id.contains("verbo"), "{app} {id}");
        }
        for (app, id) in [
            ("Terminal", "com.apple.Terminal"),
            ("Ajustes do Sistema", "com.apple.systempreferences"),
            ("WindowsTerminal.exe", r"C:\Program Files\WindowsApps\x\WindowsTerminal.exe"),
            ("1Password", "com.1password.1password"),
            ("unknown", ""),
            ("", ""),
        ] {
            assert!(!blocked(app, id), "{app} {id}");
        }
    }

    #[test]
    fn refuses_combinations_that_open_the_bar_or_end_the_session() {
        for combination in ["ctrl+space", "alt+space", "ctrl+shift+space", "ctrl+alt+space", "ctrl+alt+delete", "a+b"] {
            assert!(reserved(&keys(combination)), "{combination}");
        }
        for combination in ["cmd+c", "alt+tab", "alt+f4", "ctrl+shift+t", "escape", "enter", "super", "shift+tab", "f5", "super+e"] {
            assert!(!reserved(&keys(combination)), "{combination}");
        }
        for combination in ["cmd+ctrl+q", "cmd+shift+q"] {
            assert_eq!(reserved(&keys(combination)), cfg!(target_os = "macos"), "{combination}");
        }
        assert_eq!(reserved(&keys("cmd+space")), !cfg!(target_os = "macos"));
        assert_eq!(reserved(&keys("super+l")), !cfg!(target_os = "macos"));
        assert_eq!(reserved(&keys("ctrl+alt+f2")), cfg!(target_os = "linux"));
        assert!(reserved(&[]));
    }
}
