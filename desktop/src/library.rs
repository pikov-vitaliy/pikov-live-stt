//! Finding meetings and counting their size. Nothing is indexed: the files are
//! read for every search, so an answer is never older than the texts.

use crate::meetings::{Meeting, Store, TRANSCRIPT, default_name, read_json};
use crate::minutes::{MINUTES, Minutes};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;

/// Places shown for one meeting. The rest is only counted.
const SHOWN: usize = 3;

/// Only what a search needs; the words stay where they were read.
#[derive(Deserialize)]
struct Words<'a> {
    #[serde(borrow, default)]
    run: Cow<'a, str>,
    #[serde(borrow, default)]
    names: BTreeMap<Cow<'a, str>, Cow<'a, str>>,
    #[serde(borrow)]
    turns: Vec<Said<'a>>,
    #[serde(borrow, default)]
    echo: Vec<Said<'a>>,
}

#[derive(Deserialize)]
struct Said<'a> {
    #[serde(borrow)]
    speaker: Cow<'a, str>,
    start: f64,
    #[serde(borrow)]
    text: Cow<'a, str>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Place {
    /// "title", "notes", "minutes", "turns" or "echo".
    pub part: &'static str,
    pub index: usize,
    pub start: f64,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct Found {
    pub id: String,
    pub total: usize,
    pub places: Vec<Place>,
}

#[derive(Debug, Default, Serialize)]
pub struct Answer {
    pub found: Vec<Found>,
    /// Meetings whose text could not be read. Silence would look like "nothing there".
    pub unread: Vec<String>,
}

fn plain(text: &str) -> String {
    text.to_lowercase().replace('ё', "е")
}

/// The words around the first match, so a long turn shows why it was found.
fn around(text: &str, words: &[String]) -> String {
    const BEFORE: usize = 60;
    const LENGTH: usize = 220;
    let letters: Vec<char> = text.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).collect();
    if letters.len() <= LENGTH {
        return letters.into_iter().collect();
    }
    let lower = plain(text);
    let at = words.iter().filter_map(|w| lower.find(w.as_str())).min().unwrap_or(0);
    // Lower case may have another length, so this is a place close to the match.
    let at = lower[..at].chars().count().min(letters.len() - 1);
    let mut from = at.saturating_sub(BEFORE);
    while from > 0 && letters[from - 1] != ' ' {
        from -= 1;
    }
    let to = (from + LENGTH).min(letters.len());
    let cut: String = letters[from..to].iter().collect();
    format!("{}{}{}", if from > 0 { "… " } else { "" }, cut.trim(), if to < letters.len() { " …" } else { "" })
}

/// Every word must be in the title, in the notes or in one turn. The name of the
/// speaker counts as a part of the turn.
fn look(meeting: &Meeting, dir: &Path, words: &[String]) -> Result<Found, String> {
    let mut found = Found { id: meeting.id.clone(), total: 0, places: Vec::new() };
    let mut check = |part, index, start, context: &str, text: &str| {
        let whole = format!("{} {}", plain(context), plain(text));
        if words.iter().all(|word| whole.contains(word)) {
            found.total += 1;
            if found.places.len() < SHOWN {
                found.places.push(Place { part, index, start, text: around(text, words) });
            }
        }
    };
    let bytes = if meeting.has_text { std::fs::read(dir.join(TRANSCRIPT)).map_err(|e| e.to_string())? } else { vec![] };
    let text: Option<Words> =
        meeting.has_text.then(|| serde_json::from_slice(&bytes)).transpose().map_err(|e| e.to_string())?;
    check("title", 0, 0.0, "", &meeting.title);
    check("notes", 0, 0.0, "", &meeting.notes);
    if let Some(Minutes { body, text_run, names, .. }) = read_json(&dir.join(MINUTES)).map_err(|e| e.to_string())? {
        check("minutes", 0, 0.0, "", &body.summary);
        let same = text.as_ref().filter(|text| text.run == text_run);
        for task in &body.tasks {
            let name = match same {
                Some(text) => text.names.get(task.speaker.as_str()).map(|name| name.to_string()),
                None => names.get(&task.speaker).cloned(),
            }
            .unwrap_or_default();
            check("minutes", 0, 0.0, &format!("{} {name}", task.who), &format!("{} {}", task.text, task.due));
        }
        for point in body.decisions.iter().chain(&body.questions) {
            check("minutes", 0, 0.0, "", &point.text);
        }
    }
    if let Some(text) = &text {
        for (part, turns) in [("turns", &text.turns), ("echo", &text.echo)] {
            for (index, turn) in turns.iter().enumerate() {
                let name = text.names.get(&turn.speaker).map(|name| name.to_string());
                let name = name
                    .unwrap_or_else(|| default_name(&turn.speaker, false) + " " + &default_name(&turn.speaker, true));
                check(part, index, turn.start, &name, &turn.text);
            }
        }
    }
    Ok(found)
}

/// Meetings outside the trash that contain all the words, newest first.
pub fn search(store: &Store, query: &str) -> std::io::Result<Answer> {
    let words: Vec<String> = plain(query).split_whitespace().map(str::to_string).collect();
    if words.is_empty() {
        return Ok(Answer::default());
    }
    let meetings: Vec<_> = store.list()?.into_iter().filter(|m| m.deleted.is_empty()).collect();
    let next = AtomicUsize::new(0);
    let (send, results) = mpsc::channel();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            let (send, next, meetings, words) = (send.clone(), &next, &meetings, &words);
            scope.spawn(move || {
                while let Some(meeting) = meetings.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let result = if meeting.damaged {
                        Err(meeting.note.clone())
                    } else {
                        store.dir(&meeting.id).map_err(|e| e.to_string()).and_then(|dir| look(meeting, &dir, words))
                    };
                    let _ = send.send((meeting.id.clone(), result));
                }
            });
        }
    });
    drop(send);
    let mut answer = Answer::default();
    for (id, result) in results {
        match result {
            Ok(found) if found.total > 0 => answer.found.push(found),
            Ok(_) => {}
            Err(error) => answer.unread.push(format!("{id}: {error}")),
        }
    }
    answer.found.sort_by(|a, b| b.id.cmp(&a.id));
    answer.unread.sort();
    Ok(answer)
}

/// Bytes taken by sound and by everything else, and whether every file was counted.
pub fn sizes(store: &Store, id: &str) -> (u64, u64, bool) {
    let (mut sound, mut other, mut whole) = (0, 0, true);
    let Some(entries) = store.dir(id).ok().and_then(|dir| std::fs::read_dir(dir).ok()) else {
        return (0, 0, false);
    };
    for entry in entries {
        match entry.and_then(|entry| Ok((entry.file_name(), entry.metadata()?.len()))) {
            Ok((name, size)) if name.to_string_lossy().ends_with(".json") => other += size,
            Ok((_, size)) => sound += size,
            Err(_) => whole = false,
        }
    }
    (sound, other, whole)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store(name: &str) -> Store {
        let root = std::env::temp_dir().join(format!("live-stt-library-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        Store::open(root).unwrap()
    }

    fn add(store: &Store, title: &str, turns: &[(&str, &str)]) -> String {
        let id = store.create(title).unwrap().id;
        let turns: Vec<_> =
            turns.iter().map(|(who, text)| json!({"speaker": who, "start": 1.5, "end": 2.0, "text": text})).collect();
        let text = json!({"run": "1", "model": "m", "language": "ru", "seconds": 9.0, "names": {"1": "Анна"}, "turns": turns, "echo": [{"speaker": "me", "start": 3.0, "end": 4.0, "text": "эхо \"в кавычках\""}]});
        std::fs::write(store.dir(&id).unwrap().join(TRANSCRIPT), text.to_string()).unwrap();
        id
    }

    fn found(store: &Store, query: &str) -> Vec<(String, usize, &'static str, usize)> {
        let answer = search(store, query).unwrap();
        answer.found.into_iter().map(|f| (f.id, f.total, f.places[0].part, f.places[0].index)).collect()
    }

    #[test]
    fn all_words_must_be_in_one_place() {
        let store = store("words");
        let a = add(&store, "Бюджет", &[("1", "Ёлка стоит в холле"), ("2", "Срок – пятница")]);
        let b = add(&store, "Other", &[("2", "елка")]);
        assert_eq!(found(&store, "ЕЛКА"), [(b.clone(), 1, "turns", 0), (a.clone(), 1, "turns", 0)]);
        assert_eq!(found(&store, "ёлка холле"), [(a.clone(), 1, "turns", 0)]);
        assert!(found(&store, "елка пятница").is_empty());
        assert_eq!(found(&store, "анна елка"), [(a.clone(), 1, "turns", 0)]);
        assert_eq!(found(&store, "говорящий 2 срок"), [(a.clone(), 1, "turns", 1)]);
        assert_eq!(found(&store, "бюджет"), [(a.clone(), 1, "title", 0)]);
        assert_eq!(found(&store, "кавычках")[0].2, "echo");
        assert!(found(&store, "  ").is_empty());
        store.write_notes(&a, "", "спросить про лифт").unwrap();
        assert_eq!(found(&store, "лифт"), [(a.clone(), 1, "notes", 0)]);
        store.update(&a, |m| m.folder = "Проект".into()).unwrap();
        assert!(found(&store, "проект бюджет").is_empty());
        store.update(&a, |m| m.deleted = "now".into()).unwrap();
        assert!(found(&store, "лифт").is_empty());
    }

    #[test]
    fn what_cannot_be_read_is_named() {
        let store = store("unread");
        let a = add(&store, "x", &[("1", "слово")]);
        std::fs::write(store.dir(&a).unwrap().join(TRANSCRIPT), b"{").unwrap();
        let b = store.create("слово").unwrap().id;
        let answer = search(&store, "слово").unwrap();
        assert_eq!(answer.found.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), [b.as_str()]);
        assert!(answer.unread.len() == 1 && answer.unread[0].starts_with(&a));
    }

    #[test]
    fn only_the_first_places_are_shown_and_a_long_one_is_cut() {
        let store = store("cut");
        let long = format!("{} İстанбул находка {}", "слово ".repeat(100), "хвост ".repeat(100));
        add(&store, "x", &[("1", &long), ("1", "находка"), ("1", "находка"), ("1", "находка")]);
        let answer = search(&store, "находка").unwrap();
        assert_eq!((answer.found[0].total, answer.found[0].places.len()), (4, 3));
        let cut = &answer.found[0].places[0].text;
        assert!(cut.contains("находка") && cut.starts_with('…') && cut.ends_with('…') && cut.chars().count() < 230);
    }

    #[test]
    fn sound_and_text_are_counted_apart() {
        let store = store("sizes");
        let id = store.create("x").unwrap().id;
        let before = sizes(&store, &id);
        std::fs::write(store.dir(&id).unwrap().join("system.wav"), [0; 1000]).unwrap();
        std::fs::write(store.dir(&id).unwrap().join("text-1.json"), [0; 10]).unwrap();
        assert_eq!(sizes(&store, &id), (1000, before.1 + 10, true));
        assert_eq!(sizes(&store, "20000101-000000"), (0, 0, false));
    }

    /// Run with `cargo test --release -- --ignored --nocapture`.
    #[test]
    #[ignore = "a measurement, not a check"]
    fn a_thousand_hours() {
        let store = store("thousand");
        let words = ["совещание", "проверка", "сборка", "отчёт", "вопрос", "сроки", "команда", "решение"];
        for n in 0..1000 {
            let said: Vec<String> = (0..700)
                .map(|t| (0..13).map(|w| words[(n * 7 + t * 3 + w * w) % 8]).collect::<Vec<_>>().join(" "))
                .collect();
            let turns: Vec<_> = said.iter().map(|text| ("1", text.as_str())).collect();
            let id = add(&store, &format!("Meeting {n}"), &turns);
            // Ids are seconds, and a thousand meetings do not start in one.
            let other = format!("2026{:04}-{:06}", n % 1000 + 1000, n);
            std::fs::rename(store.dir(&id).unwrap(), store.dir(&other).unwrap()).unwrap();
        }
        for query in ["сроки", "нетслова", "решение команда"] {
            let clock = std::time::Instant::now();
            let found = search(&store, query).unwrap().found.len();
            println!("{query}: {found} in {:?}", clock.elapsed());
        }
        let clock = std::time::Instant::now();
        let list = store.list().unwrap();
        let listed = clock.elapsed();
        let sound: u64 = list.iter().map(|m| sizes(&store, &m.id).1).sum();
        println!("list in {listed:?}, sizes in {:?}, {} MB", clock.elapsed() - listed, sound >> 20);
        std::fs::remove_dir_all(store.root()).unwrap();
    }
}
