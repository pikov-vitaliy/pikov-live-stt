//! The icon near the clock: starts and stops a recording without the window,
//! shows whether one is running, and brings the window back.

use crate::app::Res;
use std::sync::Arc;
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

/// The numbers build.rs gives to the icons.
pub const ICON: u16 = 1;
pub const RECORDING: u16 = 2;

pub enum Asked {
    Start,
    Stop,
    Show,
    Exit,
}

pub struct Tray {
    icon: TrayIcon,
    start: MenuItem,
    stop: MenuItem,
    show: MenuItem,
    exit: MenuItem,
    recording: bool,
    busy: bool,
    russian: bool,
}

impl Tray {
    pub fn new(ask: impl Fn(Asked) + Clone + Send + Sync + 'static) -> Res<Self> {
        let item = || MenuItem::new("", true, None);
        let (start, stop, show, exit) = (item(), item(), item(), item());
        let line = PredefinedMenuItem::separator;
        let menu = Menu::with_items(&[&start, &stop, &line(), &show, &line(), &exit])?;
        let icon = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .with_icon(Icon::from_resource(ICON, None)?)
            .build()?;
        let tray = Self { icon, start, stop, show, exit, recording: false, busy: false, russian: false };
        tray.label();
        let [start, stop, show, exit] = [&tray.start, &tray.stop, &tray.show, &tray.exit].map(|item| item.id().clone());
        let chosen = ask.clone();
        MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
            if event.id == start {
                chosen(Asked::Start);
            } else if event.id == stop {
                chosen(Asked::Stop);
            } else if event.id == show {
                chosen(Asked::Show);
            } else if event.id == exit {
                chosen(Asked::Exit);
            }
        })));
        TrayIconEvent::set_event_handler(Some(move |event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                ask(Asked::Show);
            }
        }));
        Ok(tray)
    }

    /// Shows whether a recording is running, and whether closing would lose a part
    /// of one. Called again and again, so a change that Explorer has missed is repeated.
    pub fn state(&mut self, recording: bool, busy: bool) {
        if self.recording != recording
            && let Ok(icon) = Icon::from_resource(if recording { RECORDING } else { ICON }, None)
            && self.icon.set_icon(Some(icon)).is_ok()
        {
            self.recording = recording;
            self.label();
        }
        self.start.set_enabled(!recording);
        self.stop.set_enabled(recording);
        if self.busy != busy {
            self.busy = busy;
            // An accidental click must not end the recording of a meeting.
            self.exit.set_enabled(!busy);
        }
    }

    pub fn russian(&mut self, russian: bool) {
        self.russian = russian;
        self.label();
    }

    fn label(&self) {
        let (start, stop, show, exit, on) = if self.russian {
            ("Начать запись", "Остановить запись", "Открыть Pikov LiveSTT", "Выход", "идёт запись")
        } else {
            ("Start recording", "Stop recording", "Open Pikov LiveSTT", "Exit", "recording")
        };
        self.start.set_text(start);
        self.stop.set_text(stop);
        self.show.set_text(show);
        self.exit.set_text(exit);
        let tip = if self.recording { format!("Pikov LiveSTT – {on}") } else { "Pikov LiveSTT".into() };
        let _ = self.icon.set_tooltip(Some(tip));
    }
}
