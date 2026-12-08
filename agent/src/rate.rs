//! Adaptive bitrate: a loss- and delay-based AIMD controller.
//!
//! Input comes from the browser's RTCP receiver reports, read once a second
//! through webrtcbin's `get-stats`. Two congestion signals:
//!   - packet loss over the last interval
//!   - queueing delay: RTT above the lowest RTT seen recently. A growing
//!     queue means we send faster than the path drains, *before* it overflows
//!     into loss, so reacting to it keeps latency low.
//!
//! On congestion the target drops multiplicatively and increases pause for a
//! few seconds; on a clean interval it climbs additively back to the cap.
//!
//! Loss alone is a weak signal on some paths: VPN tunnels such as Cloudflare
//! WARP drop ~5-20% of UDP packets at any rate. Cutting on that would sink to
//! the floor and stay there (seen in the field: 300 kbps with 10% loss and a
//! flat RTT). So moderate loss only counts as congestion together with a
//! growing queue; on its own it just stops increases. Heavy loss always cuts.
//! Retransmissions (NACK) repair the random loss.

use std::collections::VecDeque;

/// One feedback interval.
#[derive(Debug, Clone, Copy, Default)]
pub struct Sample {
    /// Fraction of packets lost in the interval, 0.0..=1.0.
    pub loss: f64,
    /// Round-trip time in seconds, if the receiver reported one.
    pub rtt: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Congested,
    Mild,
    Clear,
}

pub struct Controller {
    min_kbps: u32,
    max_kbps: u32,
    target: f64,
    rtts: VecDeque<f64>,
    tick: u64,
    hold_until: u64,
    /// Queueing delay at the previous fresh RTT sample.
    prev_queue: Option<f64>,
    /// No decrease before this tick.
    cut_allowed_at: u64,
    /// No congestion seen yet this session: ramp up faster.
    slow_start: bool,
}

/// Loss above this is congestion whatever the queue says.
const LOSS_SEVERE: f64 = 0.30;
/// Loss above this is congestion if the queue is also high; otherwise it's
/// treated as random path loss and only stops increases.
const LOSS_HIGH: f64 = 0.08;
/// Loss above this stops increases.
const LOSS_MILD: f64 = 0.02;
/// Queueing delay (s) that counts as congestion / that stops increases.
const QUEUE_HIGH: f64 = 0.15;
const QUEUE_MILD: f64 = 0.06;
/// Queue shrinkage (s) per interval that counts as "draining".
const QUEUE_FALLING: f64 = 0.02;
/// RTT samples kept for the baseline (one per second).
const RTT_WINDOW: usize = 30;
const DECREASE: f64 = 0.7;
/// Seconds without increases after a decrease.
const HOLD_TICKS: u64 = 3;
/// Seconds without a further decrease after one. Loss reports arrive about
/// once a second and describe the past, so the interval after a cut still
/// shows the old rate's loss; cutting on it again would overshoot.
const CUT_COOLDOWN_TICKS: u64 = 2;

impl Controller {
    pub fn new(min_kbps: u32, max_kbps: u32) -> Self {
        let max_kbps = max_kbps.max(min_kbps);
        // Start in the middle: high enough to look good, low enough not to
        // swamp a slow path in the first seconds.
        let start = (max_kbps / 2).max(min_kbps);
        Self {
            min_kbps,
            max_kbps,
            target: start as f64,
            rtts: VecDeque::new(),
            tick: 0,
            hold_until: 0,
            prev_queue: None,
            cut_allowed_at: 0,
            slow_start: true,
        }
    }

    /// Change the cap (e.g. when the link turns out to be fast); the target
    /// climbs to a higher cap at the normal pace, and drops to a lower one now.
    pub fn set_max(&mut self, max_kbps: u32) {
        self.max_kbps = max_kbps.max(self.min_kbps);
        self.target = self.target.min(self.max_kbps as f64);
    }

    pub fn target_kbps(&self) -> u32 {
        self.target.round() as u32
    }

    /// Queueing delay estimate for the latest sample, seconds.
    pub fn queue_delay(&self) -> Option<f64> {
        let last = *self.rtts.back()?;
        let base = self.rtts.iter().copied().fold(f64::INFINITY, f64::min);
        Some((last - base).max(0.0))
    }

    /// `queue`: this interval's queueing delay, or None without a fresh RTT
    /// sample. A queue already shrinking (by > QUEUE_FALLING) means an earlier
    /// cut is taking effect, so it doesn't call for another one; cutting again
    /// while an old backlog drains would overshoot far below the path rate.
    fn classify(&self, loss: f64, queue: Option<f64>) -> Verdict {
        if loss > LOSS_SEVERE {
            return Verdict::Congested;
        }
        let Some(q) = queue else {
            // No fresh RTT: probes are stuck in a queue or lost. Don't cut on
            // stale data, but don't climb blind either.
            return Verdict::Mild;
        };
        let falling = self.prev_queue.is_some_and(|p| q < p - QUEUE_FALLING);
        let queue_building = q > QUEUE_MILD && !falling;
        if (q > QUEUE_HIGH && !falling) || (loss > LOSS_HIGH && queue_building) {
            Verdict::Congested
        } else if loss > LOSS_MILD || q > QUEUE_MILD {
            Verdict::Mild
        } else {
            Verdict::Clear
        }
    }

    /// Feed one interval; returns the new target in kbps and the verdict.
    pub fn update(&mut self, s: Sample) -> (u32, Verdict) {
        self.tick += 1;
        let mut queue = None;
        if let Some(rtt) = s.rtt.filter(|r| r.is_finite() && *r > 0.0) {
            if self.rtts.len() == RTT_WINDOW {
                self.rtts.pop_front();
            }
            self.rtts.push_back(rtt);
            queue = self.queue_delay();
        }
        let mut verdict = self.classify(s.loss, queue);
        if queue.is_some() {
            self.prev_queue = queue;
        }
        if verdict == Verdict::Congested && self.tick < self.cut_allowed_at {
            // Still within the last cut's cooldown: hold and let it take effect.
            verdict = Verdict::Mild;
        }
        match verdict {
            Verdict::Congested => {
                self.slow_start = false;
                self.target = (self.target * DECREASE).max(self.min_kbps as f64);
                self.hold_until = self.tick + HOLD_TICKS;
                self.cut_allowed_at = self.tick + 1 + CUT_COOLDOWN_TICKS;
            }
            Verdict::Mild => {}
            Verdict::Clear if self.tick >= self.hold_until => {
                // +5% or +150 kbps per second, whichever is larger; +15% until
                // the first congestion, so a good path reaches the cap quickly.
                let pct = if self.slow_start { 0.15 } else { 0.05 };
                let step = (self.target * pct).max(150.0);
                self.target = (self.target + step).min(self.max_kbps as f64);
            }
            Verdict::Clear => {}
        }
        (self.target_kbps(), verdict)
    }
}

/// Packets an interval needs before its loss ratio means anything.
const LOSS_MIN_PACKETS: u64 = 50;
/// Intervals the meter collects packets over before giving up on a window.
const LOSS_MAX_INTERVALS: u32 = 5;

/// Loss from the receiver's cumulative counters. On a still screen only a few
/// packets a second go out, so losing one or two would read as 30% loss and
/// cut the bitrate right before the next window switch; intervals are pooled
/// until there are enough packets, and a pool that stays thin counts as none.
#[derive(Debug, Default)]
pub struct LossMeter {
    /// (packets sent, packets lost) where the current window began.
    base: Option<(u64, i64)>,
    intervals: u32,
}

impl LossMeter {
    /// Feed the cumulative counters once an interval; returns the loss
    /// fraction (0.0..=1.0) to act on.
    pub fn update(&mut self, sent: u64, lost: i64) -> f64 {
        let Some((sent0, lost0)) = self.base else {
            self.base = Some((sent, lost));
            return 0.0;
        };
        self.intervals += 1;
        let packets = sent.saturating_sub(sent0);
        if packets < LOSS_MIN_PACKETS && self.intervals < LOSS_MAX_INTERVALS {
            return 0.0;
        }
        self.base = Some((sent, lost));
        self.intervals = 0;
        if packets < LOSS_MIN_PACKETS {
            return 0.0;
        }
        ((lost - lost0).max(0) as f64 / packets as f64).min(1.0)
    }
}

/// Tells whether the path is a fast local network (LAN-like RTT, no loss), so
/// the session can afford a higher frame rate and bitrate than the defaults
/// meant for the internet. Switches after a run of agreeing intervals, so one
/// odd sample doesn't flip it.
#[derive(Debug, Default)]
pub struct FastLink {
    on: bool,
    streak: u32,
}

/// RTT under this, with no loss, looks like a LAN.
const FAST_RTT: f64 = 0.020;
/// RTT over this (or congestion) ends fast mode.
const SLOW_RTT: f64 = 0.060;
/// Consecutive intervals needed to switch either way.
const FAST_STREAK: u32 = 5;

impl FastLink {
    pub fn is_on(&self) -> bool {
        self.on
    }

    /// Feed one interval; returns the new state when it changes.
    pub fn update(&mut self, s: Sample, verdict: Verdict) -> Option<bool> {
        let agrees = if self.on {
            // Evidence for leaving fast mode.
            verdict == Verdict::Congested || s.rtt.is_some_and(|r| r > SLOW_RTT)
        } else {
            verdict != Verdict::Congested && s.loss < 0.005 && s.rtt.is_some_and(|r| r < FAST_RTT)
        };
        self.streak = if agrees { self.streak + 1 } else { 0 };
        if self.streak >= FAST_STREAK {
            self.on = !self.on;
            self.streak = 0;
            return Some(self.on);
        }
        None
    }
}

/// Tells whether an internet path keeps up with the bitrate cap with room to
/// spare: the target has sat at the cap for a while with no loss and no
/// queue. The session may then go beyond the defaults (a higher frame rate and
/// bitrate), and comes back at the first sign of trouble.
#[derive(Debug, Default)]
pub struct Boost {
    on: bool,
    streak: u32,
}

/// Clear intervals at the cap needed to boost.
const BOOST_STREAK: u32 = 10;
/// Intervals with loss or a growing queue (but not congestion) that end it.
const UNBOOST_STREAK: u32 = 3;
/// The target counts as "at the cap" above this share of it.
pub const BOOST_AT_CAP: f64 = 0.95;

impl Boost {
    pub fn is_on(&self) -> bool {
        self.on
    }

    /// Back to the defaults (the link became a LAN, say).
    pub fn reset(&mut self) {
        self.on = false;
        self.streak = 0;
    }

    /// Feed one interval; `at_cap`: the target is at the cap. Returns the
    /// new state when it changes.
    pub fn update(&mut self, s: Sample, verdict: Verdict, at_cap: bool) -> Option<bool> {
        if self.on {
            self.streak = match verdict {
                Verdict::Congested => UNBOOST_STREAK,
                Verdict::Mild => self.streak + 1,
                Verdict::Clear => 0,
            };
            if self.streak >= UNBOOST_STREAK {
                self.reset();
                return Some(false);
            }
        } else {
            let room = verdict == Verdict::Clear && s.loss < 0.005 && at_cap;
            self.streak = if room { self.streak + 1 } else { 0 };
            if self.streak >= BOOST_STREAK {
                self.on = true;
                self.streak = 0;
                return Some(true);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean(rtt: f64) -> Sample {
        Sample {
            loss: 0.0,
            rtt: Some(rtt),
        }
    }

    #[test]
    fn boost_needs_room_and_ends_on_trouble() {
        let mut b = Boost::default();
        // Clear but below the cap: the path isn't proven to have room.
        for _ in 0..20 {
            assert_eq!(b.update(clean(0.200), Verdict::Clear, false), None);
        }
        for _ in 0..BOOST_STREAK - 1 {
            assert_eq!(b.update(clean(0.200), Verdict::Clear, true), None);
        }
        assert_eq!(b.update(clean(0.200), Verdict::Clear, true), Some(true));
        // One mild interval doesn't end it; congestion does, at once.
        assert_eq!(b.update(clean(0.200), Verdict::Mild, true), None);
        assert_eq!(b.update(clean(0.200), Verdict::Clear, true), None);
        assert_eq!(b.update(clean(0.200), Verdict::Congested, true), Some(false));
        assert!(!b.is_on());
        // A loss interval breaks the streak.
        for _ in 0..BOOST_STREAK - 1 {
            b.update(clean(0.200), Verdict::Clear, true);
        }
        b.update(Sample { loss: 0.01, rtt: Some(0.2) }, Verdict::Clear, true);
        assert_eq!(b.update(clean(0.200), Verdict::Clear, true), None);
    }

    #[test]
    fn fast_link_needs_a_streak_both_ways() {
        let mut f = FastLink::default();
        for _ in 0..4 {
            assert_eq!(f.update(clean(0.004), Verdict::Clear), None);
        }
        // One slow sample resets the streak.
        assert_eq!(f.update(clean(0.030), Verdict::Clear), None);
        for _ in 0..4 {
            assert_eq!(f.update(clean(0.004), Verdict::Clear), None);
        }
        assert_eq!(f.update(clean(0.004), Verdict::Clear), Some(true));
        // Loss or a missing RTT never turns it on; once on, only sustained
        // trouble turns it off.
        let mut g = FastLink::default();
        for _ in 0..10 {
            assert_eq!(g.update(Sample { loss: 0.02, rtt: Some(0.004) }, Verdict::Clear), None);
            assert_eq!(g.update(Sample { loss: 0.0, rtt: None }, Verdict::Clear), None);
        }
        for _ in 0..4 {
            assert_eq!(f.update(clean(0.100), Verdict::Mild), None);
        }
        assert_eq!(f.update(clean(0.004), Verdict::Clear), None);
        for _ in 0..4 {
            assert_eq!(f.update(clean(0.004), Verdict::Congested), None);
        }
        assert_eq!(f.update(clean(0.004), Verdict::Congested), Some(false));
        assert!(!f.is_on());
    }

    #[test]
    fn raising_the_cap_lets_target_climb_lowering_clamps() {
        let mut c = Controller::new(300, 4000);
        for _ in 0..60 {
            c.update(clean(0.004));
        }
        assert_eq!(c.target_kbps(), 4000);
        c.set_max(20000);
        for _ in 0..60 {
            c.update(clean(0.004));
        }
        assert!(c.target_kbps() > 10000, "{}", c.target_kbps());
        c.set_max(4000);
        assert_eq!(c.target_kbps(), 4000);
    }

    #[test]
    fn starts_mid_range_and_climbs_to_cap() {
        let mut c = Controller::new(300, 4000);
        assert_eq!(c.target_kbps(), 2000);
        for _ in 0..60 {
            c.update(clean(0.25));
        }
        assert_eq!(c.target_kbps(), 4000);
    }

    #[test]
    fn heavy_loss_backs_off_then_holds() {
        let mut c = Controller::new(300, 4000);
        c.update(clean(0.25));
        let before = c.target_kbps();
        let (after, _) = c.update(Sample {
            loss: 0.4,
            rtt: Some(0.25),
        });
        assert!(after < before * 3 / 4 + 1, "{before} -> {after}");
        // No increase during the hold period even on clean samples.
        assert_eq!(c.update(clean(0.25)).0, after);
        assert_eq!(c.update(clean(0.25)).0, after);
    }

    #[test]
    fn rising_rtt_is_congestion_even_without_loss() {
        let mut c = Controller::new(300, 4000);
        for _ in 0..5 {
            c.update(clean(0.25)); // baseline 250 ms (long-haul link)
        }
        let before = c.target_kbps();
        let (after, v) = c.update(clean(0.25 + 0.3)); // +300 ms of queue
        assert_eq!(v, Verdict::Congested);
        assert!(after < before, "{before} -> {after}");
    }

    #[test]
    fn high_but_stable_rtt_is_not_congestion() {
        let mut c = Controller::new(300, 4000);
        let start = c.target_kbps();
        for _ in 0..10 {
            c.update(clean(0.26));
        }
        assert!(c.target_kbps() > start);
    }

    #[test]
    fn mild_loss_freezes_target() {
        let mut c = Controller::new(300, 4000);
        let t = c.target_kbps();
        assert_eq!(
            c.update(Sample {
                loss: 0.04,
                rtt: Some(0.1)
            })
            .0,
            t
        );
    }

    #[test]
    fn draining_queue_holds_instead_of_cutting_again() {
        let mut c = Controller::new(300, 4000);
        for _ in 0..5 {
            c.update(clean(0.1));
        }
        let (first, v) = c.update(clean(3.0)); // big backlog appears
        assert_eq!(v, Verdict::Congested);
        // The backlog drains: still high, but shrinking each second.
        for rtt in [2.5, 1.8, 1.0, 0.5] {
            let (t, v) = c.update(clean(rtt));
            assert_eq!(v, Verdict::Mild, "rtt {rtt}");
            assert_eq!(t, first);
        }
    }

    #[test]
    fn missing_rtt_holds_without_cutting() {
        let mut c = Controller::new(300, 4000);
        c.update(clean(0.1));
        let t = c.target_kbps();
        for _ in 0..5 {
            assert_eq!(c.update(Sample { loss: 0.0, rtt: None }), (t, Verdict::Mild));
        }
    }

    #[test]
    fn lagging_loss_reports_cut_once_per_cooldown() {
        // Replay of a real test: 1.5 Mbps cap, loss reports lagging a second.
        let mut c = Controller::new(300, 4000);
        for _ in 0..40 {
            c.update(clean(0.1)); // climb to 4000
        }
        let losses = [0.24, 1.0, 0.79, 1.0, 0.7, 0.59, 0.42, 0.0, 0.0];
        let targets: Vec<u32> = losses.iter().map(|&loss| c.update(Sample { loss, rtt: Some(0.2) }).0).collect();
        // 4000 -> 2800, hold, hold, 1960, hold, hold, 1372, hold, hold
        assert_eq!(targets, [2800, 2800, 2800, 1960, 1960, 1960, 1372, 1372, 1372]);
    }

    #[test]
    fn slow_start_reaches_cap_fast_then_ramps_gently() {
        let mut c = Controller::new(300, 4000);
        let mut secs = 0;
        while c.target_kbps() < 4000 {
            c.update(clean(0.3));
            secs += 1;
        }
        assert!(secs <= 6, "took {secs} s to reach the cap");
        // After a congestion event, increases drop back to +5%.
        c.update(Sample { loss: 0.4, rtt: Some(0.3) });
        for _ in 0..3 {
            c.update(clean(0.3)); // hold period
        }
        let before = c.target_kbps();
        let (after, _) = c.update(clean(0.3));
        assert_eq!(after, before + 150, "{before} -> {after}");
    }

    #[test]
    fn random_loss_without_queueing_does_not_cut() {
        // A VPN path dropping ~10-20% of packets with a flat RTT (field data).
        let mut c = Controller::new(300, 4000);
        for _ in 0..10 {
            c.update(clean(0.4));
        }
        let before = c.target_kbps();
        for loss in [0.12, 0.2, 0.09, 0.15, 0.23, 0.1] {
            let (t, v) = c.update(Sample { loss, rtt: Some(0.41) });
            assert_eq!(v, Verdict::Mild, "loss {loss}");
            assert_eq!(t, before);
        }
    }

    #[test]
    fn moderate_loss_with_growing_queue_cuts() {
        let mut c = Controller::new(300, 4000);
        for _ in 0..10 {
            c.update(clean(0.4));
        }
        let before = c.target_kbps();
        let (t, v) = c.update(Sample { loss: 0.12, rtt: Some(0.4 + 0.1) }); // +100 ms queue
        assert_eq!(v, Verdict::Congested);
        assert!(t < before);
    }

    #[test]
    fn never_below_min() {
        let mut c = Controller::new(300, 4000);
        for _ in 0..50 {
            c.update(Sample {
                loss: 0.5,
                rtt: None,
            });
        }
        assert_eq!(c.target_kbps(), 300);
    }

    #[test]
    fn loss_needs_enough_packets() {
        let mut m = LossMeter::default();
        assert_eq!(m.update(1000, 10), 0.0);
        // A busy interval: measured at once.
        assert_eq!(m.update(1100, 20), 0.10);
        // A still screen: 6 packets with 2 lost says nothing about the path.
        let (mut sent, mut lost) = (1100, 20);
        for _ in 0..20 {
            sent += 6;
            lost += 2;
            let l = m.update(sent, lost);
            assert_eq!(l, 0.0, "thin windows don't count");
        }
        // Slower traffic is pooled until it adds up.
        let mut m = LossMeter::default();
        m.update(0, 0);
        assert_eq!(m.update(30, 3), 0.0);
        assert_eq!(m.update(60, 6), 0.10);
    }
}
