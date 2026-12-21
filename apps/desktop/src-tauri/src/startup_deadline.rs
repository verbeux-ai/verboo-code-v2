//! Bound native Host startup while allowing Windows to mount a cold profile.
use std::time::{Duration, Instant};

pub(crate) const LAUNCH_BUDGET: Duration = Duration::from_secs(60);
const WINDOWS_PROFILE_BUDGET: Duration = Duration::from_secs(120);

pub(crate) struct StartupDeadline {
    deadline: Instant,
    awaiting_windows_profile: bool,
}

impl StartupDeadline {
    pub(crate) fn new(start: Instant, windows: bool) -> Self {
        Self {
            deadline: start + LAUNCH_BUDGET,
            awaiting_windows_profile: windows,
        }
    }

    pub(crate) fn remaining(&self, now: Instant) -> Option<Duration> {
        self.deadline
            .checked_duration_since(now)
            .filter(|remaining| !remaining.is_zero())
    }

    /// A single checkpoint from the Host starts the longer Windows profile budget.
    /// Repeated or late messages cannot keep an unresponsive launch alive.
    pub(crate) fn profile_starting(&mut self, now: Instant) {
        if self.awaiting_windows_profile && now < self.deadline {
            self.awaiting_windows_profile = false;
            self.deadline = now + WINDOWS_PROFILE_BUDGET;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_profile_can_finish_after_the_launch_budget() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, true);
        deadline.profile_starting(start + Duration::from_secs(15));
        assert_eq!(
            deadline.remaining(start + Duration::from_secs(75)),
            Some(Duration::from_secs(60))
        );
        deadline.profile_starting(start + Duration::from_secs(100));
        assert_eq!(deadline.remaining(start + Duration::from_secs(135)), None);
    }

    #[test]
    fn missing_or_late_windows_checkpoint_leaves_the_launch_bounded() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, true);
        deadline.profile_starting(start + LAUNCH_BUDGET);
        assert_eq!(deadline.remaining(start + LAUNCH_BUDGET), None);
    }

    #[test]
    fn other_platforms_keep_the_original_deadline() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, false);
        deadline.profile_starting(start + Duration::from_secs(15));
        assert_eq!(deadline.remaining(start + LAUNCH_BUDGET), None);
    }
}
