//! The language model for the minutes: whether it is on this computer, and its download.

use crate::app::{App, Job, Res, collect, data_dir, last_line, spawn};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::Arc;
use std::time::Duration;

/// The same names as in `engine/local_model.py`.
const ENGINE: &str = "llama-b13880";
const MODEL: &str = "gemma-4-12b-it-qat-q4_0.gguf";

pub fn dir() -> PathBuf {
    data_dir().join("engine-data").join("minutes")
}

fn downloaded(dir: &Path) -> bool {
    dir.join(MODEL).is_file() && dir.join(ENGINE).join("llama-server.exe").is_file()
}

/// Ollama has the same model already: no need to download it again.
fn in_ollama() -> bool {
    let models = std::env::var_os("OLLAMA_MODELS")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join(".ollama").join("models")));
    models.is_some_and(|models| {
        models.join("manifests").join("registry.ollama.ai").join("library").join("gemma4").join("12b-it-qat").is_file()
    })
}

/// Ends the processes in it, and everything they have started, when it is dropped
/// or when this program ends in any way.
pub struct Group(isize);

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(security: *const u8, name: *const u16) -> isize;
    fn SetInformationJobObject(job: isize, class: i32, information: *const Limits, size: u32) -> i32;
    fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

/// JOBOBJECT_EXTENDED_LIMIT_INFORMATION
#[repr(C)]
#[derive(Default)]
struct Limits {
    times: [i64; 2],
    flags: u32,
    working_set: [usize; 2],
    processes: u32,
    affinity: usize,
    classes: [u32; 2],
    transfers: [u64; 6],
    memory: [usize; 4],
}

impl Group {
    pub fn of(child: &Child) -> std::io::Result<Self> {
        use std::os::windows::io::AsRawHandle;
        const KILL_ON_JOB_CLOSE: u32 = 0x2000;
        let limits = Limits { flags: KILL_ON_JOB_CLOSE, ..Limits::default() };
        // SAFETY: the handles are valid, `limits` has the layout Windows expects and outlives the call.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job == 0 {
                return Err(std::io::Error::last_os_error());
            }
            let group = Self(job);
            if SetInformationJobObject(job, 9, &raw const limits, size_of::<Limits>() as u32) == 0
                || AssignProcessToJobObject(job, child.as_raw_handle() as isize) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(group)
        }
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and is closed once.
        unsafe { CloseHandle(self.0) };
    }
}

#[derive(Default)]
pub struct Model {
    /// The download in progress; dropping it stops the download.
    running: Option<Group>,
    /// Tells this download from the one that was stopped before.
    run: u64,
    progress: f64,
    problem: Option<String>,
    /// Meetings whose minutes wait for the model, with the minutes they had then.
    then: BTreeMap<String, Option<Vec<u8>>>,
}

impl App {
    /// `state`: "ready", "loading" or "absent". Someone with a model server of
    /// their own has nothing to download.
    pub fn model_state(&self) -> Value {
        let model = self.model.lock().unwrap();
        let state = match &model.running {
            Some(_) => "loading",
            None if self.model_found() => "ready",
            None => "absent",
        };
        json!({"state": state, "progress": model.progress, "problem": model.problem,
            "here": downloaded(&dir()), "own": self.own_model()})
    }

    fn model_found(&self) -> bool {
        !self.own_model() || downloaded(&dir()) || in_ollama()
    }

    /// The minutes as they are now: what the user corrects later is not replaced.
    fn minutes_now(&self, id: &str) -> Option<Vec<u8>> {
        std::fs::read(self.store.dir(id).ok()?.join("minutes.json")).ok()
    }

    /// True if the minutes can be created now. During the download the meeting waits for its end.
    pub fn minutes_now_or_later(&self, id: &str) -> bool {
        let mut model = self.model.lock().unwrap();
        if model.running.is_some() {
            model.then.insert(id.into(), self.minutes_now(id));
            return false;
        }
        self.model_found()
    }

    /// The user turns the minutes on, perhaps in a meeting that has none yet, or off.
    pub fn minutes_here(self: &Arc<Self>, on: bool, then: Option<&str>) -> Res<()> {
        let _one_at_a_time = self.switching.lock().unwrap();
        self.choose("minutes_download", on)?;
        if on {
            self.get_model(then)?;
        } else {
            self.stop_model();
        }
        Ok(())
    }

    /// Download the model in the background, and then draw up the minutes of this meeting.
    pub fn get_model(self: &Arc<Self>, then: Option<&str>) -> Res<()> {
        let mut model = self.model.lock().unwrap();
        // The model of Ollama will do, unless it has just failed in a meeting or the download has begun.
        let enough =
            then.is_none() && model.problem.is_none() && in_ollama() && !dir().join(format!("{MODEL}.part")).is_file();
        if model.running.is_none() && (!self.own_model() || downloaded(&dir()) || enough) {
            drop(model);
            return then.map_or(Ok(()), |id| self.draw_up(id));
        }
        model.then.extend(then.map(|id| (id.to_string(), self.minutes_now(id))));
        if model.running.is_some() {
            return Ok(());
        }
        let mut command = self.script("local_model.py");
        command.arg(dir());
        let (mut child, group) = spawn(&mut command)?;
        model.running = Some(group);
        model.run += 1;
        model.problem = None;
        let (app, run) = (self.clone(), model.run);
        std::thread::spawn(move || {
            let errors = collect(child.stderr.take().unwrap());
            let mut done = false;
            for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
                let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
                done |= event["done"] == true;
                let mut model = app.model.lock().unwrap();
                if let (true, Some(progress)) = (model.run == run, event["progress"].as_f64()) {
                    model.progress = progress;
                }
            }
            let _ = child.wait();
            let errors = errors.join().unwrap_or_default();
            let then = {
                let mut model = app.model.lock().unwrap();
                if model.run != run || model.running.is_none() {
                    return;
                }
                model.running = None;
                if !done {
                    model.problem = Some(last_line(&errors).to_string());
                    return;
                }
                std::mem::take(&mut model.then)
            };
            for (id, minutes) in then {
                if app.minutes_now(&id) != minutes {
                    continue;
                }
                // It may have been moved to the trash or be in work again.
                if let Err(error) = app.draw_up(&id) {
                    eprintln!("{id}: {error}");
                }
            }
        });
        Ok(())
    }

    /// What has been downloaded stays, and the next download goes on from there.
    fn stop_model(&self) {
        let mut model = self.model.lock().unwrap();
        model.running = None;
        model.problem = None;
        model.then.clear();
    }

    /// Delete the model from the disk.
    pub fn forget_model(&self) -> Res<()> {
        let _one_at_a_time = self.switching.lock().unwrap();
        // No minutes can be started until the files are gone.
        let work = self.work.lock().unwrap();
        if work.minutes || work.queue.iter().any(|(_, job)| *job == Job::Minutes) {
            return Err("the minutes are being created; try again afterwards".into());
        }
        self.choose("minutes_download", false)?;
        self.stop_model();
        // The stopped download may hold its file for a moment.
        for _ in 0..20 {
            match std::fs::remove_dir_all(dir()) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                _ => return Ok(()),
            }
        }
        std::fs::remove_dir_all(dir()).map_err(|e| format!("{}: {e}", dir().display()).into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn the_engine_downloads_what_is_looked_for() {
        let engine = include_str!("../engine/local_model.py");
        assert!(engine.contains(&format!("ENGINE = \"{ENGINE}\"")));
        assert!(engine.contains(&format!("MODEL = \"{MODEL}\"")));
    }

    #[test]
    fn a_group_ends_what_its_processes_have_started() {
        assert_eq!(size_of::<Limits>(), 144);
        // cmd starts ping and waits for it; the pipe closes when both are gone.
        let mut child =
            Command::new("cmd").args(["/c", "ping -n 30 127.0.0.1"]).stdout(Stdio::piped()).spawn().unwrap();
        let group = Group::of(&child).unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert!(lines.by_ref().take(3).all(|line| line.is_ok()));
        let started = std::time::Instant::now();
        drop(group);
        assert!(lines.count() < 25);
        child.wait().unwrap();
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}
