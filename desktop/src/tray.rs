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
    /// Start, or stop if a recording is running.
    Record,
    Show,
    Exit,
}

pub struct Tray {
    icon: TrayIcon,
    record: MenuItem,
    show: MenuItem,
    exit: MenuItem,
    recording: bool,
    russian: bool,
}

impl Tray {
    pub fn new(ask: impl Fn(Asked) + Clone + Send + Sync + 'static) -> Res<Self> {
        let item = || MenuItem::new("", true, None);
        let (record, show, exit) = (item(), item(), item());
        let line = PredefinedMenuItem::separator;
        let menu = Menu::with_items(&[&record, &line(), &show, &line(), &exit])?;
        let icon = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .with_icon(Icon::from_resource(ICON, None)?)
            .build()?;
        let tray = Self { icon, record, show, exit, recording: false, russian: false };
        tray.label();
        let (first, other) = (tray.record.id().clone(), tray.exit.id().clone());
        let shown = tray.show.id().clone();
        let chosen = ask.clone();
        MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
            if event.id == first {
                chosen(Asked::Record);
            } else if event.id == shown {
                chosen(Asked::Show);
            } else if event.id == other {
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

    /// Shows the state of the recording. True if it has changed.
    pub fn recording(&mut self, now: bool) -> bool {
        if self.recording == now {
            return false;
        }
        self.recording = now;
        let _ = self.icon.set_icon(Icon::from_resource(if now { RECORDING } else { ICON }, None).ok());
        self.label();
        true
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
        self.record.set_text(if self.recording { stop } else { start });
        self.show.set_text(show);
        self.exit.set_text(exit);
        // An accidental click must not end the recording of a meeting.
        self.exit.set_enabled(!self.recording);
        let tip = if self.recording { format!("Pikov LiveSTT – {on}") } else { "Pikov LiveSTT".into() };
        let _ = self.icon.set_tooltip(Some(tip));
    }
}
