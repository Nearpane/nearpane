//! Who gets webrtcbin although str0m is chosen, as str0m couldn't reach them.
//!
//! A session never changes its transport. One that fails ends, the browser
//! connects again by itself, and that new session gets webrtcbin. It stays so
//! for a while, also if webrtcbin fails as well (then it's the network), so
//! that nobody is sent back and forth between the two.
//!
//! Browsers don't say which one they are, so this goes by who is behind them:
//! the account member, or everyone who uses the connect link.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// How long webrtcbin stays after str0m failed; twice as long each next time.
const FIRST_SECS: u64 = 3600;
const LONGEST_SECS: u64 = 24 * 3600;
/// One connection that breaks is mostly the network's doing. Two within this
/// time count as str0m failing.
const DROPS_WITHIN_SECS: u64 = 600;
/// Someone who leaves while still waiting for a connection after this long has
/// given up on it.
const PATIENCE: Duration = Duration::from_secs(8);

/// How a session on str0m went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// It never connected.
    Unreached,
    /// It worked, then broke.
    Dropped,
    /// It worked until somebody ended it.
    Fine,
    /// It ended before it could tell.
    Unknown,
}

/// `reached`: it was connected at some time. `lasted`: since it started.
pub fn outcome(reached: bool, lasted: Duration, reason: &str) -> Outcome {
    // From the agent, or in the browser's goodbye through the server.
    let broke = ["connection lost", "stream error", "bad answer", "the browser can't play H.264", "the relay did not answer", "the remote desktop ended the session"]
        .contains(&reason)
        || reason.starts_with("network path");
    match (reached, broke) {
        (true, true) => Outcome::Dropped,
        (true, false) => Outcome::Fine,
        (false, true) => Outcome::Unreached,
        (false, false) if lasted >= PATIENCE => Outcome::Unreached,
        (false, false) => Outcome::Unknown,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    /// webrtcbin until then (Unix time).
    until: u64,
    /// For how long that was.
    secs: u64,
    why: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    /// The transport last chosen: the settings come again on each connection to
    /// the server, and only a change is to clear the entries.
    chosen: Option<String>,
    entries: HashMap<String, Entry>,
}

/// Kept in a file, as the agent restarts now and then (after each session on
/// Windows) and would run into the same failure again.
#[derive(Default)]
pub struct Fallback {
    path: Option<PathBuf>,
    saved: Saved,
    /// When connections broke lately.
    drops: HashMap<String, Vec<u64>>,
}

impl Fallback {
    pub fn load(path: PathBuf) -> Self {
        let saved = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { path: Some(path), saved, drops: HashMap::new() }
    }

    /// The transport chosen on the dashboard or the command line. Another one
    /// than before gives everybody a fresh start. Returns whether it is another.
    pub fn chosen(&mut self, transport: &str) -> bool {
        // Nothing chosen yet, and the default now: no need for a file.
        if self.saved.chosen.as_deref().unwrap_or("webrtcbin") == transport {
            return false;
        }
        self.saved = Saved { chosen: Some(transport.into()), entries: HashMap::new() };
        self.drops.clear();
        self.save();
        true
    }

    /// Why `who` gets webrtcbin now, if so.
    pub fn why(&self, who: &str, now: u64) -> Option<&str> {
        // A clock set back must not make it last for ever.
        self.saved.entries.get(who).filter(|e| now < e.until && e.until - now <= e.secs).map(|e| e.why.as_str())
    }

    /// A session on str0m ended. Returns for how long `who` gets webrtcbin, if
    /// that starts now.
    pub fn ended(&mut self, who: &str, outcome: Outcome, reason: &str, now: u64) -> Option<Duration> {
        let why = match outcome {
            Outcome::Unknown => return None,
            Outcome::Fine => {
                // Not while webrtcbin's time lasts: this session is from before
                // it, or of someone else with the same link.
                if self.why(who, now).is_none() && self.saved.entries.remove(who).is_some() {
                    self.save();
                }
                return None;
            }
            Outcome::Unreached => format!("no connection: {reason}"),
            Outcome::Dropped => {
                let drops = self.drops.entry(who.into()).or_default();
                drops.retain(|t| now.saturating_sub(*t) < DROPS_WITHIN_SECS);
                drops.push(now);
                if drops.len() < 2 {
                    return None;
                }
                format!("the connection broke twice: {reason}")
            }
        };
        self.drops.remove(who);
        // Another session of theirs that started before the switch.
        if self.why(who, now).is_some() {
            return None;
        }
        let secs = self.saved.entries.get(who).map_or(FIRST_SECS, |e| (e.secs * 2).min(LONGEST_SECS));
        // Old ones have no say in how long the next takes.
        self.saved.entries.retain(|_, e| now < e.until + LONGEST_SECS);
        self.saved.entries.insert(who.into(), Entry { until: now + secs, secs, why });
        self.save();
        Some(Duration::from_secs(secs))
    }

    fn save(&self) {
        let Some(path) = &self.path else { return };
        let tmp = path.with_extension("tmp");
        let written = serde_json::to_vec(&self.saved).map_err(Into::into).and_then(|b| std::fs::write(&tmp, b)).and_then(|()| std::fs::rename(&tmp, path));
        if let Err(e) = written {
            tracing::warn!("saving {}: {e}", path.display());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Outcome::*;

    const T: u64 = 1_800_000_000;

    #[test]
    fn tells_a_failure_from_a_goodbye() {
        let (soon, late) = (Duration::from_secs(1), Duration::from_secs(9));
        assert_eq!(outcome(false, late, "network path timed out"), Unreached);
        assert_eq!(outcome(false, soon, "bad answer"), Unreached);
        assert_eq!(outcome(false, soon, "page closed"), Unknown);
        assert_eq!(outcome(false, late, "page closed"), Unreached);
        assert_eq!(outcome(true, late, "network path failed (is a TURN relay configured?)"), Dropped);
        assert_eq!(outcome(true, soon, "connection lost"), Dropped);
        assert_eq!(outcome(true, late, "browser: trying the relay route"), Fine);
        assert_eq!(outcome(true, late, "disconnected at the remote computer"), Fine);
    }

    #[test]
    fn one_who_cant_be_reached_gets_webrtcbin_for_a_while() {
        let mut f = Fallback::default();
        assert_eq!(f.ended("a", Unreached, "x", T), Some(Duration::from_secs(3600)));
        assert!(f.why("a", T + 3599).is_some());
        assert_eq!(f.why("b", T), None);
        // Another session of theirs fails meanwhile: nothing new.
        assert_eq!(f.ended("a", Unreached, "x", T + 5), None);
        // Nor does one that has gone well since before change anything.
        assert_eq!(f.ended("a", Fine, "", T + 6), None);
        assert!(f.why("a", T + 7).is_some());
        // Then str0m gets another try. It fails again: longer.
        assert_eq!(f.why("a", T + 3600), None);
        assert_eq!(f.ended("a", Unreached, "x", T + 3700), Some(Duration::from_secs(7200)));
        // It works: forgotten.
        assert_eq!(f.ended("a", Fine, "", T + 20_000), None);
        assert_eq!(f.ended("a", Unreached, "x", T + 20_001), Some(Duration::from_secs(3600)));
        // The clock was set back.
        assert_eq!(f.why("a", T), None);
    }

    #[test]
    fn one_broken_connection_is_not_enough() {
        let mut f = Fallback::default();
        assert_eq!(f.ended("a", Dropped, "x", T), None);
        assert_eq!(f.ended("a", Dropped, "x", T + 700), None);
        assert!(f.ended("a", Dropped, "x", T + 900).is_some());
    }

    #[test]
    fn another_choice_starts_afresh() {
        let mut f = Fallback::default();
        assert!(!f.chosen("webrtcbin"));
        assert!(f.chosen("str0m"));
        f.ended("a", Unreached, "x", T);
        f.ended("b", Dropped, "x", T);
        // The settings again, on reconnecting or for another change.
        assert!(!f.chosen("str0m"));
        assert!(f.why("a", T + 1).is_some());
        assert!(f.chosen("webrtcbin"));
        assert!(f.chosen("str0m"));
        assert_eq!(f.why("a", T + 1), None);
        assert_eq!(f.ended("b", Dropped, "x", T + 1), None);
    }

    #[test]
    fn survives_a_restart() {
        let path = std::env::temp_dir().join(format!("tabdoor-fallback-{}.json", std::process::id()));
        let mut f = Fallback::load(path.clone());
        f.chosen("str0m");
        f.ended("a", Unreached, "x", T);
        let mut again = Fallback::load(path.clone());
        assert!(!again.chosen("str0m"));
        let _ = std::fs::remove_file(&path);
        assert_eq!(again.why("a", T + 10), Some("no connection: x"));
    }
}
