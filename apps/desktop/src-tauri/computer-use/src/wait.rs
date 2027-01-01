//! Notices by itself when the user finished a step that was asked of them.
//!
//! Nothing tells a program that a person is done. The signs are a screen that
//! changed after the user did something, and then a moment without input. The
//! agent looks at the result and waits again when the step is not complete.
use crate::{
    engine::{fit, forbidden, Engine, Frame, Point, Stop, View, Window},
    policy,
    Fault, Result,
};
use serde::Serialize;
use std::time::Duration;

/// How long a person may take. The Host waits a little longer for the answer.
const LIMIT: Duration = Duration::from_secs(600);
/// Input is noticed at this rate, which separates a click from the movement before it.
const STEP: Duration = Duration::from_millis(50);
/// Time between two pictures.
const PICTURE: Duration = Duration::from_millis(900);
/// The user finished typing or clicking when nothing came for this long.
const QUIET: Duration = Duration::from_millis(1200);
/// A screen that keeps moving, such as a video, does not hold the answer back for longer.
const RESTLESS: Duration = Duration::from_secs(6);
/// A dialog that stays open for longer after the last input is not what the step was about.
const LINGERS: Duration = Duration::from_secs(20);
/// The pictures are small: only whether something changed matters.
const EDGE: f64 = 960.0;
/// Part of the screen that may move in a picture that counts as still, such as a caret or a clock.
const STILL: f64 = 0.002;
/// Part of the screen that has to change when the user pressed nothing, such as after a fingerprint.
const WITHOUT_INPUT: f64 = 0.02;
/// The same where the system does not tell about input.
const UNKNOWN_INPUT: f64 = 0.003;

/// Why a wait ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Ended {
    /// The user did something and the screen changed.
    Changed,
    /// The user answered with a message.
    Message,
    /// Nothing happened for the longest time.
    Nothing,
}

/// The end of a wait with the window or screen as it is then.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Waited {
    pub ended: Ended,
    #[serde(flatten)]
    pub view: View,
}

/// Part of the tiles that differ; everything when the screens are not the same ones.
fn difference(before: &[u8], after: &[u8]) -> f64 {
    if before.len() != after.len() || before.is_empty() {
        return 1.0;
    }
    let changed = before.iter().zip(after).filter(|(before, after)| before.abs_diff(**after) > 8).count();
    changed as f64 / before.len() as f64
}

/// What was seen since the user was asked.
struct Notice {
    before: Vec<u8>,
    /// A password or permission dialog of the system was open. Its end is the end of the step.
    dialog: bool,
    pointer: Option<Point>,
    /// When the pointer moved last.
    moved: Duration,
    knows_input: bool,
    /// A key or a button was pressed.
    pressed: bool,
    last: Option<Vec<u8>>,
    changed: Option<Duration>,
}

impl Notice {
    fn new(before: Vec<u8>, dialog: bool, pointer: Option<Point>, now: Duration) -> Self {
        Self { before, dialog, pointer, moved: now, knows_input: false, pressed: false, last: None, changed: None }
    }

    /// Follows the input and tells whether the user paused.
    fn quiet(&mut self, now: Duration, pointer: Option<Point>, idle: Option<Duration>) -> bool {
        if pointer != self.pointer {
            (self.pointer, self.moved) = (pointer, now);
        }
        self.knows_input = idle.is_some();
        let Some(idle) = idle else { return true };
        // Input that came after the last movement was a key or a button.
        if now.saturating_sub(idle) > self.moved + STEP {
            self.pressed = true;
        }
        if idle < QUIET {
            (self.last, self.changed) = (None, None);
        }
        idle >= QUIET
    }

    /// Whether the picture of a moment without input shows the end of the step.
    fn finished(&mut self, now: Duration, dialog: bool, tiles: Vec<u8>) -> bool {
        let share = difference(&self.before, &tiles);
        let still = self.last.as_ref().is_some_and(|last| difference(last, &tiles) < STILL);
        self.last = Some(tiles);
        if self.dialog && !dialog {
            return still;
        }
        let needed = match (self.knows_input, self.pressed) {
            (true, true) => f64::MIN_POSITIVE,
            (true, false) => WITHOUT_INPUT,
            (false, _) => UNKNOWN_INPUT,
        };
        if share < needed {
            self.changed = None;
            return false;
        }
        let since = *self.changed.get_or_insert(now);
        let passed = now.saturating_sub(since);
        if self.dialog { passed >= LINGERS } else { still || passed >= RESTLESS }
    }
}

impl Engine<'_> {
    /// Waits until the user did what was asked, wrote a message, or nothing
    /// happened for a long time. The pointer first shows where the step is.
    pub fn wait(&self, seen: Option<&Window>, at: Option<&Frame>, answered: Stop, stop: Stop) -> Result<Waited> {
        let access = self.desktop.access();
        if !access.capture {
            return Err(Fault("capture_not_allowed"));
        }
        if let (Some(window), Some(at), true) = (seen, at, access.input) {
            let at = Self::map(window, at)?;
            self.glide(self.desktop.pointer(), at, stop, &|at| self.desktop.move_to(at))?;
        }
        let start = self.desktop.clock();
        let mut notice = Notice::new(self.tiles()?, self.dialog(), self.desktop.pointer(), start);
        let mut looked = start;
        let ended = loop {
            self.pause(STEP, stop)?;
            if answered() {
                break Ended::Message;
            }
            let now = self.desktop.clock();
            if now.saturating_sub(start) >= LIMIT {
                break Ended::Nothing;
            }
            if !notice.quiet(now, self.desktop.pointer(), self.desktop.idle()) || now.saturating_sub(looked) < PICTURE {
                continue;
            }
            looked = now;
            // A single failed picture, such as while the screens change, is not the end.
            if self.tiles().is_ok_and(|tiles| notice.finished(now, self.dialog(), tiles)) {
                break Ended::Changed;
            }
        };
        Ok(Waited { ended, view: self.after(seen)? })
    }

    /// The brightness of small parts of every screen.
    fn tiles(&self) -> Result<Vec<u8>> {
        let mut tiles = Vec::new();
        for screen in self.desktop.windows()?.iter().filter(|window| window.screen) {
            let (width, height) = fit(f64::from(screen.width), f64::from(screen.height), EDGE);
            tiles.extend(self.desktop.capture(screen, width, height)?.tiles());
        }
        Ok(tiles)
    }

    /// Whether the system asks the user for a password or a permission.
    fn dialog(&self) -> bool {
        self.desktop.front().is_some_and(|front| policy::dialog(&front.app, &front.app_id))
            || self.desktop.windows().is_ok_and(|list| {
                list.iter().any(|window| !window.screen && policy::dialog(&window.app, &window.app_id))
            })
    }

    /// The window the user was asked about, or the main screen when it is gone or
    /// other windows would have to leave the front for it.
    fn after(&self, seen: Option<&Window>) -> Result<View> {
        let shows = |window: &Window| window.screen || self.desktop.captures_behind() || self.desktop.focused(window);
        let window = seen.and_then(|seen| self.current(seen).ok()).filter(|window| !forbidden(window) && shows(window));
        let target = match window {
            Some(window) => window,
            None => self.desktop.windows()?.into_iter().find(|window| window.screen).ok_or(Fault("desktop_unavailable"))?,
        };
        self.observe(target, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn ms(time: u64) -> Duration {
        Duration::from_millis(time)
    }

    fn screen(changed: usize) -> Vec<u8> {
        let mut tiles = vec![100; 10_000];
        tiles[..changed].fill(200);
        tiles
    }

    fn at(x: f64) -> Option<Point> {
        Some(Point { x, y: 0.0 })
    }

    fn asked(dialog: bool) -> Notice {
        Notice::new(screen(0), dialog, at(0.0), ms(1000))
    }

    #[test]
    fn notices_a_small_change_after_a_click_and_a_pause() {
        let mut notice = asked(false);
        // The pointer moves, stops and clicks.
        assert!(!notice.quiet(ms(2000), at(50.0), Some(ms(0))));
        assert!(!notice.quiet(ms(2300), at(50.0), Some(ms(100))));
        assert!(notice.pressed);
        assert!(notice.quiet(ms(3500), at(50.0), Some(ms(1300))));
        assert!(!notice.finished(ms(3500), false, screen(1)));
        assert!(notice.finished(ms(4400), false, screen(1)));
    }

    #[test]
    fn a_moving_pointer_or_a_press_without_an_effect_is_not_the_step() {
        let mut moved = asked(false);
        assert!(!moved.quiet(ms(2000), at(50.0), Some(ms(0))));
        assert!(moved.quiet(ms(3500), at(50.0), Some(ms(1500))));
        assert!(!moved.pressed);
        assert!(!moved.finished(ms(3500), false, screen(20)));
        assert!(!moved.finished(ms(4400), false, screen(20)));

        let mut pressed = asked(false);
        assert!(!pressed.quiet(ms(2000), at(0.0), Some(ms(10))));
        assert!(pressed.quiet(ms(3500), at(0.0), Some(ms(1510))));
        assert!(!pressed.finished(ms(3500), false, screen(0)));
        assert!(!pressed.finished(ms(4400), false, screen(0)));
    }

    #[test]
    fn notices_a_large_change_without_input() {
        let mut notice = asked(false);
        assert!(notice.quiet(ms(3000), at(0.0), Some(ms(5000))));
        assert!(!notice.finished(ms(3000), false, screen(900)));
        assert!(notice.finished(ms(3900), false, screen(900)));
    }

    #[test]
    fn needs_a_visible_change_where_input_is_unknown() {
        let mut notice = Notice::new(screen(0), false, None, ms(0));
        assert!(notice.quiet(ms(900), None, None));
        for time in [900, 1800] {
            assert!(!notice.finished(ms(time), false, screen(10)));
        }
        assert!(notice.finished(ms(2700), false, screen(40)) || notice.finished(ms(3600), false, screen(40)));
    }

    #[test]
    fn waits_for_the_end_of_a_dialog_of_the_system() {
        let mut notice = asked(true);
        assert!(!notice.quiet(ms(2000), at(0.0), Some(ms(10))));
        assert!(notice.quiet(ms(3500), at(0.0), Some(ms(1510))));
        // A wrong password changes the dialog and leaves it open.
        for time in [3500, 4400] {
            assert!(!notice.finished(ms(time), true, screen(500)));
        }
        assert!(!notice.finished(ms(5300), false, screen(0)));
        assert!(notice.finished(ms(6200), false, screen(0)));
    }

    #[test]
    fn a_dialog_that_never_ends_does_not_hold_the_answer_back() {
        let mut notice = asked(true);
        notice.pressed = true;
        assert!(!notice.finished(ms(3000), true, screen(0)));
        assert!(!notice.finished(ms(4000), true, screen(50)));
        assert!(!notice.finished(ms(23_000), true, screen(50)));
        assert!(notice.finished(ms(24_000), true, screen(50)));
    }

    #[test]
    fn a_video_does_not_hold_the_answer_back() {
        let mut notice = asked(false);
        notice.pressed = true;
        assert!(notice.quiet(ms(3000), at(0.0), Some(ms(1300))));
        let results: Vec<bool> = (0..8u64).map(|n| notice.finished(ms(3000 + n * 1000), false, screen(1000 + 500 * n as usize))).collect();
        assert_eq!(results.iter().position(|done| *done), Some(6));
    }

    #[test]
    fn other_screens_are_a_change() {
        assert_eq!(difference(&screen(0), &screen(0)[1..]), 1.0);
        assert_eq!(difference(&[], &[]), 1.0);
    }
}
