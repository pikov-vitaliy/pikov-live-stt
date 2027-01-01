//! Ties the recorder, the meetings and the recognition process together.

use crate::capture::{Recorded, Recorder, Side};
use crate::meetings::{CALLS, KINDS, MICROPHONE, Meeting, State, Store};
use crate::model::{Group, Model};
use crate::tab::{Door, Feed, Gate, new_key};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::error::Error;
use std::io::{BufRead, BufReader, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

pub type Res<T> = Result<T, Box<dyn Error>>;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Python with onnx-asr for GigaAM or faster-whisper for Whisper models.
    pub python: PathBuf,
    /// Python with transformers and PyTorch, for telling speakers apart.
    pub speakers_python: PathBuf,
    /// Hugging Face cache that holds the speaker model; empty means the usual one.
    pub speakers_cache: PathBuf,
    /// A file without it was written when the only model was v3.
    #[serde(default = "first_model")]
    pub model: String,
    /// Where the model lies; empty means the Hugging Face cache.
    pub model_folder: PathBuf,
    pub language: String,
    /// Names and terms to expect. Whisper models only.
    pub vocabulary: String,
    pub meetings: PathBuf,
    /// Show the text while the meeting is being recorded.
    pub live: bool,
    /// Language model server for the minutes: Ollama, or any other with the
    /// OpenAI API if the address ends in /v1.
    /// The defaults mean the model that the program downloads and runs itself.
    pub minutes_server: String,
    pub minutes_model: String,
    /// Draw up the minutes of every meeting as soon as its text is ready.
    pub minutes_at_once: bool,
    /// The user has agreed to the download of the model for the minutes.
    pub minutes_download: bool,
    /// Where the Chrome extension finds the program. The same number stands in the extension.
    pub extension_port: u16,
    /// Let the extension in from other computers of the network, at the next port
    /// and with the key. The sound travels there without encryption.
    pub extension_network: bool,
    pub extension_key: String,
}

fn first_model() -> String {
    "gigaam-v3".into()
}

/// What the Settings of the window change. The rest of the file is for editing by hand.
#[derive(Clone, Copy, Serialize)]
pub struct Choices {
    live: bool,
    minutes_at_once: bool,
    minutes_download: bool,
    extension_network: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            python: "python".into(),
            speakers_python: "python".into(),
            speakers_cache: PathBuf::new(),
            model: "gigaam-v4".into(),
            model_folder: PathBuf::new(),
            language: "ru".into(),
            vocabulary: String::new(),
            meetings: data_dir().join("meetings"),
            live: true,
            minutes_server: "http://127.0.0.1:11434".into(),
            minutes_model: "gemma4:12b-it-qat".into(),
            minutes_at_once: false,
            minutes_download: false,
            extension_port: 47610,
            extension_network: false,
            extension_key: String::new(),
        }
    }
}

/// Write one setting. What else the file holds stays as it is.
fn save(name: &str, value: Value) -> Res<()> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap();
    let path = data_dir().join("settings.json");
    let mut file: Value = serde_json::from_slice(&std::fs::read(&path)?)?;
    file[name] = value;
    Ok(crate::meetings::write_whole(&path, &serde_json::to_vec_pretty(&file)?)?)
}

pub fn data_dir() -> PathBuf {
    std::env::var_os("LIVE_STT_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("Pikov LiveSTT"))
}

impl Settings {
    /// Settings from disk, or defaults written there for the user to edit.
    pub fn load(dir: &Path) -> Res<Self> {
        let path = dir.join("settings.json");
        match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()).into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let settings = Self::default();
                crate::meetings::write_whole(&path, &serde_json::to_vec_pretty(&settings)?)?;
                Ok(settings)
            }
            Err(error) => Err(format!("{}: {error}", path.display()).into()),
        }
    }
}

/// The texts of meetings as they were heard while being recorded. They are only
/// shown: the transcripts are made from the whole sound afterwards.
#[derive(Default)]
struct Live {
    /// Grows with every change.
    version: u64,
    drafts: Vec<Draft>,
}

#[derive(Default)]
struct Draft {
    id: String,
    turns: Vec<Value>,
    /// Words that may still change, for "them" and for "me".
    soon: Value,
    /// Why there is no text.
    problem: Option<String>,
    /// Why the speakers are not told apart.
    voices: Value,
    /// The recording goes on and the engine is wanted.
    on: bool,
    /// The engine ends when this is dropped: its standard input closes.
    engine: Option<ChildStdin>,
}

impl Live {
    /// The draft of a meeting, to be changed.
    fn of(&mut self, id: &str) -> Option<&mut Draft> {
        self.version += 1;
        self.drafts.iter_mut().find(|draft| draft.id == id)
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Job {
    Text,
    Minutes,
}

#[derive(Default)]
pub struct Work {
    recording: Option<(String, Recorder)>,
    /// Meetings whose files are still being completed: a stop or a copy.
    held: BTreeSet<String>,
    /// Length and warnings of recordings, until they are stored.
    finished: BTreeMap<String, Recorded>,
    pub queue: VecDeque<(String, Job)>,
    /// Meeting in work, the stage and progress from 0 to 1.
    current: Option<(String, String, f64)>,
    /// It is minutes that are in work.
    pub minutes: bool,
    /// Why there are no new minutes. The meeting itself is fine, so this is not
    /// its state; after a restart the user simply asks again.
    no_minutes: BTreeMap<String, String>,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetDiskFreeSpaceExW(folder: *const u16, free: *mut u64, total: *mut u64, all: *mut u64) -> i32;
}

/// Free bytes on the disk of this folder, nothing if Windows does not tell.
fn free_space(folder: &Path) -> Option<u64> {
    let mut free = 0;
    let none = std::ptr::null_mut();
    let folder = windows_core::HSTRING::from(folder);
    (unsafe { GetDiskFreeSpaceExW(folder.as_ptr(), &mut free, none, none) } != 0).then_some(free)
}

/// What the icon near the clock shows of a recording. Pairs: the computer, the microphone.
#[derive(Clone)]
pub struct Capturing {
    pub id: String,
    pub seconds: f64,
    pub paused: bool,
    pub on: [bool; 2],
    /// A browser tab, recorded through the extension.
    pub tab: bool,
    /// Seconds since the last sound, nothing if there was none yet.
    pub silent: [Option<f64>; 2],
    /// The computer, the communications device and the microphone do not work.
    pub broken: [bool; 3],
}

/// The recorder of this meeting: a late request must not change the next recording.
fn running<'a>(work: &'a Work, id: &str) -> Res<&'a Recorder> {
    let recording = work.recording.as_ref().filter(|(running, _)| running == id);
    recording.map(|(_, recorder)| recorder).ok_or_else(|| "this meeting is not being recorded".into())
}

/// Start a helper program. It ends at the latest together with this one.
pub fn spawn(command: &mut Command) -> Res<(Child, Group)> {
    let mut child = command.spawn().map_err(|e| format!("cannot start {}: {e}", command.get_program().display()))?;
    match Group::of(&child) {
        Ok(group) => Ok((child, group)),
        Err(error) => {
            let _ = child.kill();
            Err(error.into())
        }
    }
}

pub fn collect(mut errors: ChildStderr) -> JoinHandle<String> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = errors.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    })
}

/// Where Python says what went wrong.
pub fn last_line(errors: &str) -> &str {
    errors.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("no message")
}

/// Names one run of the engine, so that only its own result is taken over.
fn new_run() -> Res<String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(u64::from_le_bytes(bytes).to_string())
}

fn unfinished(meeting: &Meeting) -> bool {
    matches!(meeting.state, State::Recording | State::Importing | State::Queued | State::Processing)
}

pub struct App {
    pub store: Store,
    settings: Settings,
    engine: PathBuf,
    pub work: Mutex<Work>,
    wake: Condvar,
    live: Mutex<Live>,
    choices: Mutex<Choices>,
    pub model: Mutex<Model>,
    /// Turning the minutes on and off and deleting the model, one after another.
    pub switching: Mutex<()>,
    extension: Mutex<Extension>,
}

/// The ways in for the Chrome extension, and why one of them is closed.
#[derive(Default)]
struct Extension {
    door: Option<Arc<Door>>,
    here: Option<Gate>,
    problem: Option<String>,
    network: Option<Gate>,
    network_problem: Option<String>,
    key: String,
    /// Where other computers find this one.
    addresses: Vec<String>,
}

impl App {
    pub fn new(settings: Settings, engine: PathBuf) -> Res<Arc<Self>> {
        let store = Store::open(settings.meetings.clone())?;
        let queue = store.recover()?.into_iter().map(|id| (id, Job::Text)).collect();
        let app = Arc::new(Self {
            store,
            choices: Mutex::new(Choices {
                live: settings.live,
                minutes_at_once: settings.minutes_at_once,
                minutes_download: settings.minutes_download,
                extension_network: settings.extension_network,
            }),
            model: Mutex::default(),
            switching: Mutex::default(),
            extension: Mutex::new(Extension { key: settings.extension_key.clone(), ..Extension::default() }),
            settings,
            engine,
            work: Mutex::new(Work { queue, ..Work::default() }),
            wake: Condvar::new(),
            live: Mutex::default(),
        });
        let worker = app.clone();
        std::thread::spawn(move || worker.work_through());
        if app.choices().minutes_download
            && let Err(error) = app.get_model(None)
        {
            eprintln!("{error}");
        }
        Ok(app)
    }

    /// Let the Chrome extension in. Without it the program works as usual.
    pub fn open_to_extension(self: &Arc<Self>) {
        let extension = &mut *self.extension.lock().unwrap();
        let door = extension.door.insert(Door::new(self));
        match door.open(("127.0.0.1", self.settings.extension_port), None) {
            Ok(gate) => extension.here = Some(gate),
            Err(error) => extension.problem = Some(error.to_string()),
        }
        if self.choices().extension_network
            && let Err(error) = self.open_network(extension)
        {
            extension.network_problem = Some(error.to_string());
        }
    }

    /// Let the extension in from other computers, or no longer.
    pub fn to_network(&self, on: bool) -> Res<()> {
        let extension = &mut *self.extension.lock().unwrap();
        self.choose("extension_network", on)?;
        extension.network = None;
        extension.network_problem = None;
        if on && let Err(error) = self.open_network(extension) {
            extension.network_problem = Some(error.to_string());
        }
        Ok(())
    }

    fn open_network(&self, extension: &mut Extension) -> Res<()> {
        if extension.key.trim().is_empty() {
            let key = new_key()?;
            save("extension_key", key.as_str().into())?;
            extension.key = key;
        }
        let port = self.settings.extension_port.checked_add(1).ok_or("the port is too high")?;
        let door = extension.door.as_ref().ok_or("the program is still starting")?;
        // The address may still be taken by the same switch, turned off a moment ago.
        let mut tries = 0..10;
        let gate = loop {
            match door.open(("0.0.0.0", port), Some(extension.key.clone())) {
                Err(_) if tries.next().is_some() => std::thread::sleep(std::time::Duration::from_millis(100)),
                done => break done?,
            }
        };
        extension.network = Some(gate);
        let name = std::env::var("COMPUTERNAME").unwrap_or_default();
        extension.addresses = std::net::ToSocketAddrs::to_socket_addrs(&(name, port))
            .into_iter()
            .flatten()
            .filter(|at| matches!(at.ip(), std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local()))
            .map(|at| format!("http://{at}"))
            .collect();
        Ok(())
    }

    fn extension_state(&self) -> Value {
        let extension = self.extension.lock().unwrap();
        let network = self.choices().extension_network.then(
            || json!({"problem": extension.network_problem, "addresses": extension.addresses, "key": extension.key}),
        );
        json!({"problem": extension.problem, "network": network})
    }

    /// Show the folder that Chrome loads the extension from.
    pub fn open_extension(&self) -> Res<()> {
        let near = self.engine.with_file_name("chrome-extension");
        let source = self.engine.ancestors().nth(2).map(|root| root.join("chrome-extension"));
        let folder = [Some(near), source].into_iter().flatten().find(|dir| dir.join("manifest.json").is_file());
        Command::new("explorer.exe").arg(folder.ok_or("the extension is missing next to the program")?).spawn()?;
        Ok(())
    }

    pub fn choices(&self) -> Choices {
        *self.choices.lock().unwrap()
    }

    /// Change one setting, now and in the file.
    pub fn choose(&self, name: &str, on: bool) -> Res<()> {
        let mut choices = self.choices.lock().unwrap();
        let choice = match name {
            "live" => &mut choices.live,
            "minutes_at_once" => &mut choices.minutes_at_once,
            "minutes_download" => &mut choices.minutes_download,
            "extension_network" => &mut choices.extension_network,
            _ => return Err("unknown setting".into()),
        };
        save(name, on.into())?;
        *choice = on;
        Ok(())
    }

    /// The minutes are left to the model of this program, not to a server of the user.
    pub fn own_model(&self) -> bool {
        let (ours, usual) = (&self.settings, Settings::default());
        ours.minutes_server == usual.minutes_server && ours.minutes_model == usual.minutes_model
    }

    pub fn status(&self) -> Res<Value> {
        let work = self.work.lock().unwrap();
        let recording = work.recording.as_ref().map(|(id, r)| {
            json!({
                "id": id,
                "seconds": r.seconds(),
                "paused": r.is_paused(),
                "tab": r.is_tab(),
                "system": {"on": r.is_on(Side::Computer), "level": r.system.take_level().max(r.calls.take_level()), "problem": r.system.problem().or(r.calls.problem())},
                "microphone": {"on": r.is_on(Side::Microphone), "level": r.microphone.take_level(), "problem": r.microphone.problem()},
            })
        });
        let current =
            work.current.as_ref().map(|(id, stage, progress)| json!({"id": id, "stage": stage, "progress": progress}));
        let waiting: Vec<_> = work.queue.iter().map(|(id, _)| id).collect();
        Ok(
            json!({"recording": recording, "working": current, "waiting": waiting, "live": self.live.lock().unwrap().version, "revision": self.store.revision(),
                "free": free_space(self.store.root()),
                "settings": self.choices(), "extension": self.extension_state(), "model": self.model_state()}),
        )
    }

    /// Every meeting with its size. Reading the disk takes a while, so the lock
    /// that starts and stops a recording is held only for the doubtful ones.
    pub fn library(&self) -> Res<Value> {
        let revision = self.store.revision();
        let mut meetings = Vec::new();
        for meeting in self.store.list()? {
            let meeting = self.as_it_is(meeting)?;
            let (sound, text, whole) = crate::library::sizes(&self.store, &meeting.id);
            let mut value = json!(meeting);
            value["sound"] = sound.into();
            value["text"] = text.into();
            value["counted"] = whole.into();
            value["stamp"] = self.store.stamp(&meeting.id).into();
            value["no_minutes"] = json!(self.work.lock().unwrap().no_minutes.get(&meeting.id));
            meetings.push(value);
        }
        Ok(json!({"revision": revision, "meetings": meetings, "folder": self.store.root()}))
    }

    /// The meeting with its true state, even if the last one could not be saved.
    pub fn as_it_is(&self, mut meeting: Meeting) -> Res<Meeting> {
        if unfinished(&meeting) {
            let work = self.work.lock().unwrap();
            if self.refuse_if_busy(&work, &meeting.id).is_ok() {
                // Work that ended a moment ago has stored its result by now.
                meeting = self.store.load(&meeting.id)?;
                if unfinished(&meeting) {
                    // Nobody works on it: the last change could not be saved.
                    meeting.state = State::Failed;
                    meeting.note = "The result could not be saved. Check the free space and transcribe again.".into();
                }
            }
        }
        Ok(meeting)
    }

    /// The live text. The window asks for it when the version in the status changes.
    pub fn live(&self, id: &str) -> Value {
        let live = self.live.lock().unwrap();
        let none = Draft::default();
        let draft = live.drafts.iter().find(|draft| draft.id == id).unwrap_or(&none);
        json!({"id": id, "version": live.version, "on": draft.on, "turns": draft.turns, "soon": draft.soon,
            "problem": draft.problem, "voices": draft.voices})
    }

    fn start_live(self: &Arc<Self>, id: &str) {
        {
            let mut live = self.live.lock().unwrap();
            // A draft is shown until the transcript is ready.
            live.drafts.retain(|draft| {
                let there = self.store.dir(&draft.id).is_ok_and(|dir| dir.try_exists().unwrap_or(true));
                there && !self.store.load(&draft.id).is_ok_and(|meeting| meeting.has_text)
            });
            live.drafts.push(Draft { id: id.into(), on: self.choices().live, ..Draft::default() });
            live.version += 1;
        }
        if !self.choices().live {
            return;
        }
        let app = self.clone();
        let own = id.to_string();
        let follow = move || {
            let result = app.follow_live(&own);
            app.live_ended(&own, result);
        };
        // The recording already runs and must not suffer if this fails.
        if let Err(error) = std::thread::Builder::new().spawn(follow) {
            self.live_ended(id, Err(error.into()));
        }
    }

    fn live_ended(&self, id: &str, result: Res<()>) {
        let mut live = self.live.lock().unwrap();
        // An engine that was told to end has nothing to report.
        if let Some(draft) = live.of(id).filter(|draft| draft.on) {
            draft.on = false;
            draft.engine = None;
            draft.soon = Value::Null;
            draft.problem =
                Some(result.err().map_or("it ended before the recording".into(), |error| error.to_string()));
        }
    }

    fn follow_live(&self, id: &str) -> Res<()> {
        let mut command = self.engine("live.py", id)?;
        self.add_models(&mut command).stdin(Stdio::piped());
        let wanted = |input: Option<ChildStdin>| {
            let mut live = self.live.lock().unwrap();
            let draft = live.of(id).filter(|draft| draft.on);
            draft.map(|draft| draft.engine = input).is_some()
        };
        if !wanted(None) {
            return Ok(());
        }
        let (mut child, _group) = spawn(&mut command)?;
        // The recording may have been stopped in the meantime.
        if !wanted(child.stdin.take()) {
            child.kill()?;
            child.wait()?;
            return Ok(());
        }
        let errors = collect(child.stderr.take().unwrap());
        for line in BufReader::new(child.stdout.take().unwrap()).lines() {
            let Ok(event) = serde_json::from_str::<Value>(&line?) else { continue };
            let (Some(from), Some(turns)) = (event["from"].as_u64(), event["turns"].as_array()) else { continue };
            let mut live = self.live.lock().unwrap();
            let Some(draft) = live.of(id).filter(|draft| draft.on) else { break };
            draft.turns.truncate(from as usize);
            draft.turns.extend(turns.iter().cloned());
            draft.soon = event["soon"].clone();
            draft.voices = event["voices"].clone();
        }
        let status = child.wait()?;
        if status.success() { Ok(()) } else { Err(last_line(&errors.join().unwrap_or_default()).into()) }
    }

    /// Show the files of the meetings in Explorer.
    pub fn open_folder(&self) -> Res<()> {
        Command::new("explorer.exe").arg(self.store.root()).spawn()?;
        Ok(())
    }

    /// `on`: the computer sound, the microphone. Both can be switched later.
    pub fn start(self: &Arc<Self>, title: &str, on: [bool; 2]) -> Res<Meeting> {
        self.begin(title, on, |dir| Recorder::start(dir, on))
    }

    /// Record a tab: the sound comes into the feed.
    pub fn start_tab(self: &Arc<Self>, title: &str, on: [bool; 2]) -> Res<(Meeting, Arc<Feed>)> {
        let mut feed = None;
        let meeting =
            self.begin(title, on, |dir| Recorder::of_tab(feed.insert(Arc::new(Feed::new(dir, on))).clone()))?;
        Ok((meeting, feed.expect("the recording has begun")))
    }

    fn begin(self: &Arc<Self>, title: &str, on: [bool; 2], recorder: impl FnOnce(&Path) -> Recorder) -> Res<Meeting> {
        let mut work = self.work.lock().unwrap();
        if work.recording.is_some() {
            return Err("a recording is already running".into());
        }
        let id = self.store.create(title)?.id;
        let meeting = self.store.update(&id, |m| {
            m.state = State::Recording;
            m.audio = vec!["system.wav".into()];
            m.audio.extend(on[1].then(|| MICROPHONE.into()));
        })?;
        let recorder = recorder(&self.store.dir(&id)?);
        work.recording = Some((id.clone(), recorder));
        self.start_live(&id);
        Ok(meeting)
    }

    /// Switch the computer sound or the microphone of the running recording.
    pub fn switch(&self, id: &str, side: Side, on: bool) -> Res<()> {
        let work = self.work.lock().unwrap();
        let recorder = running(&work, id)?;
        if on && side == Side::Microphone {
            self.expect_microphone(id)?;
        }
        recorder.switch(side, on);
        Ok(())
    }

    /// First the list of files: a crash must not lose the new one.
    pub fn expect_microphone(&self, id: &str) -> Res<()> {
        if !self.store.load(id)?.audio.iter().any(|name| name == MICROPHONE) {
            self.store.update(id, |m| m.audio.push(MICROPHONE.into()))?;
        }
        Ok(())
    }

    pub fn pause(&self, id: &str, on: bool) -> Res<()> {
        running(&self.work.lock().unwrap(), id)?.pause(on);
        Ok(())
    }

    /// Stop the recording, or only the one of this meeting: a late request must
    /// not end the next one.
    pub fn stop(&self, only: Option<&str>) -> Res<Meeting> {
        let (id, recorder) = {
            let mut work = self.work.lock().unwrap();
            if only.is_some_and(|only| work.recording.as_ref().is_none_or(|(id, _)| id != only)) {
                return Err("this meeting is not being recorded".into());
            }
            let (id, recorder) = work.recording.take().ok_or("nothing is being recorded")?;
            work.held.insert(id.clone());
            (id, recorder)
        };
        {
            // The transcript needs the processor now. The draft stays until it is ready.
            let mut live = self.live.lock().unwrap();
            if let Some(draft) = live.of(&id) {
                draft.on = false;
                draft.engine = None;
                draft.soon = Value::Null;
            }
        }
        let result = recorder.finish();
        let mut work = self.work.lock().unwrap();
        work.held.remove(&id);
        work.finished.insert(id.clone(), result);
        // The list changes even when the result cannot be stored.
        self.enqueue(&mut work, &id).inspect_err(|_| self.store.announce())
    }

    fn enqueue(&self, work: &mut Work, id: &str) -> Res<Meeting> {
        let meeting = self.settle(work, id, State::Queued)?;
        work.queue.push_back((id.to_string(), Job::Text));
        self.wake.notify_one();
        Ok(meeting)
    }

    /// Store a new state together with the result of the recording, which may
    /// still be waiting because the disk was full when it ended.
    fn settle(&self, work: &mut Work, id: &str, state: State) -> Res<Meeting> {
        let finished = work.finished.get(id).cloned();
        let meeting = self.store.update(id, |m| {
            if let Some(recorded) = finished {
                m.seconds = recorded.seconds;
                m.warnings.extend(recorded.warnings);
                m.audio.extend(recorded.calls.then(|| CALLS.into()));
            }
            m.state = state;
            m.note.clear();
        })?;
        work.finished.remove(id);
        Ok(meeting)
    }

    /// The recording that is running, for the icon near the clock.
    pub fn capturing(&self) -> Option<Capturing> {
        let work = self.work.lock().unwrap();
        let (id, r) = work.recording.as_ref()?;
        let latest = [r.system.silent_for(), r.calls.silent_for()].into_iter().flatten().reduce(f64::min);
        Some(Capturing {
            id: id.clone(),
            seconds: r.seconds(),
            paused: r.is_paused(),
            on: [Side::Computer, Side::Microphone].map(|side| r.is_on(side)),
            tab: r.is_tab(),
            silent: [latest, r.microphone.silent_for()],
            broken: [&r.system, &r.calls, &r.microphone].map(|source| source.problem().is_some()),
        })
    }

    /// This meeting is being recorded.
    pub fn records(&self, id: &str) -> bool {
        running(&self.work.lock().unwrap(), id).is_ok()
    }

    pub fn is_live(&self) -> bool {
        self.choices().live
    }

    /// True while closing the program would lose a part of a recording. A result that
    /// could not be stored is no reason: the sound is there, the next start completes it.
    pub fn is_recording(&self) -> bool {
        let work = self.work.lock().unwrap();
        work.recording.is_some() || !work.held.is_empty()
    }

    pub fn transcribe(&self, id: &str) -> Res<Meeting> {
        let mut work = self.work.lock().unwrap();
        self.refuse_if_busy(&work, id)?;
        let meeting = self.store.load(id)?;
        if !meeting.deleted.is_empty() {
            return Err("this meeting is in the trash".into());
        }
        if !meeting.has_source {
            return Err("the audio of this meeting was deleted".into());
        }
        self.enqueue(&mut work, id)
    }

    /// Have the minutes of this text drawn up.
    pub fn draw_up(&self, id: &str) -> Res<()> {
        self.queue_checked(&mut self.work.lock().unwrap(), id)
    }

    /// The same, unless the minutes are not those of that time any more. Corrections
    /// are saved behind the same lock.
    pub fn draw_up_unchanged(&self, id: &str, minutes: &Option<Vec<u8>>) -> Res<()> {
        let mut work = self.work.lock().unwrap();
        if self.minutes_now(id) != *minutes { Ok(()) } else { self.queue_checked(&mut work, id) }
    }

    fn queue_checked(&self, work: &mut Work, id: &str) -> Res<()> {
        self.refuse_if_busy(work, id)?;
        let meeting = self.store.load(id)?;
        if !meeting.deleted.is_empty() {
            return Err("this meeting is in the trash".into());
        }
        if !meeting.has_text {
            return Err("this meeting has no transcript yet".into());
        }
        self.queue_minutes(work, id);
        Ok(())
    }

    fn queue_minutes(&self, work: &mut Work, id: &str) {
        work.no_minutes.remove(id);
        work.queue.push_back((id.to_string(), Job::Minutes));
        self.wake.notify_one();
        self.store.announce();
    }

    fn refuse_if_busy(&self, work: &Work, id: &str) -> Res<()> {
        if work.recording.as_ref().is_some_and(|(busy, _)| busy == id) {
            return Err("this meeting is still being recorded".into());
        }
        if work.held.contains(id) {
            return Err("the files of this meeting are still being written".into());
        }
        if work.queue.iter().any(|(queued, _)| queued == id)
            || work.current.as_ref().is_some_and(|(busy, ..)| busy == id)
        {
            return Err("this meeting is being worked on".into());
        }
        Ok(())
    }

    /// Run a change that must not touch a meeting in use.
    pub fn when_idle<T>(&self, id: &str, action: impl FnOnce(&Store) -> std::io::Result<T>) -> Res<T> {
        let mut work = self.work.lock().unwrap();
        self.refuse_if_busy(&work, id)?;
        let result = action(&self.store)?;
        if !self.store.dir(id)?.exists() {
            work.finished.remove(id);
        } else if work.finished.contains_key(id) {
            self.settle(&mut work, id, State::Recorded)?;
        }
        Ok(result)
    }

    pub fn import(&self, name: &str, size: Option<u64>, body: &mut dyn Read) -> Res<Meeting> {
        let path = Path::new(name);
        let kind = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if !KINDS.contains(&kind.as_str()) {
            return Err(format!("unsupported file type: {name}").into());
        }
        let id = {
            let mut work = self.work.lock().unwrap();
            let id = self.store.create(path.file_stem().and_then(|s| s.to_str()).unwrap_or(""))?.id;
            work.held.insert(id.clone());
            id
        };
        let copied = self.copy(&id, &kind, size, body);
        let mut work = self.work.lock().unwrap();
        work.held.remove(&id);
        match copied {
            Ok(()) => self.enqueue(&mut work, &id).inspect_err(|_| self.store.announce()),
            Err(error) => {
                // Only the unfinished copy goes; the user still has the file.
                self.store.discard(&id)?;
                Err(format!("the file was not copied completely: {error}").into())
            }
        }
    }

    fn copy(&self, id: &str, kind: &str, size: Option<u64>, body: &mut dyn Read) -> Res<()> {
        let name = format!("import.{kind}");
        self.store.update(id, |m| (m.state, m.audio) = (State::Importing, vec![name.clone()]))?;
        let dir = self.store.dir(id)?;
        let part = dir.join("import.part");
        let mut file = std::fs::File::create(&part)?;
        let copied = std::io::copy(body, &mut file)?;
        if size.is_some_and(|size| size != copied) {
            return Err(format!("{copied} bytes of {} arrived", size.unwrap_or(0)).into());
        }
        file.sync_all()?;
        drop(file);
        Ok(std::fs::rename(&part, dir.join(name))?)
    }

    fn work_through(&self) {
        loop {
            let (id, job) = {
                let mut work = self.work.lock().unwrap();
                while work.queue.is_empty() {
                    work = self.wake.wait(work).unwrap();
                }
                let (id, job) = work.queue.pop_front().unwrap();
                let stage = if job == Job::Text { "starting" } else { "minutes" };
                work.current = Some((id.clone(), stage.into(), 0.0));
                work.minutes = job == Job::Minutes;
                (id, job)
            };
            if job == Job::Minutes {
                let result = self.draw_up_one(&id);
                let mut work = self.work.lock().unwrap();
                if let Err(error) = result {
                    work.no_minutes.insert(id, error.to_string());
                }
                work.current = None;
                work.minutes = false;
                self.store.announce();
                continue;
            }
            let result = self.transcribe_one(&id);
            let mut work = self.work.lock().unwrap();
            let saved = self.store.update(&id, |m| match &result {
                Ok(done) => {
                    m.state = State::Done;
                    m.note = done["note"].as_str().unwrap_or("").to_string();
                    m.seconds = done["seconds"].as_f64().unwrap_or(m.seconds);
                }
                Err(error) => {
                    m.state = State::Failed;
                    m.note = error.to_string();
                }
            });
            if let Err(error) = saved {
                eprintln!("{id}: {error}");
            }
            work.current = None;
            // Minutes the user has corrected are replaced only when asked.
            let free = || self.store.minutes(&id).is_ok_and(|minutes| minutes.is_none_or(|m| !m.edited));
            if result.is_ok() && self.choices().minutes_at_once && free() && self.minutes_now_or_later(&id) {
                self.queue_minutes(&mut work, &id);
            }
            self.store.announce();
        }
    }

    fn draw_up_one(&self, id: &str) -> Res<()> {
        let (s, run) = (&self.settings, new_run()?);
        let mut command = self.engine("minutes.py", id)?;
        command.args(["--run", &run, "--server", &s.minutes_server, "--model", &s.minutes_model]);
        if self.own_model() {
            command.arg("--own").arg(crate::model::dir());
        }
        self.run_engine(id, command)?;
        Ok(self.store.publish_minutes(id, &run)?)
    }

    /// Returns the engine's report.
    fn transcribe_one(&self, id: &str) -> Res<Value> {
        self.store.update(id, |m| m.state = State::Processing)?;
        self.store.check_tracks(id)?;
        let run = new_run()?;
        let done = self.run_engine(id, self.transcriber(id, &run)?)?;
        self.store.publish(id, &run)?;
        Ok(done)
    }

    /// A script of the engine, to be given the folder of a meeting.
    fn engine(&self, script: &str, id: &str) -> Res<Command> {
        let mut command = self.script(script);
        command.arg(self.store.dir(id)?);
        Ok(command)
    }

    pub fn script(&self, script: &str) -> Command {
        let mut command = Command::new(&self.settings.python);
        command
            .arg("-X")
            .arg("utf8")
            .arg(self.engine.join(script))
            // Helper programs are looked up from here, never from a folder the
            // program happened to be started in.
            .current_dir(&self.engine)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);
        command
    }

    fn transcriber(&self, id: &str, run: &str) -> Res<Command> {
        let mut command = self.engine("transcribe_meeting.py", id)?;
        command.args(self.store.load(id)?.audio.iter().flat_map(|name| ["--audio", name])).args(["--run", run]);
        self.add_models(&mut command);
        Ok(command)
    }

    /// Everything the engine has to know about the models.
    fn add_models<'a>(&self, command: &'a mut Command) -> &'a mut Command {
        let s = &self.settings;
        command
            .arg("--model")
            .arg(&s.model)
            .arg("--model-folder")
            .arg(&s.model_folder)
            .arg("--language")
            .arg(&s.language)
            .arg("--vocabulary")
            .arg(&s.vocabulary)
            .arg("--speakers-python")
            .arg(&s.speakers_python)
            .arg("--speakers-cache")
            .arg(&s.speakers_cache)
            // Models are read from disk only: recognition needs no network.
            .env("HF_HUB_OFFLINE", "1")
            .env("HF_HUB_DISABLE_TELEMETRY", "1")
    }

    /// The engine reports one JSON object per line; the last one is the result.
    fn run_engine(&self, id: &str, mut command: Command) -> Res<Value> {
        let (mut child, _group) = spawn(&mut command)?;
        let errors = collect(child.stderr.take().unwrap());
        let (mut done, mut missing) = (None, None);
        for line in BufReader::new(child.stdout.take().unwrap()).lines() {
            let Ok(event) = serde_json::from_str::<Value>(&line?) else { continue };
            if event["done"] == true {
                done = Some(event);
            } else if let Some(what) = event["missing"].as_str() {
                missing = Some(format!("missing {what}"));
            } else if let Some(stage) = event["stage"].as_str() {
                let progress = event["progress"].as_f64().unwrap_or(0.0);
                self.work.lock().unwrap().current = Some((id.to_string(), stage.to_string(), progress));
            }
        }
        let status = child.wait()?;
        let errors = errors.join().unwrap_or_default();
        match done {
            Some(done) if status.success() => Ok(done),
            // The window explains what to install.
            _ if missing.is_some() => Err(missing.unwrap_or_default().into()),
            _ => Err(format!("It stopped ({status}): {}", last_line(&errors)).into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_free_space_is_known_only_for_a_folder_that_exists() {
        assert!(free_space(&std::env::temp_dir()).unwrap() > 0);
        assert_eq!(free_space(&std::env::temp_dir().join("live-stt-no-such-folder")), None);
    }

    #[test]
    fn settings_without_a_model_are_from_the_time_of_v3() {
        let dir = std::env::temp_dir().join(format!("live-stt-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(Settings::load(&dir).unwrap().model, "gigaam-v4");
        assert_eq!(Settings::load(&dir).unwrap().model, "gigaam-v4");
        std::fs::write(dir.join("settings.json"), r#"{"language": "ru"}"#).unwrap();
        assert_eq!(Settings::load(&dir).unwrap().model, "gigaam-v3");
    }
}
