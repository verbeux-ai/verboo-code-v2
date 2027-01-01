//! Rules that several systems have in common.

/// 3 for the whole name, 2 for its start, 1 for a part, so that "Chrome" finds Google Chrome.
pub(crate) fn match_name(candidate: &str, wanted: &str) -> u8 {
    let plain = |text: &str| text.chars().filter(|character| !character.is_whitespace()).collect::<String>().to_lowercase();
    let (name, wanted) = (plain(candidate), plain(wanted));
    match name.find(&wanted) {
        _ if name == wanted => 3,
        Some(0) => 2,
        Some(_) => 1,
        None => 0,
    }
}

/// Converts a distance in pixels to steps of a mouse wheel.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn notches(pixels: i32) -> i32 {
    pixels.signum() * (pixels.saturating_abs() / 60).clamp(1, 20)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_distances_into_wheel_steps() {
        assert_eq!([0, 1, 60, 300, -300, i32::MIN].map(notches), [0, 1, 1, 5, -5, -20]);
    }

    #[test]
    fn prefers_the_whole_name() {
        assert!(match_name("Paint", "paint") > match_name("Paint 3D", "paint"));
        assert!(match_name("Google Chrome", "chrome") > match_name("Paint", "chrome"));
    }
}
