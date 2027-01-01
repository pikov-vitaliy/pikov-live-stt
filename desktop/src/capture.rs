//! Records what Windows plays and what the microphone hears, or what the extension sends from a tab.

use crate::tab::Feed;
use crate::track::{RATE, TOLERANCE, Track};
use std::error::Error;
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use wasapi::{
    AudioCaptureClient, AudioClient, DeviceEnumerator, DeviceEventCallbacks, DeviceEventRegistration, Direction, Role,
    SampleType, StreamMode, WaveFormat,
};

type Res<T> = Result<T, Box<dyn Error>>;

/// Windows measures audio time in units of 100 ns.
const SECOND: i64 = 10_000_000;
/// The time of one sample.
const SAMPLE: i64 = SECOND / RATE;
/// How long after the stop packets recorded before it may still arrive.
const DRAIN: i64 = SECOND;
/// Windows reports a new default device itself; this is only the second look.
const LOOK_FOR_DEVICES: i64 = SECOND;
const SAVE: i64 = SECOND * 5;
/// Below this loudest sample there is no speech, the same limit as in gigaam.py.
const QUIET: u16 = 50;
/// A working microphone sends packets all the time, even in silence.
const MICROPHONE_SILENT: i64 = SECOND * 2;

/// What the user switches on and off.
#[derive(Clone, Copy, PartialEq)]
pub enum Side {
    Computer,
    Microphone,
}

#[derive(Clone, Copy, PartialEq)]
enum Source {
    /// Everything played on the default output.
    System,
    /// Calls that Windows sends to a separate communications device.
    Calls,
    Microphone,
}

impl Source {
    fn name(self) -> &'static str {
        match self {
            Source::System => "Computer sound",
            Source::Calls => "Sound of the communications device",
            Source::Microphone => "Microphone",
        }
    }

    fn side(self) -> Side {
        if self == Source::Microphone { Side::Microphone } else { Side::Computer }
    }

    fn file(self) -> &'static str {
        match self {
            Source::System => "system.wav",
            Source::Calls => "calls.wav",
            Source::Microphone => "microphone.wav",
        }
    }
}

#[derive(Default)]
pub struct Meter {
    level: AtomicU32,
    /// When there was sound last.
    heard: Mutex<Option<i64>>,
    problem: Mutex<Option<String>>,
}

impl Meter {
    /// Loudest sample since the last look, 0 to 1.
    pub fn take_level(&self) -> f32 {
        f32::from_bits(self.level.swap(0, Ordering::Relaxed))
    }

    pub fn problem(&self) -> Option<String> {
        self.problem.lock().unwrap().clone()
    }

    pub fn set_problem(&self, problem: Option<String>) {
        *self.problem.lock().unwrap() = problem;
    }

    /// Seconds since the last sound, or nothing if there was none yet.
    pub fn silent_for(&self) -> Option<f64> {
        let heard = *self.heard.lock().unwrap();
        heard.map(|time| (clock() - time).max(0) as f64 / SECOND as f64)
    }

    pub fn hear(&self, samples: &[i16], time: i64) {
        let peak = samples.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
        if peak >= QUIET {
            *self.heard.lock().unwrap() = Some(time);
        }
        let peak = peak as f32 / 32768.0;
        if peak > f32::from_bits(self.level.load(Ordering::Relaxed)) {
            self.level.store(peak.to_bits(), Ordering::Relaxed);
        }
    }
}

/// A stretch of time from its first moment up to its last. `i64::MAX`: it goes on.
type Span = (i64, i64);

#[derive(Default)]
struct Spans {
    end: Option<i64>,
    pauses: Vec<Span>,
    /// When the computer sound and the microphone were off.
    off: [Vec<Span>; 2],
}

/// Begin or end a stretch. The same order twice changes nothing.
fn mark(spans: &mut Vec<Span>, goes_on: bool, now: i64) {
    match spans.last_mut() {
        Some(last) if last.1 == i64::MAX => {
            if !goes_on {
                last.1 = now;
            }
        }
        _ if goes_on => spans.push((now, i64::MAX)),
        _ => {}
    }
}

/// Which moments belong to the recording, and where. Every track asks here, so
/// what is said during a pause or with the microphone off gets into no file, and
/// a pause is cut out of all tracks at the same place.
struct Times {
    begin: i64,
    spans: Mutex<Spans>,
}

impl Times {
    fn new(begin: i64, on: [bool; 2]) -> Self {
        let off = on.map(|on| if on { vec![] } else { vec![(begin, i64::MAX)] });
        Self { begin, spans: Mutex::new(Spans { off, ..Spans::default() }) }
    }

    fn end(&self) -> Option<i64> {
        self.spans.lock().unwrap().end
    }

    /// The sample of a track that belongs to this moment. Stands still during a pause.
    fn position(&self, time: i64) -> i64 {
        let spans = self.spans.lock().unwrap();
        let paused: i64 =
            spans.pauses.iter().filter(|(from, _)| *from < time).map(|(from, to)| time.min(*to) - from).sum();
        (time - self.begin - paused) / SAMPLE
    }

    /// The parts of a stretch in which this source is stored.
    fn kept(&self, source: Source, from: i64, to: i64) -> Vec<Span> {
        let spans = self.spans.lock().unwrap();
        let mut kept = vec![(from.max(self.begin), to.min(spans.end.unwrap_or(i64::MAX)))];
        for (first, last) in spans.pauses.iter().chain(&spans.off[source.side() as usize]) {
            kept = kept.into_iter().flat_map(|(from, to)| [(from, to.min(*first)), (from.max(*last), to)]).collect();
            kept.retain(|(from, to)| from < to);
        }
        kept.retain(|(from, to)| from < to);
        kept
    }

    /// Since when this source is not stored, if it is not stored now.
    fn off_since(&self, source: Source) -> Option<i64> {
        let spans = self.spans.lock().unwrap();
        let last = [spans.pauses.last(), spans.off[source.side() as usize].last()];
        last.into_iter().flatten().filter(|(_, to)| *to == i64::MAX).map(|(from, _)| *from).min()
    }

    /// The last moment at which this source was switched on or a pause ended.
    fn on_since(&self, source: Source) -> i64 {
        let spans = self.spans.lock().unwrap();
        let all = spans.pauses.iter().chain(&spans.off[source.side() as usize]);
        all.map(|(_, to)| *to).filter(|to| *to != i64::MAX).max().unwrap_or(self.begin)
    }

    /// Whether this side was on for a moment at least.
    fn was_on(&self, side: Side) -> bool {
        self.spans.lock().unwrap().off[side as usize].first() != Some(&(self.begin, i64::MAX))
    }

    /// The clock is read behind the lock: whoever has stored sound before has
    /// stored nothing later than this moment.
    fn switch(&self, side: Side, on: bool, now: impl Fn() -> i64) {
        mark(&mut self.spans.lock().unwrap().off[side as usize], !on, now());
    }

    fn pause(&self, on: bool, now: impl Fn() -> i64) {
        mark(&mut self.spans.lock().unwrap().pauses, on, now());
    }

    fn finish(&self, now: impl Fn() -> i64) -> i64 {
        *self.spans.lock().unwrap().end.get_or_insert(now())
    }
}

/// Where the sound of a recording comes from.
enum From {
    Windows(Arc<Times>, Vec<(Source, JoinHandle<Closed>)>),
    Tab(Arc<Feed>),
}

pub struct Recorder {
    from: From,
    pub system: Arc<Meter>,
    pub calls: Arc<Meter>,
    pub microphone: Arc<Meter>,
}

impl Recorder {
    /// `on`: the computer sound, the microphone.
    pub fn start(dir: &Path, on: [bool; 2]) -> Self {
        let (system, calls, microphone) = <(Arc<Meter>, Arc<Meter>, Arc<Meter>)>::default();
        let times = Arc::new(Times::new(clock(), on));
        let sources = [(Source::System, &system), (Source::Calls, &calls), (Source::Microphone, &microphone)];
        let threads = sources
            .into_iter()
            .map(|(source, meter)| {
                let tape = Tape::new(source, Track::new(dir.join(source.file())), times.clone(), meter.clone());
                (source, thread::spawn(move || record(tape)))
            })
            .collect();
        Self { from: From::Windows(times, threads), system, calls, microphone }
    }

    pub fn of_tab(feed: Arc<Feed>) -> Self {
        let (system, microphone) = (feed.system.clone(), feed.microphone.clone());
        Self { from: From::Tab(feed), system, calls: Arc::default(), microphone }
    }

    /// The length of the recording so far, without the pauses.
    pub fn seconds(&self) -> f64 {
        match &self.from {
            From::Windows(times, _) => times.position(clock()) as f64 / RATE as f64,
            From::Tab(feed) => feed.seconds(),
        }
    }

    pub fn switch(&self, side: Side, on: bool) {
        match &self.from {
            From::Windows(times, _) => times.switch(side, on, clock),
            From::Tab(feed) => feed.switch(side, on),
        }
    }

    pub fn pause(&self, on: bool) {
        match &self.from {
            From::Windows(times, _) => times.pause(on, clock),
            From::Tab(feed) => feed.pause(on),
        }
    }

    pub fn is_on(&self, side: Side) -> bool {
        match &self.from {
            From::Windows(times, _) => {
                times.spans.lock().unwrap().off[side as usize].last().is_none_or(|(_, to)| *to != i64::MAX)
            }
            From::Tab(feed) => feed.is_on(side),
        }
    }

    pub fn is_tab(&self) -> bool {
        matches!(self.from, From::Tab(_))
    }

    pub fn is_paused(&self) -> bool {
        match &self.from {
            From::Windows(times, _) => times.spans.lock().unwrap().pauses.last().is_some_and(|(_, to)| *to == i64::MAX),
            From::Tab(feed) => feed.is_paused(),
        }
    }

    /// Stop every track at the same moment and wait until the files are
    /// complete.
    pub fn finish(self) -> Recorded {
        let (times, threads) = match self.from {
            From::Windows(times, threads) => (times, threads),
            From::Tab(feed) => return feed.finish(),
        };
        let end = times.finish(clock);
        let (mut warnings, mut calls) = (Vec::new(), false);
        for (source, thread) in threads {
            match thread.join() {
                Ok((exists, found)) => {
                    calls |= exists && source == Source::Calls;
                    warnings.extend(found);
                }
                Err(_) => warnings.push(format!("{}: recording stopped unexpectedly.", source.name())),
            }
        }
        Recorded { seconds: times.position(end) as f64 / RATE as f64, calls, warnings }
    }
}

/// What a finished recording left behind.
#[derive(Clone)]
pub struct Recorded {
    pub seconds: f64,
    /// Windows had a separate device for calls, so there is a track for it.
    pub calls: bool,
    pub warnings: Vec<String>,
}

unsafe extern "system" {
    fn QueryPerformanceCounter(value: *mut i64) -> i32;
    fn QueryPerformanceFrequency(value: *mut i64) -> i32;
}

/// Whether a track has a file, and what is missing from it.
type Closed = (bool, Vec<String>);

/// The clock Windows stamps audio packets with.
pub fn clock() -> i64 {
    let (mut ticks, mut frequency) = (0i64, 1i64);
    // SAFETY: both calls only write one i64 through a valid pointer.
    unsafe {
        QueryPerformanceCounter(&mut ticks);
        QueryPerformanceFrequency(&mut frequency);
    }
    (ticks as i128 * SECOND as i128 / frequency as i128) as i64
}

struct Packet {
    /// Missing when Windows marks the time as wrong.
    time: Option<i64>,
    samples: Vec<i16>,
}

/// Where packets come from: a Windows device, or a script in the tests.
trait Input {
    fn read(&mut self) -> Res<Option<Packet>>;
    /// True when Windows now uses another device for this source.
    fn replaced(&mut self) -> Res<bool>;
    /// True when Windows announced a change since the last question.
    fn announced(&mut self) -> bool;
}

/// A track placed on the clock of the meeting, with a record of its gaps.
struct Tape {
    source: Source,
    track: Track,
    times: Arc<Times>,
    meter: Arc<Meter>,
    /// An output that answers and sends nothing is silent, not lost.
    answered: i64,
    /// End of the newest packet with a time, stored or not. Nothing without a time
    /// that follows it is older.
    seen: i64,
    /// Up to which moment there is sound.
    stored: i64,
    /// When everything that the device had was taken. What comes later is not
    /// much older.
    emptied: i64,
    /// Sound that Windows dates later than the clock. Whether it belongs to the
    /// recording is not known yet.
    ahead: Vec<(i64, Vec<i16>)>,
    /// Samples for which Windows gave no usable time.
    untimed: usize,
    lost: Option<(i64, String)>,
    warnings: Vec<String>,
}

impl Tape {
    fn new(source: Source, track: Track, times: Arc<Times>, meter: Arc<Meter>) -> Self {
        let begin = times.begin;
        Self {
            source,
            track,
            times,
            meter,
            answered: begin,
            seen: begin,
            stored: begin,
            emptied: begin,
            ahead: Vec::new(),
            untimed: 0,
            lost: None,
            warnings: Vec::new(),
        }
    }

    fn position(&self, time: i64) -> i64 {
        self.times.position(time)
    }

    /// Store everything that waits in `input`. Returns whether there was anything.
    fn take(&mut self, input: &mut dyn Input, now: i64, clock: &dyn Fn() -> i64) -> Res<bool> {
        let mut untimed = Vec::new();
        let mut some = false;
        self.store_ahead(now)?;
        let result = loop {
            match input.read() {
                Ok(Some(Packet { time: Some(time), samples })) => {
                    // Sound without a time is placed right before this packet.
                    if !untimed.is_empty() {
                        self.store_untimed(time.min(clock()), std::mem::take(&mut untimed), false)?;
                    }
                    self.seen = self.seen.max(time + samples.len() as i64 * SAMPLE);
                    self.store_up_to(now, time, samples)?;
                }
                Ok(Some(packet)) => {
                    self.untimed += packet.samples.len();
                    untimed.extend(packet.samples);
                }
                Ok(None) => break Ok(some),
                Err(error) => break Err(error),
            }
            some = true;
        };
        // Nothing with a time followed: it was heard just now.
        if !untimed.is_empty() {
            self.store_untimed(clock(), untimed, true)?;
        }
        self.emptied = now;
        result
    }

    /// Store what was dated later than the clock and is not any more.
    fn store_ahead(&mut self, now: i64) -> Res<()> {
        for (time, samples) in std::mem::take(&mut self.ahead) {
            self.store_up_to(now, time, samples)?;
        }
        if let Some((from, _)) = &mut self.lost {
            *from = (*from).max(self.track.heard());
        }
        Ok(())
    }

    fn store_up_to(&mut self, now: i64, time: i64, mut samples: Vec<i16>) -> Res<()> {
        let past = ((now - time).max(0) + SAMPLE - 1) / SAMPLE;
        if past < samples.len() as i64 {
            self.ahead.push((time + past * SAMPLE, samples.split_off(past as usize)));
        }
        self.store(time, &samples)
    }

    /// Store what belongs to the recording. The times are looked at for every packet, so nothing after the stop, from a
    /// pause or from a source that is off gets in.
    fn store(&mut self, time: i64, samples: &[i16]) -> Res<()> {
        let end = time + samples.len() as i64 * SAMPLE;
        for (from, to) in self.times.kept(self.source, time, end) {
            // Right after a pause or a switch the sound belongs exactly here.
            let goes_on = from == time && (self.stored >= from || self.whole(self.stored, from));
            let tolerance = if goes_on { TOLERANCE } else { 0 };
            // A sample belongs to the moment at which it begins.
            let [first, last] = [from, to].map(|moment| ((moment - time + SAMPLE - 1) / SAMPLE) as usize);
            let position = self.position(time + first as i64 * SAMPLE);
            // Differences that are left alone must not reach into the silence after it.
            let limit = if self.whole(to, to + SAMPLE) { i64::MAX } else { self.position(to) };
            let stored = self.track.write_at(position, &samples[first..last], tolerance, limit)?;
            self.meter.hear(stored, to);
            self.stored = self.stored.max(to);
        }
        Ok(())
    }

    /// Whether this source is stored in all of this stretch.
    fn whole(&self, from: i64, to: i64) -> bool {
        self.times.kept(self.source, from, to) == [(from, to)]
    }

    /// Sound for which Windows gave no time was heard somewhere before `end`. If
    /// any of that time does not belong to the recording, the sound may not either.
    /// With `goes_on` it is placed not before the sound that is there already.
    fn store_untimed(&mut self, end: i64, samples: Vec<i16>, goes_on: bool) -> Res<()> {
        // What came before it goes first.
        self.store_ahead(end)?;
        let begin = end - samples.len() as i64 * SAMPLE;
        let oldest = self.seen.max(self.emptied - DRAIN);
        if !self.whole(begin.min(oldest), end) {
            return Ok(());
        }
        let covered = if goes_on { (self.track.heard() - self.position(begin)).max(0) } else { 0 };
        self.store_up_to(end, begin + covered * SAMPLE, samples)
    }

    /// Windows sends nothing while an output is silent, so silence is written here.
    fn fill(&mut self, time: i64) -> Res<()> {
        let wanted = match self.source {
            Source::System => true,
            Source::Calls => false,
            Source::Microphone => self.times.was_on(Side::Microphone),
        };
        if wanted || self.track.started() {
            self.track.fill_to(self.position(time))?;
        }
        Ok(())
    }

    fn fail(&mut self, now: i64, reason: String) {
        self.meter.set_problem(Some(reason.clone()));
        let since = self.answered.max(self.times.on_since(self.source));
        let from = self.track.heard().max(self.position(since)).min(self.position(now));
        self.lost.get_or_insert((from, reason));
    }

    fn works_again(&mut self, now: i64) {
        self.meter.set_problem(None);
        if let Some((from, reason)) = self.lost.take() {
            let (from, to) = (from / RATE, (self.position(now) + RATE - 1) / RATE);
            self.warnings.push(format!(
                "{} is missing from {} to {}: {reason}",
                self.source.name(),
                minutes(from),
                minutes(to)
            ));
        }
    }

    /// The source was switched off. What it does from then on does not matter.
    fn rest(&mut self, since: i64) -> Res<()> {
        let stored = self.store_ahead(since);
        let from = self.position(since) - TOLERANCE;
        self.lost.take_if(|(lost, _)| *lost >= from);
        *self.meter.heard.lock().unwrap() = None;
        self.works_again(since);
        stored
    }

    /// Complete the track at `end`.
    fn close(mut self, end: i64) -> Closed {
        let position = self.position(end);
        let rested = self.times.off_since(self.source).map_or(Ok(()), |since| self.rest(since));
        // What was dated later than the last look at the clock may still belong to it.
        let result = rested
            .and_then(|()| self.store_ahead(end))
            .and_then(|()| Ok(self.track.cut_to(position)?))
            .and_then(|()| self.fill(end));
        if let Err(error) = result.and_then(|()| Ok(self.track.save()?)) {
            self.fail(end, error.to_string());
        }
        self.works_again(end);
        if self.untimed > 0 {
            self.warnings.push(format!(
                "{}: Windows gave no time for {:.2} s of sound; a fraction of a second around it may be missing.",
                self.source.name(),
                self.untimed as f64 / RATE as f64
            ));
        }
        (self.track.started(), self.warnings)
    }
}

fn minutes(seconds: i64) -> String {
    format!("{}:{:02}:{:02}", seconds / 3600, seconds % 3600 / 60, seconds % 60)
}

enum Ended {
    Stopped,
    /// The source was switched off or the recording paused.
    Off,
    Replaced,
}

/// Move packets to the tape until the recording is stopped, the source is switched
/// off, or Windows switches to another device.
fn pump(input: &mut dyn Input, tape: &mut Tape, now: &dyn Fn() -> i64) -> Res<Ended> {
    let start = now();
    let (mut saved, mut looked, mut heard) = (start, start, start);
    loop {
        // Look at the clock before the packets: everything up to the last moment
        // that belongs to the recording is still taken.
        let end = tape.times.end();
        let last = [end, tape.times.off_since(tape.source)].into_iter().flatten().min();
        let time = now();
        if tape.take(input, time, now)? {
            heard = time;
        }
        if tape.source != Source::Microphone {
            tape.answered = time;
        }
        match last {
            Some(last) => {
                let whole = tape.seen >= last || tape.track.heard() >= tape.position(last);
                if whole || time > last + DRAIN {
                    // Opened when it was not wanted any more: nothing can be missing.
                    let missing = last > start && tape.track.heard() + TOLERANCE < tape.position(last);
                    if tape.source == Source::Microphone && !whole && missing {
                        return Err("the last sound did not arrive".into());
                    }
                    return Ok(if end.is_some() { Ended::Stopped } else { Ended::Off });
                }
            }
            None => {
                if tape.source == Source::Microphone && time - heard > MICROPHONE_SILENT {
                    return Err("the microphone stopped sending sound".into());
                }
                // Half a second behind the clock: packets on their way must fit.
                tape.fill(time - SECOND / 2)?;
                if time - saved > SAVE {
                    tape.track.save()?;
                    saved = time;
                }
                if input.announced() || time - looked > LOOK_FOR_DEVICES {
                    if input.replaced()? {
                        return Ok(Ended::Replaced);
                    }
                    looked = time;
                }
            }
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn record(mut tape: Tape) -> Closed {
    let _ = windows_core::init_mta();
    let mut watch = None;
    let mut previous: Option<Device> = None;
    let mut saved = 0;
    while tape.times.end().is_none() {
        // A source that is off has no device: Windows shows that the microphone is free.
        if let Some(since) = tape.times.off_since(tape.source) {
            if let Some(mut old) = previous.take() {
                let _ = tape.take(&mut old, clock(), &clock);
            }
            let rested = tape.rest(since);
            let now = clock();
            let mut kept = rested.and_then(|()| tape.fill(now - SECOND / 2));
            if now - saved > SAVE {
                saved = now;
                kept = kept.and_then(|()| Ok(tape.track.save()?));
            }
            if let Err(error) = kept {
                tape.fail(now, error.to_string());
            }
            thread::sleep(Duration::from_millis(10));
            continue;
        }
        // One watch for the whole recording: a change is noticed even while this
        // source has no device of its own.
        let opening = clock();
        let opened = match &watch {
            Some(watch) => Ok(Rc::clone(watch)),
            None => Watch::new().map(|new| Rc::clone(watch.insert(Rc::new(new)))),
        }
        .and_then(|watch| Device::open(tape.source, watch));
        // The old device is read until the new one runs, so nothing falls between.
        if let Some(mut old) = previous.take()
            && let Err(error) = tape.take(&mut old, clock(), &clock)
        {
            tape.fail(clock(), error.to_string());
        }
        let ended = match opened {
            Ok(Some(mut device)) => {
                // Nothing that this device sends is older, whatever the former one has sent.
                (tape.seen, tape.emptied) = (opening, opening);
                tape.works_again(clock());
                let ended = pump(&mut device, &mut tape, &clock);
                // Kept only to be replaced. Switched off, it is closed here.
                previous = matches!(ended, Ok(Ended::Replaced)).then_some(device);
                ended
            }
            Ok(None) => {
                let since = clock();
                tape.works_again(since);
                tape.answered = since;
                let _ = tape.fill(since - SECOND / 2);
                while tape.times.end().is_none()
                    && tape.times.off_since(tape.source).is_none()
                    && clock() - since < LOOK_FOR_DEVICES
                    && !watch.as_ref().is_some_and(|watch| watch.changed())
                {
                    thread::sleep(Duration::from_millis(10));
                }
                continue;
            }
            Err(error) => Err(error),
        };
        if let Err(error) = ended {
            previous = None;
            tape.fail(clock(), error.to_string());
            if tape.times.off_since(tape.source).is_some() {
                continue;
            }
            // The file must keep the length of the recording also without a device.
            let _ = tape.fill(clock() - SECOND / 2).and_then(|()| Ok(tape.track.save()?));
            thread::sleep(Duration::from_millis(300));
        }
    }
    let end = tape.times.end().unwrap_or_else(clock);
    tape.close(end)
}

/// Learns from Windows that a default device changed.
struct Watch {
    devices: DeviceEnumerator,
    changed: Arc<AtomicBool>,
    _notifications: DeviceEventRegistration,
}

impl Watch {
    fn new() -> Res<Self> {
        let devices = DeviceEnumerator::new()?;
        let changed = Arc::new(AtomicBool::new(false));
        let (flag, mut callbacks) = (changed.clone(), DeviceEventCallbacks::new());
        callbacks.set_default_device_callback(move |_, _, _| flag.store(true, Ordering::SeqCst));
        let notifications = devices.register_notification_callback(callbacks)?;
        Ok(Self { devices, changed, _notifications: notifications })
    }

    /// True once for every announced change.
    fn changed(&self) -> bool {
        self.changed.swap(false, Ordering::SeqCst)
    }
}

struct Device {
    source: Source,
    watch: Rc<Watch>,
    id: String,
    client: AudioClient,
    capture: AudioCaptureClient,
    bytes: Vec<u8>,
}

impl Device {
    /// Open the device Windows uses now. `None` when the computer sound track
    /// already carries the calls.
    fn open(source: Source, watch: Rc<Watch>) -> Res<Option<Self>> {
        let devices = &watch.devices;
        let id = current(devices, source)?;
        if source == Source::Calls && id == current(devices, Source::System)? {
            return Ok(None);
        }
        let mut client = devices.get_device(&id)?.get_iaudioclient()?;
        let format = WaveFormat::new(16, 16, SampleType::Int, RATE as usize, 1, None);
        let mode = StreamMode::PollingShared { autoconvert: true, buffer_duration_hns: SECOND };
        // Capturing from an output device is what Windows calls loopback.
        client.initialize_client(&format, Direction::Capture, mode, None)?;
        let capture = client.get_audiocaptureclient()?;
        client.start_stream()?;
        Ok(Some(Self { source, watch, id, client, capture, bytes: Vec::new() }))
    }
}

fn current(devices: &DeviceEnumerator, source: Source) -> Res<String> {
    let (direction, role) = match source {
        Source::System => (Direction::Render, Role::Console),
        Source::Calls => (Direction::Render, Role::Communications),
        Source::Microphone => (Direction::Capture, Role::Communications),
    };
    Ok(devices.get_default_device_for_role(direction, role)?.get_id()?)
}

/// Windows marks silent packets and may leave anything in them.
fn decode(bytes: &[u8], silent: bool) -> Vec<i16> {
    bytes.as_chunks::<2>().0.iter().map(|pair| if silent { 0 } else { i16::from_le_bytes(*pair) }).collect()
}

impl Input for Device {
    fn read(&mut self) -> Res<Option<Packet>> {
        let Some(frames @ 1..) = self.capture.get_next_packet_size()? else { return Ok(None) };
        self.bytes.resize(self.bytes.len().max(frames as usize * 2), 0);
        let (frames, info) = self.capture.read_from_device(&mut self.bytes)?;
        let samples = decode(&self.bytes[..frames as usize * 2], info.flags.silent);
        let time = (!info.flags.timestamp_error).then_some(info.timestamp as i64);
        Ok(Some(Packet { time, samples }))
    }

    fn announced(&mut self) -> bool {
        self.watch.changed()
    }

    fn replaced(&mut self) -> Res<bool> {
        let devices = &self.watch.devices;
        Ok(current(devices, self.source)? != self.id
            || (self.source == Source::Calls && current(devices, Source::System)? == self.id))
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        let _ = self.client.stop_stream();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::collections::VecDeque;
    use std::path::PathBuf;

    /// Packets that become readable at a given moment of a pretended clock.
    struct Script<'a> {
        now: &'a Cell<i64>,
        packets: VecDeque<(i64, Packet)>,
        fail_at: i64,
        replaced_at: i64,
    }

    impl Input for Script<'_> {
        fn read(&mut self) -> Res<Option<Packet>> {
            if self.now.get() >= self.fail_at {
                return Err("unplugged".into());
            }
            let ready = self.packets.front().is_some_and(|(at, _)| *at <= self.now.get());
            Ok(if ready { self.packets.pop_front().map(|(_, packet)| packet) } else { None })
        }

        fn replaced(&mut self) -> Res<bool> {
            Ok(self.now.get() >= self.replaced_at)
        }

        fn announced(&mut self) -> bool {
            self.now.get() >= self.replaced_at
        }
    }

    const STEP: i64 = SECOND / 100;

    /// Ten-millisecond packets from 0 to `until` that arrive `late`.
    fn packets(until: i64, late: i64) -> VecDeque<(i64, Packet)> {
        (0..until / STEP)
            .map(|i| (i * STEP + late, Packet { time: Some(i * STEP), samples: vec![(i + 1) as i16; 160] }))
            .collect()
    }

    fn tape(name: &str, source: Source) -> (Tape, PathBuf) {
        let path = std::env::temp_dir().join(format!("live-stt-tape-{}-{name}.wav", std::process::id()));
        let _ = std::fs::remove_file(&path);
        (Tape::new(source, Track::new(path.clone()), Arc::new(Times::new(0, [true, true])), Arc::default()), path)
    }

    fn samples(path: &Path) -> Vec<i16> {
        std::fs::read(path).unwrap()[44..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    /// Run `pump` on a clock that moves ten milliseconds per look, with something
    /// to do at every moment.
    fn run_with(script: &mut Script, tape: &mut Tape, at: impl Fn(&Times, i64)) -> Res<Ended> {
        let (now, times) = (script.now, tape.times.clone());
        pump(script, tape, &|| {
            now.set(now.get() + STEP);
            at(&times, now.get());
            now.get()
        })
    }

    fn run(script: &mut Script, tape: &mut Tape, stop_at: i64) -> Res<Ended> {
        run_with(script, tape, |times, now| {
            if now >= stop_at {
                times.finish(|| stop_at);
            }
        })
    }

    #[test]
    fn the_last_words_before_the_stop_are_kept_and_later_ones_cut() {
        let expected: Vec<i16> = (1..=100).flat_map(|i| [i; 160]).collect();
        for late in [0, 200, 600, 900] {
            let (mut tape, path) = tape("stop", Source::Microphone);
            let now = Cell::new(0);
            // Every packet comes this many milliseconds late; the stop is at 1 s.
            let packets = packets(2 * SECOND, SECOND * late / 1000);
            let mut script = Script { now: &now, packets, fail_at: i64::MAX, replaced_at: i64::MAX };
            assert!(matches!(run(&mut script, &mut tape, SECOND), Ok(Ended::Stopped)), "{late}");
            assert!(tape.close(SECOND).1.is_empty());
            let heard = samples(&path);
            assert_eq!(heard.len(), expected.len(), "{late}");
            assert!(heard == expected, "the sound itself differs: {late}");
        }
    }

    #[test]
    fn an_end_that_never_came_is_reported() {
        let (mut tape, path) = tape("end", Source::Microphone);
        let now = Cell::new(0);
        let mut packets = packets(2 * SECOND, 0);
        // The last 150 ms before the stop never come.
        packets.truncate(85);
        let mut script = Script { now: &now, packets, fail_at: i64::MAX, replaced_at: i64::MAX };
        let error = run(&mut script, &mut tape, SECOND).err().unwrap();
        tape.fail(now.get(), error.to_string());
        assert_eq!(tape.close(SECOND).1.len(), 1);
        assert_eq!(samples(&path).len(), 16_000);
    }

    /// Let the tape read these packets in one go at `now`.
    fn take(tape: &mut Tape, now: i64, stop: i64, packets: &[(Option<i64>, i16)]) {
        let ready = packets.iter().map(|(time, value)| (0, Packet { time: *time, samples: vec![*value; 1600] }));
        let clock = Cell::new(now);
        let mut script = Script { now: &clock, packets: ready.collect(), fail_at: i64::MAX, replaced_at: i64::MAX };
        if stop != 0 {
            tape.times.finish(|| stop);
        }
        assert!(tape.take(&mut script, now, &|| now).unwrap());
    }

    #[test]
    fn nothing_after_the_stop_gets_into_the_recording() {
        for late in [Some(SECOND * 101 / 100), None] {
            let (mut tape, path) = tape("after", Source::System);
            take(&mut tape, SECOND, 0, &[(Some(SECOND * 87 / 100), 5)]);
            take(&mut tape, SECOND * 12 / 10, SECOND, &[(late, 7)]);
            tape.close(SECOND);
            let heard = samples(&path);
            assert_eq!((heard.len(), heard.iter().filter(|s| **s == 7).count()), (16_000, 0));
        }
        // Stored before the stop was known.
        let (mut tape, path) = tape("before", Source::System);
        take(&mut tape, SECOND, 0, &[(Some(SECOND * 95 / 100), 5)]);
        tape.close(SECOND);
        assert_eq!(samples(&path).len(), 16_000);
    }

    #[test]
    fn bytes_from_windows_become_samples() {
        assert_eq!(decode(&[1, 0, 255, 255, 0, 128], false), [1, -1, -32768]);
        assert_eq!(decode(&[1, 0, 255, 255], true), [0, 0]);
    }

    #[test]
    fn silence_is_on_disk_before_the_recording_ends() {
        let (mut tape, path) = tape("ahead", Source::System);
        let now = Cell::new(0);
        let mut script = Script { now: &now, packets: VecDeque::new(), fail_at: 3 * SECOND, replaced_at: i64::MAX };
        assert!(run(&mut script, &mut tape, i64::MAX).is_err());
        let size = std::fs::metadata(&path).unwrap().len();
        assert!((44 + 2 * 38_000..44 + 2 * 41_000).contains(&size), "{size}");
    }

    #[test]
    fn a_silent_output_still_fills_the_track_in_time() {
        let (mut tape, path) = tape("silent", Source::System);
        let now = Cell::new(0);
        let late = Packet { time: Some(2 * SECOND), samples: vec![7; 160] };
        let mut script =
            Script { now: &now, packets: [(2 * SECOND + STEP, late)].into(), fail_at: i64::MAX, replaced_at: i64::MAX };
        run(&mut script, &mut tape, 3 * SECOND).unwrap();
        assert_eq!(tape.close(3 * SECOND), (true, vec![]));
        let heard = samples(&path);
        assert_eq!(heard.len(), 48_000);
        assert_eq!((heard[31_999], heard[32_000], heard[32_159], heard[32_160]), (0, 7, 7, 0));
    }

    #[test]
    fn a_lost_device_is_reported_with_its_time() {
        let (mut tape, path) = tape("lost", Source::Microphone);
        let now = Cell::new(0);
        let mut script =
            Script { now: &now, packets: packets(5 * SECOND, 0), fail_at: 2 * SECOND, replaced_at: i64::MAX };
        let error = run(&mut script, &mut tape, i64::MAX).err().unwrap();
        tape.fail(now.get(), error.to_string());
        assert_eq!(tape.meter.problem().as_deref(), Some("unplugged"));
        tape.works_again(4 * SECOND);
        assert_eq!(tape.meter.problem(), None);
        assert_eq!(tape.close(5 * SECOND).1, ["Microphone is missing from 0:00:02 to 0:00:04: unplugged"]);
        assert_eq!(samples(&path).len(), 80_000);
    }

    #[test]
    fn silence_before_a_lost_output_is_not_called_lost() {
        let (mut tape, _) = tape("quiet", Source::System);
        let now = Cell::new(0);
        let mut script = Script { now: &now, packets: packets(SECOND, 0), fail_at: 6 * SECOND, replaced_at: i64::MAX };
        let error = run(&mut script, &mut tape, i64::MAX).err().unwrap();
        tape.fail(now.get(), error.to_string());
        tape.works_again(8 * SECOND);
        assert_eq!(tape.close(9 * SECOND).1, ["Computer sound is missing from 0:00:05 to 0:00:08: unplugged"]);
    }

    #[test]
    fn sound_without_a_time_stays_where_it_was_heard() {
        let (mut tape, path) = tape("untimed", Source::System);
        // All three waited and are read 0.4 s after they were heard.
        take(&mut tape, SECOND * 7 / 10, 0, &[(Some(0), 1), (None, 2), (Some(SECOND / 5), 3)]);
        // The same after a long silence.
        take(&mut tape, SECOND * 45 / 10, 0, &[(None, 4), (Some(4 * SECOND), 5)]);
        // Before a silence: the next sound must not pull it away.
        take(&mut tape, 5 * SECOND, 0, &[(None, 6)]);
        take(&mut tape, 7 * SECOND, 0, &[(Some(69 * SECOND / 10), 7)]);
        let warning = "Computer sound: Windows gave no time for 0.30 s of sound; a fraction of a second around it may be missing.";
        assert_eq!(tape.close(7 * SECOND).1, [warning]);
        let heard = samples(&path);
        assert_eq!([0, 1600, 3200, 4800].map(|i| heard[i]), [1, 2, 3, 0]);
        assert_eq!([62_399, 62_400, 64_000, 65_600].map(|i| heard[i]), [0, 4, 5, 0]);
        assert_eq!([78_399, 78_400, 80_000, 110_400].map(|i| heard[i]), [0, 6, 0, 7]);
    }

    #[test]
    fn a_microphone_that_falls_silent_is_an_error_and_an_output_is_not() {
        for (source, fails) in [(Source::Microphone, true), (Source::System, false)] {
            let (mut tape, _) = tape(source.file(), source);
            let now = Cell::new(0);
            let mut script =
                Script { now: &now, packets: packets(SECOND, 0), fail_at: i64::MAX, replaced_at: i64::MAX };
            assert_eq!(run(&mut script, &mut tape, 5 * SECOND).is_err(), fails);
        }
    }

    #[test]
    fn a_new_device_is_noticed_quickly() {
        let (mut tape, _) = tape("replaced", Source::System);
        let now = Cell::new(0);
        let mut script =
            Script { now: &now, packets: packets(5 * SECOND, 0), fail_at: i64::MAX, replaced_at: SECOND / 2 };
        assert!(matches!(run(&mut script, &mut tape, i64::MAX), Ok(Ended::Replaced)));
        assert!(now.get() <= SECOND / 2 + 2 * STEP, "{}", now.get());
    }

    #[test]
    fn an_unused_communications_device_leaves_no_file() {
        let (tape, path) = tape("calls", Source::Calls);
        assert_eq!(tape.close(SECOND), (false, vec![]));
        assert!(!path.exists());
    }

    /// What `packets` puts into the sample at this moment.
    fn said(at: i64) -> i16 {
        (at / STEP + 1) as i16
    }

    #[test]
    fn a_pause_is_cut_out_of_every_track_at_the_same_place() {
        // Inside a packet, and longer and shorter than the wait for late packets.
        for (pause, resume) in [(1_003_125, 3_007_500), (1_003_125, 1_503_125), (1_000_000, 1_000_625)] {
            let (from, to) = (pause * 10, resume * 10);
            let mut tracks = Vec::new();
            for (source, late) in [(Source::Microphone, 300), (Source::System, 0)] {
                let (mut tape, path) = tape(&format!("pause-{}-{resume}", source.file()), source);
                let now = Cell::new(0);
                let packets = packets(6 * SECOND, SECOND * late / 1000);
                let mut script = Script { now: &now, packets, fail_at: i64::MAX, replaced_at: i64::MAX };
                let order = |times: &Times, now: i64| match now {
                    now if now >= 5 * SECOND => {
                        times.finish(|| 5 * SECOND);
                    }
                    now if now >= to => times.pause(false, || to),
                    now if now >= from => times.pause(true, || from),
                    _ => {}
                };
                while !matches!(run_with(&mut script, &mut tape, order).unwrap(), Ended::Stopped) {}
                assert_eq!(tape.close(5 * SECOND).1, Vec::<String>::new());
                tracks.push(samples(&path));
            }
            assert_eq!(tracks[0].len() as i64, (5 * SECOND - (to - from)) / SAMPLE);
            assert!(tracks[0] == tracks[1], "the tracks differ: {resume}");
            let cut = (from / SAMPLE) as usize;
            assert_eq!(tracks[0][cut - 1], said(from - SAMPLE));
            assert_eq!(tracks[0][cut], said(to));
            assert_eq!(*tracks[0].last().unwrap(), said(5 * SECOND - SAMPLE));
        }
    }

    #[test]
    fn nothing_is_kept_while_a_source_is_off() {
        let (mut tape, path) = tape("off", Source::Microphone);
        let now = Cell::new(0);
        let (off, on) = (SECOND + 31_250, 4 * SECOND + 31_250);
        let mut script =
            Script { now: &now, packets: packets(6 * SECOND, 0), fail_at: i64::MAX, replaced_at: i64::MAX };
        let order = |times: &Times, now: i64| match now {
            now if now >= 5 * SECOND => {
                times.finish(|| 5 * SECOND);
            }
            now if now >= on => times.switch(Side::Microphone, true, || on),
            now if now >= off => times.switch(Side::Microphone, false, || off),
            _ => {}
        };
        // Switched off, the source lets go of its device at once.
        assert!(matches!(run_with(&mut script, &mut tape, order), Ok(Ended::Off)));
        assert!(now.get() < off + 10 * STEP, "{}", now.get());
        now.set(on);
        tape.times.switch(Side::Microphone, true, || on);
        assert!(matches!(run_with(&mut script, &mut tape, order), Ok(Ended::Stopped)));
        assert_eq!(tape.close(5 * SECOND), (true, vec![]));
        let heard = samples(&path);
        let [off, on] = [off, on].map(|time| (time / SAMPLE) as usize);
        assert_eq!(heard.len(), 80_000);
        assert_eq!([heard[off - 1], heard[off], heard[on - 1], heard[on]], [101, 0, 0, 401]);
        assert!(heard[off..on].iter().all(|s| *s == 0) && !heard[on..].contains(&0));
    }

    #[test]
    fn a_microphone_that_was_never_on_leaves_no_file() {
        let (mut tape, path) = tape("never", Source::Microphone);
        tape.times = Arc::new(Times::new(0, [true, false]));
        take(&mut tape, SECOND, 0, &[(Some(SECOND / 2), 5)]);
        tape.fill(SECOND).unwrap();
        assert!(!path.exists());
        // Switched on for a moment, it has a track as long as the others.
        tape.times.switch(Side::Microphone, true, || 2 * SECOND);
        take(&mut tape, 3 * SECOND, 0, &[(Some(19 * SECOND / 10), 6), (Some(2 * SECOND), 7)]);
        tape.times.switch(Side::Microphone, false, || 21 * SECOND / 10);
        assert_eq!(tape.close(3 * SECOND), (true, vec![]));
        let heard = samples(&path);
        assert_eq!((heard.len(), heard.iter().position(|s| *s != 0)), (48_000, Some(32_000)));
        assert_eq!(heard.iter().filter(|s| **s == 7).count(), 1600);
    }

    #[test]
    fn computer_sound_that_is_off_is_silence() {
        let (mut tape, path) = tape("computer", Source::System);
        tape.times = Arc::new(Times::new(0, [false, true]));
        take(&mut tape, SECOND, 0, &[(Some(SECOND / 2), 5)]);
        assert_eq!(tape.close(SECOND), (true, vec![]));
        assert_eq!(samples(&path), [0; 16_000]);
        let calls = Times::new(0, [false, true]);
        assert!(calls.kept(Source::Calls, 0, SECOND).is_empty());
        assert_eq!(calls.kept(Source::Microphone, 0, SECOND), [(0, SECOND)]);
    }

    #[test]
    fn a_device_that_fails_while_it_is_off_is_not_missed() {
        let (mut tape, _) = tape("resting", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(9 * SECOND / 10), 5)]);
        // Lost at 1 s, switched off at 3 s: two seconds are missing, not more.
        tape.fail(2 * SECOND, "unplugged".into());
        tape.times.switch(Side::Microphone, false, || 3 * SECOND);
        tape.rest(3 * SECOND).unwrap();
        assert_eq!(tape.meter.problem(), None);
        // It fails once more on its way out, and when it is on again.
        tape.fail(4 * SECOND, "unplugged".into());
        tape.warnings.truncate(1);
        tape.lost = Some((3 * 16_000, "late".into()));
        tape.rest(3 * SECOND).unwrap();
        tape.times.switch(Side::Microphone, true, || 10 * SECOND);
        tape.fail(11 * SECOND, "busy".into());
        assert_eq!(
            tape.close(12 * SECOND).1,
            [
                "Microphone is missing from 0:00:01 to 0:00:03: unplugged",
                "Microphone is missing from 0:00:10 to 0:00:12: busy"
            ]
        );
    }

    #[test]
    fn the_same_order_twice_changes_nothing() {
        let times = Times::new(0, [true, true]);
        times.pause(false, || 5);
        times.pause(true, || SECOND);
        times.pause(true, || 2 * SECOND);
        // A pause inside a stretch that is off counts once.
        times.switch(Side::Microphone, false, || SECOND / 2);
        assert_eq!(times.off_since(Source::Microphone), Some(SECOND / 2));
        assert_eq!(times.off_since(Source::System), Some(SECOND));
        times.pause(false, || 3 * SECOND);
        times.pause(false, || 4 * SECOND);
        assert_eq!(times.position(5 * SECOND), 3 * RATE);
        assert_eq!(
            (times.position(SECOND), times.position(2 * SECOND), times.position(3 * SECOND)),
            (RATE, RATE, RATE)
        );
        assert_eq!(times.off_since(Source::System), None);
        assert_eq!(times.on_since(Source::System), 3 * SECOND);
        assert_eq!(times.kept(Source::System, 0, 5 * SECOND), [(0, SECOND), (3 * SECOND, 5 * SECOND)]);
    }

    #[test]
    fn a_short_gap_is_kept_to_the_sample() {
        for length in [1, 320, 800, 816] {
            let (mut tape, path) = tape(&format!("short-{length}"), Source::Microphone);
            let (off, on) = (SECOND / 2, SECOND / 2 + length * SAMPLE);
            tape.times.switch(Side::Microphone, false, || off);
            tape.times.switch(Side::Microphone, true, || on);
            let now = Cell::new(0);
            let mut script =
                Script { now: &now, packets: packets(2 * SECOND, 0), fail_at: i64::MAX, replaced_at: i64::MAX };
            assert!(matches!(run(&mut script, &mut tape, SECOND), Ok(Ended::Stopped)));
            assert_eq!(tape.close(SECOND), (true, vec![]));
            let expected: Vec<i16> =
                (0..16_000i64).map(|i| if (8000..8000 + length).contains(&i) { 0 } else { said(i * SAMPLE) }).collect();
            assert!(samples(&path) == expected, "{length}");
        }
    }

    #[test]
    fn sound_without_a_time_from_after_the_switch_is_left_out() {
        // The clock was read before the switch and the packets after it.
        let (mut tape, path) = tape("late-untimed", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(89 * SECOND / 100), 1)]);
        let now = Cell::new(SECOND);
        let packets = [Packet { time: None, samples: vec![7; 480] }].into_iter().map(|packet| (0, packet)).collect();
        let mut script = Script { now: &now, packets, fail_at: i64::MAX, replaced_at: i64::MAX };
        tape.times.switch(Side::Microphone, false, || 101 * SECOND / 100);
        assert!(tape.take(&mut script, SECOND, &|| 102 * SECOND / 100).unwrap());
        tape.close(2 * SECOND);
        assert!(!samples(&path).contains(&7));
    }

    #[test]
    fn a_device_without_times_is_heard_after_the_first_switch() {
        let (mut tape, path) = tape("untimed", Source::Microphone);
        tape.times = Arc::new(Times::new(0, [true, false]));
        tape.times.switch(Side::Microphone, true, || 10 * SECOND);
        (tape.seen, tape.emptied) = (10 * SECOND, 10 * SECOND);
        take(&mut tape, 102 * SECOND / 10, 0, &[(None, 3)]);
        take(&mut tape, 103 * SECOND / 10, 0, &[(None, 4)]);
        tape.close(11 * SECOND);
        let heard = samples(&path);
        assert_eq!([3, 4].map(|v| heard.iter().filter(|s| **s == v).count()), [1600, 1600]);
    }

    #[test]
    fn a_device_without_times_is_heard_again_after_a_very_quick_switch() {
        // So quick that the device was never closed.
        let (mut tape, path) = tape("quick", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(9 * SECOND / 10), 1)]);
        tape.times.switch(Side::Microphone, false, || SECOND);
        tape.times.switch(Side::Microphone, true, || 1001 * SECOND / 1000);
        take(&mut tape, 11 * SECOND / 10, 0, &[(None, 2)]);
        take(&mut tape, 3 * SECOND, 0, &[(None, 3)]);
        take(&mut tape, 31 * SECOND / 10, 0, &[(None, 4)]);
        tape.close(4 * SECOND);
        let heard = samples(&path);
        assert_eq!([2, 4].map(|v| heard.iter().filter(|s| **s == v).count()), [0, 1600]);
    }

    #[test]
    fn what_was_dated_ahead_is_kept_when_the_device_fails_before_the_stop() {
        let (mut tape, path) = tape("dated-ahead", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(95 * SECOND / 100), 5)]);
        tape.times.finish(|| 11 * SECOND / 10);
        tape.close(11 * SECOND / 10);
        assert_eq!(samples(&path).iter().filter(|s| **s == 5).count(), 1600);
    }

    #[test]
    fn sound_from_before_the_recording_is_not_moved_into_it() {
        let (mut tape, path) = tape("earlier", Source::System);
        take(&mut tape, SECOND, 0, &[(Some(-SECOND / 10), 8), (Some(0), 9)]);
        tape.close(SECOND);
        let heard = samples(&path);
        assert!(!heard.contains(&8) && heard[..1600].iter().all(|s| *s == 9));
        // Begun a moment before: only the rest of it, in its place.
        let (mut tape, path) = self::tape("just-before", Source::System);
        take(&mut tape, SECOND, 0, &[(Some(-4 * SECOND / 100), 8)]);
        tape.close(SECOND);
        assert_eq!(samples(&path).iter().filter(|s| **s == 8).count(), 960);
    }

    #[test]
    fn tolerated_differences_do_not_reach_into_the_silence() {
        let (mut tape, path) = tape("drift", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(9 * SECOND / 10), 1)]);
        tape.times.switch(Side::Microphone, false, || 101 * SECOND / 100);
        tape.times.switch(Side::Microphone, true, || 103 * SECOND / 100);
        take(&mut tape, 2 * SECOND, 0, &[(Some(98 * SECOND / 100), 2), (Some(108 * SECOND / 100), 3)]);
        tape.close(2 * SECOND);
        assert!(samples(&path)[16_160..16_480].iter().all(|s| *s == 0));
    }

    #[test]
    fn the_sound_right_before_the_switch_does_not_reach_into_the_silence() {
        let (mut tape, path) = tape("drift-end", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(9 * SECOND / 10), 1)]);
        tape.times.switch(Side::Microphone, false, || 108 * SECOND / 100);
        tape.times.switch(Side::Microphone, true, || 11 * SECOND / 10);
        take(&mut tape, 2 * SECOND, 0, &[(Some(98 * SECOND / 100), 2)]);
        tape.close(2 * SECOND);
        assert!(samples(&path)[17_280..17_600].iter().all(|s| *s == 0));
    }

    #[test]
    fn a_late_packet_does_not_cut_what_is_there() {
        let (mut tape, path) = tape("late", Source::System);
        tape.times.switch(Side::Computer, false, || 105 * SECOND / 100);
        tape.times.switch(Side::Computer, true, || 108 * SECOND / 100);
        take(&mut tape, 2 * SECOND, 0, &[(Some(95 * SECOND / 100), 1), (Some(11 * SECOND / 10), 2)]);
        take(&mut tape, 2 * SECOND, 0, &[(Some(SECOND), 3)]);
        tape.close(2 * SECOND);
        assert_eq!(samples(&path).iter().filter(|s| **s == 2).count(), 1600);
    }

    #[test]
    fn packets_dated_ahead_go_before_a_later_one_without_a_time() {
        let (mut tape, path) = tape("order", Source::Microphone);
        let now = Cell::new(SECOND);
        let times = [(Some(SECOND), 5), (None, 6)];
        let packets = times.map(|(time, value)| (0, Packet { time, samples: vec![value; 1600] })).into();
        let mut script = Script { now: &now, packets, fail_at: i64::MAX, replaced_at: i64::MAX };
        assert!(tape.take(&mut script, SECOND, &|| 12 * SECOND / 10).unwrap());
        tape.close(2 * SECOND);
        let heard = samples(&path);
        assert_eq!([5, 6].map(|v| heard.iter().filter(|s| **s == v).count()), [1600, 1600]);
    }

    #[test]
    fn what_arrived_before_the_failure_is_not_reported_as_missing() {
        let (mut tape, path) = tape("arrived", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(SECOND), 5)]);
        tape.fail(SECOND, "gone".into());
        tape.times.switch(Side::Microphone, false, || 108 * SECOND / 100);
        tape.times.finish(|| 12 * SECOND / 10);
        assert_eq!(tape.close(12 * SECOND / 10), (true, vec![]));
        assert_eq!(samples(&path).iter().filter(|s| **s == 5).count(), 1280);
    }

    #[test]
    fn switched_off_just_before_the_stop_nothing_is_reported() {
        let (mut tape, _path) = tape("off-stop", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(9 * SECOND / 10), 1)]);
        tape.times.switch(Side::Microphone, false, || SECOND);
        tape.fail(11 * SECOND / 10, "gone".into());
        tape.times.finish(|| 12 * SECOND / 10);
        assert_eq!(tape.close(12 * SECOND / 10), (true, vec![]));
    }

    #[test]
    fn sound_without_a_time_near_a_switch_is_left_out() {
        let (mut tape, path) = tape("unsure", Source::Microphone);
        take(&mut tape, SECOND, 0, &[(Some(9 * SECOND / 10), 1)]);
        tape.times.switch(Side::Microphone, false, || SECOND);
        tape.times.switch(Side::Microphone, true, || 2 * SECOND);
        // It may come from the second in which the microphone was off.
        take(&mut tape, 21 * SECOND / 10, 0, &[(None, 2), (Some(2 * SECOND), 3)]);
        take(&mut tape, 22 * SECOND / 10, 0, &[(None, 4)]);
        tape.close(3 * SECOND);
        let heard = samples(&path);
        assert_eq!([1, 2, 3, 4].map(|v| heard.iter().filter(|s| **s == v).count()), [1600, 0, 1600, 1600]);
        assert!(heard[16_000..32_000].iter().all(|s| *s == 0));
    }
}
