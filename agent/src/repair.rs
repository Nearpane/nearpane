//! Loss repair and pacing for long, lossy paths (e.g. Europe <-> mainland
//! China: ~230 ms RTT, 5-15% of UDP packets lost, mostly in bursts).
//!
//! On such a path a retransmission (NACK) costs a full RTT, so every lost
//! packet freezes the picture for a quarter of a second or more. Two things
//! keep that from happening:
//!
//!   - FEC that follows the loss: the browser rebuilds lost packets from the
//!     redundancy right away. A clean path gets a little, a lossy one a lot.
//!   - Pacing: a big frame (a keyframe, a full-screen change) is spread over a
//!     few tens of milliseconds instead of leaving as one burst of 30-40
//!     packets, which is what policed cross-border links drop.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// FEC redundancy, percent of the media packets.
pub const FEC_MIN: u32 = 10;
pub const FEC_MAX: u32 = 50;
/// Extra FEC percent per percent of loss.
const FEC_PER_LOSS: f64 = 3.0;
/// Seconds of loss history the FEC level follows (it uses the worst), so it
/// rises at once and comes down only after a calm spell.
const FEC_WINDOW: usize = 10;

/// Chooses the FEC percentage from the loss reports.
pub struct FecPolicy {
    recent: VecDeque<f64>,
    current: u32,
}

impl Default for FecPolicy {
    fn default() -> Self {
        Self {
            recent: VecDeque::new(),
            current: FEC_MIN,
        }
    }
}

impl FecPolicy {
    pub fn percent(&self) -> u32 {
        self.current
    }

    /// Feed one interval's loss (0.0..=1.0); returns the new percentage when
    /// it changes.
    pub fn update(&mut self, loss: f64) -> Option<u32> {
        if self.recent.len() == FEC_WINDOW {
            self.recent.pop_front();
        }
        self.recent.push_back(loss.clamp(0.0, 1.0));
        let worst = self.recent.iter().copied().fold(0.0, f64::max);
        let want = FEC_MIN as f64 + worst * 100.0 * FEC_PER_LOSS;
        // Steps of 5, so the level doesn't flicker with every report.
        let want = ((want / 5.0).round() as u32 * 5).clamp(FEC_MIN, FEC_MAX);
        (want != self.current).then(|| {
            self.current = want;
            want
        })
    }
}

/// FEC for keyframes and other important packets: they're the biggest
/// bursts, and losing one costs a keyframe request (another big burst).
pub fn important_percent(fec: u32) -> u32 {
    (fec * 3 / 2).min(80)
}

/// Encoder bitrate that leaves room for `fec` percent of redundancy within
/// `total_kbps` on the wire.
pub fn media_kbps(total_kbps: u32, fec: u32) -> u32 {
    (total_kbps as u64 * 100 / (100 + fec as u64)) as u32
}

/// Sends this many times the target bitrate at most, so a big frame takes
/// about 1/PACE_FACTOR of what it "costs" at the target rate.
const PACE_FACTOR: f64 = 2.5;
/// Bytes that may go out back to back: small updates (typing, the cursor)
/// aren't delayed at all.
const PACE_BURST: f64 = 16_000.0;
/// Never hold one packet longer than this (the stream stays live even if the
/// target is tiny).
const PACE_MAX_WAIT: Duration = Duration::from_millis(100);

/// Token bucket for the outgoing video packets.
pub struct Pacer {
    state: Mutex<PaceState>,
}

struct PaceState {
    /// Bytes per second.
    rate: f64,
    /// Bytes that may be sent now; negative while paying off a burst.
    tokens: f64,
    last: Instant,
}

impl Pacer {
    pub fn new(kbps: u32) -> Self {
        Self {
            state: Mutex::new(PaceState {
                rate: Self::rate_for(kbps),
                tokens: PACE_BURST,
                last: Instant::now(),
            }),
        }
    }

    fn rate_for(kbps: u32) -> f64 {
        (kbps.max(1) as f64 * 1000.0 / 8.0) * PACE_FACTOR
    }

    pub fn set_kbps(&self, kbps: u32) {
        self.state.lock().unwrap().rate = Self::rate_for(kbps);
    }

    /// Account for `bytes` about to be sent at `now`; returns how long to
    /// wait first.
    pub fn delay(&self, bytes: usize, now: Instant) -> Duration {
        let mut st = self.state.lock().unwrap();
        let elapsed = now.saturating_duration_since(st.last).as_secs_f64();
        st.last = now;
        st.tokens = (st.tokens + elapsed * st.rate).min(PACE_BURST);
        st.tokens -= bytes as f64;
        if st.tokens >= 0.0 {
            return Duration::ZERO;
        }
        let wait = Duration::from_secs_f64(-st.tokens / st.rate).min(PACE_MAX_WAIT);
        if wait == PACE_MAX_WAIT {
            // Forgive the rest of the debt rather than fall further behind.
            st.tokens = -PACE_MAX_WAIT.as_secs_f64() * st.rate;
        }
        wait
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fec_follows_loss_up_at_once_and_down_slowly() {
        let mut f = FecPolicy::default();
        assert_eq!(f.update(0.0), None);
        assert_eq!(f.percent(), FEC_MIN);
        // 10% loss: 10 + 30 = 40%.
        assert_eq!(f.update(0.10), Some(40));
        // Calm again: stays while the loss is in the window.
        for _ in 0..FEC_WINDOW - 1 {
            assert_eq!(f.update(0.0), None);
        }
        assert_eq!(f.update(0.0), Some(FEC_MIN));
        // Heavy loss is capped.
        assert_eq!(f.update(0.5), Some(FEC_MAX));
    }

    #[test]
    fn media_rate_leaves_room_for_fec() {
        assert_eq!(media_kbps(2000, 0), 2000);
        assert_eq!(media_kbps(2000, 25), 1600);
        assert_eq!(important_percent(10), 15);
        assert_eq!(important_percent(60), 80);
    }

    #[test]
    fn pacer_lets_small_updates_through_and_spreads_bursts() {
        let p = Pacer::new(2000); // 625 kB/s
        let t0 = Instant::now();
        // Typing-sized frames: no wait.
        assert_eq!(p.delay(1200, t0), Duration::ZERO);
        assert_eq!(p.delay(1200, t0), Duration::ZERO);
        // A 48 kB keyframe in 40 packets at the same instant: the bucket runs
        // dry after ~16 kB, then each packet waits its share.
        let mut waited = Duration::ZERO;
        let mut now = t0;
        for _ in 0..40 {
            let w = p.delay(1200, now);
            now += w;
            waited += w;
        }
        // ~(2.4 + 48 - 16) kB at 625 kB/s ≈ 55 ms, spread out.
        assert!(waited > Duration::from_millis(40) && waited < Duration::from_millis(70), "{waited:?}");
        // After a quiet second the bucket is full again.
        assert_eq!(p.delay(1200, now + Duration::from_secs(1)), Duration::ZERO);
    }

    #[test]
    fn pacer_never_holds_a_packet_long() {
        let p = Pacer::new(1); // absurdly low target
        let t0 = Instant::now();
        assert!(p.delay(1_000_000, t0) <= PACE_MAX_WAIT);
        assert!(p.delay(1200, t0) <= PACE_MAX_WAIT);
    }
}
