//! Recording a browser tab. The Chrome extension sends the sound here over HTTP.
//!
//! This is not the address of the window: the port is always the same, and there
//! is nothing here but the recording that the extension has started itself. Web
//! pages cannot get in, because the browser names the sender of every request.

use crate::app::{App, Res};
use crate::capture::{Meter, Recorded, Side, clock};
use crate::meetings::{State, TRANSCRIPT, Transcript};
use crate::track::{RATE, Track};
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tiny_http::{Header, Method, Request, Response, Server};

/// The number that Chrome makes from the "key" in the manifest of the extension.
pub const EXTENSION: &str = "chrome-extension://minmnbhobjiaignpcnaejblgacjiknbi";
/// Grows when an older extension could not work with this program any more.
pub const PROTOCOL: u64 = 1;
/// Without a word from the extension for so many seconds the recording ends.
const PATIENCE: u32 = 30;
/// After so many the window says that no sound comes.
const WORRY: u32 = 5;
/// Two tracks of five seconds: what has waited in the browser comes together.
const MOST: usize = RATE as usize * 20;
/// Stopped in the window, the recording waits so long for the end of the sound.
const DRAIN: Duration = Duration::from_secs(2);
/// Meetings whose text the extension may still ask for.
const SESSIONS: usize = 20;

/// Something that can be switched in the window while the sound of a moment ago is
/// still on its way, so the earlier values are kept for that sound.
#[derive(Default)]
struct Knob {
    now: bool,
    /// What it was until then.
    before: Vec<(Instant, bool)>,
}

impl Knob {
    fn new(now: bool) -> Self {
        Self { now, before: Vec::new() }
    }

    /// Switched in the window, at this moment.
    fn turn(&mut self, on: bool) {
        if on != self.now {
            self.before.retain(|(until, _)| until.elapsed() < Duration::from_secs(120));
            self.before.push((Instant::now(), self.now));
            self.now = on;
        }
    }

    /// Switched in the browser, then. If the window had the last word since, it was
    /// like this only until that.
    fn obey(&mut self, on: bool, then: Instant) {
        match self.before.iter().position(|(until, _)| *until > then) {
            None => self.now = on,
            Some(next) => {
                let was = std::mem::replace(&mut self.before[next].1, on);
                self.before.insert(next, (then, was));
            }
        }
    }

    fn at(&self, moment: Instant) -> bool {
        self.before.iter().find(|(until, _)| moment < *until).map_or(self.now, |(_, on)| *on)
    }
}

/// The recording of a tab. Its time is the sound itself: it stands still when
/// none comes, so the two tracks cannot drift apart.
pub struct Feed {
    /// The browser names moments in milliseconds since then.
    begun: Instant,
    tape: Mutex<Tape>,
    pub system: Arc<Meter>,
    pub microphone: Arc<Meter>,
}

struct Tape {
    /// The tab and the microphone.
    tracks: [Track; 2],
    on: [Knob; 2],
    /// Sides that were on at least once, so they have a file.
    used: [bool; 2],
    paused: Knob,
    position: i64,
    /// How many samples came, with those from the pauses.
    came: i64,
    saved: i64,
    /// Seconds without a word from the extension.
    quiet: u32,
    /// Stopped in the window: the extension is asked for the end of the sound.
    ending: bool,
    /// The extension has sent everything.
    whole: bool,
    ended: bool,
    warnings: Vec<String>,
}

impl Feed {
    pub fn new(dir: &Path, on: [bool; 2]) -> Self {
        Self {
            begun: Instant::now(),
            tape: Mutex::new(Tape {
                tracks: ["system.wav", "microphone.wav"].map(|name| Track::new(dir.join(name))),
                on: on.map(Knob::new),
                used: on,
                paused: Knob::new(false),
                position: 0,
                came: 0,
                saved: 0,
                quiet: 0,
                ending: false,
                whole: false,
                ended: false,
                warnings: Vec::new(),
            }),
            system: Arc::default(),
            microphone: Arc::default(),
        }
    }

    /// Store the sound of the tab and the same stretch of the microphone, if there is
    /// one. `from` counts the samples sent before, so what was stored already is not
    /// stored again, and what has failed can be sent once more. `heard` is when the
    /// browser heard the end of it: what was switched later does not concern it.
    fn take(&self, from: i64, sound: [&[i16]; 2], heard: Instant) -> Res<()> {
        let mut tape = self.tape.lock().unwrap();
        let tape = &mut *tape;
        if tape.ended {
            return Err("the recording has ended".into());
        }
        if from < 0 || from > tape.came {
            return Err(format!("the sound from {} on is missing", tape.came).into());
        }
        let known = (tape.came - from) as usize;
        let sound = sound.map(|samples| samples.get(known..).unwrap_or_default());
        match self.store(tape, sound, heard) {
            Ok(end) => tape.position = end,
            Err(error) => {
                // All of it or nothing: the same sound comes once more.
                for track in &mut tape.tracks {
                    let _ = track.cut_to(tape.position);
                }
                return Err(error);
            }
        }
        tape.came += sound[0].len() as i64;
        self.hear_from(tape);
        Ok(())
    }

    /// Returns where the recording ends now.
    fn store(&self, tape: &mut Tape, sound: [&[i16]; 2], heard: Instant) -> Res<i64> {
        let length = sound[0].len();
        let moment = |index: usize| {
            heard.checked_sub(Duration::from_secs_f64((length - index) as f64 / RATE as f64)).unwrap_or(heard)
        };
        // Between two cuts nothing was switched.
        let mut cuts = vec![0, length];
        for knob in tape.on.iter().chain([&tape.paused]) {
            for (until, _) in &knob.before {
                let after = until.saturating_duration_since(moment(0)).as_secs_f64() * RATE as f64;
                cuts.push((after.ceil() as usize).min(length));
            }
        }
        cuts.sort_unstable();
        cuts.dedup();
        let mut end = tape.position;
        for part in cuts.windows(2).map(|cut| cut[0]..cut[1]) {
            let when = moment(part.start);
            if tape.paused.at(when) {
                continue;
            }
            let start = end;
            end += part.len() as i64;
            for (side, meter) in [&self.system, &self.microphone].into_iter().enumerate() {
                if tape.on[side].at(when) && !sound[side].is_empty() {
                    meter.hear(tape.tracks[side].write_at(start, &sound[side][part.clone()], 0, i64::MAX)?, clock());
                } else if tape.used[side] {
                    tape.tracks[side].fill_to(end)?;
                }
            }
        }
        if end - tape.saved >= 5 * RATE {
            for track in &mut tape.tracks {
                track.save()?;
            }
            tape.saved = end;
        }
        Ok(end)
    }

    fn hear_from(&self, tape: &mut Tape) {
        tape.quiet = 0;
        self.system.set_problem(None);
    }

    /// The extension is there, with or without sound.
    fn alive(&self) {
        self.hear_from(&mut self.tape.lock().unwrap());
    }

    /// The extension has sent everything up to the end.
    fn complete(&self) {
        self.tape.lock().unwrap().whole = true;
    }

    fn is_ending(&self) -> bool {
        let tape = self.tape.lock().unwrap();
        tape.ending && !tape.ended
    }

    /// One more second has passed. Returns false when the recording has ended, and
    /// an error when it should.
    fn wait(&self) -> Result<bool, ()> {
        let mut tape = self.tape.lock().unwrap();
        if tape.ended {
            return Ok(false);
        }
        tape.quiet += 1;
        if tape.quiet == WORRY {
            self.system.set_problem(Some("The browser sends no sound.".into()));
        }
        if tape.quiet < PATIENCE {
            return Ok(true);
        }
        let at = minutes(tape.position);
        tape.warnings.push(format!("The browser stopped sending sound at {at}. The recording ends there."));
        Err(())
    }

    /// Sound that was heard in the browser and will not come.
    fn lose(&self, seconds: f64) {
        if seconds > 0.0 {
            let warning = format!("{seconds:.1} s of the sound did not arrive from the browser.");
            self.tape.lock().unwrap().warnings.push(warning);
        }
    }

    pub fn seconds(&self) -> f64 {
        self.tape.lock().unwrap().position as f64 / RATE as f64
    }

    pub fn switch(&self, side: Side, on: bool) {
        let mut tape = self.tape.lock().unwrap();
        tape.on[side as usize].turn(on);
        tape.used[side as usize] |= on;
    }

    pub fn pause(&self, on: bool) {
        self.tape.lock().unwrap().paused.turn(on);
    }

    /// The moment that the browser has named in `X-At`. Nothing comes from the future.
    fn moment(&self, at: Option<&str>) -> Instant {
        let now = Instant::now();
        let named = at.and_then(|ms| ms.parse().ok()).map(Duration::from_millis);
        named.and_then(|since| self.begun.checked_add(since)).map_or(now, |then| then.min(now))
    }

    /// The same from the browser, which has sent all the sound from before.
    fn obey(&self, microphone: bool, on: bool, then: Instant) {
        let mut tape = self.tape.lock().unwrap();
        if microphone {
            tape.on[1].obey(on, then);
            tape.used[1] |= on;
        } else {
            tape.paused.obey(on, then);
        }
    }

    pub fn is_on(&self, side: Side) -> bool {
        self.tape.lock().unwrap().on[side as usize].now
    }

    pub fn is_paused(&self) -> bool {
        self.tape.lock().unwrap().paused.now
    }

    pub fn finish(&self) -> Recorded {
        let asked = Instant::now();
        let mut tape = self.tape.lock().unwrap();
        tape.ending = true;
        // What the browser hears from now on is not wanted.
        tape.paused.turn(true);
        // From a browser that is gone nothing comes, and that is in the warnings already.
        while !(tape.whole || tape.quiet >= PATIENCE || asked.elapsed() > DRAIN) {
            drop(tape);
            std::thread::sleep(Duration::from_millis(10));
            tape = self.tape.lock().unwrap();
        }
        tape.ended = true;
        if !tape.whole && tape.quiet < PATIENCE {
            tape.warnings
                .push("The browser did not answer at the end. The last seconds of its sound may be missing.".into());
        }
        let (position, used) = (tape.position, tape.used);
        for (side, name) in ["Computer sound", "Microphone"].into_iter().enumerate() {
            let track = &mut tape.tracks[side];
            // The first track is always there, as in every recording.
            let filled = if side == 0 || used[side] { track.fill_to(position) } else { Ok(()) };
            if let Err(error) = filled.and_then(|()| track.cut_to(position)).and_then(|()| track.save()) {
                tape.warnings.push(format!("{name}: {error}"));
            }
        }
        Recorded { seconds: position as f64 / RATE as f64, calls: false, warnings: std::mem::take(&mut tape.warnings) }
    }
}

fn minutes(position: i64) -> String {
    let seconds = position / RATE;
    format!("{}:{:02}:{:02}", seconds / 3600, seconds % 3600 / 60, seconds % 60)
}

/// A recording that the extension has started. Only who knows the key can go on with it.
#[derive(Clone)]
struct Session {
    key: String,
    id: String,
    feed: Arc<Feed>,
}

pub struct Door {
    app: Arc<App>,
    sessions: Mutex<Vec<Session>>,
}

impl Door {
    pub fn new(app: &Arc<App>) -> Arc<Door> {
        Arc::new(Door { app: app.clone(), sessions: Mutex::default() })
    }

    /// Listen at this address until the gate is dropped. With an access key only
    /// those who send it get an answer.
    pub fn open(self: &Arc<Self>, address: (&str, u16), access: Option<String>) -> Res<Gate> {
        let server = Arc::new(Server::http(address).map_err(|e| format!("port {}: {e}", address.1))?);
        for _ in 0..THREADS {
            let (server, door, access) = (server.clone(), self.clone(), access.clone());
            std::thread::spawn(move || {
                while let Ok(request) = server.recv() {
                    door.answer(request, access.as_deref());
                }
            });
        }
        Ok(Gate(Some(server)))
    }
}

/// Requests that are answered at the same time.
const THREADS: usize = 4;

/// An open address. Recordings that came through it go on without it until
/// they miss the browser.
pub struct Gate(Option<Arc<Server>>);

impl Drop for Gate {
    fn drop(&mut self) {
        let Some(server) = self.0.take() else { return };
        // One thread wakes up every time.
        for _ in 0..THREADS {
            server.unblock();
        }
        std::thread::spawn(move || {
            while Arc::strong_count(&server) > 1 {
                std::thread::sleep(Duration::from_millis(20));
            }
            let port = server.server_addr().to_ip().map(|address| address.port());
            drop(server);
            // The server lets go of the address after one more visitor, and
            // does not find itself when it listened at all addresses.
            let _ = port.map(|port| std::net::TcpStream::connect(("127.0.0.1", port)));
        });
    }
}

/// A key that nobody guesses.
pub fn new_key() -> Res<String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn field<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
    request.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str())
}

impl Door {
    fn answer(&self, mut request: Request, access: Option<&str>) {
        let (status, body) = if *request.method() != Method::Post || field(&request, "Origin") != Some(EXTENSION) {
            (403, json!({"error": "no access"}))
        } else if access.is_some() && field(&request, "X-Access") != access {
            (403, json!({"error": "The key does not match. Copy it from the settings of Pikov LiveSTT."}))
        } else {
            match self.call(&mut request) {
                Ok(value) => (200, value),
                Err(error) => (400, json!({"error": error.to_string()})),
            }
        };
        let kind = Header::from_bytes("Content-Type", "application/json").expect("a plain ASCII header");
        let _ = request.respond(Response::from_string(body.to_string()).with_status_code(status).with_header(kind));
    }

    fn call(&self, request: &mut Request) -> Res<Value> {
        let path = request.url().to_string();
        let mut body = Vec::new();
        request.as_reader().take(MOST as u64 + 1).read_to_end(&mut body)?;
        if body.len() > MOST {
            return Err("too much at once".into());
        }
        match path.as_str() {
            "/hello" => {
                return Ok(
                    json!({"protocol": PROTOCOL, "version": env!("CARGO_PKG_VERSION"), "live": self.app.is_live()}),
                );
            }
            "/start" => return self.start(&serde_json::from_slice(&body)?),
            _ => {}
        }
        let key = field(request, "X-Key").unwrap_or_default();
        let session = self.sessions.lock().unwrap().iter().find(|s| s.key == key).cloned();
        // The program was started again since.
        let Some(Session { id, feed, .. }) = session else { return Ok(json!({"phase": "gone"})) };
        match path.as_str() {
            "/sound" => {
                let from = field(request, "X-From").and_then(|n| n.parse().ok()).ok_or("the sound has no place")?;
                let both = field(request, "X-Microphone").is_some();
                if body.len() % (if both { 4 } else { 2 }) != 0 {
                    return Err("the sound is cut off".into());
                }
                let samples: Vec<i16> = body.as_chunks().0.iter().map(|two| i16::from_le_bytes(*two)).collect();
                let (tab, microphone) = samples.split_at(if both { samples.len() / 2 } else { samples.len() });
                if let Err(error) = feed.take(from, [tab, microphone], feed.moment(field(request, "X-At")))
                    && (self.app.records(&id) || feed.is_ending())
                {
                    return Err(error);
                }
            }
            // Nothing to send: a pause, or the end has come.
            "/alive" => feed.alive(),
            "/text" => return self.text(&id),
            "/order" => self.order(&id, &feed, &serde_json::from_slice(&body)?, feed.moment(field(request, "X-At")))?,
            _ => return Err("unknown address".into()),
        }
        self.state(&id, &feed)
    }

    fn start(&self, body: &Value) -> Res<Value> {
        // The last files of the previous recording are being closed.
        let asked = Instant::now();
        while self.app.is_recording() && self.app.capturing().is_none() && asked.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        if self.app.is_recording() {
            return Err("Pikov LiveSTT is already recording. Finish that recording first.".into());
        }
        let sides = ["system", "microphone"].map(|side| body[side] != false);
        let (meeting, feed) = self.app.start_tab(body["title"].as_str().unwrap_or("").trim(), sides)?;
        let key = new_key()?;
        let (app, id, watched) = (self.app.clone(), meeting.id.clone(), feed.clone());
        // Seconds are counted, not measured: while the computer sleeps nobody is missing.
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(1));
                match watched.wait() {
                    Ok(true) => {}
                    Ok(false) => return,
                    Err(()) => {
                        if let Err(error) = app.stop(Some(&id)) {
                            eprintln!("{id}: {error}");
                        }
                        return;
                    }
                }
            }
        });
        let mut sessions = self.sessions.lock().unwrap();
        if sessions.len() >= SESSIONS {
            sessions.remove(0);
        }
        sessions.push(Session { key: key.clone(), id: meeting.id.clone(), feed: feed.clone() });
        drop(sessions);
        let mut state = self.state(&meeting.id, &feed)?;
        state["key"] = key.into();
        Ok(state)
    }

    fn order(&self, id: &str, feed: &Feed, body: &Value, then: Instant) -> Res<()> {
        feed.alive();
        let on = body["on"].as_bool();
        if body["order"] == "finish" {
            feed.lose(body["lost"].as_f64().unwrap_or(0.0));
            feed.complete();
        }
        // Stopped in the window in the meantime: the answer says so.
        if !self.app.records(id) {
            return Ok(());
        }
        match (body["order"].as_str().unwrap_or_default(), on) {
            ("pause", Some(on)) => feed.obey(false, on, then),
            ("microphone", Some(on)) => {
                if on {
                    self.app.expect_microphone(id)?;
                }
                feed.obey(true, on, then);
            }
            ("finish", _) => self.app.stop(Some(id)).map(drop)?,
            _ => return Err("unknown order".into()),
        }
        Ok(())
    }

    /// Where this recording is, and nothing about any other.
    fn state(&self, id: &str, feed: &Feed) -> Res<Value> {
        if feed.is_ending() {
            return Ok(json!({"phase": "ending", "seconds": feed.seconds()}));
        }
        if let Some(now) = self.app.capturing().filter(|now| now.id == id) {
            return Ok(json!({"phase": "recording", "seconds": now.seconds, "paused": now.paused, "on": now.on,
                "clock": feed.begun.elapsed().as_millis() as u64,
                "text": self.app.live(id)["version"]}));
        }
        if !self.app.store.dir(id)?.try_exists()? {
            return Ok(json!({"phase": "failed", "note": "The meeting was deleted in the program."}));
        }
        let meeting = self.app.as_it_is(self.app.store.load(id)?)?;
        let phase = match meeting.state {
            State::Done => "ready",
            State::Failed => "failed",
            _ => "working",
        };
        Ok(json!({"phase": phase, "seconds": meeting.seconds, "note": meeting.note, "warnings": meeting.warnings}))
    }

    fn text(&self, id: &str) -> Res<Value> {
        let path = self.app.store.dir(id)?.join(TRANSCRIPT);
        match std::fs::read(&path) {
            Ok(bytes) => {
                let text: Transcript = serde_json::from_slice(&bytes)?;
                Ok(json!({"ready": true, "turns": text.turns}))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(self.app.live(id)),
            Err(error) => Err(format!("{}: {error}", path.display()).into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Feed {
        /// Sound that was heard just now.
        fn hear(&self, from: i64, sound: [&[i16]; 2]) -> Res<()> {
            self.take(from, sound, Instant::now() + Duration::from_secs(1))
        }
    }

    fn feed(name: &str, on: [bool; 2]) -> (Feed, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("live-stt-tab-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (Feed::new(&dir, on), dir)
    }

    fn samples(dir: &Path, name: &str) -> Vec<i16> {
        let bytes = std::fs::read(dir.join(name)).unwrap();
        let size = u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize;
        assert_eq!(size, bytes.len() - 44, "the header tells the length");
        bytes[44..].as_chunks().0.iter().map(|two| i16::from_le_bytes(*two)).collect()
    }

    #[test]
    fn a_piece_is_stored_once_and_none_is_skipped() {
        let (feed, dir) = feed("order", [true, true]);
        feed.hear(0, [&[1, 1], &[5, 5]]).unwrap();
        assert!(feed.hear(4, [&[3, 3], &[7, 7]]).is_err());
        feed.hear(2, [&[2, 2], &[6, 6]]).unwrap();
        feed.hear(2, [&[2, 2], &[6, 6]]).unwrap();
        // The answer was lost, and more has come since.
        feed.hear(2, [&[2, 2, 3, 3], &[6, 6, 7, 7]]).unwrap();
        feed.complete();
        assert!(feed.finish().warnings.is_empty());
        assert_eq!(samples(&dir, "system.wav"), [1, 1, 2, 2, 3, 3]);
        assert_eq!(samples(&dir, "microphone.wav"), [5, 5, 6, 6, 7, 7]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn both_tracks_keep_one_time() {
        let (feed, dir) = feed("sides", [true, false]);
        feed.hear(0, [&[1, 1], &[5, 5]]).unwrap();
        assert!(!dir.join("microphone.wav").exists());
        feed.switch(Side::Microphone, true);
        feed.hear(2, [&[2, 2], &[6, 6]]).unwrap();
        feed.switch(Side::Computer, false);
        feed.hear(4, [&[3, 3], &[7, 7]]).unwrap();
        feed.pause(true);
        feed.hear(6, [&[9, 9], &[9, 9]]).unwrap();
        feed.pause(false);
        feed.switch(Side::Computer, true);
        // The browser has no microphone now.
        feed.hear(8, [&[4, 4], &[]]).unwrap();
        feed.complete();
        assert_eq!(feed.finish().seconds, 8.0 / RATE as f64);
        assert_eq!(samples(&dir, "system.wav"), [1, 1, 2, 2, 0, 0, 4, 4]);
        assert_eq!(samples(&dir, "microphone.wav"), [0, 0, 6, 6, 7, 7, 0, 0]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn what_was_switched_since_does_not_concern_the_sound_from_before() {
        let (feed, dir) = feed("late", [true, true]);
        let second = Duration::from_secs(1);
        let start = Instant::now();
        // Three seconds of sound wait in the browser. In the window the second one was a
        // pause, and the microphone was off in the last one.
        {
            let mut tape = feed.tape.lock().unwrap();
            tape.paused.before = vec![(start + second, false), (start + 2 * second, true)];
            tape.on[1].before = vec![(start + 2 * second, true)];
            tape.on[1].now = false;
        }
        let tab: Vec<i16> = [1, 2, 3].into_iter().flat_map(|n| [n; RATE as usize]).collect();
        let microphone: Vec<i16> = [5, 6, 7].into_iter().flat_map(|n| [n; RATE as usize]).collect();
        feed.take(0, [&tab, &microphone], start + 3 * second).unwrap();
        // Switched on in the browser before it was switched off here: it stays off.
        feed.obey(true, true, start + second);
        assert!(!feed.is_on(Side::Microphone));
        // It was on between the two clicks.
        {
            let tape = feed.tape.lock().unwrap();
            let on = |at: f64| tape.on[1].at(start + second.mul_f64(at));
            assert_eq!([0.5, 1.5, 2.5].map(on), [true, true, false]);
        }
        feed.obey(true, true, start + 3 * second);
        assert!(feed.is_on(Side::Microphone));
        feed.complete();
        assert_eq!(feed.finish().seconds, 2.0);
        let parts = |name| {
            let mut all = samples(&dir, name);
            all.dedup();
            all
        };
        assert_eq!(parts("system.wav"), [1, 3]);
        assert_eq!(parts("microphone.wav"), [5, 0]);
        assert_eq!(samples(&dir, "microphone.wav").iter().filter(|s| **s == 5).count(), RATE as usize);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_browser_names_a_moment_on_the_clock_of_the_recording() {
        let begun = Instant::now().checked_sub(Duration::from_secs(60)).unwrap();
        let feed = Feed { begun, ..Feed::new(Path::new("."), [true, true]) };
        assert_eq!(feed.moment(Some("1500")), begun + Duration::from_millis(1500));
        for unclear in [None, Some("soon"), Some("-1"), Some("3600000"), Some("18446744073709551615")] {
            let asked = Instant::now();
            let named = feed.moment(unclear);
            assert!((asked..=Instant::now()).contains(&named), "{unclear:?}");
        }
    }

    #[test]
    fn a_click_in_the_browser_counts_until_the_next_one_here() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        // On and off again here; switched off there in between, which comes late.
        let mut knob = Knob { now: false, before: vec![(at(1), false), (at(9), true)] };
        knob.obey(false, at(5));
        assert_eq!([0, 3, 7, 10].map(|s| knob.at(at(s))), [false, true, false, false]);
        knob.obey(true, at(12));
        assert!(knob.now);
    }

    #[test]
    fn half_a_piece_is_not_kept() {
        let (feed, dir) = feed("half", [true, true]);
        feed.hear(0, [&[1, 1], &[5, 5]]).unwrap();
        // The microphone cannot be written: a folder has the name of a file of its own.
        feed.tape.lock().unwrap().tracks[1] = Track::new(dir.clone());
        assert!(feed.hear(2, [&[2, 2], &[6, 6]]).is_err());
        assert_eq!(std::fs::metadata(dir.join("system.wav")).unwrap().len(), 44 + 4);
        feed.switch(Side::Microphone, false);
        feed.tape.lock().unwrap().used[1] = false;
        feed.hear(2, [&[2, 2], &[6, 6]]).unwrap();
        feed.complete();
        feed.finish();
        assert_eq!(samples(&dir, "system.wav"), [1, 1, 2, 2]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_end_without_the_browser_is_told() {
        for paused in [false, true] {
            let (feed, dir) = feed(if paused { "told-paused" } else { "told" }, [true, false]);
            feed.hear(0, [&[1, 1], &[]]).unwrap();
            feed.pause(paused);
            let recorded = feed.finish();
            assert_eq!(recorded.warnings.len(), 1);
            assert!(recorded.warnings[0].starts_with("The browser did not answer at the end."));
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn nothing_is_stored_after_the_end() {
        let (feed, dir) = feed("end", [true, false]);
        feed.hear(0, [&[1, 1], &[]]).unwrap();
        feed.lose(0.5);
        feed.complete();
        let recorded = feed.finish();
        assert_eq!(recorded.warnings, ["0.5 s of the sound did not arrive from the browser."]);
        assert!(feed.hear(2, [&[2, 2], &[]]).is_err());
        assert_eq!(samples(&dir, "system.wav"), [1, 1]);
        assert!(!dir.join("microphone.wav").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_end_is_waited_for() {
        let (feed, dir) = feed("drain", [true, false]);
        feed.hear(0, [&[1, 1], &[]]).unwrap();
        std::thread::scope(|scope| {
            let stop = scope.spawn(|| feed.finish());
            while !feed.is_ending() {
                std::thread::yield_now();
            }
            // Heard before the click, and after it.
            feed.take(2, [&[2, 2], &[]], feed.begun).unwrap();
            feed.hear(4, [&[3, 3], &[]]).unwrap();
            feed.complete();
            assert_eq!(stop.join().unwrap().seconds, 4.0 / RATE as f64);
        });
        assert!(!feed.is_ending());
        assert_eq!(samples(&dir, "system.wav"), [1, 1, 2, 2]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_silent_browser_is_noticed_and_the_recording_ends() {
        let (feed, dir) = feed("quiet", [true, false]);
        feed.hear(0, [&[1; 16_000], &[]]).unwrap();
        for _ in 0..WORRY {
            assert_eq!(feed.wait(), Ok(true));
        }
        assert!(feed.system.problem().is_some());
        feed.alive();
        assert!(feed.system.problem().is_none());
        for _ in 1..PATIENCE {
            assert_eq!(feed.wait(), Ok(true));
        }
        assert_eq!(feed.wait(), Err(()));
        let recorded = feed.finish();
        assert_eq!(recorded.warnings, ["The browser stopped sending sound at 0:00:01. The recording ends there."]);
        assert_eq!(feed.wait(), Ok(false));
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn ask(port: u16, method: &str, path: &str, headers: &str, body: &[u8]) -> (u16, Value) {
        use std::io::Write;
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let head = format!(
            "{method} {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n",
            body.len()
        );
        stream.write_all(head.as_bytes()).unwrap();
        stream.write_all(body).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let (head, body) = answer.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), serde_json::from_str(body).unwrap())
    }

    #[test]
    fn only_the_extension_gets_in_and_only_with_its_keys() {
        let root = std::env::temp_dir().join(format!("live-stt-door-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let settings = crate::app::Settings { meetings: root.clone(), live: false, ..Default::default() };
        // No engine: the text is not made, the recording is.
        let app = App::new(settings, root.join("none")).unwrap();
        let door = Door::new(&app);
        let gate = door.open(("127.0.0.1", 0), Some("secret".into())).unwrap();
        let port = gate.0.as_ref().unwrap().server_addr().to_ip().unwrap().port();
        let ours = format!("Origin: {EXTENSION}\r\n");
        let known = format!("{ours}X-Access: secret\r\n");

        assert_eq!(ask(port, "GET", "/hello", &known, b"").0, 403);
        assert_eq!(ask(port, "POST", "/hello", "X-Access: secret\r\n", b"{}").0, 403);
        assert_eq!(ask(port, "POST", "/hello", "Origin: https://example.com\r\nX-Access: secret\r\n", b"{}").0, 403);
        assert!(ask(port, "POST", "/hello", &ours, b"{}").1["error"].as_str().unwrap().starts_with("The key"));
        assert_eq!(ask(port, "POST", "/hello", &format!("{ours}X-Access: secre\r\n"), b"{}").0, 403);
        assert_eq!(ask(port, "POST", "/hello", &known, b"{}").1["protocol"], PROTOCOL);

        let (status, state) = ask(port, "POST", "/start", &known, r#"{"title":"Plan","microphone":false}"#.as_bytes());
        assert_eq!((status, &state["phase"], &state["on"]), (200, &json!("recording"), &json!([true, false])));
        assert_eq!(ask(port, "POST", "/start", &known, b"{}").0, 400);
        let with = |more: &str| format!("{known}X-Key: {}\r\n{more}", state["key"].as_str().unwrap());
        assert_eq!(ask(port, "POST", "/alive", &format!("{known}X-Key: other\r\n"), b"{}").1, json!({"phase": "gone"}));
        assert_eq!(ask(port, "POST", "/sound", &with("X-From: 0\r\n"), &[0; 3]).0, 400);
        assert_eq!(ask(port, "POST", "/sound", &with(""), &[0; 4]).0, 400);
        assert_eq!(ask(port, "POST", "/sound", &with("X-From: 0\r\n"), &[1; 32_000]).1["seconds"], 1.0);
        assert_eq!(ask(port, "POST", "/nothing", &with(""), b"{}").0, 400);
        assert_eq!(ask(port, "POST", "/order", &with(""), br#"{"order":"pause","on":true}"#).1["paused"], true);
        assert_eq!(ask(port, "POST", "/order", &with(""), br#"{"order":"finish","lost":0}"#).1["seconds"], 1.0);

        // Too much at once, and the address is taken.
        assert!(door.open(("127.0.0.1", port), None).is_err());
        drop(gate);
        while std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            std::thread::sleep(Duration::from_millis(20));
        }
        drop((door, app));
        let _ = std::fs::remove_dir_all(root);
    }
}
