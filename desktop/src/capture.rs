//! Records what Windows plays and what the microphone hears.

use crate::track::{RATE, TOLERANCE, Track};
use std::error::Error;
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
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
/// How long after the stop packets recorded before it may still arrive.
const DRAIN: i64 = SECOND;
/// Windows reports a new default device itself; this is only the second look.
const LOOK_FOR_DEVICES: i64 = SECOND;
const SAVE: i64 = SECOND * 5;
/// A working microphone sends packets all the time, even in silence.
const MICROPHONE_SILENT: i64 = SECOND * 2;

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

    fn set_problem(&self, problem: Option<String>) {
        *self.problem.lock().unwrap() = problem;
    }

    fn hear(&self, samples: &[i16]) {
        let peak = samples.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0) as f32 / 32768.0;
        if peak > f32::from_bits(self.level.load(Ordering::Relaxed)) {
            self.level.store(peak.to_bits(), Ordering::Relaxed);
        }
    }
}

pub struct Recorder {
    /// Zero while recording, then the moment at which every track ends.
    stop: Arc<AtomicI64>,
    begin: i64,
    threads: Vec<(Source, JoinHandle<Closed>)>,
    pub system: Arc<Meter>,
    pub calls: Arc<Meter>,
    pub microphone: Arc<Meter>,
}

impl Recorder {
    pub fn start(dir: &Path, with_microphone: bool) -> Self {
        let stop = Arc::new(AtomicI64::new(0));
        let (system, calls, microphone) = <(Arc<Meter>, Arc<Meter>, Arc<Meter>)>::default();
        let begin = clock();
        let mut sources = vec![(Source::System, system.clone()), (Source::Calls, calls.clone())];
        if with_microphone {
            sources.push((Source::Microphone, microphone.clone()));
        }
        let threads = sources
            .into_iter()
            .map(|(source, meter)| {
                let tape = Tape::new(source, Track::new(dir.join(source.file())), begin, meter);
                let stop = stop.clone();
                (source, thread::spawn(move || record(tape, &stop)))
            })
            .collect();
        Self { stop, begin, threads, system, calls, microphone }
    }

    pub fn seconds(&self) -> f64 {
        (clock() - self.begin) as f64 / SECOND as f64
    }

    /// Stop every track at the same moment and wait until the files are
    /// complete.
    pub fn finish(self) -> Recorded {
        let end = clock();
        self.stop.store(end, Ordering::SeqCst);
        let (mut warnings, mut calls) = (Vec::new(), false);
        for (source, thread) in self.threads {
            match thread.join() {
                Ok((exists, found)) => {
                    calls |= exists && source == Source::Calls;
                    warnings.extend(found);
                }
                Err(_) => warnings.push(format!("{}: recording stopped unexpectedly.", source.name())),
            }
        }
        Recorded { seconds: (end - self.begin) as f64 / SECOND as f64, calls, warnings }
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
fn clock() -> i64 {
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
    begin: i64,
    meter: Arc<Meter>,
    /// An output that answers and sends nothing is silent, not lost.
    answered: i64,
    /// Samples for which Windows gave no usable time.
    untimed: usize,
    lost: Option<(i64, String)>,
    warnings: Vec<String>,
}

impl Tape {
    fn new(source: Source, track: Track, begin: i64, meter: Arc<Meter>) -> Self {
        Self { source, track, begin, meter, answered: begin, untimed: 0, lost: None, warnings: Vec::new() }
    }

    fn position(&self, time: i64) -> i64 {
        (time - self.begin) * RATE / SECOND
    }

    /// Store everything that waits in `input`, up to the stop. Returns whether
    /// there was anything.
    fn take(&mut self, input: &mut dyn Input, now: i64, stop: &AtomicI64) -> Res<bool> {
        let mut untimed = Vec::new();
        let mut some = false;
        let result = loop {
            match input.read() {
                Ok(Some(Packet { time: Some(time), samples })) => {
                    // Sound without a time is placed right before this packet.
                    let position = self.position(time) - untimed.len() as i64;
                    untimed.extend(samples);
                    self.store(position, std::mem::take(&mut untimed), stop)?;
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
        let position = (self.position(now) - untimed.len() as i64).max(self.track.heard());
        self.store(position, untimed, stop)?;
        result
    }

    /// The stop is looked at for every packet, so nothing later gets in.
    fn store(&mut self, position: i64, mut samples: Vec<i16>, stop: &AtomicI64) -> Res<()> {
        if let Some(end) = stopped(stop) {
            samples.truncate((self.position(end) - position).max(0) as usize);
        }
        let stored = self.track.write_at(position, &samples)?;
        self.meter.hear(stored);
        Ok(())
    }

    /// Windows sends nothing while an output is silent, so silence is written here.
    fn fill(&mut self, time: i64) -> Res<()> {
        if self.source != Source::Calls || self.track.started() {
            self.track.fill_to(self.position(time))?;
        }
        Ok(())
    }

    fn fail(&mut self, now: i64, reason: String) {
        self.meter.set_problem(Some(reason.clone()));
        let from = self.track.heard().max(self.position(self.answered)).min(self.position(now));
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

    /// Complete the track at `end`.
    fn close(mut self, end: i64) -> Closed {
        let position = self.position(end);
        let result = self.track.cut_to(position).map_err(Into::into).and_then(|()| self.fill(end));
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

/// The moment of the stop, if the recording was stopped.
fn stopped(stop: &AtomicI64) -> Option<i64> {
    Some(stop.load(Ordering::SeqCst)).filter(|end| *end != 0)
}

fn minutes(seconds: i64) -> String {
    format!("{}:{:02}:{:02}", seconds / 3600, seconds % 3600 / 60, seconds % 60)
}

enum Ended {
    Stopped,
    Replaced,
}

/// Move packets to the tape until the recording is stopped or Windows switches
/// to another device.
fn pump(input: &mut dyn Input, tape: &mut Tape, stop: &AtomicI64, now: &dyn Fn() -> i64) -> Res<Ended> {
    let start = now();
    let (mut saved, mut looked, mut heard) = (start, start, start);
    loop {
        // Look at the stop before the packets: everything up to it is still taken.
        let end = stopped(stop);
        let time = now();
        if tape.take(input, time, stop)? {
            heard = time;
        }
        if tape.source != Source::Microphone {
            tape.answered = time;
        }
        match end {
            Some(end) if tape.track.heard() >= tape.position(end) => return Ok(Ended::Stopped),
            Some(end) if time > end + DRAIN => {
                if tape.source == Source::Microphone && tape.track.heard() + TOLERANCE < tape.position(end) {
                    return Err("the last sound did not arrive".into());
                }
                return Ok(Ended::Stopped);
            }
            Some(_) => {}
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

fn record(mut tape: Tape, stop: &AtomicI64) -> Closed {
    let _ = windows_core::init_mta();
    let mut watch = None;
    let mut previous: Option<Device> = None;
    while stopped(stop).is_none() {
        // One watch for the whole recording: a change is noticed even while this
        // source has no device of its own.
        let opened = match &watch {
            Some(watch) => Ok(Rc::clone(watch)),
            None => Watch::new().map(|new| Rc::clone(watch.insert(Rc::new(new)))),
        }
        .and_then(|watch| Device::open(tape.source, watch));
        // The old device is read until the new one runs, so nothing falls between.
        if let Some(mut old) = previous.take()
            && let Err(error) = tape.take(&mut old, clock(), stop)
        {
            tape.fail(clock(), error.to_string());
        }
        let ended = match opened {
            Ok(Some(mut device)) => {
                tape.works_again(clock());
                let ended = pump(&mut device, &mut tape, stop, &clock);
                previous = Some(device);
                ended
            }
            Ok(None) => {
                let since = clock();
                tape.works_again(since);
                tape.answered = since;
                while stopped(stop).is_none()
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
            let _ = tape.track.save();
            thread::sleep(Duration::from_millis(300));
        }
    }
    tape.close(stop.load(Ordering::SeqCst))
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
        (Tape::new(source, Track::new(path.clone()), 0, Arc::default()), path)
    }

    fn samples(path: &Path) -> Vec<i16> {
        std::fs::read(path).unwrap()[44..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    /// Run `pump` on a clock that moves ten milliseconds per look.
    fn run(script: &mut Script, tape: &mut Tape, stop_at: i64) -> Res<Ended> {
        let (now, stop) = (script.now, AtomicI64::new(0));
        pump(script, tape, &stop, &|| {
            now.set(now.get() + STEP);
            if now.get() >= stop_at {
                stop.store(stop_at, Ordering::SeqCst);
            }
            now.get()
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
        assert!(tape.take(&mut script, now, &AtomicI64::new(stop)).unwrap());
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
}
