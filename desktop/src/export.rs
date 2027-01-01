//! Meetings as files for other programs: Markdown, plain text, Word, subtitles.

use crate::app::Res;
use crate::meetings::{LISTEN, Meeting, State, Store, Transcript, Turn, clock, default_name, write_whole};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;

/// A file name and its contents.
pub type Exported = (String, Vec<u8>);

struct Words {
    unknown_length: &'static str,
    notes: &'static str,
    echo: &'static str,
}

fn words(russian: bool) -> Words {
    if russian {
        Words {
            unknown_length: "длительность неизвестна", notes: "Заметки", echo: "Повтор из колонок"
        }
    } else {
        Words { unknown_length: "length unknown", notes: "Notes", echo: "Repeated from the loudspeakers" }
    }
}

/// A name Windows accepts, without the extension.
pub fn safe_name(title: &str) -> String {
    let allowed = |c: char| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { '-' } else { c };
    let name: String = title.chars().map(allowed).take(100).collect();
    let name = name.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let stem = name.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let numbered = (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.chars().count() == 4;
    match name {
        "" => "Meeting".into(),
        _ if numbered || ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) => format!("_{name}"),
        _ => name.into(),
    }
}

struct Page {
    meeting: Meeting,
    transcript: Transcript,
    russian: bool,
}

impl Page {
    fn facts(&self) -> String {
        let started = self.meeting.started.get(..16).unwrap_or(&self.meeting.started).replace('T', " ");
        let length = self.meeting.seconds;
        let length = if length > 0.0 { clock(length) } else { words(self.russian).unknown_length.into() };
        format!("{started} · {length}")
    }

    fn name(&self, turn: &Turn) -> String {
        let given = self.transcript.names.get(&turn.speaker).cloned();
        given.unwrap_or_else(|| default_name(&turn.speaker, self.russian))
    }

    fn markdown(&self) -> String {
        let words = words(self.russian);
        let mut text = format!("# {}\n\n{}\n", self.meeting.title, self.facts());
        for warning in &self.meeting.warnings {
            text += &format!("\n> {warning}\n");
        }
        if !self.meeting.notes.trim().is_empty() {
            text += &format!("\n## {}\n\n{}\n\n---\n", words.notes, self.meeting.notes.trim());
        }
        for (number, turn) in self.transcript.turns.iter().chain(&self.transcript.echo).enumerate() {
            if number == self.transcript.turns.len() {
                text += &format!("\n## {}\n", words.echo);
            }
            text += &format!("\n**{}** ({})  \n{}\n", self.name(turn), clock(turn.start), turn.text);
        }
        text
    }

    fn plain(&self) -> String {
        let words = words(self.russian);
        let mut text = format!("{}\n{}\n", self.meeting.title, self.facts());
        for warning in &self.meeting.warnings {
            text += &format!("\n{warning}\n");
        }
        if !self.meeting.notes.trim().is_empty() {
            text += &format!("\n{}\n{}\n", words.notes, self.meeting.notes.trim());
        }
        for (number, turn) in self.transcript.turns.iter().chain(&self.transcript.echo).enumerate() {
            if number == self.transcript.turns.len() {
                text += &format!("\n{}\n", words.echo);
            }
            text += &format!("\n{} ({})\n{}\n", self.name(turn), clock(turn.start), turn.text);
        }
        text
    }

    fn subtitles(&self) -> String {
        let time = |seconds: f64| {
            let ms = (seconds * 1000.0).round() as u64;
            format!("{:02}:{:02}:{:02},{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
        };
        let mut text = String::new();
        for (number, turn) in self.transcript.turns.iter().enumerate() {
            // An empty line would end the subtitle.
            let said = turn.text.split_whitespace().collect::<Vec<_>>().join(" ");
            let end = turn.end.max(turn.start + 0.001);
            text += &format!("{}\n{} --> {}\n{}: {said}\n\n", number + 1, time(turn.start), time(end), self.name(turn));
        }
        text
    }

    fn word(&self) -> Res<Vec<u8>> {
        let words = words(self.russian);
        let mut body = paragraph("Title", &[(&self.meeting.title, false)]) + &paragraph("", &[(&self.facts(), false)]);
        for warning in &self.meeting.warnings {
            body += &paragraph("", &[(warning, true)]);
        }
        if !self.meeting.notes.trim().is_empty() {
            body += &paragraph("Heading1", &[(words.notes, false)]);
            for line in self.meeting.notes.trim().lines() {
                body += &paragraph("", &[(line, false)]);
            }
            body += &paragraph("Heading1", &[(if self.russian { "Текст" } else { "Transcript" }, false)]);
        }
        for (number, turn) in self.transcript.turns.iter().chain(&self.transcript.echo).enumerate() {
            if number == self.transcript.turns.len() {
                body += &paragraph("Heading1", &[(words.echo, false)]);
            }
            let when = format!(" ({})", clock(turn.start));
            body += &paragraph("Speaker", &[(&self.name(turn), true), (&when, false)]);
            for line in turn.text.lines() {
                body += &paragraph("", &[(line, false)]);
            }
        }
        word_file(&body, self.russian)
    }
}

/// A Word document around these paragraphs and tables.
pub fn word_file(body: &str, russian: bool) -> Res<Vec<u8>> {
    let language = if russian { "ru-RU" } else { "en-US" };
    zipped(vec![
        ("[Content_Types].xml".into(), TYPES.into()),
        ("_rels/.rels".into(), RELATIONS.into()),
        ("word/_rels/document.xml.rels".into(), STYLE_RELATION.into()),
        ("word/styles.xml".into(), STYLES.replace("LANGUAGE", language).into_bytes()),
        ("word/document.xml".into(), format!("{DOCUMENT}{body}{DOCUMENT_END}").into_bytes()),
    ])
}

/// A table with a heading row that is repeated on every page.
pub fn table(heading: &[&str; 3], rows: &[[String; 3]]) -> String {
    const WIDTHS: [u32; 3] = [5638, 2000, 2000];
    let row = |cells: [&str; 3], bold: bool| {
        let mut text = String::from("<w:tr>");
        text += if bold { "<w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>" } else { "<w:trPr><w:cantSplit/></w:trPr>" };
        for (cell, width) in cells.into_iter().zip(WIDTHS) {
            let inside = paragraph("", &[(cell, bold)]);
            text += &format!(r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/></w:tcPr>{inside}</w:tc>"#);
        }
        text + "</w:tr>"
    };
    let line = |side: &str| format!(r#"<w:{side} w:val="single" w:sz="4" w:space="0" w:color="A0A0A0"/>"#);
    let lines: String = ["top", "left", "bottom", "right", "insideH", "insideV"].map(line).concat();
    let grid: String = WIDTHS.map(|width| format!(r#"<w:gridCol w:w="{width}"/>"#)).concat();
    let rows: String = rows.iter().map(|cells| row(cells.each_ref().map(String::as_str), false)).collect();
    format!(
        r#"<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>{lines}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="20" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>{grid}</w:tblGrid>{}{rows}</w:tbl>"#,
        row(*heading, true)
    )
}

fn escape(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        match c {
            '&' => out += "&amp;",
            '<' => out += "&lt;",
            '>' => out += "&gt;",
            '\t' => out.push(' '),
            // XML has no way to write these at all.
            c if c < ' ' || c == '\u{fffe}' || c == '\u{ffff}' => {}
            c => out.push(c),
        }
    }
    out
}

fn lines(text: &str) -> String {
    text.split('\n').map(escape).collect::<Vec<_>>().join(r#"</w:t><w:br/><w:t xml:space="preserve">"#)
}

pub fn paragraph(style: &str, runs: &[(&str, bool)]) -> String {
    let mut text = String::from("<w:p>");
    if !style.is_empty() {
        text += &format!(r#"<w:pPr><w:pStyle w:val="{style}"/></w:pPr>"#);
    }
    for (run, bold) in runs {
        let bold = if *bold { "<w:rPr><w:b/></w:rPr>" } else { "" };
        text += &format!(r#"<w:r>{bold}<w:t xml:space="preserve">{}</w:t></w:r>"#, lines(run));
    }
    text + "</w:p>"
}

const TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
const RELATIONS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
const STYLE_RELATION: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="LANGUAGE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:customStyle="1" w:styleId="Speaker"><w:name w:val="Speaker"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="0"/></w:pPr></w:style></w:styles>"#;
const DOCUMENT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#;
const DOCUMENT_END: &str = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>"#;

fn zipped(files: Vec<Exported>) -> Res<Vec<u8>> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(&bytes)?;
    }
    Ok(zip.finish()?.into_inner())
}

/// `minutes.docx` and the like are the minutes, the other formats the transcript.
fn one(store: &Store, id: &str, format: &str, russian: bool) -> Res<Exported> {
    if let Some(format) = format.strip_prefix("minutes.") {
        return crate::minutes::export(store, id, format, russian);
    }
    let meeting = store.load(id)?;
    let name = safe_name(&meeting.title);
    if format == "ogg" {
        return Ok((format!("{name}.ogg"), std::fs::read(store.dir(id)?.join(LISTEN))?));
    }
    let transcript = store.transcript(id)?.ok_or("this meeting has no transcript yet")?;
    let page = Page { meeting, transcript, russian };
    let bytes = match format {
        "md" => page.markdown().into_bytes(),
        // Older Windows programs take a file without this mark for another encoding.
        "txt" => format!("\u{feff}{}", page.plain()).replace('\n', "\r\n").into_bytes(),
        "srt" => page.subtitles().into_bytes(),
        "docx" => page.word()?,
        _ => return Err(format!("unknown format: {format}").into()),
    };
    Ok((format!("{name}.{format}"), bytes))
}

/// One meeting as a file, several as an archive. A meeting that cannot be
/// exported stops the whole export, so nobody takes a part for the whole.
pub fn export(store: &Store, ids: &[String], format: &str, russian: bool) -> Res<Exported> {
    if let [id] = ids {
        return one(store, id, format, russian);
    }
    let mut files = Vec::new();
    let mut taken = BTreeSet::new();
    let extension = format.rsplit('.').next().unwrap_or(format);
    for id in ids {
        let (name, bytes) = one(store, id, format, russian)
            .map_err(|e| format!("{}: {e}", store.load(id).map_or(id.clone(), |m| m.title)))?;
        let day = format!("{}-{}-{}", &id[..4], &id[4..6], &id[6..8]);
        let name = format!("{day} {name}");
        let stem = name.strip_suffix(&format!(".{extension}")).unwrap_or(&name).to_string();
        // Windows does not tell apart names that differ only in case.
        let unique = std::iter::once(name.clone())
            .chain((2..).map(|n| format!("{stem} ({n}).{extension}")))
            .find(|name| taken.insert(name.to_lowercase()))
            .unwrap();
        files.push((unique, bytes));
    }
    if files.is_empty() {
        return Err("nothing is selected".into());
    }
    Ok(("Meetings.zip".into(), zipped(files)?))
}

/// Writes the transcript of every meeting since that day (YYYYMMDD), and its minutes, as
/// Markdown named after the meeting's id. Returns a line for each meeting, also
/// for those that have no text yet.
pub fn files_for_reading(store: &Store, folder: &Path, since: &str, russian: bool) -> Res<Vec<Value>> {
    std::fs::create_dir_all(folder)?;
    let write = |meeting: &Meeting| -> Res<Value> {
        let mut files = vec![];
        for (format, ending) in [("md", ""), ("minutes.md", "-minutes")] {
            let there = if ending.is_empty() { meeting.has_text } else { store.minutes(&meeting.id)?.is_some() };
            if there {
                let text = one(store, &meeting.id, format, russian)?.1;
                let name = format!("{}{ending}.md", meeting.id);
                write_whole(&folder.join(&name), &text)?;
                files.push(name);
            }
        }
        Ok(files.into())
    };
    let mut lines = vec![];
    for meeting in store.list()?.into_iter().rev() {
        // It may have been changed while the ones before it were written.
        let meeting = match store.load(&meeting.id) {
            Ok(meeting) => meeting,
            Err(_) if !store.dir(&meeting.id)?.try_exists().unwrap_or(true) => continue,
            Err(error) => Meeting { damaged: true, note: error.to_string(), ..meeting },
        };
        // A meeting that cannot be read has nothing but its id, which begins with the day.
        if !meeting.deleted.is_empty() || meeting.id.as_str() < since {
            continue;
        }
        let mut line = json!({"id": meeting.id, "title": meeting.title, "started": meeting.started,
            "seconds": meeting.seconds, "state": meeting.state, "folder": meeting.folder});
        if !meeting.has_text && !meeting.notes.is_empty() {
            line["notes"] = meeting.notes.as_str().into();
        }
        let files = match meeting.state {
            _ if meeting.damaged => Err(meeting.note.clone().into()),
            State::Done if !meeting.has_text => Err("its transcript is missing".into()),
            _ => write(&meeting),
        };
        match files {
            Ok(files) => line["files"] = files,
            Err(error) => line["problem"] = error.to_string().into(),
        }
        lines.push(line);
    }
    Ok(lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::meetings::TRANSCRIPT;
    use serde_json::json;
    use std::io::Read;

    fn store(name: &str) -> Store {
        let root = std::env::temp_dir().join(format!("live-stt-export-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        Store::open(root).unwrap()
    }

    fn add(store: &Store, title: &str) -> String {
        let id = store.create(title).unwrap().id;
        store
            .update(&id, |m| {
                m.warnings.push("Microphone is missing.".into());
                (m.seconds, m.notes) = (3800.0, "buy <tea>\nsoon\n".into());
            })
            .unwrap();
        let text = json!({"run": "1", "model": "m", "language": "ru", "seconds": 3800.0, "names": {"1": "Anna & Co"}, "turns": [
            {"speaker": "1", "start": 3.2, "end": 4.0, "text": "a < b\n\nnext\u{1}"},
            {"speaker": "2", "start": 3661.0049, "end": 3661.0049, "text": "two"}],
            "echo": [{"speaker": "me", "start": 1.0, "end": 2.0, "text": "again"}]});
        std::fs::write(store.dir(&id).unwrap().join(TRANSCRIPT), text.to_string()).unwrap();
        id
    }

    fn text(store: &Store, id: &str, format: &str, russian: bool) -> String {
        String::from_utf8(export(store, &[id.into()], format, russian).unwrap().1).unwrap()
    }

    fn inside(bytes: Vec<u8>) -> Vec<(String, String)> {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        (0..zip.len())
            .map(|n| {
                let mut file = zip.by_index(n).unwrap();
                let mut text = String::new();
                file.read_to_string(&mut text).unwrap();
                (file.name().unwrap().to_string(), text)
            })
            .collect()
    }

    #[test]
    fn markdown_has_everything_the_user_sees() {
        let store = store("markdown");
        let id = add(&store, "Weekly");
        let found = text(&store, &id, "md", false);
        assert!(found.starts_with("# Weekly\n"));
        for part in [
            " · 1:03:20\n",
            "> Microphone is missing.",
            "## Notes\n\nbuy <tea>\nsoon\n",
            "**Anna & Co** (0:00:03)  \na < b",
            "**Speaker 2** (1:01:01)  \ntwo\n\n## Repeated from the loudspeakers\n\n**Me** (0:00:01)  \nagain",
        ] {
            assert!(found.contains(part), "{part}");
        }
        assert!(text(&store, &id, "md", true).contains("**Говорящий 2**"));
    }

    #[test]
    fn every_meeting_since_a_day_is_written_or_named() {
        let store = store("reading");
        let old = store.root().join("20260101-100000");
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("meeting.json"), "{").unwrap();
        let (whole, trashed) = (add(&store, "Weekly"), add(&store, "Gone"));
        store.update(&trashed, |meeting| meeting.deleted = "now".into()).unwrap();
        let silent = store.create("No text").unwrap().id;
        store.write_notes(&silent, "", "call Anna").unwrap();
        let folder = store.root().join("files");
        let lines = files_for_reading(&store, &folder, "20260102", false).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!((&lines[0]["id"], &lines[0]["files"]), (&json!(whole), &json!([format!("{whole}.md")])));
        assert_eq!(
            (&lines[1]["id"], &lines[1]["files"], &lines[1]["notes"]),
            (&json!(silent), &json!([]), &json!("call Anna"))
        );
        assert!(std::fs::read_to_string(folder.join(format!("{whole}.md"))).unwrap().starts_with("# Weekly\n"));
        let all = files_for_reading(&store, &folder, "", false).unwrap();
        assert_eq!((all.len(), &all[0]["id"]), (3, &json!("20260101-100000")));
        assert!(all[0]["problem"].is_string() && all[0]["files"].is_null());
        store.update(&silent, |meeting| meeting.state = State::Done).unwrap();
        let lost = files_for_reading(&store, &folder, "20260102", false).unwrap();
        assert_eq!(lost[1]["problem"], "its transcript is missing");
    }

    #[test]
    fn plain_text_is_for_windows_programs() {
        let store = store("plain");
        let found = text(&store, &add(&store, "Weekly"), "txt", true);
        assert!(found.starts_with("\u{feff}Weekly\r\n"));
        assert!(found.contains("\r\nАnna") || found.contains("\r\nAnna & Co (0:00:03)\r\na < b"));
        assert!(!found.replace("\r\n", "").contains('\n'));
    }

    #[test]
    fn a_subtitle_is_never_cut_by_an_empty_line() {
        let store = store("subtitles");
        let found = text(&store, &add(&store, "x"), "srt", false);
        assert_eq!(
            found,
            "1\n00:00:03,200 --> 00:00:04,000\nAnna & Co: a < b next\u{1}\n\n2\n01:01:01,005 --> 01:01:01,006\nSpeaker 2: two\n\n"
        );
    }

    #[test]
    fn word_gets_valid_xml() {
        let store = store("word");
        let (name, bytes) = export(&store, &[add(&store, "A/B")], "docx", false).unwrap();
        assert_eq!(name, "A-B.docx");
        let files = inside(bytes);
        assert_eq!(files[0].0, "[Content_Types].xml");
        let document = &files.iter().find(|f| f.0 == "word/document.xml").unwrap().1;
        for part in ["A/B", "Anna &amp; Co", "a &lt; b", ">next<", "buy &lt;tea&gt;", "Transcript", "again"] {
            assert!(document.contains(part), "{part}");
        }
        assert!(!document.contains('\u{1}'));
    }

    #[test]
    fn meetings_with_one_title_get_files_of_their_own() {
        let store = store("archive");
        let ids = [add(&store, "Plan"), add(&store, "plan"), add(&store, "Plan?")];
        let (name, bytes) = export(&store, &ids, "md", false).unwrap();
        assert_eq!(name, "Meetings.zip");
        let names: Vec<_> = inside(bytes).into_iter().map(|f| f.0[11..].to_string()).collect();
        assert_eq!(names, ["Plan.md", "plan (2).md", "Plan-.md"]);
        let empty = store.create("No text").unwrap().id;
        let error = export(&store, &[ids[0].clone(), empty], "md", false).unwrap_err().to_string();
        assert!(error.contains("No text"), "{error}");
        assert!(export(&store, &[], "md", false).is_err());
        assert!(export(&store, &ids[..1], "exe", false).is_err());
    }

    #[test]
    fn names_are_accepted_by_windows() {
        for (title, name) in [
            ("a\\b:c*?\"<>|\u{7}", "a-b-c-------"),
            (" ..Plan. ", "Plan"),
            ("...", "Meeting"),
            ("con", "_con"),
            ("NUL.txt", "_NUL.txt"),
            ("com1", "_com1"),
            ("Common", "Common"),
            ("Совещание 12:30", "Совещание 12-30"),
        ] {
            assert_eq!(safe_name(title), name);
        }
        assert_eq!(safe_name(&"я".repeat(300)).chars().count(), 100);
    }
}
