# Changes from upstream WhisperLiveKit

> This describes the browser workflow as it was until version 1.3.0, when the
> extension used the WhisperLiveKit server. Since 1.4.0 it sends the sound to the
> Windows program: see [How the Chrome extension works](browser-architecture.md).
> The sections about the server still apply.

Pikov LiveSTT adds a Windows workflow for transcribing meetings and videos
in a Chromium tab. The extension streams tab audio and an optional microphone
to `ws://127.0.0.1:8001/asr`. WhisperLiveKit runs locally on an NVIDIA GPU.
The side panel shows live text, and the extension keeps the full session
available for copying or saving to Markdown.

To run the server, see [Run the WhisperLiveKit server in Docker](docker-server.md).

## Comparison baseline

| Milestone | Revision |
|---|---|
| Original proof of concept | WhisperLiveKit `v0.2.25`, commit `db78a58f3dc02528cf989f7be827d0ff248873dc` |
| Upstream base for the public fork | `7772ad0e5264252ce0d62c525d008e6b6982f98a` |
| Public project | [pikov-vitaliy/pikov-live-stt](https://github.com/pikov-vitaliy/pikov-live-stt) |

The measurements and live checks below come from the August 16, 2026
snapshot. The implementation notes also cover subsequent changes in this
branch. The browser workflow is separate from the [Windows desktop application](../desktop/README.md).

## What changed since `v0.2.25`

| Area | Upstream starting point | Pikov LiveSTT browser workflow |
|---|---|---|
| Docker | General profiles published `8000:8000` or `8001:8000`. The image listened on `0.0.0.0`. | A separate GPU profile publishes only on host loopback and keeps model weights in a named volume. The original `compose.yml` is still available. |
| Recognition | Several backends and general examples, with no profile for a Russian-language browser meeting. | `faster-whisper` with LocalAgreement, Russian, and `large-v3`. The service skips the network warm-up and keeps a 300-second history. |
| Extension | The manifest specified `default_popup: live_transcription.html`, but the tracked tree lacked that file. The worker tried to open a missing `welcome.html`. The panel only checked microphone permission. | A Manifest V3 service worker starts capture for the clicked tab. An offscreen document runs capture independently of the side panel. |
| Session lifetime | In testing, closing the popup ended capture. | Closing the panel leaves the recorder and WebSocket running. The user can pause, resume, finish, and reopen the panel. |
| Storage and export | No persistent meeting archive or Markdown export controls. | A client-side archive, crash recovery, three export formats, and live updates to a file selected by the user. |
| Accessibility | No transcript font controls. | Adjustable text, selectable lines, manual scrolling, and incremental updates. |
| Setup | The short extension README relied on `scripts/sync_extension.py`. | The [extension guide](../chrome-extension/README.md), [documentation index](README.md), and Windows runbook cover installation, service checks, updates, and export. |
| Tests | No regression suite for this combination of components. | Tests cover capture, persistence, the Brave stop failure, microphone handling, pause, rendering, and export. |

## Local speech service

[compose.conference.local.yml](../compose.conference.local.yml) builds
`whisperlivekit:conference-local` from the Linux/CUDA image with `EXTRAS=cu129`
and `gpus: all`. It runs one container, `whisperlivekit-conference`, with
`restart: unless-stopped`. Docker Desktop can restart the container after a
reboot. The browser still requires a user click for every new capture.

| Setting | Effect |
|---|---|
| `127.0.0.1:${WLK_PORT:-8001}:8000` | Restricts the published host port to loopback. The process still listens on `0.0.0.0:8000` inside the container. |
| `--backend faster-whisper` and `--backend-policy localagreement` | Selects the engine and streaming policy separately. The CLI defaults to `simulstreaming`. |
| `--model large-v3` and `--language ru` | Use `WLK_MODEL` and `WLK_LANGUAGE` to override these defaults. |
| `--warmup-file ""` | Skips the startup WAV download. The PowerShell readiness check manages its own speech sample. |
| `--retention-seconds 300` | Bounds the history sent to the client during long meetings. |

The `wlk-hf-cache` volume mounts at `/root/.cache/huggingface/hub`.
Compose prefixes the volume name with the project name. For example,
`whisperlivekit_wlk-hf-cache` belongs to the `whisperlivekit` project.
Recreating the container preserves the weights. The profile disables
Hugging Face telemetry and implicit token use with `HF_HUB_DISABLE_TELEMETRY`,
`DO_NOT_TRACK`, and `HF_HUB_DISABLE_IMPLICIT_TOKEN`. Set `WLK_OFFLINE=1`
only after the selected model has downloaded.

The original machine ran `large-v3` on an RTX 5080. The Compose file records
a three-minute lag with the 0.1-second setting on that machine. The profile
now passes 2.0 seconds. With voice activity control enabled, the
[audio processor](../whisperlivekit/audio_processor.py) uses `vac_chunk_size`
for input buffering. The 2.0-second setting doesn't specify how often the
panel updates. A busy 16 GB GPU can still run out of memory or fall
behind. To try a faster model, set `WLK_MODEL=large-v3-turbo` in `.env` and
recreate the container. Compare latency and word error rate (WER) on
approved recordings. The snapshot includes no formal comparison on Russian
meetings.

## Extension implementation

The extension requires Chromium 116 or later (`minimum_chrome_version: 116`).
Chrome and Brave have been tested live. Edge still needs a separate test.

### Changes to existing files

| File in `chrome-extension/` | Change |
|---|---|
| [manifest.json](../chrome-extension/manifest.json) | Removed the popup and `scripting`. Declares the worker, panel, and permissions `tabCapture`, `offscreen`, `activeTab`, `storage`, `sidePanel`, and `clipboardWrite`. No `host_permissions` or `downloads` permission. |
| [background.js](../chrome-extension/background.js) | Opens the panel from the toolbar click, validates the loopback URL, creates the offscreen document, obtains the selected tab's stream ID, and handles storage and badges. |
| [sidepanel.js](../chrome-extension/sidepanel.js) | Displays live updates and provides recording controls, recovery, microphone settings, font size, and export. |
| [requestPermissions.html](../chrome-extension/requestPermissions.html) and [requestPermissions.js](../chrome-extension/requestPermissions.js) | Ask for microphone access on a visible extension page. |
| [README.md](../chrome-extension/README.md) | Documents installation, everyday use, export, and privacy. |

### New extension files

| File in `chrome-extension/` | Responsibility |
|---|---|
| [capture-session.js](../chrome-extension/capture-session.js) | Manages media streams, `MediaRecorder`, the WebSocket, the archive, and shutdown. |
| [offscreen.html](../chrome-extension/offscreen.html) and [offscreen.js](../chrome-extension/offscreen.js) | Keep capture and file updates running when the panel closes. |
| [sidepanel.html](../chrome-extension/sidepanel.html) and [sidepanel.css](../chrome-extension/sidepanel.css) | Define the panel's controls and layout. |
| [transcript-view.js](../chrome-extension/transcript-view.js) | Updates individual transcript rows and handles selection and scrolling. |
| [transcript-archive.js](../chrome-extension/transcript-archive.js) | Merges revisions, joins overlapping text, formats exports, and generates filenames. |
| [transcript-actions.js](../chrome-extension/transcript-actions.js) | Copies text or downloads a `.md` file through a Blob and a temporary link. |
| [transcript-store.js](../chrome-extension/transcript-store.js) | Serializes recovery writes and prunes old sessions. |
| [transcript-file-writer.js](../chrome-extension/transcript-file-writer.js) | Shares a file handle through IndexedDB and serializes whole-file writes. |
| [test/](../chrome-extension/test/) (`*.test.mjs`) | Exercises capture, storage, rendering, export, and Web UI text handling. |

The manifest no longer loads the old popup assets.
`scripts/sync_extension.py` can still generate ignored copies of
`chrome-extension/live_transcription.html`, `live_transcription.js`,
`live_transcription.css`, `text_safety.js`, and `chrome-extension/web/src/*.svg`.
They aren't part of the distributed extension source. The ignored `.serena/`
directory contains local development metadata.

## Fixes and measurements from August 16, 2026

### Duplicate text in long meetings

The [silence threshold](../whisperlivekit/audio_processor.py#L28) is
`MIN_DURATION_REAL_SILENCE = 5`. The [audio processor](../whisperlivekit/audio_processor.py#L322)
requires more than 5 seconds of silence to split an utterance in this profile.
The [last speech entry in `lines`](../whisperlivekit/tokens_alignment.py#L459-L461)
may therefore still be open. The changing `buffer_transcription` is separate
and never becomes an archive entry on its own.

Once the open line grew past the 300-second window,
[`_prune`](../whisperlivekit/tokens_alignment.py#L111) dropped its oldest tokens.
The next update arrived with a later `start`. The original archive used that
timestamp as its only identity check and added another copy on every update.

In a one-hour test without five-second breaks, 9,000 spoken words produced
826 entries and 619,500 exported words, about 69 copies of each phrase.
After the fix the same test produced one entry with each word present once.

`stitchTruncatedText` uses a prefix function to find the longest suffix of
the earlier text that matches the beginning of the incoming text. The
archive checks that the speaker matches and the new line starts strictly
inside the previous line. Merely adjacent lines stay separate. If the
overlap can't be established, the archive retains both lines.

Removing the limit would have increased traffic substantially. Two hours
of history took about 400 KiB per update. At 20 updates per second that's
about 7.8 MiB/s, compared with about 17 KiB **per update** with retention.

### Panel performance and selection

`TranscriptArchive.merge` used to filter and re-sort the entire archive
for each incoming line. With a 75-line window and 20 updates per second,
CPU time per second of speech rose from 26 ms after five minutes to 522 ms
after two hours. Both the offscreen document and the panel did this work.
An index by start time, binary search, and an early return for unchanged
lines brought the measured cost down to 1 to 2 ms at both durations.

The panel now patches individual DOM rows. Readers can select text during
speech, scroll up to suspend automatic scrolling, and click **New lines** to
return to the latest text. Hovering exposes **Copy**. Double-clicking copies
a line, and Ctrl-clicking selects several lines for **Copy selected**.

A flex column replaced `calc(100vh - 250px)` to avoid double scrollbars in
narrow panels. The transcript uses `aria-live="off"` to keep screen readers
from announcing up to 20 updates a second. `A−` and `A+` change only the
transcript size, from 14 to 28 px in 2 px increments. The default is 18 px.
The setting persists in `chrome.storage.local`.

### Stopping in Brave and switching tabs

Brave reported `Cannot read properties of undefined (reading 'session')`
and `Illegal invocation` when capture stopped. The offscreen document had
tried to use `chrome.storage.session` directly. The worker now handles
storage in this order.

1. Save a snapshot to `chrome.storage.local` with its actual finalization status.
2. Write `lastTranscript` to `chrome.storage.session`.
3. Close the offscreen document only after storage succeeds. On failure,
   keep it available and show an error so the user can save the transcript.

An early fix still cleared the previous snapshot on startup. When switching
tabs, `CaptureSession.start` could call `finish(..., false)` and clear the
archive without saving it. `onPreempted` now hands off a nonempty transcript
before the switch. Starting a new capture leaves the previous snapshot
intact. The worker can save the outgoing transcript without closing the
offscreen document needed for the new session.

`publishError` used to send a synthetic `idle` snapshot that disabled the
stop button while capture continued. A separate error message now leaves
the session state alone.

### File export and recovery

The original **Copy Markdown** action became **Copy all**. **Save .md**
uses the browser's download mechanism. Both use the selected format and
the entire archive, including text outside the 300-line display limit.

- **Dialogue** groups consecutive lines into paragraphs. A speaker change
  or a gap longer than 20 seconds starts a timestamped block. A section
  with one speaker omits the speaker label.
- **Timestamps** lists each line with its time range and speaker number.
- **Plain text** keeps the session details and timestamps but removes
  Markdown formatting from the speech.

Markdown escapes `&<>`, inline markup, and block markers where needed.
Ordinary punctuation, parentheses, hyphens, and dates remain readable.
Start, end, and export times use local time with a UTC offset. The export
also includes the start time in UTC, the line count, and the finalization
status. The filename uses local time and the sanitized tab title, for
example `2026-08-16 14-05 Kontur.Talk.md`.

Interim exports separate tentative text from archived speech. Markdown
includes a reminder to check the text and speaker attribution. The source
field always lists browser tab audio, even when the microphone was mixed in.

The worker now keeps recovery copies across restarts. During capture it
saves on incoming updates at most once every 15 seconds when the line count
or last line length changes. The store keeps up to 10 sessions and prunes
records older than 7 days on list or write. The panel can offer the latest
unfinished session when no transcript is open.

The File System Access API lets the user choose a live `.md` file.
The offscreen writer replaces it in Dialogue format as the text changes.
If the panel has to handle writes, it must stay open. The status under the
file control indicates whether background updates are available.

These changes brought the original 18 tests to 51.

### Selective recording and microphone support

The second round of changes let users follow several videos in one tab
and transcribe selected parts into a single file.

- **Pause** mutes the recording and immediately disables the microphone
  track (`track.enabled = false`). The tab stays captured and the WebSocket stays open.
  **Resume** uses the current tab title and time for a new section,
  for example `20:41 - Configuring a SIEM`. **Finish** ends the session.
  The toolbar badge shows `REC` while recording and `II` while paused.
- Dropping WebM chunks would break decoding. Chromium's
  `MuxerTimestampAdapter` subtracts `total_time_in_pause_` from timestamps,
  so pausing the encoder alone would leave no gap in audio time. The
  extension encodes up to 6.5 seconds of silence before pausing
  `MediaRecorder`. That gives the [audio processor](../whisperlivekit/audio_processor.py)
  time to detect a gap longer than 5 seconds. A live test confirmed that
  speech after a 30-second pause was recognized.
- **Clear screen** stores the text length for each line. If the same line
  grows, the panel shows only the new words. The archive and file stay intact.
- **Record my microphone** requests a separate grant. The recorder mixes the
  microphone with the tab, while the speakers play only the tab. Reduced
  gain and a limiter help prevent clipping, which can keep recognition
  results from converging. If access fails, capture continues with tab
  audio alone.

Further regression fixes addressed five problems.

| Problem | Fix |
|---|---|
| A new meeting overwrote the last meeting's file. | Detach the IndexedDB handle at the end of the session and require a new file selection. |
| Double-clicking a line froze updates. | Clear the leftover selection and limit how long a drag can delay rendering. |
| Calling `setTimeout` as an object method caused `Illegal invocation`. | Call the timer without using the session as its receiver. |
| CSS `display` rules overrode `hidden`. | Honor `hidden` on the recovery prompt and selection bar. |
| Opening a recovery copy could replace an active transcript. | Hide the prompt during capture and check the session and archive again before restoring. |

The second round brought the suite to 67 tests.

### Readiness after a driver update

When an NVIDIA driver update invalidated the container's CUDA context,
`/health` still returned `ready=true` while requests failed with
`CUDA failed with error unknown error`. Stopping only the Docker distribution
with `wsl --terminate docker-desktop` left stale libraries in the WSL VM.
A full `wsl --shutdown` resolved the incident without restarting Windows.
Save all WSL work before shutting down the VM.

[scripts/check-conference-service.ps1](../scripts/check-conference-service.ps1)
checks the engine, container, restart policy, host binding, and GPU visibility.
It can identify a WSL startup failure when no GPU adapters are available.
It verifies a pinned speech sample by SHA-256, submits it to
`/v1/audio/transcriptions`, checks for nonempty text, and scans recent
logs. When it can read the WAV duration, it also times a second request to
check whether recognition keeps up with speech.

## Verification record

These results describe the original test machine. Run the checks again
on each installation.

| Check on August 16, 2026 | Recorded result |
|---|---|
| `docker compose -f compose.conference.local.yml config -q` | Compose accepted the configuration. |
| `docker compose -f compose.conference.local.yml ps` | `whisperlivekit-conference` was `healthy`. |
| `Invoke-RestMethod http://127.0.0.1:8001/health` | `status=ok`, `backend=faster-whisper`, `ready=true`. |
| `/v1/models` | The server listed `faster-whisper/large-v3`. |
| `docker port whisperlivekit-conference` | Container port `8000/tcp` was published only on `127.0.0.1:8001`. |
| `node --test chrome-extension/test/*.test.mjs` | 67 passed, 0 failed. |
| `node --check` on `background.js`, `offscreen.js`, `sidepanel.js`, and `capture-session.js` | All four files passed syntax checks. |
| Inspection of `offscreen.js` | No direct calls to `chrome.storage.session` remained. |
| `git diff --check` | No whitespace errors. |

The current branch has 74 tests across the five `*.test.mjs` files.
They include Web UI text escaping and cases for slow finalization, missing
or late chunks, and lost connections. On **Finish**, the extension waits
up to 1 second for the last recorder chunk before signaling end of stream.
The 15-second finalization timer resets when text changes or the processing
backlog shrinks. If the last chunk times out or the server never sends
`ready_to_stop`, the snapshot stays unfinished and available for recovery.

## Preparing the public fork

The public project uses the Pikov LiveSTT name while retaining the
`whisperlivekit` Python package, `wlk` CLI, `WLK_*` variables, `/asr` API,
container and volume identifiers, and IndexedDB schema for compatibility.

Four initial commits were rebased onto the public upstream base. A separate
publication commit covered branding, attribution, security metadata, and
documentation. The derivative commits use a GitHub noreply address. The
local backup branch `backup/pre-publication-ed94bdf` stayed private. The
upstream remote remained separate, and the project didn't mirror-push
upstream history or tags. Derivative changes go upstream only by explicit
submission.

### Attribution and dependency review

- [NOTICE](../NOTICE), [MODIFICATIONS.md](../MODIFICATIONS.md),
  [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), and
  [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md) record changes,
  provenance, and full MIT license texts. The SimulWhisper source link was
  corrected without changing the Apache-2.0 terms.
- The notices cover OpenAI Whisper, WhisperStreaming/LocalAgreement,
  Silero VAD, SimulStreaming/Simul-Whisper, the MOSST excerpt, and the
  Qwen3-ASR-causal submodule. They document the change from PolyForm
  Noncommercial to MIT for SimulStreaming and the need to check which
  terms apply to the intended use.
- The [SPDX 2.3 source SBOM](../sbom/README.md) lists 420 package records.
  Every record has `NOASSERTION` for both `licenseDeclared` and
  `licenseConcluded`. The inventory supports SCA but doesn't establish
  license compatibility.
- The [dependency audit](SECURITY-AUDIT-2026-08-16.md) records two scoped
  VEX decisions for the base `pip-audit` findings. The build requires
  `setuptools>=83.0.0`. The runtime version constrained by PyTorch doesn't
  execute the affected macOS `sdist` path in this deployment.

### CI and release scope

GitHub Actions use job-specific permissions, actions pinned by commit SHA,
and pinned versions of the CI tools. [CI](../.github/workflows/ci.yml)
runs the extension tests and installs the pinned Qwen submodule for Python
tests instead of an unpinned package from PyPI. [CodeQL](../.github/workflows/codeql.yml)
analyzes Python and JavaScript/TypeScript. The bundled Web UI now escapes
WebSocket-derived text when rendering HTML. The legacy sync script also
copies `text_safety.js`.

The repository includes `CODEOWNERS`, [private vulnerability reporting](../SECURITY.md),
issue templates that exclude real meeting audio and transcripts, and GHCR
image names. The source publication step created no tag, GitHub Release,
or Docker/GHCR image. Before releasing an image, inventory its layers and
transitive dependencies, generate an image SBOM, review licenses and model
provenance, and scan the image for vulnerabilities.

## Operational limits and data handling

- This extension uses WebM input. Leave `--pcm-input` off. It captures one
  tab and an optional microphone, without system loopback or audio from
  desktop clients.
- The browser profile doesn't enable GigaAM, T-one, Qwen3-ASR, a local
  language model, an MCP server, speaker identification by name, or
  automatic task assignment to an agent. The microphone and tab share a
  single mix. Separating local and remote speakers isn't planned.
- **Muting the meeting microphone doesn't stop the extension.** Use
  **Pause** or **Finish**. Check names, terminology, and speaker numbers
  before using the transcript.
- Keep the port on `127.0.0.1:8001`. Never expose this profile on `0.0.0.0`
  or a LAN address. Local recognition and explicit export reduce data
  exposure. They don't remove the need for participant notice, a legal
  basis for processing voice data, or internal controls for sensitive data.
- Set access, storage, retention, and deletion rules for browser recovery
  copies, Markdown files, and clipboard contents before work meetings.
  For enterprise use, record the commit, images, Python and CUDA dependencies,
  and model weights in your SCA and SBOM process. Review licenses and the
  origin of the weights under Russian national standard 56939-2024.

## Smoke test after an update

1. Follow the [server guide](docker-server.md) to start Docker
   Desktop and Compose and run the speech check.
2. Save any active transcript. Open `brave://extensions` or
   `chrome://extensions` and click **Reload** on the unpacked extension.
   Reloading stops the active capture.
3. Use a tab with audio you're allowed to transcribe. Open the panel, close
   it, and reopen it in the same tab. Try the font controls, click **Finish**,
   and wait for confirmation. Verify that no storage error appears and save
   the `.md` file. Open it and check the last words.
4. Only use the workflow for a work meeting after this test. Notify the
   participants as required and store the result in the agreed location.
