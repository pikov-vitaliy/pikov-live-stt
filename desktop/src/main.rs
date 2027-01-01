#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Pikov LiveSTT: records meetings and transcribes them on this computer.

mod app;
mod capture;
mod export;
mod library;
mod meetings;
mod minutes;
mod model;
mod network;
mod only;
mod server;
mod tab;
mod track;
mod tray;

use app::{App, Res, Settings, data_dir};
use std::fs::OpenOptions;
use std::os::windows::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::windows::{IconExtWindows, WindowExtWindows};
use tao::window::{Icon, Window, WindowBuilder};
use tray::Asked;
use wry::{WebContext, WebViewBuilder};

/// What the user has chosen in the window, as the page wrote it down.
fn choices(home: &std::path::Path) -> serde_json::Value {
    let text = std::fs::read(home.join("window.json")).unwrap_or_default();
    serde_json::from_slice(&text).ok().filter(serde_json::Value::is_object).unwrap_or_else(|| serde_json::json!({}))
}

/// What the event loop hears besides the window itself.
enum Said {
    Page(String),
    Tray(Asked),
    /// The sides chosen in the menu of the icon.
    Sides([bool; 2]),
    Problem(String),
}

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
    let since = match jiff::civil::Date::strptime("%Y-%m-%d", since) {
        Ok(day) => day.strftime("%Y%m%d").to_string(),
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
        ["--version"] => {
            println!("Pikov LiveSTT {}", server::about());
            return Ok(());
        }
        ["--export", ..] => return Err("use: pikov-live-stt.exe --export FOLDER [2027-01-31]".into()),
        _ => {}
    }
    let home = data_dir();
    std::fs::create_dir_all(&home)?;
    // A second copy would take the recording in progress for a broken one.
    let only =
        OpenOptions::new().write(true).create(true).truncate(false).share_mode(0).open(home.join("running.lock"));
    let _only = match only {
        Ok(file) => file,
        Err(_) if only::show_the_other(&home) => return Ok(()),
        Err(_) => return Err("Pikov LiveSTT is already running".into()),
    };
    let app = App::new(Settings::load(&home)?, engine()?)?;
    app.open_to_extension();
    if let [flag, port] = arguments.as_slice()
        && *flag == "--no-window"
    {
        println!("{}", server::serve(app, port.parse()?)?);
        loop {
            std::thread::park();
        }
    }
    let address = server::serve(app.clone(), 0)?;
    let events = EventLoopBuilder::<Said>::with_user_event().build();
    let sender = events.create_proxy();
    let say = move |what| {
        let _ = sender.send_event(what);
    };
    let (typed, clicked, started) = (say.clone(), say.clone(), say.clone());
    let window = WindowBuilder::new()
        .with_title("Pikov LiveSTT")
        .with_window_icon(Icon::from_resource(tray::ICON, None).ok())
        .with_inner_size(tao::dpi::LogicalSize::new(1120.0, 760.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(420.0, 520.0))
        .build(&events)?;
    let mut context = WebContext::new(Some(home.join("window")));
    let page = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&address)
        .with_initialization_script(format!("window.choices = {};", choices(&home)))
        // Links in the Help open in the browser; the window stays what it is.
        .with_new_window_req_handler(|address, _| {
            if address.starts_with("https://") {
                let _ = std::process::Command::new("explorer.exe").arg(address).spawn();
            }
            wry::NewWindowResponse::Deny
        })
        .with_ipc_handler(move |request| typed(Said::Page(request.into_body())))
        .build(&window)?;
    let mut tray = tray::Tray::new(move |asked| clicked(Said::Tray(asked)))?;
    only::listen(&home, move || started(Said::Tray(Asked::Show)));
    let show = |window: &Window| {
        // Shown while still minimised, it would go back to the clock at once.
        window.set_minimized(false);
        window.set_visible(true);
        window.set_focus();
    };
    // The question to the page whether it can be closed, until it answers.
    let mut asked: Option<Instant> = None;
    // The title, the computer sound, the microphone and the folder for a recording started without the page.
    let chosen = choices(&home);
    let sides = chosen["sides"].as_str().unwrap_or("11");
    let next = Arc::new(Mutex::new((String::new(), !sides.starts_with('0'), !sides.ends_with('0'), String::new())));
    tray.russian(chosen["lang"] == "ru");
    // One after another: a quick "off" and "on" must not change places.
    let (orders, waiting) = std::sync::mpsc::channel::<Box<dyn FnOnce() + Send>>();
    std::thread::spawn(move || waiting.into_iter().for_each(|order| order()));
    let (mut dot, mut reported) = (false, [false; 3]);
    let kept = home.join("window.json");
    events.run(move |event, _, flow| {
        // The icon follows the recording, whoever has started or stopped it.
        *flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(500));
        let capturing = app.capturing();
        tray.state(capturing.as_ref(), app.is_recording(), {
            let next = next.lock().unwrap();
            [next.1, next.2]
        });
        if dot != capturing.is_some() {
            dot = !dot;
            let icon = Icon::from_resource(if dot { tray::RECORDING } else { tray::ICON }, None).ok();
            window.set_window_icon(icon.clone());
            window.set_taskbar_icon(icon);
        }
        // A recording without sound must not stay unnoticed behind a hidden window.
        let broken = capturing.as_ref().map_or([false; 3], |c| c.broken);
        if (0..3).any(|source| broken[source] && !reported[source]) {
            show(&window);
        }
        reported = broken;
        if matches!(event, Event::UserEvent(Said::Page(_))) {
            // Whatever the page says, it is alive.
            asked = None;
        }
        let mut close = || {
            if app.is_recording() {
                // Closing by accident must not end the recording of a meeting.
                window.set_visible(false);
            } else if asked.is_some_and(|at| at.elapsed() > Duration::from_secs(5)) {
                // The page does not answer.
                *flow = ControlFlow::Exit;
            } else {
                let _ = page.evaluate_script("closing()");
                asked.get_or_insert_with(Instant::now);
            }
        };
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => close(),
            Event::UserEvent(Said::Tray(Asked::Exit)) => close(),
            // A minimised window lives near the clock.
            Event::WindowEvent { event: WindowEvent::Resized(_), .. } if window.is_minimized() => {
                window.set_visible(false)
            }
            Event::UserEvent(Said::Tray(Asked::Show)) => show(&window),
            // Without the page, which may be busy or broken, and not here: the disk may be slow.
            Event::UserEvent(Said::Tray(what)) => {
                let (app, say, next) = (app.clone(), say.clone(), next.clone());
                let _ = orders.send(Box::new(move || {
                    // A second click finds the work done.
                    let running = app.capturing();
                    let now = running.clone().filter(|now| capturing.as_ref().is_some_and(|then| then.id == now.id));
                    let done = match (what, now) {
                        (Asked::Start, None) if capturing.is_none() => {
                            let (title, system, microphone, folder) = next.lock().unwrap().clone();
                            match app.start(&title, [system, microphone]) {
                                Ok(m) => app.store.update(&m.id, |m| m.folder = folder).map(drop).map_err(Into::into),
                                // Two quick clicks: the other one was first.
                                Err(_) if app.capturing().is_some() => return,
                                Err(error) => Err(error),
                            }
                        }
                        // Here and not in the page: the next recording may be started before the page hears of it.
                        (Asked::Switch(side), _) => {
                            let mut sides = {
                                let next = next.lock().unwrap();
                                running.as_ref().map_or([next.1, next.2], |now| now.on)
                            };
                            sides[side] = !sides[side];
                            let tab = running.as_ref().is_some_and(|now| now.tab);
                            let which = [capture::Side::Computer, capture::Side::Microphone][side];
                            let done = running.map_or(Ok(()), |now| app.switch(&now.id, which, sides[side]));
                            // A tab has its own choice. The next recording is not about it.
                            if done.is_ok() && !tab {
                                let mut next = next.lock().unwrap();
                                (next.1, next.2) = (sides[0], sides[1]);
                                say(Said::Sides(sides));
                            }
                            done
                        }
                        (Asked::Stop, Some(now)) => app.stop(Some(&now.id)).map(drop),
                        (Asked::Pause, Some(now)) => app.pause(&now.id, !now.paused),
                        _ => return,
                    };
                    if let Err(error) = done {
                        say(Said::Problem(error.to_string()));
                    }
                }));
            }
            Event::UserEvent(Said::Sides([computer, microphone])) => {
                let _ = page.evaluate_script(&format!("fromMenu({computer},{microphone})"));
            }
            Event::UserEvent(Said::Problem(text)) => {
                show(&window);
                let _ = page.evaluate_script(&format!("toast({})", serde_json::json!(text)));
            }
            Event::UserEvent(Said::Page(text)) => match text.as_str() {
                // Everything typed in the page is stored.
                "saved" if !app.is_recording() => *flow = ControlFlow::Exit,
                // The page has something to say.
                "show" => show(&window),
                "en" | "ru" => tray.russian(text == "ru"),
                text => {
                    if let Some(about) = text.strip_prefix("next ") {
                        if let Ok(about) = serde_json::from_str::<(String, String)>(about) {
                            let mut next = next.lock().unwrap();
                            (next.0, next.3) = about;
                        }
                    } else if let Some(sides) = text.strip_prefix("sides ") {
                        // Only what was clicked in the page, never what it has heard from here.
                        let mut next = next.lock().unwrap();
                        (next.1, next.2) = (!sides.starts_with('0'), !sides.ends_with('0'));
                    } else if let Some(choices) = text.strip_prefix("keep ") {
                        // The language and the theme. Losing them is not worth a message.
                        let _ = meetings::write_whole(&kept, choices.as_bytes());
                    }
                }
            },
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
