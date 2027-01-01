# Development

Transcribes meetings on the user's own computer, without cloud services. Three parts:

| Folder | What it is |
|---|---|
| `desktop/` | Windows program in Rust: records computer sound and the microphone, transcribes after the meeting, separates speakers |
| `chrome-extension/` | records one browser tab into the program; shipped with it |
| `whisperlivekit/` | a speech recognition server, not used by the other two; a fork of QuentinFuxa/WhisperLiveKit |

Read next: `desktop/README.md`, `chrome-extension/README.md`, `CLAUDE.md` for the server.

## Commands

```
cd desktop
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
python -m pip install numpy
python -m unittest discover -s engine -p "test_*.py"
cargo build --release
cd ..

node --test npm/install.test.js
node --test "chrome-extension/test/*.test.mjs"
pytest -q tests/ --ignore=tests/test_pipeline.py
docker compose -f compose.conference.local.yml config --quiet
```

After the release build, `.\desktop\target\release\pikov-live-stt.exe --no-window 8941` serves the window as a page for browser tests. Set `LIVE_STT_HOME` to a scratch folder first, or the tests use real meetings.

## Rules

- English everywhere. Russian only as the second interface language, in its guide (`docs/windows-program.ru.md`, `npm/README.ru.md`) and in tests of Russian speech.
- Recordings, transcripts and names of people never enter the repository, not even as test data.
- Nothing leaves the computer: no telemetry, no downloads at run time without the consent of the user, servers listen on 127.0.0.1. The one exception is the extension from another computer: off by default, with a key.
- The program, the npm package and the extension have one version. `EXTENSION` in `tab.rs` is the ID that Chrome makes from the `key` in the manifest.
- Only the user deletes a recording.
- "Could not read" is never shown as "empty". Missing sound is written down in the meeting's warnings.
- Keep server changes small: every one of them has to survive a merge from upstream.

## Done means

All commands above for the parts you touched exit with 0, and a change to recording or to the window was tried in the running program. Say what was not tried.

## Code Review Rules

- Any path that ends a recording early, shortens it or overwrites audio is a blocking finding. The safe way is to write to a named offset and keep what is already stored.
- A change to a meeting goes through `Store::update`; two writers of `meeting.json` lose each other's work.
- Text from a meeting reaches the page through `textContent` only.

See `REVIEW.md`.
