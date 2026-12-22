//! Several browsers on one desktop. They all see the same picture, and one of
//! them controls it at a time: only that browser's keys and clicks reach the
//! desktop. Control passes without anyone asking for it, but never mid-action:
//!
//! - Whoever holds control keeps it while they use it.
//! - Once they have paused for `IDLE` (nothing pressed, no input), the next
//!   key, click, scroll or paste from anyone else takes it over.
//! - Moving the pointer never takes control (hovering over the picture would
//!   otherwise snatch it), but the holder's moves count as using it.
//! - The holder can hand it back ("release"); a lone viewer always holds it.
//!
//! On a hand-over, whatever the previous holder had pressed is released first,
//! so no Ctrl or mouse button stays stuck down.
//!
//! Messages to the browsers, on their "input" channel:
//!   {"t":"room","me":i,"holder":j|null,"people":["name",…],"colors":[c,…]}
//!                                                             who is here, who controls
//!   {"t":"busy","holder":"name"}                              your input was ignored
//! and on their "mouse" channel, where the others' pointers are:
//!   {"t":"pointer","c":c,"x":…,"y":…}                         the holder's
//!   {"t":"peer","c":c,"x":…,"y":…}                            someone who is watching
//! `c` is a small number that is one person's while they are here: the browsers
//! pick the pointer's colour by it, and match it to a name with the roster.
//! From the browsers, on "input":
//!   {"t":"control","take":true} / {"t":"control","release":true}

use serde_json::json;
use std::collections::HashSet;
use std::sync::mpsc::Sender;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::input::InputEvent;

/// Most browsers on one desktop at once: each costs the agent's uplink a copy
/// of the stream.
pub const MAX_VIEWERS: usize = 5;
/// How long the holder must have paused before someone else can take over.
pub const IDLE: Duration = Duration::from_millis(2000);
/// Least time between "busy" notices to one browser.
const BUSY_EVERY: Duration = Duration::from_millis(2500);
/// Least time between one browser's pointer positions sent to the others (~60
/// a second).
const POINTER_EVERY: Duration = Duration::from_millis(16);

/// A data channel to a browser (a trait so tests need no WebRTC).
pub trait Chan: Clone + Send + 'static {
    fn open(&self) -> bool;
    fn send(&self, text: &str);
}

impl Chan for gst_webrtc::WebRTCDataChannel {
    fn open(&self) -> bool {
        self.ready_state() == gst_webrtc::WebRTCDataChannelState::Open
    }
    fn send(&self, text: &str) {
        self.send_string(Some(text));
    }
}

/// One browser's channels.
#[derive(Clone)]
pub struct Channels<C> {
    pub input: C,
    pub mouse: C,
    pub file: C,
}

struct Member<C> {
    sid: String,
    name: String,
    /// The lowest number nobody else here has (see `c` above).
    color: usize,
    chans: Option<Channels<C>>,
    /// Where this browser's pointer last was (moves aren't passed on unless it
    /// holds control; on taking it, the pointer is put there first).
    pos: Option<(i32, i32)>,
    last_busy: Option<Instant>,
    last_pointer: Option<Instant>,
}

struct State<C> {
    /// In the order they joined.
    members: Vec<Member<C>>,
    holder: Option<String>,
    /// The holder's last input.
    last_input: Instant,
    /// What the holder has pressed now: while anything is, control stays.
    keys: HashSet<String>,
    buttons: HashSet<u8>,
    /// Numbers guests ("Guest 1") who came by the connect link.
    guests: u32,
}

pub struct Room<C: Chan = gst_webrtc::WebRTCDataChannel> {
    st: Mutex<State<C>>,
    input: Mutex<Sender<InputEvent>>,
}

/// Messages to send once the lock is released (a channel's send must not run
/// under it: its callbacks take the lock too).
type Outbox<C> = Vec<(C, String)>;

fn deliver<C: Chan>(out: Outbox<C>) {
    for (c, text) in out {
        if c.open() {
            c.send(&text);
        }
    }
}

impl<C: Chan> Room<C> {
    pub fn new(input: Sender<InputEvent>) -> Self {
        Self {
            st: Mutex::new(State {
                members: Vec::new(),
                holder: None,
                last_input: Instant::now(),
                keys: HashSet::new(),
                buttons: HashSet::new(),
                guests: 0,
            }),
            input: Mutex::new(input),
        }
    }

    fn inject(&self, ev: InputEvent) {
        let _ = self.input.lock().unwrap().send(ev);
    }

    pub fn len(&self) -> usize {
        self.st.lock().unwrap().members.len()
    }

    /// A browser starts streaming. `who`: the account member, a share link's
    /// label, or "link" (the connect link). The first one holds control.
    pub fn join(&self, sid: &str, who: &str, chans: Channels<C>) {
        let out = {
            let mut st = self.st.lock().unwrap();
            st.members.retain(|m| m.sid != sid);
            let name = if who == "link" {
                st.guests += 1;
                format!("Guest {}", st.guests)
            } else {
                who.to_string()
            };
            let color = (0..).find(|c| st.members.iter().all(|m| m.color != *c)).unwrap_or_default();
            st.members.push(Member { sid: sid.into(), name, color, chans: Some(chans), pos: None, last_busy: None, last_pointer: None });
            if st.holder.is_none() && st.members.len() == 1 {
                st.holder = Some(sid.into());
                st.last_input = Instant::now();
            }
            roster(&st)
        };
        deliver(out);
    }

    /// Its input channel opened: tell it who is here.
    pub fn opened(&self, _sid: &str) {
        let out = roster(&self.st.lock().unwrap());
        deliver(out);
    }

    /// A browser left. If it held control, what it had pressed is released;
    /// whoever is left alone holds control.
    pub fn leave(&self, sid: &str) {
        let (out, release) = {
            let mut st = self.st.lock().unwrap();
            let before = st.members.len();
            st.members.retain(|m| m.sid != sid);
            if st.members.len() == before {
                return;
            }
            let mut release = false;
            if st.holder.as_deref() == Some(sid) {
                st.holder = None;
                release = true;
                st.keys.clear();
                st.buttons.clear();
            }
            if st.members.is_empty() {
                st.guests = 0;
            }
            if st.holder.is_none() && st.members.len() == 1 {
                st.holder = Some(st.members[0].sid.clone());
                st.last_input = Instant::now();
            }
            (roster(&st), release)
        };
        if release {
            self.inject(InputEvent::Reset);
        }
        deliver(out);
    }

    /// Everyone left (the desktop session ended).
    pub fn clear(&self) {
        let sids: Vec<String> = self.st.lock().unwrap().members.iter().map(|m| m.sid.clone()).collect();
        for sid in sids {
            self.leave(&sid);
        }
    }

    #[cfg(test)]
    fn holds(&self, sid: &str) -> bool {
        self.st.lock().unwrap().holder.as_deref() == Some(sid)
    }

    /// The holder's channels (clipboard and copied files go there only).
    pub fn holder_chans(&self) -> Option<Channels<C>> {
        let st = self.st.lock().unwrap();
        let h = st.holder.as_deref()?;
        st.members.iter().find(|m| m.sid == h)?.chans.clone()
    }

    /// Send to every browser's input channel (cursor shapes).
    pub fn broadcast(&self, text: &str) {
        let out: Outbox<C> = self
            .st
            .lock()
            .unwrap()
            .members
            .iter()
            .filter_map(|m| m.chans.as_ref().map(|c| (c.input.clone(), text.to_string())))
            .collect();
        deliver(out);
    }

    /// Take control for `sid` if it may: it holds it, nobody does, or the
    /// holder has paused. Otherwise tell it who has it (now and then).
    pub fn claim(&self, sid: &str) -> bool {
        let (ok, out, took, release) = {
            let mut st = self.st.lock().unwrap();
            claim(&mut st, sid, Instant::now())
        };
        if release {
            self.inject(InputEvent::Reset);
        }
        if took {
            // The pointer goes where this browser's is before its click lands.
            let pos = self.st.lock().unwrap().members.iter().find(|m| m.sid == sid).and_then(|m| m.pos);
            if let Some((x, y)) = pos {
                self.inject(InputEvent::MouseMove { x, y });
            }
        }
        deliver(out);
        ok
    }

    /// `{"t":"control",…}` from a browser.
    pub fn control(&self, sid: &str, take: bool, release: bool) {
        if take {
            self.claim(sid);
        } else if release {
            let out = {
                let mut st = self.st.lock().unwrap();
                if st.holder.as_deref() != Some(sid) || st.members.len() < 2 {
                    return; // alone: there's nobody to hand it to
                }
                st.holder = None;
                st.keys.clear();
                st.buttons.clear();
                roster(&st)
            };
            self.inject(InputEvent::Reset);
            deliver(out);
        }
    }

    /// Input from a browser: passed on if it holds control (or takes it now).
    pub fn input(&self, sid: &str, ev: InputEvent) {
        match ev {
            InputEvent::MouseMove { x, y } => {
                let (holds, out) = {
                    let mut st = self.st.lock().unwrap();
                    let now = Instant::now();
                    let holds = st.holder.as_deref() == Some(sid);
                    if holds {
                        st.last_input = now;
                    }
                    let shared = st.members.len() > 1;
                    let Some(m) = st.members.iter_mut().find(|m| m.sid == sid) else { return };
                    m.pos = Some((x, y));
                    let mut out = Outbox::new();
                    if shared && m.last_pointer.is_none_or(|t| now.duration_since(t) >= POINTER_EVERY) {
                        m.last_pointer = Some(now);
                        let msg = json!({ "t": if holds { "pointer" } else { "peer" }, "c": m.color, "x": x, "y": y }).to_string();
                        out.extend(st.members.iter().filter(|m| m.sid != sid).filter_map(|m| Some((m.chans.as_ref()?.mouse.clone(), msg.clone()))));
                    }
                    (holds, out)
                };
                // Only the holder's moves reach the desktop.
                if holds {
                    self.inject(InputEvent::MouseMove { x, y });
                }
                deliver(out);
            }
            InputEvent::MouseUp { b } => {
                let mut st = self.st.lock().unwrap();
                if st.holder.as_deref() == Some(sid) {
                    st.buttons.remove(&b);
                    st.last_input = Instant::now();
                    drop(st);
                    self.inject(ev);
                }
            }
            InputEvent::KeyUp { ref code } => {
                let mut st = self.st.lock().unwrap();
                if st.holder.as_deref() == Some(sid) {
                    st.keys.remove(code);
                    st.last_input = Instant::now();
                    drop(st);
                    self.inject(ev);
                }
            }
            // A browser losing focus releases its keys; only the holder's matter.
            InputEvent::Reset => {
                let mut st = self.st.lock().unwrap();
                if st.holder.as_deref() == Some(sid) {
                    st.keys.clear();
                    st.buttons.clear();
                    drop(st);
                    self.inject(ev);
                }
            }
            InputEvent::MouseDown { .. } | InputEvent::KeyDown { .. } | InputEvent::Wheel { .. } | InputEvent::Text { .. } | InputEvent::Sas => {
                if !self.claim(sid) {
                    return;
                }
                let mut st = self.st.lock().unwrap();
                match &ev {
                    InputEvent::MouseDown { b } => {
                        st.buttons.insert(*b);
                    }
                    InputEvent::KeyDown { code } => {
                        st.keys.insert(code.clone());
                    }
                    _ => {}
                }
                st.last_input = Instant::now();
                drop(st);
                self.inject(ev);
            }
        }
    }
}

/// Take control for `sid` if it may. Returns whether it holds it now, what to
/// tell the browsers (a new roster on a change, a busy notice on a refusal),
/// whether it just took it, and whether the previous holder's pressed keys
/// must be released.
fn claim<C: Chan>(st: &mut State<C>, sid: &str, now: Instant) -> (bool, Outbox<C>, bool, bool) {
    if !st.members.iter().any(|m| m.sid == sid) {
        return (false, Vec::new(), false, false);
    }
    if st.holder.as_deref() == Some(sid) {
        return (true, Vec::new(), false, false);
    }
    let free = match &st.holder {
        None => true,
        Some(_) => st.keys.is_empty() && st.buttons.is_empty() && now.duration_since(st.last_input) >= IDLE,
    };
    if !free {
        let holder = st.holder.clone().unwrap_or_default();
        let name = st.members.iter().find(|m| m.sid == holder).map(|m| m.name.clone()).unwrap_or_default();
        let m = st.members.iter_mut().find(|m| m.sid == sid).unwrap();
        if m.last_busy.is_some_and(|t| now.duration_since(t) < BUSY_EVERY) {
            return (false, Vec::new(), false, false);
        }
        m.last_busy = Some(now);
        let out = m.chans.as_ref().map(|c| (c.input.clone(), json!({ "t": "busy", "holder": name }).to_string()));
        return (false, out.into_iter().collect(), false, false);
    }
    let release = st.holder.is_some();
    st.holder = Some(sid.into());
    st.keys.clear();
    st.buttons.clear();
    st.last_input = now;
    (true, roster(st), true, release)
}

/// The roster for each browser, on its input channel.
fn roster<C: Chan>(st: &State<C>) -> Outbox<C> {
    let people: Vec<&str> = st.members.iter().map(|m| m.name.as_str()).collect();
    let colors: Vec<usize> = st.members.iter().map(|m| m.color).collect();
    let holder = st.holder.as_ref().and_then(|h| st.members.iter().position(|m| &m.sid == h));
    st.members
        .iter()
        .enumerate()
        .filter_map(|(i, m)| Some((m.chans.as_ref()?.input.clone(), json!({ "t": "room", "me": i, "holder": holder, "people": people, "colors": colors }).to_string())))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{mpsc, Arc};

    #[derive(Clone, Default)]
    struct Fake(Arc<Mutex<Vec<String>>>);
    impl Chan for Fake {
        fn open(&self) -> bool {
            true
        }
        fn send(&self, text: &str) {
            self.0.lock().unwrap().push(text.to_string());
        }
    }
    impl Fake {
        fn take(&self) -> Vec<String> {
            std::mem::take(&mut self.0.lock().unwrap())
        }
    }

    fn chans() -> (Channels<Fake>, Fake, Fake) {
        let (input, mouse) = (Fake::default(), Fake::default());
        (Channels { input: input.clone(), mouse: mouse.clone(), file: Fake::default() }, input, mouse)
    }

    fn drain(rx: &mpsc::Receiver<InputEvent>) -> Vec<String> {
        rx.try_iter().map(|e| format!("{e:?}")).collect()
    }

    /// Pretend the holder paused long enough.
    fn pause(room: &Room<Fake>) {
        room.st.lock().unwrap().last_input = Instant::now() - IDLE - Duration::from_millis(1);
    }

    #[test]
    fn first_holds_and_others_wait() {
        let (tx, rx) = mpsc::channel();
        let room = Room::<Fake>::new(tx);
        let (a, a_in, a_mouse) = chans();
        let (b, b_in, b_mouse) = chans();
        room.join("a", "ann@x", a);
        room.join("b", "link", b);
        assert!(room.holds("a"));
        assert!(a_in.take().last().unwrap().contains(r#""people":["ann@x","Guest 1"]"#));
        assert!(b_in.take().last().unwrap().contains(r#""holder":0,"me":1"#));

        room.input("a", InputEvent::MouseMove { x: 5, y: 6 });
        assert_eq!(b_mouse.take(), vec![r#"{"c":0,"t":"pointer","x":5,"y":6}"#]);
        // B moving only shows A where B's pointer is; B clicking while A is busy is refused.
        room.input("b", InputEvent::MouseMove { x: 50, y: 60 });
        room.input("b", InputEvent::MouseDown { b: 0 });
        assert_eq!(drain(&rx), vec!["MouseMove { x: 5, y: 6 }"]);
        assert_eq!(a_mouse.take(), vec![r#"{"c":1,"t":"peer","x":50,"y":60}"#]);
        assert!(b_mouse.take().is_empty());
        assert_eq!(b_in.take(), vec![r#"{"holder":"ann@x","t":"busy"}"#]);
        assert!(room.holds("a"));
    }

    #[test]
    fn takes_over_after_a_pause_and_releases_keys() {
        let (tx, rx) = mpsc::channel();
        let room = Room::<Fake>::new(tx);
        room.join("a", "ann", chans().0);
        room.join("b", "bob", chans().0);
        room.input("a", InputEvent::KeyDown { code: "ControlLeft".into() });
        pause(&room);
        // A key still held down: no take-over, however long ago.
        room.input("b", InputEvent::KeyDown { code: "KeyX".into() });
        assert!(room.holds("a"));
        room.input("a", InputEvent::KeyUp { code: "ControlLeft".into() });
        pause(&room);
        drain(&rx);
        room.input("b", InputEvent::MouseMove { x: 7, y: 8 });
        room.input("b", InputEvent::MouseDown { b: 0 });
        assert!(room.holds("b"));
        // Released, the pointer put where B's is, then B's click.
        assert_eq!(drain(&rx), vec!["Reset", "MouseMove { x: 7, y: 8 }", "MouseDown { b: 0 }"]);
        // A's late key-up and blur don't reach the desktop.
        room.input("a", InputEvent::KeyUp { code: "KeyA".into() });
        room.input("a", InputEvent::Reset);
        assert!(drain(&rx).is_empty());
    }

    #[test]
    fn colors_stay_with_people() {
        let (tx, _rx) = mpsc::channel();
        let room = Room::<Fake>::new(tx);
        let (c, c_in, _) = chans();
        room.join("a", "ann", chans().0);
        room.join("b", "bob", chans().0);
        room.join("c", "cat", c);
        assert!(c_in.take().last().unwrap().contains(r#""colors":[0,1,2]"#));
        // Someone leaving doesn't recolour the rest; the next one in gets theirs.
        room.leave("a");
        assert!(c_in.take().last().unwrap().contains(r#""colors":[1,2]"#));
        room.join("d", "dan", chans().0);
        assert!(c_in.take().last().unwrap().contains(r#""colors":[1,2,0]"#));
    }

    #[test]
    fn release_and_leave() {
        let (tx, rx) = mpsc::channel();
        let room = Room::<Fake>::new(tx);
        room.join("a", "ann", chans().0);
        // Alone: releasing does nothing.
        room.control("a", false, true);
        assert!(room.holds("a"));
        room.join("b", "bob", chans().0);
        room.control("a", false, true);
        assert!(!room.holds("a") && !room.holds("b"));
        // Nobody holds it: B takes it at once.
        room.control("b", true, false);
        assert!(room.holds("b"));
        drain(&rx);
        room.input("b", InputEvent::MouseDown { b: 2 });
        room.leave("b");
        assert_eq!(drain(&rx), vec!["MouseDown { b: 2 }", "Reset"]);
        // Alone again: A holds it.
        assert!(room.holds("a"));
        assert_eq!(room.len(), 1);
    }
}
