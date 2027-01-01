//! One copy of the program at a time. A second one asks the first to show its
//! window: it may be hidden near the clock.

use std::path::Path;
use windows_core::HSTRING;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateEventW(security: *const u8, manual: i32, on: i32, name: *const u16) -> isize;
    fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> isize;
    fn SetEvent(event: isize) -> i32;
    fn WaitForSingleObject(object: isize, milliseconds: u32) -> u32;
    fn CloseHandle(object: isize) -> i32;
}

#[link(name = "user32")]
unsafe extern "system" {
    fn AllowSetForegroundWindow(process: u32) -> i32;
}

/// Copies with another data folder have nothing to do with each other.
fn name(home: &Path) -> HSTRING {
    let home: String = home.to_string_lossy().to_lowercase().chars().map(|c| if c == '\\' { '/' } else { c }).collect();
    HSTRING::from(format!("Local\\Pikov LiveSTT {home}"))
}

/// Calls `show` each time another copy is started.
pub fn listen(home: &Path, show: impl Fn() + Send + 'static) {
    // SAFETY: the name ends with a zero and outlives the call.
    let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, name(home).as_ptr()) };
    if event == 0 {
        return;
    }
    std::thread::spawn(move || {
        // SAFETY: the event is never closed while the program runs.
        while unsafe { WaitForSingleObject(event, u32::MAX) } == 0 {
            show();
        }
    });
}

/// Asks the running copy to show its window. False if there is none that listens.
pub fn show_the_other(home: &Path) -> bool {
    const MODIFY: u32 = 2;
    const ANY: u32 = u32::MAX;
    // SAFETY: the name ends with a zero and outlives the call; the handle is closed once.
    unsafe {
        let event = OpenEventW(MODIFY, 0, name(home).as_ptr());
        if event == 0 {
            return false;
        }
        // Windows lets only the program the user has just started come to the front.
        AllowSetForegroundWindow(ANY);
        let done = SetEvent(event) != 0;
        CloseHandle(event);
        done
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_copy_reaches_the_first_one_of_the_same_folder() {
        let home = std::env::temp_dir().join(format!("live-stt-only-{}", std::process::id()));
        assert!(!show_the_other(&home));
        let (said, heard) = std::sync::mpsc::channel();
        listen(&home, move || said.send(()).unwrap());
        assert!(!show_the_other(&home.join("another")));
        assert!(heard.recv_timeout(std::time::Duration::from_millis(200)).is_err());
        for _ in 0..2 {
            assert!(show_the_other(&home));
            heard.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        }
    }
}
