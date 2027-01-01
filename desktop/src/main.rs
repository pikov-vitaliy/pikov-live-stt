#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Pikov LiveSTT: records meetings and transcribes them on this computer.

mod app;
mod capture;
mod export;
mod library;
mod meetings;
mod minutes;
mod server;
mod track;

use app::{App, Res, Settings, data_dir};
use std::fs::OpenOptions;
use std::os::windows::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::windows::IconExtWindows;
use tao::window::WindowBuilder;
use wry::{WebContext, WebViewBuilder};

/// The recognition scripts lie next to the program. One that was just built is
/// in the `target` folder of the source, and `cargo run` names that folder.
fn engine() -> Res<PathBuf> {
    let program = std::env::current_exe()?;
    let target = program.ancestors().skip(2).take(2).find(|dir| dir.ends_with("target"));
    let built = target.and_then(|dir| dir.parent()).map(|source| source.join("engine"));
    let source = std::env::var_os("CARGO_MANIFEST_DIR").map(|dir| PathBuf::from(dir).join("engine"));
    [Some(program.with_file_name("engine")), built, source]
        .into_iter()
        .flatten()
        .find(|dir| dir.join("transcribe_meeting.py").is_file())
        .ok_or_else(|| "the engine folder is missing next to the program".into())
}

/// For scripts and assistants that read the meetings: Markdown files in a folder
/// of their choice. Only reads, so the program may be open and recording.
fn export_all(folder: &str, since: &str) -> Res<()> {
    let since = match chrono::NaiveDate::parse_from_str(since, "%Y-%m-%d") {
        Ok(day) => day.format("%Y%m%d").to_string(),
        Err(_) if since.is_empty() => String::new(),
        Err(_) => return Err(format!("{since} is not a date like 2027-01-31").into()),
    };
    let settings = Settings::load(&data_dir())?;
    if !settings.meetings.is_dir() {
        return Err(format!("there is no folder {}", settings.meetings.display()).into());
    }
    let store = meetings::Store::open(settings.meetings)?;
    let mut failed = 0;
    for line in export::files_for_reading(&store, folder.as_ref(), &since, settings.language == "ru")? {
        failed += line["problem"].is_string() as u32;
        println!("{line}");
    }
    if failed > 0 { Err(format!("{failed} meetings could not be read").into()) } else { Ok(()) }
}

fn run() -> Res<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
    match arguments.as_slice() {
        ["--export", folder] => return export_all(folder, ""),
        ["--export", folder, since] => return export_all(folder, since),
        ["--export", ..] => return Err("use: pikov-live-stt.exe --export FOLDER [2027-01-31]".into()),
        _ => {}
    }
    let home = data_dir();
    std::fs::create_dir_all(&home)?;
    // A second copy would take the recording in progress for a broken one.
    let _only = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(home.join("running.lock"))
        .map_err(|_| "Pikov LiveSTT is already running")?;
    let app = App::new(Settings::load(&home)?, engine()?)?;
    if let [flag, port] = arguments.as_slice()
        && *flag == "--no-window"
    {
        println!("{}", server::serve(app, port.parse()?)?);
        loop {
            std::thread::park();
        }
    }
    let address = server::serve(app.clone(), 0)?;
    let events = EventLoopBuilder::<()>::with_user_event().build();
    let saved = events.create_proxy();
    let window = WindowBuilder::new()
        .with_title("Pikov LiveSTT")
        // The number build.rs gives to the icon.
        .with_window_icon(tao::window::Icon::from_resource(1, None).ok())
        .with_inner_size(tao::dpi::LogicalSize::new(1120.0, 760.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(420.0, 520.0))
        .build(&events)?;
    let mut context = WebContext::new(Some(home.join("window")));
    let page = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&address)
        // The page says that everything typed in it is stored.
        .with_ipc_handler(move |_| {
            let _ = saved.send_event(());
        })
        .build(&window)?;
    let mut asked: Option<Instant> = None;
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                let again = asked.is_some_and(|at| at.elapsed() < Duration::from_secs(20));
                if app.is_recording() {
                    // Closing by accident must not end the recording of a meeting.
                    window.set_minimized(true);
                } else if again {
                    // The page does not answer, or the user has seen why it stays.
                    *flow = ControlFlow::Exit;
                } else {
                    let _ = page.evaluate_script("closing()");
                    asked = Some(Instant::now());
                }
            }
            Event::UserEvent(()) if !app.is_recording() => *flow = ControlFlow::Exit,
            _ => {}
        }
    })
}

fn main() {
    if let Err(error) = run() {
        let text = error.to_string();
        eprintln!("{text}");
        message(&text);
        std::process::exit(1);
    }
}

fn message(text: &str) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(window: isize, text: *const u16, title: *const u16, kind: u32) -> i32;
    }
    if std::env::args().len() > 1 {
        return;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (text, title) = (wide(text), wide("Pikov LiveSTT"));
    // SAFETY: both strings end with a zero and outlive the call.
    unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x10) };
}
