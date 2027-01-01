//! Minutes of a meeting: what came out of it and who does what. A language model
//! on this computer proposes them, the user corrects them.

use crate::export::{Exported, paragraph, safe_name, table, word_file};
use crate::meetings::{Store, TRANSCRIPT, Transcript, default_name, keep_earlier, read_json, version, write_whole};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

pub const MINUTES: &str = "minutes.json";
/// The engine writes here; the minutes are taken over only when they are whole.
const NEW_MINUTES: &str = "minutes.new";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub text: String,
    /// Start of the turn it comes from. What the user added has none.
    #[serde(default)]
    pub start: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Task {
    pub text: String,
    /// A name. It goes before `speaker`, which is a speaker of the transcript.
    #[serde(default)]
    pub who: String,
    #[serde(default)]
    pub speaker: String,
    /// In the words that were said, never a date worked out from them.
    #[serde(default)]
    pub due: String,
    #[serde(default)]
    pub start: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Body {
    pub summary: String,
    pub decisions: Vec<Point>,
    pub tasks: Vec<Task>,
    pub questions: Vec<Point>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Minutes {
    /// Tells the minutes of one run from those of another.
    pub run: String,
    pub model: String,
    #[serde(default)]
    pub edited: bool,
    /// Run of the transcript they were made from: speaker numbers mean something only there.
    #[serde(default)]
    pub text_run: String,
    /// Fingerprint of the words they were made from.
    #[serde(default)]
    pub words: String,
    /// Names of the speakers, for when the transcript is another one.
    #[serde(default)]
    pub names: BTreeMap<String, String>,
    #[serde(flatten)]
    pub body: Body,
}

/// The same for the same words, whatever the speakers are called.
fn fingerprint(transcript: &Transcript) -> String {
    // FNV-1a. The one in the standard library may change with the compiler.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for turn in &transcript.turns {
        for byte in turn.speaker.bytes().chain([0]).chain(turn.text.bytes()).chain([1]) {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("{hash:016x}")
}

impl Minutes {
    pub fn outdated(&self, transcript: &Transcript) -> bool {
        self.words != fingerprint(transcript)
    }

    /// The names to use: those of the transcript, unless it is another one by now.
    pub fn names<'a>(&'a self, transcript: Option<&'a Transcript>) -> &'a BTreeMap<String, String> {
        let same = transcript.filter(|transcript| transcript.run == self.text_run);
        same.map_or(&self.names, |transcript| &transcript.names)
    }

    pub fn who(&self, task: &Task, transcript: Option<&Transcript>, russian: bool) -> String {
        if !task.who.is_empty() || task.speaker.is_empty() {
            return task.who.clone();
        }
        self.names(transcript).get(&task.speaker).cloned().unwrap_or_else(|| default_name(&task.speaker, russian))
    }
}

/// The minutes with the names of their transcript taken along, if that changes
/// them: minutes outlive the text they were made from.
pub fn with_names(dir: &Path) -> io::Result<Option<Vec<u8>>> {
    // A damaged file has no names and must not stop the new text.
    fn whole<T>(error: io::Error) -> io::Result<Option<T>> {
        if error.kind() == io::ErrorKind::InvalidData { Ok(None) } else { Err(error) }
    }
    let minutes: Option<Minutes> = read_json(&dir.join(MINUTES)).or_else(whole)?;
    let transcript: Option<Transcript> = read_json(&dir.join(TRANSCRIPT)).or_else(whole)?;
    let (Some(mut minutes), Some(transcript)) = (minutes, transcript) else { return Ok(None) };
    if minutes.text_run != transcript.run || minutes.names == transcript.names {
        return Ok(None);
    }
    minutes.names = transcript.names;
    Ok(Some(serde_json::to_vec_pretty(&minutes)?))
}

impl Store {
    pub fn minutes(&self, id: &str) -> io::Result<Option<Minutes>> {
        read_json(&self.dir(id)?.join(MINUTES))
    }

    /// Take over the minutes of this run. The ones before stay among the earlier ones.
    pub fn publish_minutes(&self, id: &str, run: &str) -> io::Result<()> {
        let _alone = self.alone();
        let dir = self.dir(id)?;
        let wrong = || io::Error::new(io::ErrorKind::InvalidData, "the model finished without minutes");
        let mut new: Minutes =
            read_json(&dir.join(NEW_MINUTES))?.filter(|new: &Minutes| new.run == run).ok_or_else(wrong)?;
        let transcript: Transcript = read_json(&dir.join(TRANSCRIPT))?.ok_or_else(wrong)?;
        new.words = fingerprint(&transcript);
        (new.text_run, new.names) = (transcript.run, transcript.names);
        keep_earlier(&dir, MINUTES)?;
        write_whole(&dir.join(MINUTES), &serde_json::to_vec_pretty(&new)?)?;
        self.changed();
        // The minutes are in place. A file left here belongs to no later run.
        let _ = std::fs::remove_file(dir.join(NEW_MINUTES));
        Ok(())
    }

    /// Replace what the user looked at with what they made of it.
    pub fn write_minutes(&self, id: &str, version_seen: &str, mut body: Body) -> io::Result<()> {
        let _alone = self.alone();
        let dir = self.dir(id)?;
        let path = dir.join(MINUTES);
        let bytes = std::fs::read(&path)?;
        if version(&bytes) != version_seen {
            return Err(io::Error::other("the minutes have changed; look at them again"));
        }
        for point in body.decisions.iter_mut().chain(&mut body.questions) {
            point.text = point.text.trim().into();
        }
        for task in &mut body.tasks {
            for field in [&mut task.text, &mut task.who, &mut task.due] {
                *field = field.trim().into();
            }
        }
        body.summary = body.summary.trim().into();
        body.decisions.retain(|point| !point.text.is_empty());
        body.questions.retain(|point| !point.text.is_empty());
        body.tasks
            .retain(|task| [&task.text, &task.who, &task.speaker, &task.due].iter().any(|field| !field.is_empty()));
        let mut minutes: Minutes = serde_json::from_slice(&bytes)?;
        if minutes.body == body {
            return Ok(());
        }
        if !minutes.edited {
            keep_earlier(&dir, MINUTES)?;
        }
        (minutes.body, minutes.edited) = (body, true);
        write_whole(&path, &serde_json::to_vec_pretty(&minutes)?)?;
        self.changed();
        Ok(())
    }
}

struct Words {
    minutes: &'static str,
    present: &'static str,
    summary: &'static str,
    decisions: &'static str,
    tasks: &'static str,
    questions: &'static str,
    columns: [&'static str; 3],
}

const ENGLISH: Words = Words {
    minutes: "Minutes",
    present: "Participants",
    summary: "Summary",
    decisions: "Decisions",
    tasks: "Action items",
    questions: "Open questions",
    columns: ["Task", "Owner", "Due"],
};
const RUSSIAN: Words = Words {
    minutes: "Протокол",
    present: "Участники",
    summary: "Краткое содержание",
    decisions: "Решения",
    tasks: "Задачи",
    questions: "Открытые вопросы",
    columns: ["Что сделать", "Кто", "Срок"],
};

/// The minutes as a document to hand over: nothing in it speaks of a recording.
pub fn export(store: &Store, id: &str, format: &str, russian: bool) -> crate::app::Res<Exported> {
    let meeting = store.load(id)?;
    let minutes = store.minutes(id)?.ok_or("this meeting has no minutes yet")?;
    // Without the transcript the names kept with the minutes are used.
    let transcript = store.transcript(id).ok().flatten();
    let words = if russian { RUSSIAN } else { ENGLISH };
    let day = meeting.started.get(..10).unwrap_or(&meeting.started);
    let day = match day.split('-').collect::<Vec<_>>()[..] {
        [year, month, day] if russian => format!("{day}.{month}.{year}"),
        _ => day.to_string(),
    };
    let same = transcript.as_ref().filter(|transcript| transcript.run == minutes.text_run);
    // A list that leaves somebody out would be wrong, so it takes a name for everybody who spoke.
    let names: Option<BTreeSet<&str>> = same.and_then(|transcript| {
        transcript.turns.iter().map(|turn| transcript.names.get(&turn.speaker).map(String::as_str)).collect()
    });
    let present = match names {
        Some(names) => format!("{}: {}", words.present, names.into_iter().collect::<Vec<_>>().join(", ")),
        None => String::new(),
    };
    let body = &minutes.body;
    let rows: Vec<[String; 3]> = body
        .tasks
        .iter()
        .map(|task| [task.text.clone(), minutes.who(task, transcript.as_ref(), russian), task.due.clone()])
        .collect();
    let lists = [(words.decisions, &body.decisions), (words.questions, &body.questions)];
    let bytes = match format {
        "docx" => {
            let mut text = paragraph("Title", &[(&meeting.title, false)]) + &paragraph("", &[(&day, false)]);
            if !present.is_empty() {
                text += &paragraph("", &[(&present, false)]);
            }
            if !body.summary.is_empty() {
                text += &paragraph("Heading1", &[(words.summary, false)]);
                text += &body.summary.lines().map(|line| paragraph("", &[(line, false)])).collect::<String>();
            }
            for (number, (title, points)) in lists.into_iter().enumerate() {
                if number == 1 && !rows.is_empty() {
                    text += &paragraph("Heading1", &[(words.tasks, false)]);
                    text += &table(&words.columns, &rows);
                }
                if !points.is_empty() {
                    text += &paragraph("Heading1", &[(title, false)]);
                }
                for (number, point) in points.iter().enumerate() {
                    text += &paragraph("", &[(&format!("{}. {}", number + 1, point.text), false)]);
                }
            }
            word_file(&text, russian)?
        }
        "md" | "txt" => {
            let marked = format == "md";
            let heading = |title: &str| if marked { format!("\n## {title}\n\n") } else { format!("\n{title}\n\n") };
            let mut text = format!("{}{}\n\n{day}\n", if marked { "# " } else { "" }, meeting.title);
            if !present.is_empty() {
                text += &format!("\n{present}\n");
            }
            if !body.summary.is_empty() {
                text += &format!("{}{}\n", heading(words.summary), body.summary);
            }
            for (number, (title, points)) in lists.into_iter().enumerate() {
                if number == 1 && !rows.is_empty() {
                    text += &heading(words.tasks);
                    if marked {
                        let row = |cells: [&str; 3]| {
                            format!(
                                "| {} |\n",
                                cells.map(|cell| cell.replace('|', "\\|").replace('\n', " ")).join(" | ")
                            )
                        };
                        text += &(row(words.columns) + "|---|---|---|\n");
                        text += &rows.iter().map(|cells| row(cells.each_ref().map(String::as_str))).collect::<String>();
                    } else {
                        for (number, [task, who, due]) in rows.iter().enumerate() {
                            let rest = [who, due].into_iter().filter(|part| !part.is_empty());
                            let line: Vec<&str> = [task].into_iter().chain(rest).map(String::as_str).collect();
                            text += &format!("{}. {}\n", number + 1, line.join("; "));
                        }
                    }
                }
                if !points.is_empty() {
                    text += &heading(title);
                }
                for (number, point) in points.iter().enumerate() {
                    text += &format!("{}. {}\n", number + 1, point.text);
                }
            }
            // Older Windows programs take a file without this mark for another encoding.
            if marked { text.into_bytes() } else { format!("\u{feff}{text}").replace('\n', "\r\n").into_bytes() }
        }
        _ => return Err(format!("unknown format: {format}").into()),
    };
    Ok((format!("{}.{format}", safe_name(&format!("{} - {}", meeting.title, words.minutes))), bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn store(name: &str) -> (Store, String) {
        let root = std::env::temp_dir().join(format!("live-stt-minutes-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let store = Store::open(root).unwrap();
        let id = store.create("Plan | review").unwrap().id;
        put(&store, &id, "transcript.json", &text("7"));
        (store, id)
    }

    fn put(store: &Store, id: &str, name: &str, value: &serde_json::Value) {
        fs::write(store.dir(id).unwrap().join(name), value.to_string()).unwrap();
    }

    fn text(run: &str) -> serde_json::Value {
        json!({"run": run, "model": "m", "language": "en", "seconds": 9.0, "names": {"1": "Anna"}, "turns": [
            {"speaker": "1", "start": 1.0, "end": 2.0, "text": "one"}, {"speaker": "2", "start": 3.0, "end": 4.0, "text": "two"}]})
    }

    fn made(run: &str) -> serde_json::Value {
        json!({"run": run, "model": "m", "summary": "All went well.", "decisions": [{"text": "Ship it", "start": 1.0}],
            "tasks": [{"text": "Send a|b", "speaker": "1", "who": "", "due": "by Friday", "start": 3.0},
                      {"text": "Order", "speaker": "2", "who": "", "due": "", "start": 3.0}, {"text": "Call <Olga>", "speaker": "", "who": "Olga", "due": "", "start": 3.0}],
            "questions": [{"text": "Who pays?", "start": 3.0}]})
    }

    fn seen(store: &Store, id: &str) -> String {
        version(&fs::read(store.dir(id).unwrap().join(MINUTES)).unwrap())
    }

    fn owners(store: &Store, id: &str) -> Vec<String> {
        let (minutes, text) = (store.minutes(id).unwrap().unwrap(), store.transcript(id).unwrap());
        minutes.body.tasks.iter().map(|task| minutes.who(task, text.as_ref(), false)).collect()
    }

    #[test]
    fn only_the_minutes_of_this_run_are_taken_over_and_the_ones_before_stay() {
        let (store, id) = store("publish");
        assert!(store.publish_minutes(&id, "1").is_err());
        put(&store, &id, NEW_MINUTES, &made("1"));
        assert!(store.publish_minutes(&id, "2").is_err());
        assert!(store.minutes(&id).unwrap().is_none());
        store.publish_minutes(&id, "1").unwrap();
        assert!(!store.dir(&id).unwrap().join(NEW_MINUTES).exists());
        assert!(store.earlier(&id).unwrap().is_empty());
        put(&store, &id, NEW_MINUTES, &made("2"));
        store.publish_minutes(&id, "2").unwrap();
        let earlier = store.earlier(&id).unwrap();
        assert_eq!(earlier.len(), 1);
        assert!(earlier[0].name.starts_with("minutes-"));
        store.bring_back(&id, &seen(&store, &id), &earlier[0].name).unwrap();
        assert_eq!(store.minutes(&id).unwrap().unwrap().run, "1");
        assert_eq!(store.transcript(&id).unwrap().unwrap().run, "7");
        assert_eq!(store.earlier(&id).unwrap().len(), 2);
    }

    #[test]
    fn names_follow_the_speaker_but_never_the_number_of_another_text() {
        let (store, id) = store("names");
        put(&store, &id, NEW_MINUTES, &made("1"));
        store.publish_minutes(&id, "1").unwrap();
        assert_eq!(owners(&store, &id), ["Anna", "Speaker 2", "Olga"]);
        let text_seen = version(&fs::read(store.dir(&id).unwrap().join(TRANSCRIPT)).unwrap());
        store.name_speaker(&id, &text_seen, "2", "Boris").unwrap();
        assert_eq!(owners(&store, &id), ["Anna", "Boris", "Olga"]);
        // Minutes that are put aside take the names along as well.
        put(&store, &id, NEW_MINUTES, &made("2"));
        store.publish_minutes(&id, "2").unwrap();
        let aside = store.dir(&id).unwrap().join(&store.earlier(&id).unwrap()[0].name);
        assert_eq!(read_json::<Minutes>(&aside).unwrap().unwrap().names["2"], "Boris");
        // The next text gives the numbers to other people.
        let mut other = text("8");
        other["names"] = json!({"1": "Boris", "2": "Anna"});
        put(&store, &id, "transcript.new", &other);
        store.publish(&id, "8").unwrap();
        assert_eq!(owners(&store, &id), ["Anna", "Boris", "Olga"]);
    }

    #[test]
    fn only_changed_words_make_minutes_outdated() {
        let (store, id) = store("outdated");
        put(&store, &id, NEW_MINUTES, &made("1"));
        store.publish_minutes(&id, "1").unwrap();
        let minutes = store.minutes(&id).unwrap().unwrap();
        let mut transcript = store.transcript(&id).unwrap().unwrap();
        transcript.names.insert("2".into(), "Boris".into());
        assert!(!minutes.outdated(&transcript));
        transcript.turns[1].text = "tw".into();
        assert!(minutes.outdated(&transcript));
        transcript.turns[1].text = "two".into();
        transcript.turns[1].speaker = "1".into();
        assert!(minutes.outdated(&transcript));
    }

    #[test]
    fn a_change_lands_in_the_minutes_that_were_seen() {
        let (store, id) = store("edit");
        put(&store, &id, NEW_MINUTES, &made("1"));
        store.publish_minutes(&id, "1").unwrap();
        let (first, mut body) = (seen(&store, &id), store.minutes(&id).unwrap().unwrap().body);
        store.write_minutes(&id, &first, body.clone()).unwrap();
        assert_eq!(seen(&store, &id), first);
        body.tasks[0].due = "  by Monday ".into();
        body.tasks.push(Task::default());
        body.tasks.push(Task { due: "May".into(), ..Task::default() });
        body.questions.clear();
        assert!(store.write_minutes(&id, "other", body.clone()).is_err());
        store.write_minutes(&id, &first, body).unwrap();
        let minutes = store.minutes(&id).unwrap().unwrap();
        assert!(minutes.edited && minutes.body.questions.is_empty());
        assert_eq!((minutes.body.tasks.len(), minutes.body.tasks[0].due.as_str()), (4, "by Monday"));
        assert_eq!(store.earlier(&id).unwrap().len(), 1);
    }

    #[test]
    fn the_document_has_every_part_and_no_trace_of_a_recording() {
        let (store, id) = store("export");
        store.update(&id, |m| m.started = "2027-01-02T10:00:00+01:00".into()).unwrap();
        assert!(export(&store, &id, "md", false).is_err());
        put(&store, &id, NEW_MINUTES, &made("1"));
        store.publish_minutes(&id, "1").unwrap();
        let (name, bytes) = export(&store, &id, "md", false).unwrap();
        assert_eq!(name, "Plan - review - Minutes.md");
        assert_eq!(
            String::from_utf8(bytes).unwrap(),
            "# Plan | review\n\n2027-01-02\n\n## Summary\n\nAll went well.\n\n## Decisions\n\n1. Ship it\n\n## Action items\n\n| Task | Owner | Due |\n|---|---|---|\n| Send a\\|b | Anna | by Friday |\n| Order | Speaker 2 |  |\n| Call <Olga> | Olga |  |\n\n## Open questions\n\n1. Who pays?\n"
        );
        let text_seen = version(&fs::read(store.dir(&id).unwrap().join(TRANSCRIPT)).unwrap());
        store.name_speaker(&id, &text_seen, "2", "Boris").unwrap();
        let (_, bytes) = export(&store, &id, "md", false).unwrap();
        assert!(String::from_utf8(bytes).unwrap().contains("\n\nParticipants: Anna, Boris\n\n## Summary"));
        let (name, bytes) = export(&store, &id, "txt", true).unwrap();
        assert_eq!(name, "Plan - review - Протокол.txt");
        let text = String::from_utf8(bytes).unwrap();
        assert!(
            text.contains("02.01.2027\r\n") && text.contains("1. Send a|b; Anna; by Friday\r\n2. Order; Boris\r\n")
        );
        let (_, bytes) = export(&store, &id, "docx", false).unwrap();
        let mut file = zip::ZipArchive::new(io::Cursor::new(bytes)).unwrap();
        let document = io::read_to_string(file.by_name("word/document.xml").unwrap()).unwrap();
        for part in ["<w:tbl>", "Call &lt;Olga&gt;", "by Friday", "1. Ship it", "1. Who pays?", "All went well."] {
            assert!(document.contains(part), "{part}");
        }
        assert_eq!(document.matches("<w:tr>").count(), 4);
        assert!(export(&store, &id, "srt", false).is_err());
    }
}
