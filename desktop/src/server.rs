//! The window talks to the program over HTTP on this computer only. Every
//! request needs a secret that is new at each start, so other programs and web
//! pages cannot read or delete meetings.

use crate::app::{App, Res};
use crate::capture::Side;
use crate::meetings::{Edit, LISTEN, TRANSCRIPT, Transcript, version};
use crate::minutes::{MINUTES, Minutes};
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom};
use std::sync::{Arc, LazyLock};
use tiny_http::{Header, Method, Request, Response, Server};

include!(concat!(env!("OUT_DIR"), "/help.rs"));

/// Such as "1.2.0 (966c8d9)". A "+" after the commit: built with changes that are not in it.
pub fn about() -> String {
    match env!("LIVE_STT_COMMIT") {
        "" => env!("CARGO_PKG_VERSION").into(),
        commit => format!("{} ({commit})", env!("CARGO_PKG_VERSION")),
    }
}

/// The page with the pictures, styles and scene of the studio put in their places.
static PAGE: LazyLock<String> = LazyLock::new(|| {
    let mut page = include_str!("../ui/index.html").replace("<!--version-->", &about());
    for (name, part) in [
        ("scene.css", include_str!("../ui/studio/scene.css")),
        ("scene.svg", include_str!("../ui/studio/scene.svg")),
        ("scene.js", include_str!("../ui/studio/scene.js")),
        ("portraits.svg", include_str!("../ui/studio/portraits.svg")),
        ("cassettes.svg", include_str!("../ui/studio/cassettes.svg")),
        ("tape.svg", include_str!("../ui/studio/tape.svg")),
        ("turntable.svg", include_str!("../ui/studio/turntable.svg")),
        ("logo.svg", include_str!("../ui/studio/logo.svg")),
    ] {
        page = page.replace(&format!("<!--studio/{name}-->"), part);
    }
    page
});

/// Start serving and return the address of the window's page.
pub fn serve(app: Arc<App>, port: u16) -> Res<String> {
    let server = Arc::new(Server::http(("127.0.0.1", port)).map_err(|e| e.to_string())?);
    let port = server.server_addr().to_ip().ok_or("no local address")?.port();
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let secret: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    for _ in 0..4 {
        let (server, app, secret) = (server.clone(), app.clone(), secret.clone());
        std::thread::spawn(move || {
            while let Ok(request) = server.recv() {
                answer(&app, &secret, request);
            }
        });
    }
    // After "#" the secret stays in the page and is never part of a request.
    Ok(format!("http://127.0.0.1:{port}/#{secret}"))
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name, value).expect("a plain ASCII header")
}

fn field<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
    request.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str())
}

fn allowed(request: &Request, query: &str, secret: &str) -> bool {
    // <audio> cannot send a header, so its address carries the secret.
    let given = field(request, "X-Secret").or_else(|| query.strip_prefix("secret="));
    given == Some(secret)
}

fn answer(app: &Arc<App>, secret: &str, mut request: Request) {
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let result = if *request.method() == Method::Get && path == "/" {
        let page = Response::from_string(PAGE.as_str())
            .with_header(header("Content-Type", "text/html; charset=utf-8"))
            .with_header(header(
                "Content-Security-Policy",
                "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
            ))
            .with_header(header("Cache-Control", "no-store"));
        request.respond(page)
    } else if let Some((_, kind, bytes)) = HELP.iter().find(|(name, ..)| *name == path) {
        // The same for everyone, so no secret is needed.
        request.respond(Response::from_data(*bytes).with_header(header("Content-Type", kind)))
    } else if !allowed(&request, query, secret) {
        request.respond(Response::from_string("no access").with_status_code(403))
    } else if let Some(id) = path.strip_prefix("/api/listen/") {
        listen(app, id, request)
    } else if path == "/api/export" {
        match export(app, &mut request) {
            Ok((name, bytes)) => request.respond(
                Response::from_data(bytes)
                    .with_header(header("Content-Type", "application/octet-stream"))
                    .with_header(header("X-Name", &percent_encode(&name)))
                    .with_header(header("Cache-Control", "no-store")),
            ),
            Err(error) => request.respond(
                Response::from_string(json!({"error": error.to_string()}).to_string())
                    .with_status_code(400)
                    .with_header(header("Content-Type", "application/json")),
            ),
        }
    } else {
        let (status, body) = match call(app, path, &mut request) {
            Ok(value) => (200, value),
            Err(error) => (400, json!({"error": error.to_string()})),
        };
        request.respond(
            Response::from_string(body.to_string())
                .with_status_code(status)
                .with_header(header("Content-Type", "application/json"))
                .with_header(header("Cache-Control", "no-store")),
        )
    };
    if let Err(error) = result {
        eprintln!("{path}: {error}");
    }
}

fn call(app: &Arc<App>, path: &str, request: &mut Request) -> Res<Value> {
    if *request.method() == Method::Get {
        return match path.strip_prefix("/api/meeting/") {
            Some(id) => {
                // Without a readable text the meeting can still be transcribed again.
                // `version` names exactly this state, readable or not. Empty: there is no text.
                let (transcript, version, problem) = match std::fs::read(app.store.dir(id)?.join(TRANSCRIPT)) {
                    Ok(bytes) => match serde_json::from_slice::<Transcript>(&bytes) {
                        Ok(transcript) => (Some(transcript), version(&bytes), None),
                        Err(error) => (None, version(&bytes), Some(format!("{TRANSCRIPT}: {error}"))),
                    },
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => (None, String::new(), None),
                    // No version matches it, so nothing is written over a file that could not be seen.
                    Err(error) => (None, "unread".into(), Some(format!("{TRANSCRIPT}: {error}"))),
                };
                let earlier = app.store.earlier(id)?;
                let minutes = minutes(app, id, transcript.as_ref())?;
                Ok(
                    json!({"transcript": transcript, "version": version, "earlier": earlier, "problem": problem, "minutes": minutes}),
                )
            }
            None if path == "/api/status" => app.status(),
            None if path == "/api/library" => app.library(),
            None if path.starts_with("/api/live/") => Ok(app.live(&path["/api/live/".len()..])),
            None => Err("unknown address".into()),
        };
    }
    if path == "/api/import" {
        let name = field(request, "X-Name").ok_or("the file has no name")?.to_string();
        let size = request.body_length().map(|size| size as u64);
        return Ok(json!(app.import(&percent_decode(&name), size, request.as_reader())?));
    }
    let mut body = String::new();
    request.as_reader().take(1 << 20).read_to_string(&mut body)?;
    let body: Value = serde_json::from_str(&body)?;
    let id = body["id"].as_str().unwrap_or("");
    let text = |name: &str| body[name].as_str().unwrap_or("").trim().to_string();
    let whole = |name: &str| body[name].as_str().map(str::to_string).ok_or(format!("{name} is missing"));
    Ok(match path {
        "/api/start" => json!(app.start(&text("title"), ["system", "microphone"].map(|side| body[side] != false))?),
        "/api/switch" => {
            let side = match body["side"].as_str() {
                Some("system") => Side::Computer,
                Some("microphone") => Side::Microphone,
                _ => return Err("unknown side".into()),
            };
            json!(app.switch(id, side, body["on"].as_bool().ok_or("no answer")?)?)
        }
        "/api/pause" => json!(app.pause(id, body["on"].as_bool().ok_or("no answer")?)?),
        "/api/stop" => json!(app.stop(body["id"].as_str())?),
        "/api/transcribe" => json!(app.transcribe(id)?),
        "/api/draw-up" => json!(app.draw_up(id)?),
        "/api/minutes" => {
            let minutes = serde_json::from_value(body["minutes"].clone()).map_err(|e| format!("minutes: {e}"))?;
            json!(app.when_idle(id, |s| s.write_minutes(id, &text("version"), minutes))?)
        }
        "/api/rename" => {
            let title = text("title");
            if title.is_empty() {
                return Err("the title is empty".into());
            }
            json!(app.store.update(id, |m| m.title = title)?)
        }
        "/api/search" => json!(crate::library::search(&app.store, &text("text"))?),
        "/api/settings" => {
            let on = body["on"].as_bool().ok_or("on is missing")?;
            if text("name") == "minutes_download" {
                app.minutes_here(on, body["id"].as_str())?;
            } else if text("name") == "extension_network" {
                app.to_network(on)?;
            } else {
                app.choose(&text("name"), on)?;
            }
            Value::Null
        }
        "/api/forget-model" => json!(app.forget_model()?),
        "/api/open-folder" => json!(app.open_folder()?),
        "/api/open-extension" => json!(app.open_extension()?),
        "/api/speaker" => {
            json!(app.when_idle(id, |s| s.name_speaker(id, &text("version"), &text("speaker"), &text("name")))?)
        }
        "/api/edit" => {
            let index = body["index"].as_u64().ok_or("index is missing")? as usize;
            let edit = match text("change").as_str() {
                "text" => Edit::Text(whole("value")?),
                "speaker" => Edit::Speaker(text("value")),
                "remove" => Edit::Remove,
                _ => return Err("unknown change".into()),
            };
            json!(app.when_idle(id, |s| s.edit(id, &text("version"), index, edit))?)
        }
        "/api/bring-back" => json!(app.when_idle(id, |s| s.bring_back(id, &text("version"), &text("name")))?),
        "/api/notes" => json!(app.store.write_notes(id, &whole("was")?, &whole("notes")?)?),
        "/api/folder" => {
            let folder = text("folder");
            each(&body, |id| Ok(app.store.update(id, |m| m.folder = folder.clone()).map(drop)?))?
        }
        "/api/rename-folder" => {
            let (from, to) = (text("from"), text("to"));
            if from.is_empty() {
                return Err("the folder has no name".into());
            }
            let ids: Vec<_> = app.store.list()?.into_iter().filter(|m| m.folder == from).map(|m| m.id).collect();
            // One that was moved in the meantime stays where the user put it.
            each(&json!({"ids": ids}), |id| {
                app.store.update(id, |m| {
                    if m.folder == from {
                        m.folder = to.clone();
                    }
                })?;
                Ok(())
            })?
        }
        "/api/trash" => {
            let now = crate::meetings::moment(&jiff::Zoned::now());
            each(&body, |id| app.when_idle(id, |s| s.update(id, |m| m.deleted = now.clone()).map(drop)))?
        }
        "/api/restore" => each(&body, |id| Ok(app.store.update(id, |m| m.deleted.clear()).map(drop)?))?,
        "/api/purge" => each(&body, |id| app.when_idle(id, |s| s.purge(id)))?,
        "/api/delete-audio" => json!(app.when_idle(id, |store| store.delete_audio(id))?),
        _ => return Err("unknown address".into()),
    })
}

/// The minutes with what the window needs to show them; null if there are none.
fn minutes(app: &App, id: &str, transcript: Option<&Transcript>) -> Res<Value> {
    let bytes = match std::fs::read(app.store.dir(id)?.join(MINUTES)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        // The transcript must stay reachable whatever happened to the minutes.
        Err(error) => return Ok(json!({"problem": format!("{MINUTES}: {error}"), "version": "unread"})),
        Ok(bytes) => bytes,
    };
    let seen = version(&bytes);
    let found: Minutes = match serde_json::from_slice(&bytes) {
        Err(error) => return Ok(json!({"problem": format!("{MINUTES}: {error}"), "version": seen})),
        Ok(found) => found,
    };
    let owners =
        |russian| -> Vec<String> { found.body.tasks.iter().map(|task| found.who(task, transcript, russian)).collect() };
    let mut value = json!(found);
    value["version"] = seen.into();
    value["outdated"] = transcript.is_some_and(|transcript| found.outdated(transcript)).into();
    value["owners"] = json!({"en": owners(false), "ru": owners(true)});
    Ok(value)
}

fn ids(body: &Value) -> Res<Vec<String>> {
    Ok(serde_json::from_value(body["ids"].clone()).map_err(|e| format!("ids: {e}"))?)
}

/// Do the same with several meetings. One that fails does not stop the others
/// and is named in the answer.
fn each(body: &Value, action: impl Fn(&str) -> Res<()>) -> Res<Value> {
    let mut failed = Vec::new();
    for id in ids(body)? {
        if let Err(error) = action(&id) {
            failed.push(json!({"id": id, "error": error.to_string()}));
        }
    }
    Ok(json!({"failed": failed}))
}

fn export(app: &App, request: &mut Request) -> Res<(String, Vec<u8>)> {
    let mut body = String::new();
    request.as_reader().take(1 << 20).read_to_string(&mut body)?;
    let body: Value = serde_json::from_str(&body)?;
    let format = body["format"].as_str().unwrap_or("");
    crate::export::export(&app.store, &ids(&body)?, format, body["language"] == "ru")
}

fn percent_encode(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < bytes.len() {
        let code = text.get(i + 1..i + 3).and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match (bytes[i], code) {
            (b'%', Some(value)) => {
                out.push(value);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// First and last byte of a `Range` header within a file of `size` bytes.
fn range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (first, last) = value.strip_prefix("bytes=")?.split_once('-')?;
    let (first, last) = if first.is_empty() {
        (size.saturating_sub(last.parse().ok()?), size.checked_sub(1)?)
    } else {
        (first.parse().ok()?, last.parse().unwrap_or(u64::MAX).min(size.checked_sub(1)?))
    };
    (first <= last).then_some((first, last))
}

fn listen(app: &App, id: &str, request: Request) -> std::io::Result<()> {
    let opened = app.store.dir(id).and_then(|dir| std::fs::File::open(dir.join(LISTEN)));
    let Ok(mut file) = opened else {
        return request.respond(Response::from_string("no audio").with_status_code(404));
    };
    let size = file.metadata()?.len();
    let part = field(&request, "Range").and_then(|value| range(value, size));
    let (first, last) = part.unwrap_or((0, size.saturating_sub(1)));
    file.seek(SeekFrom::Start(first))?;
    let length = if size == 0 { 0 } else { last - first + 1 };
    let mut headers = vec![header("Content-Type", "audio/ogg"), header("Accept-Ranges", "bytes")];
    if part.is_some() {
        headers.push(header("Content-Range", &format!("bytes {first}-{last}/{size}")));
    }
    let status = if part.is_some() { 206 } else { 200 };
    request.respond(Response::new(status.into(), headers, file.take(length), Some(length as usize), None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_stay_inside_the_file() {
        assert_eq!(range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(range("bytes=90-500", 100), Some((90, 99)));
        assert_eq!(range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(range("bytes=100-", 100), None);
        assert_eq!(range("bytes=0-", 0), None);
        assert_eq!(range("items=0-1", 100), None);
    }

    #[test]
    fn one_failure_does_not_stop_the_others() {
        let done = std::cell::RefCell::new(Vec::new());
        let answer = each(&json!({"ids": ["a", "b", "c"]}), |id| {
            done.borrow_mut().push(id.to_string());
            if id == "b" { Err("busy".into()) } else { Ok(()) }
        });
        assert_eq!(*done.borrow(), ["a", "b", "c"]);
        assert_eq!(answer.unwrap(), json!({"failed": [{"id": "b", "error": "busy"}]}));
        assert!(each(&json!({"id": "a"}), |_| Ok(())).is_err());
    }

    #[test]
    fn file_names_survive_the_header() {
        assert_eq!(percent_decode("%D0%92%20a%2Emp3"), "В a.mp3");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode(&percent_encode("План 1/2 (б).md")), "План 1/2 (б).md");
    }
}
