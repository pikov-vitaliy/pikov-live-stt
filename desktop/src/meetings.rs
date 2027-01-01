//! Meetings on disk: one folder each, with `meeting.json`, the tracks and the
//! transcript. Nothing here is ever removed without the user's command.

use crate::minutes::{MINUTES, Minutes, with_names};
use crate::track;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// This track exists only if Windows sends calls to a device of their own.
pub const CALLS: &str = "calls.wav";
pub const MICROPHONE: &str = "microphone.wav";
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
    /// Empty means no folder.
    #[serde(default)]
    pub folder: String,
    /// What the user wrote. `note` above belongs to the program.
    #[serde(default)]
    pub notes: String,
    /// When the meeting was moved to the trash; empty means it is not there.
    #[serde(default)]
    pub deleted: String,
    /// The text can be made again.
    #[serde(skip_deserializing)]
    pub has_source: bool,
    /// There is sound to delete.
    #[serde(skip_deserializing)]
    pub has_audio: bool,
    /// The copy made for listening is ready.
    #[serde(skip_deserializing)]
    pub has_listen: bool,
    #[serde(skip_deserializing)]
    pub has_text: bool,
    /// `meeting.json` cannot be read, so nothing can be changed here.
    #[serde(skip_deserializing)]
    pub damaged: bool,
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
    /// The user changed the words or the speakers of this text.
    #[serde(default)]
    pub edited: bool,
}

/// A change of one turn.
pub enum Edit {
    Text(String),
    Speaker(String),
    Remove,
}

/// A text that was replaced and can be brought back.
#[derive(Debug, Serialize)]
pub struct Earlier {
    pub name: String,
    pub model: String,
    pub edited: bool,
}

/// Names the exact text the user looked at, so that a change made for it never
/// lands in another one.
pub fn version(bytes: &[u8]) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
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
    /// Grows with every change, so the window knows when to read the list again.
    revision: AtomicU64,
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
        Ok(Self { root, changing: Mutex::default(), revision: AtomicU64::new(1) })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    /// Changes whenever the text or the minutes do, and costs no reading of them.
    pub fn stamp(&self, id: &str) -> String {
        let of = |name| {
            let found = self.dir(id).and_then(|dir| fs::metadata(dir.join(name)));
            found.and_then(|m| Ok(format!("{:?} {}", m.modified()?, m.len()))).unwrap_or_default()
        };
        format!("{} {}", of(TRANSCRIPT), of(MINUTES))
    }

    pub(crate) fn alone(&self) -> MutexGuard<'_, ()> {
        self.changing.lock().unwrap()
    }

    /// Something the list shows has changed without a change on disk.
    pub fn announce(&self) {
        self.changed();
    }

    pub(crate) fn changed(&self) {
        self.revision.fetch_add(1, Ordering::SeqCst);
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
        let now = jiff::Zoned::now();
        let stamp = now.strftime("%Y%m%d-%H%M%S").to_string();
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
            "" => now.strftime("Meeting %Y-%m-%d %H:%M").to_string(),
            given => given.to_string(),
        };
        let meeting = Meeting { id, title, started: moment(&now), ..Meeting::default() };
        self.save(&meeting)?;
        Ok(meeting)
    }

    fn save(&self, meeting: &Meeting) -> io::Result<()> {
        write_whole(&self.dir(&meeting.id)?.join("meeting.json"), &serde_json::to_vec_pretty(meeting)?)?;
        self.changed();
        Ok(())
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
        meeting.has_listen = dir.join(LISTEN).exists();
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
                damaged: true,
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
            let unfinished =
                matches!(meeting.state, State::Recording | State::Importing | State::Queued | State::Processing);
            let result = match meeting.state {
                // What is in the trash stays as it is until the user takes it out.
                _ if unfinished && !meeting.deleted.is_empty() => self.update(&meeting.id, |m| {
                    m.state = if m.has_text { State::Done } else { State::Recorded };
                }),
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
                _ => self.changed(),
            }
        }
        Ok(())
    }

    /// Remove a meeting that is in the trash. One that was taken out in the
    /// meantime stays. A damaged one cannot be marked and goes at once.
    pub fn purge(&self, id: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        match self.load(id) {
            Ok(meeting) if meeting.deleted.is_empty() => {
                return Err(io::Error::other("this meeting is not in the trash"));
            }
            Err(error) if error.kind() != io::ErrorKind::InvalidData => return Err(error),
            _ => {}
        }
        self.remove(id)
    }

    /// Drop a folder made for an import that did not succeed.
    pub fn discard(&self, id: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        self.remove(id)
    }

    fn remove(&self, id: &str) -> io::Result<()> {
        let removed = fs::remove_dir_all(self.dir(id)?);
        self.changed();
        removed
    }

    pub fn transcript(&self, id: &str) -> io::Result<Option<Transcript>> {
        read_json(&self.dir(id)?.join(TRANSCRIPT))
    }

    /// Take over the text of this run. Text and names change in one step.
    pub fn publish(&self, id: &str, run: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let dir = self.dir(id)?;
        let wrong = |reason: String| io::Error::new(io::ErrorKind::InvalidData, reason);
        let mut new = read_json(&dir.join(NEW_TRANSCRIPT))?
            .filter(|new: &Transcript| new.run == run)
            .ok_or_else(|| wrong("recognition finished without a transcript".into()))?;
        new.check().map_err(wrong)?;
        let path = dir.join(TRANSCRIPT);
        keep_earlier(&dir, TRANSCRIPT)?;
        if let Some(minutes) = with_names(&dir)? {
            write_whole(&dir.join(MINUTES), &minutes)?;
        }
        match read_json(&path) {
            Ok(Some(old)) => new.names = carry_names(&old, &new),
            Ok(None) => {}
            // A damaged older text must not prevent keeping the new one. One that
            // cannot be read right now still holds the names.
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {}
            Err(error) => return Err(error),
        }
        write_whole(&path, &serde_json::to_vec_pretty(&new)?)?;
        self.changed();
        // The text is in place. A file left here belongs to no later run.
        let _ = fs::remove_file(dir.join(NEW_TRANSCRIPT));
        Ok(())
    }

    /// Change the text the user looked at, and no other one.
    fn rewrite(
        &self,
        id: &str,
        version_seen: &str,
        change: impl FnOnce(&mut Transcript) -> Result<(), String>,
    ) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let path = self.dir(id)?.join(TRANSCRIPT);
        let mut transcript: Transcript = read_json(&path)?.ok_or_else(no_transcript)?;
        if version(&fs::read(&path)?) != version_seen {
            return Err(io::Error::other("the text has changed; look at it again"));
        }
        let edited = transcript.edited;
        change(&mut transcript).map_err(io::Error::other)?;
        if transcript.edited && !edited {
            keep_earlier(&self.dir(id)?, TRANSCRIPT)?;
        }
        write_whole(&path, &serde_json::to_vec_pretty(&transcript)?)?;
        self.changed();
        Ok(())
    }

    /// An empty name brings the number back.
    pub fn name_speaker(&self, id: &str, version: &str, speaker: &str, name: &str) -> io::Result<()> {
        self.rewrite(id, version, |transcript| {
            if name.is_empty() {
                transcript.names.remove(speaker);
            } else {
                transcript.names.insert(speaker.to_string(), name.to_string());
            }
            Ok(())
        })
    }

    pub fn edit(&self, id: &str, version: &str, index: usize, edit: Edit) -> io::Result<()> {
        self.rewrite(id, version, |transcript| {
            // A name stays when the last turn of its speaker is gone.
            let used = transcript.turns.iter().map(|t| &t.speaker).chain(transcript.names.keys());
            let highest = used.filter_map(|s| s.parse::<u32>().ok()).max().unwrap_or(0);
            let turn = transcript.turns.get_mut(index).ok_or("there is no such turn")?;
            match edit {
                Edit::Text(text) if text.trim().is_empty() => return Err("the text is empty".into()),
                Edit::Text(text) => turn.text = text.trim().to_string(),
                Edit::Speaker(who) if who == "new" => turn.speaker = (highest + 1).to_string(),
                Edit::Speaker(who) => {
                    if who != "me" && who != "?" && !who.parse().is_ok_and(|n: u32| n > 0 && n <= highest) {
                        return Err(format!("there is no speaker {who}"));
                    }
                    turn.speaker = who;
                }
                Edit::Remove => {
                    transcript.turns.remove(index);
                }
            }
            transcript.edited = true;
            Ok(())
        })
    }

    /// Texts and minutes that were replaced, newest first.
    pub fn earlier(&self, id: &str) -> io::Result<Vec<Earlier>> {
        let dir = self.dir(id)?;
        let mut found = Vec::new();
        // A damaged one is left where it is; the others can still be used.
        for name in earlier_names(&dir, TRANSCRIPT)?.into_iter().rev() {
            if let Ok(Some(Transcript { model, edited, .. })) = read_json(&dir.join(&name)) {
                found.push(Earlier { name, model, edited });
            }
        }
        for name in earlier_names(&dir, MINUTES)?.into_iter().rev() {
            if let Ok(Some(Minutes { model, edited, .. })) = read_json(&dir.join(&name)) {
                found.push(Earlier { name, model, edited });
            }
        }
        Ok(found)
    }

    /// Bring an earlier text or earlier minutes back. The present ones are kept as well.
    pub fn bring_back(&self, id: &str, version_seen: &str, name: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let dir = self.dir(id)?;
        let mut file = None;
        for kind in [TRANSCRIPT, MINUTES] {
            if earlier_names(&dir, kind)?.iter().any(|known| known == name) {
                file = Some(kind);
            }
        }
        let file = file.ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "there is no such text"))?;
        let path = dir.join(file);
        // The present text may be damaged or gone: that is when this is needed most.
        let present = match fs::read(&path) {
            Ok(bytes) => version(&bytes),
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error),
        };
        if present != version_seen {
            return Err(io::Error::other("the text has changed; look at it again"));
        }
        let mut bytes = fs::read(dir.join(name))?;
        if file == MINUTES {
            serde_json::from_slice::<Minutes>(&bytes)?;
        } else {
            let mut text: Transcript = serde_json::from_slice(&bytes)?;
            if let Some(minutes) = with_names(&dir)? {
                write_whole(&dir.join(MINUTES), &minutes)?;
            }
            // In another edition of the same text the speakers are the same people.
            let now = read_json::<Transcript>(&path).ok().flatten().filter(|now| now.run == text.run);
            if let Some(now) = now.filter(|now| now.names != text.names) {
                text.names = now.names;
                bytes = serde_json::to_vec_pretty(&text)?;
            }
        }
        keep_earlier(&dir, file)?;
        write_whole(&path, &bytes)?;
        self.changed();
        Ok(())
    }

    /// Notes replace only the ones the user saw.
    pub fn write_notes(&self, id: &str, was: &str, notes: &str) -> io::Result<()> {
        let _alone = self.changing.lock().unwrap();
        let mut meeting = self.load(id)?;
        // The answer to the first attempt may have been lost.
        if meeting.notes == notes {
            return Ok(());
        }
        if meeting.notes != was {
            return Err(io::Error::other("the notes were changed elsewhere; copy yours and open the meeting again"));
        }
        meeting.notes = notes.to_string();
        self.save(&meeting)
    }
}

/// How the names of replaced files begin.
fn prefix(file: &str) -> &'static str {
    if file == MINUTES { "minutes-" } else { "text-" }
}

/// Names of the replaced texts or minutes, oldest first.
fn earlier_names(dir: &Path, file: &str) -> io::Result<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name().to_string_lossy().into_owned();
        if name.starts_with(prefix(file)) && name.ends_with(".json") {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// Put the present text or minutes aside before something replaces them.
pub(crate) fn keep_earlier(dir: &Path, file: &str) -> io::Result<()> {
    let mut bytes = match fs::read(dir.join(file)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    };
    if file == MINUTES
        && let Some(named) = with_names(dir)?
    {
        bytes = named;
    }
    let names = earlier_names(dir, file)?;
    for name in &names {
        if fs::read(dir.join(name))? == bytes {
            return Ok(());
        }
    }
    let stamp = jiff::Zoned::now().strftime("%Y%m%d-%H%M%S").to_string();
    let begin = prefix(file);
    let name = (0..).map(|n| format!("{begin}{stamp}-{n:03}.json")).find(|name| !names.contains(name)).unwrap();
    write_whole(&dir.join(name), &bytes)
}

/// 2027-01-31T10:00:00+01:00
pub fn moment(time: &jiff::Zoned) -> String {
    time.strftime("%Y-%m-%dT%H:%M:%S%:z").to_string()
}

fn no_transcript() -> io::Error {
    io::Error::new(io::ErrorKind::NotFound, "this meeting has no transcript yet")
}

/// None if there is no such file; one that cannot be read is an error.
pub(crate) fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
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

pub fn default_name(speaker: &str, russian: bool) -> String {
    match (speaker, russian) {
        ("me", false) => "Me".to_string(),
        ("me", true) => "Я".to_string(),
        ("?", false) => "Unknown speaker".to_string(),
        ("?", true) => "Неизвестный".to_string(),
        (number, false) => format!("Speaker {number}"),
        (number, true) => format!("Говорящий {number}"),
    }
}

pub fn clock(seconds: f64) -> String {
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
            edited: false,
        }
    }

    fn seen(store: &Store, id: &str) -> String {
        version(&fs::read(store.dir(id).unwrap().join(TRANSCRIPT)).unwrap())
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
        assert!(store.purge(&id).is_err());
        store.update(&id, |m| m.deleted = "now".into()).unwrap();
        store.purge(&id).unwrap();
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
        let shown = seen(&store, &id);
        store.name_speaker(&id, &shown, "2", "").unwrap();
        assert!(store.transcript(&id).unwrap().unwrap().names.is_empty());
        assert!(store.name_speaker(&id, &shown, "2", "Boris").is_err());
        // The replaced text is still there.
        let earlier = store.earlier(&id).unwrap();
        assert_eq!(earlier.len(), 1);
        store.bring_back(&id, &seen(&store, &id), &earlier[0].name).unwrap();
        let back = store.transcript(&id).unwrap().unwrap();
        assert_eq!((back.run.as_str(), back.names["1"].as_str()), ("old", "Anna"));
        assert_eq!(store.earlier(&id).unwrap().len(), 2);
        store.bring_back(&id, &seen(&store, &id), &store.earlier(&id).unwrap()[0].name).unwrap();
        assert_eq!(
            (store.transcript(&id).unwrap().unwrap().run.as_str(), store.earlier(&id).unwrap().len()),
            ("new", 2)
        );
        assert!(store.bring_back(&id, &seen(&store, &id), "../meeting.json").is_err());
        put(&store, &id, NEW_TRANSCRIPT, &text("half", &[("1", 0.0, 9.0)], &[]));
        assert!(store.bring_back(&id, &seen(&store, &id), NEW_TRANSCRIPT).is_err());
        // A damaged text and a lost one do not stand in the way.
        let name = store.earlier(&id).unwrap()[0].name.clone();
        fs::write(store.dir(&id).unwrap().join(TRANSCRIPT), b"{").unwrap();
        store.bring_back(&id, &seen(&store, &id), &name).unwrap();
        fs::remove_file(store.dir(&id).unwrap().join(TRANSCRIPT)).unwrap();
        assert!(store.bring_back(&id, "x", &name).is_err());
        store.bring_back(&id, "", &name).unwrap();
        assert!(store.transcript(&id).unwrap().is_some());
    }

    #[test]
    fn a_correction_reaches_only_the_text_it_was_made_for() {
        let store = store("edit");
        let id = store.create("x").unwrap().id;
        put(&store, &id, TRANSCRIPT, &text("a", &[("1", 0.0, 1.0), ("1", 1.0, 2.0), ("2", 2.0, 3.0)], &[]));
        let shown = seen(&store, &id);
        // Both turns say the same, so only the version tells them apart.
        store.edit(&id, &shown, 0, Edit::Remove).unwrap();
        assert!(store.edit(&id, &shown, 0, Edit::Remove).is_err());
        let turns = |store: &Store| store.transcript(&id).unwrap().unwrap().turns;
        assert_eq!(turns(&store).iter().map(|t| t.start).collect::<Vec<_>>(), [1.0, 2.0]);
        let change = |index, edit| store.edit(&id, &seen(&store, &id), index, edit);
        change(0, Edit::Text(" first\nsecond ".into())).unwrap();
        change(0, Edit::Speaker("new".into())).unwrap();
        change(1, Edit::Speaker("me".into())).unwrap();
        for wrong in ["", "0", "9", "Anna"] {
            assert!(change(0, Edit::Speaker(wrong.into())).is_err(), "{wrong}");
        }
        assert!(change(0, Edit::Text(" ".into())).is_err());
        assert!(change(2, Edit::Remove).is_err());
        let found = store.transcript(&id).unwrap().unwrap();
        assert!(found.edited);
        assert_eq!((found.turns[0].speaker.as_str(), found.turns[0].text.as_str()), ("3", "first\nsecond"));
        assert_eq!(found.turns[1].speaker, "me");
        store.name_speaker(&id, &seen(&store, &id), "3", "Anna").unwrap();
        store.edit(&id, &seen(&store, &id), 0, Edit::Speaker("1".into())).unwrap();
        store.edit(&id, &seen(&store, &id), 0, Edit::Speaker("new".into())).unwrap();
        assert_eq!(store.transcript(&id).unwrap().unwrap().turns[0].speaker, "4", "a new voice without the old name");
        // Only the text before the first correction was put aside.
        let earlier = store.earlier(&id).unwrap();
        assert_eq!(earlier.iter().map(|e| e.edited).collect::<Vec<_>>(), [false]);
        // A new run puts the corrected one aside as well.
        put(&store, &id, NEW_TRANSCRIPT, &text("b", &[("1", 0.0, 9.0)], &[]));
        store.publish(&id, "b").unwrap();
        assert_eq!(store.earlier(&id).unwrap().iter().map(|e| e.edited).collect::<Vec<_>>(), [true, false]);
        assert!(!store.transcript(&id).unwrap().unwrap().edited);
    }

    #[test]
    fn notes_do_not_overwrite_newer_ones() {
        let store = store("notes");
        let id = store.create("x").unwrap().id;
        store.write_notes(&id, "", "one\n").unwrap();
        assert!(store.write_notes(&id, "", "two").is_err());
        store.write_notes(&id, "one\n", "two").unwrap();
        store.write_notes(&id, "one\n", "two").unwrap();
        assert_eq!(store.load(&id).unwrap().notes, "two");
    }

    #[test]
    fn the_trash_is_never_transcribed_and_never_lost_by_mistake() {
        let store = store("trash");
        let id = meeting(&store, State::Processing, &["system.wav"]);
        put(&store, &id, TRANSCRIPT, &text("a", &[("1", 0.0, 1.0)], &[]));
        assert!(store.purge(&id).is_err());
        store.update(&id, |m| m.deleted = "now".into()).unwrap();
        for _ in 0..2 {
            assert!(store.recover().unwrap().is_empty());
        }
        assert_eq!(store.load(&id).unwrap().state, State::Done);
        // Taken out before the trash was emptied.
        store.update(&id, |m| m.deleted.clear()).unwrap();
        assert!(store.purge(&id).is_err());
        assert!(store.transcript(&id).unwrap().is_some());
        fs::write(store.dir(&id).unwrap().join("meeting.json"), b"{").unwrap();
        store.purge(&id).unwrap();
        assert!(store.purge(&id).is_err());
    }

    #[test]
    fn meetings_made_by_the_first_version_still_open() {
        let store = store("old");
        let id = store.create("x").unwrap().id;
        let dir = store.dir(&id).unwrap();
        fs::write(dir.join("meeting.json"), br#"{"id":"x","title":"Old","started":"2027-01-01T01:02:03+01:00","seconds":5.0,"state":"done","note":"","warnings":[],"audio":["system.wav"],"has_source":true,"has_audio":true,"has_text":true}"#).unwrap();
        fs::write(dir.join(TRANSCRIPT), br#"{"run":"1","model":"m","language":"ru","seconds":5.0,"turns":[{"speaker":"1","start":0.0,"end":1.0,"text":"a"}]}"#).unwrap();
        let found = store.load(&id).unwrap();
        assert_eq!(
            (found.title.as_str(), found.folder.as_str(), found.deleted.as_str(), found.has_source),
            ("Old", "", "", false)
        );
        store.edit(&id, &seen(&store, &id), 0, Edit::Text("b".into())).unwrap();
    }

    #[test]
    fn every_change_is_announced() {
        let store = store("revision");
        let id = meeting(&store, State::Done, &["system.wav"]);
        put(&store, &id, TRANSCRIPT, &text("a", &[("1", 0.0, 1.0)], &[]));
        let mut last = store.revision();
        let mut moved = |store: &Store| {
            let moved = store.revision() > last;
            last = store.revision();
            moved
        };
        store.name_speaker(&id, &seen(&store, &id), "1", "Anna").unwrap();
        assert!(moved(&store));
        store.delete_audio(&id).unwrap();
        assert!(moved(&store));
        store.update(&id, |m| m.deleted = "now".into()).unwrap();
        assert!(moved(&store));
        store.purge(&id).unwrap();
        assert!(moved(&store));
    }

    #[test]
    fn a_damaged_meeting_is_listed_with_the_reason() {
        let store = store("damaged");
        let id = store.create("x").unwrap().id;
        fs::write(store.dir(&id).unwrap().join("meeting.json"), b"{").unwrap();
        let list = store.list().unwrap();
        assert_eq!(list[0].state, State::Failed);
        assert!(list[0].damaged && list[0].note.contains("meeting.json"));
    }
}
