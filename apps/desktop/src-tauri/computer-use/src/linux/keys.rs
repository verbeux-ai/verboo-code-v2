//! Key symbols of X11, which Wayland desktops use as well.

/// The symbol of a key by the name the agent uses.
pub(super) fn named(name: &str) -> Option<u32> {
    const NAMES: &[(&str, u32)] = &[
        ("ctrl", 0xFFE3), ("cmd", 0xFFE3), ("shift", 0xFFE1), ("alt", 0xFFE9), ("super", 0xFFEB),
        ("enter", 0xFF0D), ("tab", 0xFF09), ("space", 0x20), ("backspace", 0xFF08), ("delete", 0xFFFF), ("escape", 0xFF1B),
        ("home", 0xFF50), ("left", 0xFF51), ("up", 0xFF52), ("right", 0xFF53), ("down", 0xFF54),
        ("pageup", 0xFF55), ("pagedown", 0xFF56), ("end", 0xFF57),
        ("f1", 0xFFBE), ("f2", 0xFFBF), ("f3", 0xFFC0), ("f4", 0xFFC1), ("f5", 0xFFC2), ("f6", 0xFFC3),
        ("f7", 0xFFC4), ("f8", 0xFFC5), ("f9", 0xFFC6), ("f10", 0xFFC7), ("f11", 0xFFC8), ("f12", 0xFFC9),
    ];
    if let Some((_, symbol)) = NAMES.iter().find(|(key, _)| *key == name) {
        return Some(*symbol);
    }
    let mut characters = name.chars();
    characters.next().filter(|_| characters.next().is_none()).map(printed)
}

/// The symbol that prints a character.
pub(super) fn printed(character: char) -> u32 {
    match character as u32 {
        code @ (0x20..=0x7E | 0xA0..=0xFF) => code,
        code => 0x0100_0000 + code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_named_and_printed_keys() {
        assert_eq!(named("enter"), Some(0xFF0D));
        assert_eq!(named("a"), Some(0x61));
        assert_eq!(named("hyper"), None);
        assert_eq!(named(""), None);
        assert_eq!(['á', 'ж', '😀'].map(printed), [0xE1, 0x0100_0436, 0x0101_F600]);
    }
}
