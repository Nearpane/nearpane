//! One encoder for the browsers of both transports. Each transport's rate
//! control says what its own browsers can take (`Ask`); the encoder gets the
//! least of it, so that nobody is sent more than their link carries.

use super::*;

/// What the browsers on one transport ask of the encoder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Ask {
    pub kbps: u32,
    pub fps: u32,
    /// Every one of them is on a fast local network.
    pub lan: bool,
    /// The worst loss on any of their links, as told to Opus: sound shares
    /// the paths, and its in-band FEC covers what goes missing.
    pub loss_pct: i32,
}

struct State {
    /// By `Transport`; None: no browsers there.
    asks: [Option<Ask>; 2],
    /// What the encoder is set to.
    now: Ask,
}

pub(super) struct SharedEncoder {
    pub ctl: EncCtl,
    st: Mutex<State>,
}

impl SharedEncoder {
    pub fn new(ctl: EncCtl) -> Self {
        let kbps = rate::Controller::new(MIN_KBPS, ctl.max_kbps).target_kbps();
        let now = Ask { kbps, fps: ctl.fps, lan: false, loss_pct: AUDIO_START_LOSS_PCT };
        Self { ctl, st: Mutex::new(State { asks: [None; 2], now }) }
    }

    /// Say what `who`'s browsers can take, and set the encoder to what all
    /// can. Returns its bitrate.
    pub fn ask(&self, who: Transport, ask: Option<Ask>) -> u32 {
        let st = &mut *self.st.lock().unwrap();
        st.asks[who as usize] = ask;
        let (Some(want), now, ctl) = (least(&st.asks), &mut st.now, &self.ctl) else { return st.now.kbps };
        if want.fps != now.fps {
            ctl.set_fps(want.fps);
            now.fps = want.fps;
        }
        if let (true, true, Some(pipeline)) = (want.lan != now.lan, ctl.x264, ctl.pipeline.upgrade()) {
            // A LAN loses nothing: one slice per core is safe there.
            match swap_x264(&pipeline, now.kbps, want.lan) {
                Ok(()) => tracing::info!("x264: {}", if want.lan { "one slice per core" } else { "one slice, one thread" }),
                Err(e) => tracing::warn!("x264 swap failed: {e:#}"),
            }
            now.lan = want.lan;
        }
        if want.loss_pct != now.loss_pct {
            if let Some(a) = ctl.audio.as_ref().and_then(|a| a.upgrade()) {
                a.set_property("packet-loss-percentage", want.loss_pct);
            }
            now.loss_pct = want.loss_pct;
        }
        if want.kbps != now.kbps {
            // Looked up now: the swap may just have replaced it.
            if let Some(encoder) = ctl.encoder() {
                encoder.set_property("bitrate", want.kbps * 1000 / ctl.unit);
                tracing::debug!("bitrate {} -> {} kbps", now.kbps, want.kbps);
                now.kbps = want.kbps;
            }
        }
        now.kbps
    }
}

fn least(asks: &[Option<Ask>]) -> Option<Ask> {
    asks.iter().flatten().copied().reduce(|a, b| Ask {
        kbps: a.kbps.min(b.kbps),
        fps: a.fps.min(b.fps),
        lan: a.lan && b.lan,
        loss_pct: a.loss_pct.max(b.loss_pct),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_encoder_gets_the_least_anyone_asks_for() {
        let fast = Ask { kbps: 20_000, fps: 60, lan: true, loss_pct: 0 };
        let slow = Ask { kbps: 900, fps: 30, lan: false, loss_pct: 7 };
        assert_eq!(least(&[None, None]), None);
        assert_eq!(least(&[Some(fast), None]), Some(fast));
        assert_eq!(least(&[Some(fast), Some(slow)]), Some(slow));
        let sharp = Ask { kbps: 4000, fps: 15, lan: true, loss_pct: 2 };
        assert_eq!(least(&[Some(sharp), Some(slow)]), Some(Ask { kbps: 900, fps: 15, lan: false, loss_pct: 7 }));
    }
}
