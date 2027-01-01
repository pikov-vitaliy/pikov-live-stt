//! The window talks to the program over HTTP on this computer only. Every
//! request needs a secret that is new at each start, so other programs and web
//! pages cannot read or delete meetings.

use crate::app::{App, Res};
use crate::meetings::LISTEN;
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;
use tiny_http::{Header, Method, Request, Response, Server};

const PAGE: &str = include_str!("../ui/index.html");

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
        let page = Response::from_string(PAGE)
            .with_header(header("Content-Type", "text/html; charset=utf-8"))
            .with_header(header(
                "Content-Security-Policy",
                "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
            ))
            .with_header(header("Cache-Control", "no-store"));
        request.respond(page)
    } else if !allowed(&request, query, secret) {
        request.respond(Response::from_string("no access").with_status_code(403))
    } else if let Some(id) = path.strip_prefix("/api/listen/") {
        listen(app, id, request)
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
                let (transcript, problem) = match app.store.transcript(id) {
                    Ok(transcript) => (transcript, None),
                    Err(error) => (None, Some(error.to_string())),
                };
                Ok(json!({"transcript": transcript, "problem": problem}))
            }
            None if path == "/api/status" => app.status(),
            None => match path.strip_prefix("/api/markdown/") {
                Some(id) => Ok(json!({"text": app.store.markdown(id)?})),
                None => Err("unknown address".into()),
            },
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
    Ok(match path {
        "/api/start" => json!(app.start(&text("title"), body["microphone"] != false)?),
        "/api/stop" => json!(app.stop()?),
        "/api/transcribe" => json!(app.transcribe(id)?),
        "/api/rename" => {
            let title = text("title");
            if title.is_empty() {
                return Err("the title is empty".into());
            }
            json!(app.store.update(id, |m| m.title = title)?)
        }
        "/api/speaker" => json!(app.store.name_speaker(id, &text("run"), &text("speaker"), &text("name"))?),
        "/api/delete-audio" => json!(app.when_idle(id, |store| store.delete_audio(id))?),
        "/api/delete" => json!(app.when_idle(id, |store| store.delete(id))?),
        _ => return Err("unknown address".into()),
    })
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
    fn file_names_survive_the_header() {
        assert_eq!(percent_decode("%D0%92%20a%2Emp3"), "В a.mp3");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
