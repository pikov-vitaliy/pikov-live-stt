//! Gives the program its icons, its version, the commit it is built from and the Help.

use pulldown_cmark::{CowStr, Event, Options, Parser, Tag, TagEnd, html};
use std::fmt::Write;
use std::path::Path;
use std::process::Command;

const DOCS: &str = "../docs";
const REPOSITORY: &str = "https://github.com/pikov-vitaliy/pikov-live-stt/blob/main";

fn git(arguments: &[&str]) -> Option<String> {
    let output = Command::new("git").args(arguments).output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// The guides in `docs` are also the Help of the program. Their pictures are served
/// by the program, the links to other documents lead to the repository.
fn help(source: &str) -> String {
    let address = |link: &str| {
        if link.contains("://") || link.starts_with('#') {
            link.to_string()
        } else if let Some(other) = link.strip_prefix("../") {
            format!("{REPOSITORY}/{other}")
        } else {
            format!("{REPOSITORY}/docs/{link}")
        }
    };
    let mut events: Vec<Event> = Parser::new_ext(source, Options::ENABLE_TABLES)
        .map(|event| match event {
            Event::Start(Tag::Image { link_type, dest_url, title, id }) => {
                let file = dest_url.strip_prefix("help/").expect("the pictures of the Help are in docs/help");
                assert!(Path::new(DOCS).join("help").join(file).is_file(), "there is no picture {file}");
                Event::Start(Tag::Image { link_type, dest_url: format!("/help/{file}").into(), title, id })
            }
            Event::Start(Tag::Link { link_type, dest_url, title, id }) => {
                Event::Start(Tag::Link { link_type, dest_url: address(&dest_url).into(), title, id })
            }
            other => other,
        })
        .collect();
    // The same names of sections as on GitHub.
    for start in 0..events.len() {
        if !matches!(events[start], Event::Start(Tag::Heading { .. })) {
            continue;
        }
        let words: String = events[start..]
            .iter()
            .take_while(|event| !matches!(event, Event::End(TagEnd::Heading(_))))
            .filter_map(|event| match event {
                Event::Text(text) | Event::Code(text) => Some(text.as_ref()),
                _ => None,
            })
            .collect();
        let name: String = words
            .to_lowercase()
            .chars()
            .filter_map(|c| match c {
                ' ' => Some('-'),
                c if c.is_alphanumeric() || c == '-' || c == '_' => Some(c),
                _ => None,
            })
            .collect();
        if let Event::Start(Tag::Heading { id, .. }) = &mut events[start] {
            *id = Some(CowStr::from(name));
        }
    }
    let mut page = String::new();
    html::push_html(&mut page, events.into_iter());
    page
}

fn write_help() {
    println!("cargo:rerun-if-changed={DOCS}/help");
    let mut table = String::from("pub static HELP: &[(&str, &str, &[u8])] = &[\n");
    let out = std::env::var("OUT_DIR").expect("Cargo names the folder");
    for (language, guide) in [("en", "windows-program.md"), ("ru", "windows-program.ru.md")] {
        let path = Path::new(DOCS).join(guide);
        println!("cargo:rerun-if-changed={}", path.display());
        let source = std::fs::read_to_string(&path).expect("the guide could not be read");
        let page = Path::new(&out).join(format!("{language}.html"));
        std::fs::write(&page, help(&source)).expect("the Help could not be written");
        writeln!(table, "(\"/help/{language}\", \"text/html; charset=utf-8\", include_bytes!({page:?})),").unwrap();
        let folder = Path::new(DOCS).join("help").join(language);
        let mut pictures: Vec<_> =
            std::fs::read_dir(&folder).expect("the pictures of the Help").map(|file| file.unwrap().path()).collect();
        pictures.sort();
        for picture in pictures {
            let whole = std::path::absolute(&picture).unwrap();
            let name = picture.file_name().unwrap().to_str().expect("a plain name");
            writeln!(table, "(\"/help/{language}/{name}\", \"image/webp\", include_bytes!({whole:?})),").unwrap();
        }
    }
    table.push_str("];\n");
    std::fs::write(Path::new(&out).join("help.rs"), table).expect("the Help could not be written");
}

fn main() {
    write_help();
    println!("cargo:rerun-if-changed=icon.ico");
    println!("cargo:rerun-if-changed=recording.ico");
    // Without Git, as in a downloaded archive, only the version is shown.
    let mut commit = git(&["rev-parse", "--short=7", "HEAD"]).unwrap_or_default();
    if git(&["status", "--porcelain", "--untracked-files=no"]).is_some_and(|changes| !changes.is_empty()) {
        commit.push('+');
    }
    println!("cargo:rustc-env=LIVE_STT_COMMIT={commit}");
    for file in ["HEAD", "logs/HEAD", "index"] {
        if let Some(path) = git(&["rev-parse", "--git-path", file]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    println!("cargo:rerun-if-changed=engine");
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=ui");
    winresource::WindowsResource::new()
        .set_icon("icon.ico")
        .set_icon_with_id("recording.ico", "2")
        .set("ProductName", "Pikov LiveSTT")
        .set("FileDescription", "Pikov LiveSTT")
        .compile()
        .expect("the icon could not be put into the program");
}
