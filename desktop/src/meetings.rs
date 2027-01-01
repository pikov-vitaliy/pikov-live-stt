//! Meetings on disk: one folder each, with `meeting.json`, the tracks and the
//! transcript. Nothing here is ever removed without the user's command.

use crate::track;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// This track exists only if Windows sends calls to a device of their own.
pub const CALLS: &str = "calls.wav";
pub const LISTEN: &str = "listen.ogg";
/// File types that can be opened, as the names of imported files end.
pub const KINDS: [&str; 9] = ["wav", "mp3", "m4a", "ogg", "opus", "flac", "mp4", "webm", "mkv"];
/// Copies this program makes of the sound, finished or not.
const COPIES: [&str; 3] = [LISTEN, "import.part", "listen.part"];
pub const TRANSCRIPT: &str = "transcript.json";
/// The engine writes here; the text is taken over only when it is whole.
const NEW_TRANSCRIPT: &str = "transcript.new";

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Importing,
    Recording,
    #[default]
    Recorded,
    Queued,
    Processing,
    Done,
    Failed,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Meeting {
    pub id: String,
    pub title: String,
    pub started: String,
    pub seconds: f64,
    pub state: State,
    #[serde(default)]
    pub note: String,
    /// What is missing from the audio. Kept until the meeting is deleted.
    #[serde(default)]
    pub warnings: Vec<String>,
    /// Files the text is made from. Only these and copies made from them are
    /// ever deleted as audio.
    #[serde(default)]
    pub audio: Vec<String>,
    /// The text can be made again.
    #[serde(skip_deserializing)]
    pub has_source: bool,
    /// There is sound to delete.
    #[serde(skip_deserializing)]
    pub has_audio: bool,
    #[serde(skip_deserializing)]
    pub has_text: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Turn {
    pub speaker: String,
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Transcript {
    /// Tells the text of one run from that of another.
    pub run: String,
    pub model: String,
    pub language: String,
    pub seconds: f64,
    /// Names the user gave to speakers: "1" to "Anna". They are stored with the
    /// text because the numbers mean something only inside it.
    #[serde(default)]
    pub names: BTreeMap<String, String>,
    pub turns: Vec<Turn>,
    /// Microphone phrases that seem to come from the loudspeakers. They are kept
    /// apart and not deleted, because this is a guess.
    #[serde(default)]
    pub echo: Vec<Turn>,
}

impl Transcript {
    fn check(&self) -> Result<(), String> {
        let mut last = 0.0;
        for (number, turn) in self.turns.iter().chain(&self.echo).enumerate() {
            if number == self.turns.len() {
                last = 0.0;
            }
            let fits = turn.start >= last
                && turn.end >= turn.start
                && turn.start <= self.seconds
                && turn.end <= self.seconds + 1.0;
            if !fits || turn.text.is_empty() || turn.speaker.is_empty() {
                return Err(format!("the turn at {} is wrong", turn.start));
            }
            last = turn.start;
        }
        Ok(())
    }
}

pub struct Store {
    root: PathBuf,
    /// Held for every change, so two of them cannot undo each other.
    changing: Mutex<()>,
}

/// Write through a neighbouring file, so a crash never leaves half of it.
pub fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let part = path.with_extension("part");
    let mut file = fs::File::create(&part)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&part, path)
}

impl Store {
    pub fn open(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root)?;
        Ok(Self { root, changing: Mutex::default() })
    }

    /// The folder of a meeting. Ids come from requests, so only the exact form
    /// this program creates is accepted and nothing outside the root is reachable.
    pub fn dir(&self, id: &str) -> io::Result<PathBuf> {
        let valid = (15..=20).contains(&id.len())
            && id.bytes().all(|b| b.is_ascii_digit() || b == b'-')
            && id.as_bytes()[0].is_ascii_digit();
        if !valid {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a meeting id"));
        }
        Ok(self.root.join(id))
    }

    pub fn create(&self, title: &str) -> io::Result<Meeting> {
        let now = chrono::Local::now();
        let stamp = now.format("%Y%m%d-%H%M%S").to_string();
        let mut id = stamp.clone();
        for copy in 2..100 {
            match fs::create_dir(self.dir(&id)?) {
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => id = format!("{stamp}-{copy}"),
                other => {
                    other?;
                    break;
                }
            }
        }
        let title = match title.trim() {
            "" => now.format("Meeting %Y-%m-%d %H:%M").to_string(),
            given => given.to_string(),
        };
        let meeting = Meeting { id, title, started: now.to_rfc3339(), ..Meeting::default() };
        self.save(&meeting)?;
        Ok(meeting)
    }

    fn save(&self, meeting: &Meeting) -> io::Result<()> {
        write_whole(&self.dir(&meeting.id)?.join("meeting.json"), &serde_json::to_vec_pretty(meeting)?)
    }

    pub fn load(&self, id: &str) -> io::Result<Meeting> {
        let dir = self.dir(id)?;
        let path = dir.join("meeting.json");
        let bytes = fs::read(&path).map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", path.display())))?;
        let mut meeting: Meeting = serde_json::from_slice(&bytes)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {e}", path.display())))?;
        meeting.id = id.to_string();
        meeting.has_source = meeting.audio.iter().any(|name| dir.join(name).exists());
        meeting.has_audio = meeting.has_source || COPIES.iter().any(|name| dir.join(name).exists());
        meeting.has_text = dir.join(TRANSCRIPT).exists();
        Ok(meeting)
    }

    pub fn update(&self, id: &str, change: impl FnOnce(&mut Meeting)) -> io::Result<Meeting> {
        let _alone = self.changing.lock().unwrap();
        let mut meeting = self.load(id)?;
        change(&mut meeting);
        self.save(&meeting)?;
        Ok(meeting)
    }

    /// Newest first. A folder that cannot be read is listed with the reason.
    pub fn list(&self) -> io::Result<Vec<Meeting>> {
        let mut meetings = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let id = entry?.file_name().to_string_lossy().into_owned();
            match self.dir(&id) {
                Ok(dir) if dir.is_dir() => {}
                _ => continue,
            }
            meetings.push(self.load(&id).unwrap_or_else(|error| Meeting {
                title: id.clone(),
                id,
                state: State::Failed,
                note: error.to_string(),
                ..Meeting::default()
            }));
        }
        meetings.sort_by(|a, b| b.id.cmp(&a.id));
        Ok(meetings)
    }

    /// Bring back what a crash or a power cut interrupted. Returns the
    /// meetings whose transcription has to start again, oldest first.
    pub fn recover(&self) -> io::Result<Vec<String>> {
        let mut again = Vec::new();
        for meeting in self.list()?.into_iter().rev() {
            let result = match meeting.state {
                State::Recording => self.update(&meeting.id, |m| {
                    m.state = State::Queued;
                    // The folder was made for this recording, so the track is its own.
                    if self.dir(&m.id).is_ok_and(|dir| dir.join(CALLS).exists()) && !m.audio.iter().any(|a| a == CALLS)
                    {
                        m.audio.push(CALLS.into());
                    }
                    m.warnings.push("The recording was interrupted; everything up to that moment is kept.".into());
                }),
                State::Importing if !meeting.has_source => self.update(&meeting.id, |m| {
                    m.state = State::Failed;
                    m.note = "The file was not copied completely. Open it again.".into();
                }),
                State::Importing => self.update(&meeting.id, |m| m.state = State::Queued),
                _ => Ok(meeting),
            };
            // One meeting that cannot be changed must not keep the others closed.
            match result {
                Ok(m) if matches!(m.state, State::Queued | State::Processing) => again.push(m.id),
                Ok(_) => {}
                Err(error) => eprintln!("{error}"),
            }
        }
        Ok(again)
    }

    /// Make the recorded tracks readable and compare them with the length of
    /// the meeting. Missing and short tracks are named in the warnings.
    pub fn check_tracks(&self, id: &str) -> io::Result<()> {
        let dir = self.dir(id)?;
        let meeting = self.load(id)?;
        let (mut found, mut warnings) = (Vec::new(), Vec::new());
        for name in meeting.audio.iter().filter(|name| !name.starts_with("import.")) {
            let path = dir.join(name);
            if path.exists() {
                let length =
                    track::repair(&path).map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", path.display())))?;
                found.push((name, length));
            } else {
                warnings.push(format!("{name} is missing."));
            }
        }
        // After a crash the tracks end where each was last written.
        let (seconds, allowed) = match meeting.seconds {
            0.0 => (found.iter().map(|(_, length)| *length).fold(0.0, f64::max), 1.0),
            known => (known, 0.2),
        };
        for (name, length) in found {
            if length + allowed < seconds {
                warnings.push(format!("{name} ends at {}, before the end of the meeting.", clock(length)));
            }
        }
        self.update(id, |m| {
            m.seconds = seconds;
            warnings.retain(|warning| !m.warnings.contains(warning));
            m.warnings.append(&mut warnings);
        })?;
        Ok(())
    }

    pub fn delete_audio(&self, id: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let dir = self.dir(id)?;
        let meeting = self.load(id)?;
        let mut audio = meeting.audio;
        if meeting.state == State::Recording {
            // The result of the recording was not stored yet.
            audio.push(CALLS.into());
        }
        for name in audio.iter().map(String::as_str).chain(COPIES) {
            match fs::remove_file(dir.join(name)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        Ok(())
    }

    pub fn delete(&self, id: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        fs::remove_dir_all(self.dir(id)?)
    }

    pub fn transcript(&self, id: &str) -> io::Result<Option<Transcript>> {
        read_transcript(&self.dir(id)?.join(TRANSCRIPT))
    }

    /// Take over the text of this run. Text and names change in one step.
    pub fn publish(&self, id: &str, run: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let dir = self.dir(id)?;
        let wrong = |reason: String| io::Error::new(io::ErrorKind::InvalidData, reason);
        let mut new = read_transcript(&dir.join(NEW_TRANSCRIPT))?
            .filter(|new| new.run == run)
            .ok_or_else(|| wrong("recognition finished without a transcript".into()))?;
        new.check().map_err(wrong)?;
        match read_transcript(&dir.join(TRANSCRIPT)) {
            Ok(Some(old)) => new.names = carry_names(&old, &new),
            Ok(None) => {}
            // A damaged older text must not prevent keeping the new one. One that
            // cannot be read right now still holds the names.
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {}
            Err(error) => return Err(error),
        }
        write_whole(&dir.join(TRANSCRIPT), &serde_json::to_vec_pretty(&new)?)?;
        // The text is in place. A file left here belongs to no later run.
        let _ = fs::remove_file(dir.join(NEW_TRANSCRIPT));
        Ok(())
    }

    /// An empty name brings the number back. `run` is the text the user looked at:
    /// in another one the same number may be another person.
    pub fn name_speaker(&self, id: &str, run: &str, speaker: &str, name: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let path = self.dir(id)?.join(TRANSCRIPT);
        let mut transcript = read_transcript(&path)?.ok_or_else(no_transcript)?;
        if transcript.run != run {
            return Err(io::Error::other("the text has changed; choose the speaker again"));
        }
        if name.is_empty() {
            transcript.names.remove(speaker);
        } else {
            transcript.names.insert(speaker.to_string(), name.to_string());
        }
        write_whole(&path, &serde_json::to_vec_pretty(&transcript)?)
    }

    pub fn markdown(&self, id: &str) -> io::Result<String> {
        let meeting = self.load(id)?;
        let transcript = self.transcript(id)?.ok_or_else(no_transcript)?;
        let mut text = format!(
            "# {}\n\n{} · {}\n",
            meeting.title,
            meeting.started[..16.min(meeting.started.len())].replace('T', " "),
            clock(meeting.seconds)
        );
        for warning in &meeting.warnings {
            text += &format!("\n> {warning}\n");
        }
        for (number, turn) in transcript.turns.iter().chain(&transcript.echo).enumerate() {
            if number == transcript.turns.len() {
                text += "\n## Repeated from the loudspeakers\n";
            }
            let name = transcript.names.get(&turn.speaker).cloned().unwrap_or_else(|| default_name(&turn.speaker));
            text += &format!("\n**{name}** ({})  \n{}\n", clock(turn.start), turn.text);
        }
        Ok(text)
    }
}

fn no_transcript() -> io::Error {
    io::Error::new(io::ErrorKind::NotFound, "this meeting has no transcript yet")
}

fn read_transcript(path: &Path) -> io::Result<Option<Transcript>> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {e}", path.display()))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Names for the speakers of a new transcript. Numbers may change from run to
/// run, so a name follows the voice: both transcripts must agree about most of
/// the time this person spoke. "me" is the microphone and never a voice, and "?"
/// is whoever was not recognised this time.
fn carry_names(old: &Transcript, new: &Transcript) -> BTreeMap<String, String> {
    let spoken =
        |turns: &[Turn], who: &str| -> f64 { turns.iter().filter(|t| t.speaker == who).map(|t| t.end - t.start).sum() };
    let mut carried = BTreeMap::new();
    for (speaker, name) in &old.names {
        if speaker == "me" {
            carried.insert(speaker.clone(), name.clone());
            continue;
        }
        let mut shared: BTreeMap<&str, f64> = BTreeMap::new();
        for a in old.turns.iter().filter(|a| a.speaker == *speaker) {
            for b in new.turns.iter().filter(|b| b.speaker != "me" && b.speaker != "?") {
                *shared.entry(&b.speaker).or_default() += (a.end.min(b.end) - a.start.max(b.start)).max(0.0);
            }
        }
        let best = shared.into_iter().max_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((found, time)) = best
            && time > 0.5 * spoken(&old.turns, speaker)
            && time > 0.5 * spoken(&new.turns, found)
            && !carried.contains_key(found)
        {
            carried.insert(found.to_string(), name.clone());
        }
    }
    carried
}

fn default_name(speaker: &str) -> String {
    match speaker {
        "me" => "Me".to_string(),
        "?" => "Unknown speaker".to_string(),
        number => format!("Speaker {number}"),
    }
}

fn clock(seconds: f64) -> String {
    let s = seconds as u64;
    format!("{}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(name: &str) -> Store {
        let root = std::env::temp_dir().join(format!("live-stt-store-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        Store::open(root).unwrap()
    }

    fn meeting(store: &Store, state: State, audio: &[&str]) -> String {
        let id = store.create("x").unwrap().id;
        let audio = audio.iter().map(|name| name.to_string()).collect();
        store.update(&id, |m| (m.state, m.audio) = (state, audio)).unwrap();
        id
    }

    fn track(store: &Store, id: &str, name: &str, seconds: f64) {
        let mut track = track::Track::new(store.dir(id).unwrap().join(name));
        track.fill_to((seconds * track::RATE as f64) as i64).unwrap();
        track.save().unwrap();
    }

    fn text(run: &str, turns: &[(&str, f64, f64)], names: &[(&str, &str)]) -> Transcript {
        Transcript {
            run: run.into(),
            model: "m".into(),
            language: "ru".into(),
            seconds: 4000.0,
            names: names.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            turns: turns
                .iter()
                .map(|(who, start, end)| Turn {
                    speaker: who.to_string(),
                    start: *start,
                    end: *end,
                    text: format!("says {who}"),
                })
                .collect(),
            echo: Vec::new(),
        }
    }

    fn put(store: &Store, id: &str, name: &str, transcript: &Transcript) {
        fs::write(store.dir(id).unwrap().join(name), serde_json::to_vec(transcript).unwrap()).unwrap();
    }

    #[test]
    fn ids_from_requests_cannot_leave_the_folder() {
        let store = store("ids");
        for id in
            ["", "..", "../../x", "20270101-101010/..", "C:20270101-10101", "20270101-10101\u{661}", "---------------"]
        {
            assert!(store.dir(id).is_err(), "{id}");
        }
        assert!(store.dir("20270101-101010").is_ok());
        assert!(store.dir("20270101-101010-2").is_ok());
    }

    #[test]
    fn two_meetings_in_one_second_do_not_share_a_folder() {
        let store = store("twice");
        let ids: std::collections::BTreeSet<_> = (0..3).map(|_| store.create("a").unwrap().id).collect();
        assert_eq!(ids.len(), 3);
        assert_eq!(store.list().unwrap().len(), 3);
    }

    #[test]
    fn work_cut_off_by_a_crash_starts_again_even_after_a_second_crash() {
        let store = store("again");
        let ids: Vec<_> = [
            (State::Recording, "system.wav"),
            (State::Queued, "system.wav"),
            (State::Importing, "import.mp3"),
            (State::Importing, "import.wav"),
            (State::Processing, "system.wav"),
            (State::Done, "system.wav"),
        ]
        .into_iter()
        .map(|(state, audio)| meeting(&store, state, &[audio]))
        .collect();
        fs::write(store.dir(&ids[2]).unwrap().join("import.part"), b"half").unwrap();
        fs::write(store.dir(&ids[3]).unwrap().join("import.wav"), b"whole").unwrap();
        for _ in 0..2 {
            assert_eq!(store.recover().unwrap(), [0, 1, 3, 4].map(|i| ids[i].clone()));
        }
        assert_eq!(store.load(&ids[0]).unwrap().warnings.len(), 1);
        let half = store.load(&ids[2]).unwrap();
        assert_eq!((half.state, half.has_source, half.has_audio), (State::Failed, false, true));
        assert_eq!(store.load(&ids[5]).unwrap().state, State::Done);
    }

    #[test]
    fn missing_and_short_tracks_are_named_once() {
        let store = store("short");
        let id = meeting(&store, State::Recorded, &["system.wav", "microphone.wav", "import.wav"]);
        track(&store, &id, "microphone.wav", 9.5);
        store.update(&id, |m| m.seconds = 10.0).unwrap();
        store.check_tracks(&id).unwrap();
        store.check_tracks(&id).unwrap();
        let found = store.load(&id).unwrap();
        assert_eq!(found.seconds, 10.0);
        assert_eq!(
            found.warnings,
            ["system.wav is missing.", "microphone.wav ends at 0:00:09, before the end of the meeting."]
        );
    }

    #[test]
    fn an_interrupted_recording_gets_its_length_from_the_tracks() {
        let store = store("length");
        let id = meeting(&store, State::Recording, &["system.wav", "microphone.wav"]);
        track(&store, &id, "system.wav", 9.5);
        track(&store, &id, CALLS, 9.5);
        store.recover().unwrap();
        track(&store, &id, "microphone.wav", 10.0);
        store.check_tracks(&id).unwrap();
        let found = store.load(&id).unwrap();
        assert_eq!((found.seconds, found.warnings.len()), (10.0, 1));
        assert_eq!(found.audio, ["system.wav", "microphone.wav", CALLS]);
    }

    #[test]
    fn deleting_audio_keeps_the_text_and_the_files_of_others() {
        let store = store("delete");
        let id = meeting(&store, State::Done, &["system.wav", CALLS, "microphone.wav"]);
        let dir = store.dir(&id).unwrap();
        for name in
            ["system.wav", "microphone.wav", "listen.ogg", "listen.part", "import.part", "import.mp3", TRANSCRIPT]
        {
            fs::write(dir.join(name), b"x").unwrap();
        }
        store.delete_audio(&id).unwrap();
        let mut left: Vec<_> =
            fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["import.mp3", "meeting.json", "transcript.json"]);
        let found = store.load(&id).unwrap();
        assert!(!found.has_audio && !found.has_source && found.has_text);
        // The same when the end of the recording could not be stored.
        store.update(&id, |m| (m.state, m.audio) = (State::Recording, vec![])).unwrap();
        fs::write(dir.join(CALLS), b"x").unwrap();
        store.delete_audio(&id).unwrap();
        assert!(!dir.join(CALLS).exists());
        store.delete(&id).unwrap();
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn a_copy_that_could_not_be_deleted_can_be_deleted_later() {
        let store = store("copy");
        let id = meeting(&store, State::Done, &["system.wav"]);
        fs::write(store.dir(&id).unwrap().join(LISTEN), b"x").unwrap();
        let found = store.load(&id).unwrap();
        assert_eq!((found.has_source, found.has_audio), (false, true));
    }

    #[test]
    fn changes_made_at_the_same_time_are_all_kept() {
        let store = store("together");
        let id = store.create("x").unwrap().id;
        std::thread::scope(|scope| {
            for n in 0..8 {
                let (store, id) = (&store, &id);
                scope.spawn(move || {
                    for k in 0..10 {
                        store.update(id, |m| m.warnings.push(format!("{n}-{k}"))).unwrap();
                    }
                });
            }
        });
        assert_eq!(store.load(&id).unwrap().warnings.len(), 80);
    }

    #[test]
    fn a_name_follows_the_voice_and_not_the_number() {
        let old = text(
            "a",
            &[
                ("1", 0.0, 10.0),
                ("2", 10.0, 20.0),
                ("3", 20.0, 24.0),
                ("me", 30.0, 31.0),
                ("4", 40.0, 41.0),
                ("?", 50.0, 60.0),
            ],
            &[("1", "Anna"), ("2", "Boris"), ("3", "Vera"), ("4", "Gleb"), ("me", "Vitaly"), ("?", "Dina")],
        );
        let new = text(
            "b",
            &[
                ("me", 0.0, 10.0),
                ("2", 0.0, 8.0),
                ("1", 10.0, 20.0),
                ("1", 20.0, 24.0),
                ("3", 40.0, 50.0),
                ("?", 70.0, 80.0),
            ],
            &[],
        );
        let carried = carry_names(&old, &new);
        assert_eq!(carried, text("", &[], &[("1", "Boris"), ("2", "Anna"), ("me", "Vitaly")]).names);
    }

    #[test]
    fn only_a_whole_text_of_this_run_replaces_the_old_one() {
        let store = store("publish");
        let id = store.create("x").unwrap().id;
        put(&store, &id, TRANSCRIPT, &text("old", &[("1", 0.0, 9.0)], &[("1", "Anna")]));
        assert!(store.publish(&id, "new").is_err());
        for wrong in [
            text("other", &[("1", 0.0, 9.0)], &[]),
            text("new", &[("1", 5.0, 4.0)], &[]),
            text("new", &[("1", 5.0, 6.0), ("1", 1.0, 2.0)], &[]),
            text("new", &[("1", 0.0, 9000.0)], &[]),
            text("new", &[("1", 4000.5, 4000.8)], &[]),
        ] {
            put(&store, &id, NEW_TRANSCRIPT, &wrong);
            assert!(store.publish(&id, "new").is_err());
            assert_eq!(store.transcript(&id).unwrap().unwrap().run, "old");
        }
        put(&store, &id, NEW_TRANSCRIPT, &text("new", &[("2", 0.0, 9.0)], &[]));
        store.publish(&id, "new").unwrap();
        let found = store.transcript(&id).unwrap().unwrap();
        assert_eq!((found.run.as_str(), found.names["2"].as_str()), ("new", "Anna"));
        assert!(store.name_speaker(&id, "old", "2", "Boris").is_err());
        store.name_speaker(&id, "new", "2", "").unwrap();
        assert!(store.transcript(&id).unwrap().unwrap().names.is_empty());
    }

    #[test]
    fn markdown_uses_the_names_the_user_gave() {
        let store = store("markdown");
        let id = store.create("Weekly").unwrap().id;
        store.update(&id, |m| m.warnings.push("Microphone is missing.".into())).unwrap();
        let turns = [("1", 3.2, 4.0), ("2", 3661.0, 3662.0), ("me", 3700.0, 3701.0)];
        let echo = text("a", &[("me", 1.0, 2.0)], &[]).turns;
        put(&store, &id, TRANSCRIPT, &Transcript { echo, ..text("a", &turns, &[("1", "Anna")]) });
        let found = store.markdown(&id).unwrap();
        assert!(found.starts_with("# Weekly\n"));
        for part in [
            "> Microphone is missing.",
            "**Anna** (0:00:03)  \nsays 1",
            "**Speaker 2** (1:01:01)  \nsays 2",
            "**Me** (1:01:40)  \nsays me\n\n## Repeated from the loudspeakers\n\n**Me** (0:00:01)  \nsays me",
        ] {
            assert!(found.contains(part), "{part}");
        }
    }

    #[test]
    fn a_damaged_meeting_is_listed_with_the_reason() {
        let store = store("damaged");
        let id = store.create("x").unwrap().id;
        fs::write(store.dir(&id).unwrap().join("meeting.json"), b"{").unwrap();
        let list = store.list().unwrap();
        assert_eq!(list[0].state, State::Failed);
        assert!(list[0].note.contains("meeting.json"));
    }
}
