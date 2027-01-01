//! The icon near the clock: starts and stops a recording without the window,
//! shows whether both sides of the conversation are heard, and brings the window back.

use crate::app::{Capturing, Res};
use std::sync::Arc;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

/// The numbers build.rs gives to the icons.
pub const ICON: u16 = 1;
pub const RECORDING: u16 = 2;

/// The icon without anything on it, 32 by 32 pixels, for the pictures drawn here.
const PLAIN: &[u8; 4 * SIZE * SIZE] = include_bytes!("../tray.rgba");
const SIZE: usize = 32;
/// Seconds after which a side counts as silent.
const LATELY: f64 = 10.0;

#[derive(Clone, Copy)]
pub enum Asked {
    Start,
    /// Pause, or go on after one.
    Pause,
    /// The computer sound (0) or the microphone (1).
    Switch(usize),
    Stop,
    Show,
    Exit,
}

/// How one side of the conversation is doing.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Side {
    Off,
    Broken,
    Heard,
    Silent,
}

/// What the picture shows: whether the recording is paused, and both sides.
type Shown = Option<(bool, [Side; 2])>;

fn shown(capturing: Option<&Capturing>) -> Shown {
    let c = capturing?;
    // A working loudspeaker must not hide that the headset for calls does not work.
    let broken = [c.broken[0] || c.broken[1], c.broken[2]];
    let side = |n: usize| match c.silent[n] {
        _ if !c.on[n] => Side::Off,
        _ if broken[n] => Side::Broken,
        Some(seconds) if seconds < LATELY => Side::Heard,
        _ => Side::Silent,
    };
    Some((c.paused, [side(0), side(1)]))
}

/// The icon with a dot or two strokes, and with a bar for each side below.
fn picture(shown: Shown) -> Vec<u8> {
    let mut pixels = PLAIN.to_vec();
    let Some((paused, sides)) = shown else { return pixels };
    let mut fill = |left: usize, top: usize, right: usize, bottom: usize, color: [u8; 4]| {
        for y in top..bottom {
            for x in left..right {
                pixels[4 * (y * SIZE + x)..][..4].copy_from_slice(&color);
            }
        }
    };
    let (dark, amber) = ([20, 28, 27, 255], [255, 184, 40, 255]);
    for (n, side) in sides.into_iter().enumerate() {
        let left = n * 17;
        fill(left, 22, left + 15, SIZE, dark);
        let color = match side {
            Side::Off => dark,
            Side::Broken => [255, 64, 40, 255],
            Side::Heard => [64, 224, 128, 255],
            Side::Silent => [150, 158, 155, 255],
        };
        fill(left + 2, 24, left + 13, SIZE - 2, color);
    }
    if paused {
        fill(17, 0, SIZE, 15, dark);
        fill(20, 2, 23, 13, amber);
        fill(26, 2, 29, 13, amber);
        return pixels;
    }
    for y in 0..16 {
        for x in 16..SIZE {
            // Twice the distance from the middle of the dot, in half pixels.
            let far = (2 * x as i32 - 47).pow(2) + (2 * y as i32 - 15).pow(2);
            let color = if far <= 121 { [230, 32, 24, 255] } else { [255, 255, 255, 255] };
            if far <= 225 {
                pixels[4 * (y * SIZE + x)..][..4].copy_from_slice(&color);
            }
        }
    }
    pixels
}

/// What the pointer over the icon says, in at most 127 characters.
fn tip(shown: Shown, seconds: f64, russian: bool) -> String {
    let Some((paused, sides)) = shown else { return "Pikov LiveSTT".into() };
    let seconds = seconds as u64;
    let time = format!("{}:{:02}:{:02}", seconds / 3600, seconds % 3600 / 60, seconds % 60);
    let word = |side| match (side, russian) {
        (Side::Off, false) => "off",
        (Side::Off, true) => "выключен",
        (Side::Broken, false) => "does not work",
        (Side::Broken, true) => "не работает",
        (Side::Heard, false) => "heard",
        (Side::Heard, true) => "слышно",
        (Side::Silent, false) => "silence",
        (Side::Silent, true) => "тишина",
    };
    let [computer, microphone] = sides.map(word);
    match (russian, paused) {
        (false, true) => format!("Pikov LiveSTT: paused at {time}"),
        (true, true) => format!("Pikov LiveSTT: пауза, {time}"),
        (false, false) => format!("Recording {time}\nComputer: {computer}\nMicrophone: {microphone}"),
        (true, false) => format!("Идёт запись {time}\nЗвук компьютера: {computer}\nМикрофон: {microphone}"),
    }
}

pub struct Tray {
    icon: TrayIcon,
    start: MenuItem,
    pause: MenuItem,
    stop: MenuItem,
    sides: [CheckMenuItem; 2],
    show: MenuItem,
    exit: MenuItem,
    shown: Option<Shown>,
    tip: String,
    /// What the menu says now: language, pause.
    labels: Option<(bool, bool)>,
    russian: bool,
}

impl Tray {
    pub fn new(ask: impl Fn(Asked) + Clone + Send + Sync + 'static) -> Res<Self> {
        let item = || MenuItem::new("", true, None);
        let (start, pause, stop, show, exit) = (item(), item(), item(), item(), item());
        let sides = [(); 2].map(|()| CheckMenuItem::new("", true, true, None));
        let line = PredefinedMenuItem::separator;
        let menu =
            Menu::with_items(&[&start, &pause, &stop, &line(), &sides[0], &sides[1], &line(), &show, &line(), &exit])?;
        let icon = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .with_icon(Icon::from_resource(ICON, None)?)
            .build()?;
        let ids = [&start, &pause, &stop, &show, &exit].map(|item| item.id().clone());
        let checks = [sides[0].id().clone(), sides[1].id().clone()];
        let chosen = ask.clone();
        MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
            // Only the number of the item comes here. What it means now is known to the event loop.
            if let Some(n) = ids.iter().position(|id| *id == event.id) {
                chosen([Asked::Start, Asked::Pause, Asked::Stop, Asked::Show, Asked::Exit][n]);
            } else if let Some(n) = checks.iter().position(|id| *id == event.id) {
                chosen(Asked::Switch(n));
            }
        })));
        TrayIconEvent::set_event_handler(Some(move |event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                ask(Asked::Show);
            }
        }));
        let tip = String::new();
        Ok(Self { icon, start, pause, stop, sides, show, exit, shown: None, tip, labels: None, russian: false })
    }

    /// Shows the recording, whether closing would lose a part of one, and what the
    /// next recording will take. Called again and again, so a change that Explorer
    /// has missed is repeated.
    pub fn state(&mut self, capturing: Option<&Capturing>, busy: bool, next: [bool; 2]) {
        let now = shown(capturing);
        if self.shown != Some(now) {
            let icon = match now {
                // As sharp as Windows wants it.
                None => Icon::from_resource(ICON, None).ok(),
                now => Icon::from_rgba(picture(now), SIZE as u32, SIZE as u32).ok(),
            };
            if icon.is_some_and(|icon| self.icon.set_icon(Some(icon)).is_ok()) {
                self.shown = Some(now);
            }
        }
        let tip = tip(now, capturing.map_or(0.0, |c| c.seconds), self.russian);
        if self.tip != tip && self.icon.set_tooltip(Some(&tip)).is_ok() {
            self.tip = tip;
        }
        let paused = capturing.is_some_and(|c| c.paused);
        if self.labels != Some((self.russian, paused)) {
            self.labels = Some((self.russian, paused));
            self.label(paused);
        }
        let recording = capturing.is_some();
        for (item, enabled) in [(&self.start, !recording), (&self.pause, recording), (&self.stop, recording)] {
            if item.is_enabled() != enabled {
                item.set_enabled(enabled);
            }
        }
        for (item, on) in self.sides.iter().zip(capturing.map_or(next, |c| c.on)) {
            if item.is_checked() != on {
                item.set_checked(on);
            }
        }
        // An accidental click must not end the recording of a meeting.
        if self.exit.is_enabled() == busy {
            self.exit.set_enabled(!busy);
        }
    }

    pub fn russian(&mut self, russian: bool) {
        self.russian = russian;
    }

    fn label(&self, paused: bool) {
        let texts = match (self.russian, paused) {
            (true, false) => ["Начать запись", "Пауза", "Остановить запись", "Открыть Pikov LiveSTT", "Выход"],
            (true, true) => ["Начать запись", "Продолжить", "Остановить запись", "Открыть Pikov LiveSTT", "Выход"],
            (false, false) => ["Start recording", "Pause", "Stop recording", "Open Pikov LiveSTT", "Exit"],
            (false, true) => ["Start recording", "Resume", "Stop recording", "Open Pikov LiveSTT", "Exit"],
        };
        for (item, text) in [&self.start, &self.pause, &self.stop, &self.show, &self.exit].into_iter().zip(texts) {
            item.set_text(text);
        }
        let sides = if self.russian {
            ["Звук компьютера", "Мой микрофон"]
        } else {
            ["Computer sound", "My microphone"]
        };
        for (item, text) in self.sides.iter().zip(sides) {
            item.set_text(text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capturing() -> Capturing {
        Capturing {
            id: "x".into(),
            seconds: 36_000.0 * 9.0,
            paused: false,
            on: [true; 2],
            tab: false,
            silent: [Some(1.0), None],
            broken: [false; 3],
        }
    }

    #[test]
    fn every_side_says_how_it_is_doing() {
        let now = capturing();
        assert_eq!(shown(Some(&now)).unwrap(), (false, [Side::Heard, Side::Silent]));
        // The headset for calls does not work although the loudspeaker does.
        let now = Capturing { broken: [false, true, false], silent: [Some(1.0), Some(11.0)], ..now };
        assert_eq!(shown(Some(&now)).unwrap().1, [Side::Broken, Side::Silent]);
        let now = Capturing { on: [false, true], broken: [false, true, true], ..now };
        assert_eq!(shown(Some(&now)).unwrap().1, [Side::Off, Side::Broken]);
        assert!(shown(None).is_none());
    }

    #[test]
    fn pictures_differ_and_the_text_fits() {
        let sides = [Side::Off, Side::Broken, Side::Heard, Side::Silent];
        let mut pictures = vec![picture(None)];
        for paused in [false, true] {
            for (a, b) in sides.into_iter().flat_map(|a| sides.map(|b| (a, b))) {
                let now = Some((paused, [a, b]));
                pictures.push(picture(now));
                for russian in [false, true] {
                    // What Windows shows at most.
                    assert!(tip(now, capturing().seconds, russian).encode_utf16().count() <= 127);
                }
            }
        }
        let all = pictures.len();
        pictures.sort();
        pictures.dedup();
        assert_eq!(pictures.len(), all);
    }
}
