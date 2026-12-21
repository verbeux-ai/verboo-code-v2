//! Bound native Host startup while allowing Windows to mount a cold profile.
use std::time::{Duration, Instant};

pub(crate) const LAUNCH_BUDGET: Duration = Duration::from_secs(60);
const WINDOWS_PROFILE_BUDGET: Duration = Duration::from_secs(120);
const WINDOWS_MOUNT_BUDGET: Duration = Duration::from_secs(240);
const WINDOWS_TOTAL_BUDGET: Duration = Duration::from_secs(300);

#[derive(PartialEq, Eq)]
enum Checkpoint {
    StartingProfile,
    MountingProfile,
    None,
}

pub(crate) struct StartupDeadline {
    deadline: Instant,
    limit: Instant,
    checkpoint: Checkpoint,
}

impl StartupDeadline {
    pub(crate) fn new(start: Instant, windows: bool) -> Self {
        Self {
            deadline: start + LAUNCH_BUDGET,
            limit: start
                + if windows {
                    WINDOWS_TOTAL_BUDGET
                } else {
                    LAUNCH_BUDGET
                },
            checkpoint: if windows {
                Checkpoint::StartingProfile
            } else {
                Checkpoint::None
            },
        }
    }

    pub(crate) fn remaining(&self, now: Instant) -> Option<Duration> {
        self.deadline
            .checked_duration_since(now)
            .filter(|remaining| !remaining.is_zero())
    }

    /// Windows may spend longer composing a cold profile after the Host starts.
    pub(crate) fn profile_starting(&mut self, now: Instant) {
        if self.checkpoint == Checkpoint::StartingProfile && now < self.deadline {
            self.checkpoint = Checkpoint::MountingProfile;
            self.deadline = now + WINDOWS_PROFILE_BUDGET;
        }
    }

    /// Once composition reaches the root context, allow the Windows plugin mount to finish.
    /// Out-of-order, duplicate and late checkpoints do not extend the launch.
    pub(crate) fn profile_mounting(&mut self, now: Instant) {
        if self.checkpoint == Checkpoint::MountingProfile && now < self.deadline {
            self.checkpoint = Checkpoint::None;
            self.deadline = self.limit.min(now + WINDOWS_MOUNT_BUDGET);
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
    fn cold_mount_can_cross_the_previous_windows_deadline() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, true);
        deadline.profile_starting(start + Duration::from_secs(37));
        deadline.profile_mounting(start + Duration::from_secs(51));
        assert_eq!(
            deadline.remaining(start + Duration::from_secs(158)),
            Some(Duration::from_secs(133))
        );
        deadline.profile_mounting(start + Duration::from_secs(200));
        assert_eq!(deadline.remaining(start + Duration::from_secs(291)), None);
    }

    #[test]
    fn mount_checkpoint_must_arrive_in_order_and_inside_the_current_deadline() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, true);
        deadline.profile_mounting(start + Duration::from_secs(8));
        assert_eq!(deadline.remaining(start + LAUNCH_BUDGET), None);
        deadline.profile_starting(start + Duration::from_secs(37));
        deadline.profile_mounting(start + Duration::from_secs(157));
        assert_eq!(deadline.remaining(start + Duration::from_secs(157)), None);
    }

    #[test]
    fn late_but_valid_mount_is_capped_from_host_start() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, true);
        deadline.profile_starting(start + Duration::from_secs(50));
        deadline.profile_mounting(start + Duration::from_secs(160));
        assert_eq!(
            deadline.remaining(start + Duration::from_secs(299)),
            Some(Duration::from_secs(1))
        );
        assert_eq!(deadline.remaining(start + Duration::from_secs(300)), None);
    }

    #[test]
    fn other_platforms_keep_the_original_deadline() {
        let start = Instant::now();
        let mut deadline = StartupDeadline::new(start, false);
        deadline.profile_starting(start + Duration::from_secs(15));
        deadline.profile_mounting(start + Duration::from_secs(30));
        assert_eq!(deadline.remaining(start + LAUNCH_BUDGET), None);
    }
}
