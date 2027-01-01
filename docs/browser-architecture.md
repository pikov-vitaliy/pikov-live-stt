# How browser transcription works

Pikov LiveSTT lets a meeting participant follow a conversation or video in
a browser tab and save the text for minutes, background reading, or a review
of decisions. The browser handles capture and keeps the full transcript.
WhisperLiveKit runs recognition on the same computer.

For setup and daily use, see [Transcribe a browser tab on Windows](browser-transcription.md).
For the implementation history, see [Changes from upstream](changes-from-upstream.md).

## Scope and evidence

The original implementation started at WhisperLiveKit `v0.2.25` (`db78a58`).
The public fork was rebased onto upstream commit
`7772ad0e5264252ce0d62c525d008e6b6982f98a`. Keeping the
[upstream project](https://github.com/QuentinFuxa/WhisperLiveKit) as a
separate remote makes it easier to bring in fixes and trace changes.
Pikov LiveSTT is maintained independently. Its changes aren't submitted
upstream automatically. The conference profile has its own Compose file
so the original `compose.yml` profiles remain available.

The August 16, 2026 snapshot recorded these results.

| Check | Observation |
|---|---|
| Recognition | A speech file submitted to `/v1/audio/transcriptions` produced text. |
| Container | Docker reported `healthy` and published the service only on `127.0.0.1:8001`. |
| Extension | All 67 tests in that snapshot passed. The current suite has 74 tests. [CI](../.github/workflows/ci.yml) runs it on pull requests targeting `main` and pushes to `main`. |
| Live file | A user confirmed that text appeared in the selected `.md` file. |
| Microphone | A user confirmed that the transcript included their own voice. |
| Pause | The server recognized speech after a 30-second gap in a live stream. |

These observations describe the test system. Run the
[speech check](../scripts/check-conference-service.ps1) before each meeting.

## Capture outlives the side panel

The extension uses three Manifest V3 contexts. Each has a different lifetime.

1. The [service worker](../chrome-extension/background.js) opens the side
   panel while the toolbar click still counts as a user gesture. For a new
   capture it validates the loopback WebSocket URL, ensures the offscreen
   document exists, and gets a stream ID for the clicked tab. Another click
   in the same tab just reopens the panel.
2. The [offscreen document](../chrome-extension/offscreen.js) opens the
   media streams. Its [CaptureSession](../chrome-extension/capture-session.js)
   owns the recorder, WebSocket, and full transcript archive. Closing the
   panel leaves all three running.
3. The [side panel](../chrome-extension/sidepanel.js) reads a snapshot when
   it opens and merges incoming updates into its own view of the archive.
   It renders the latest 300 lines and shows tentative text separately.
   Export uses the full archive.

Every meeting has its own `CaptureSession` and its own live file, held by
`CaptureMeetings` in `capture-meetings.js`. Starting capture in another tab
stops the recorder of the running meeting, stores its text so far, frees its
tab, and starts the new one at once. The earlier session keeps its connection
until the server has sent the last words. Then its file and its recovery copy
are completed, and the panel offers it the next time it opens between
recordings. The offscreen document closes after the last meeting is complete.

## Audio routing and speaker labels

The default profile captures what the tab plays. The optional microphone
requires a separate grant on [requestPermissions.html](../chrome-extension/requestPermissions.html)
because an offscreen document can't display a permission prompt.

An `AudioContext` sends tab audio directly to the speakers. The recorder
gets a separate mix. With the microphone enabled, each source has a gain
of 0.7 to leave headroom. With the tab alone, its gain is 1. A compressor
acts as a limiter on the recording path. Clipping can keep successive
recognition results from agreeing, which delays confirmation of the text.
The microphone never feeds back into the playback path.

> The meeting and the extension control separate microphone streams.
> Muting yourself in the meeting leaves the extension listening.
> **Pause** disables its audio tracks with `track.enabled = false`.
> **Finish** stops the tracks and releases the device.

The browser workflow is designed to preserve the discussion as a whole.
It mixes both inputs into one stream and leaves speaker diarization off.
There's no need to rebuild with `nemo-toolkit` for this profile. With only
one speaker ID, Dialogue omits the redundant speaker label. The Timestamps
format still includes the server's speaker number. It doesn't establish
who spoke. Named speaker attribution isn't planned for this workflow.
Use a separate workflow if you need it.

## Why the server keeps five minutes

With the default `full` WebSocket mode, an upstream server normally retains
unlimited history and sends it on every update. The
[conference profile](../compose.conference.local.yml) explicitly sets
`--retention-seconds 300`. In a two-hour test, full history would have meant
about 400 KiB per update at 20 updates per second, or 7.8 MiB/s. The rolling
window brought the payload down to about 17 KiB per update.

The server can still revise the last entry in `lines`. Without diarization,
[TokensAlignment](../whisperlivekit/tokens_alignment.py) includes the open
utterance in the response. As tokens age out of the window, `_prune` can
remove the first words of that utterance and shift its start time.

[TranscriptArchive](../chrome-extension/transcript-archive.js) indexes lines
by start time. It replaces revisions and joins a truncated line to its
predecessor only when the speaker, timing, and overlapping text support the
match. Otherwise it keeps both. The tentative `buffer_transcription` stays
outside the archive and can appear separately in an interim export.

## Why pausing sends silence

Dropping chunks while `MediaRecorder` runs would leave a hole in the WebM
stream. The server might be unable to decode anything after the gap. The
extension pauses the recorder itself, keeping the tab and WebSocket open.

Chromium's `MuxerTimestampAdapter` subtracts `total_time_in_pause_` from
frame timestamps. A pause in wall-clock time therefore creates no silence
in the recorded audio. The [audio processor](../whisperlivekit/audio_processor.py#L322)
marks a line break when a detected silence ends and its duration exceeds
[`MIN_DURATION_REAL_SILENCE`](../whisperlivekit/audio_processor.py#L28),
which is 5 seconds of audio.

**Pause** immediately mutes the recording mix and disables the microphone
track. Playback continues. After 6.5 seconds of digital silence, the extension
pauses the recorder. **Resume** cancels a pending timer, restores the mix,
and marks a section with the local time and current tab title. A short
pause can end before the server sees enough silence to split the line.
The exporter assigns lines to sections by server start time and skips
empty sections.

## Clearing the panel

A single open line can keep growing at the same start time. Hiding that
line would also hide the next words. Showing it again in full would bring
back everything the reader cleared.

**Clear screen** stores the current text length for each archived line,
keyed by its start time. The panel displays just the suffix that arrives
afterward. The panel has no control to reveal the hidden text again.
The archive, live file, and saved snapshots keep the original text.
**Delete permanently** in the recovery prompt removes the selected recovery
copy. It doesn't delete an exported file.

## How a session ends

`MediaRecorder.stop()` returns before the last chunk arrives. The extension
allows up to 1 second for the recorder to flush before it sends an empty
WebM blob to signal the end of the stream. It then waits for
`ready_to_stop`. Changes to the lines or tentative text, or a decrease in
the reported processing backlog, restart the 15-second timer. A growing
lag alone doesn't count as progress.

If the final chunk times out, the transcript stays unfinished even if the
server later acknowledges the end. A lost connection or a timeout without
confirmation also leaves the transcript eligible for recovery.

### Browser storage

The service worker writes snapshots to `chrome.storage.local`. During
capture, incoming updates trigger a save at most once every 15 seconds
when the archive has lines and the line count or last line length changes.
[TranscriptStore](../chrome-extension/transcript-store.js) serializes writes
and keeps one record per session. Listing or updating the store drops
entries older than 7 days and keeps the 10 most recent.

At the end of a session, the worker saves the durable copy first, then
writes `lastTranscript` to `chrome.storage.session` before closing the
offscreen document. If storage fails, the worker leaves that document
open and tells the panel so the user can export the text. On reopening,
the panel prefers a live snapshot, then the in-memory copy. An empty
panel can offer the latest unfinished session from local storage.

### A live file belongs to one meeting

The side panel opens the file picker in response to a click. It shares the
file handle through IndexedDB so the [file writer](../chrome-extension/transcript-file-writer.js)
can update the file from the offscreen document. The writer replaces the
entire file in Dialogue format. Appending would leave earlier versions of
revised phrases in the transcript.

When a session ends or hands off a transcript to another capture, the
offscreen document attempts a last write, detaches the handle, and tells the
panel to release its copy. A new session doesn't automatically reuse the
old handle. Otherwise its first write could erase the previous meeting.

## Service readiness and recovery

Docker's health check requests `/`. The [server](../whisperlivekit/basic_server.py)
returns `ready=true` on `/health` when `transcription_engine` exists. Neither check
exercises inference. On August 16, 2026, an NVIDIA driver update invalidated
a running container's CUDA context while `ready` stayed true.

The PowerShell check tests GPU visibility, submits real speech, times a
second request, and checks the logs for inference failures. In the recorded
incident, `wsl --terminate docker-desktop` left the virtual machine running
with the old driver libraries. `wsl --shutdown` stopped the entire VM so
Windows could supply the new libraries without a reboot. Save work in
all WSL distributions before following the [recovery steps](browser-transcription.md#the-service-looks-healthy-but-cuda-fails).

## Data handling and limits

Loopback binding, local recognition, an opt-in microphone, and explicit
file export limit where meeting data goes. Recovery copies still put text
in the browser profile. The operator is responsible for authorization,
participant notice, storage location, retention, access, and deletion.

The following limits apply to the browser workflow.

- Each meeting has its own file. There's no cross-meeting index or search.
- There's no custom glossary. [The engine](../whisperlivekit/core.py)
  passes `--init-prompt` and `--static-init-prompt` to `simulstreaming`.
  Using those options with `localagreement` would require server changes.
- The extension saves text only. There's no audio to replay or transcribe
  again, and it can't capture system audio or a desktop meeting client.
- Docker can restart the container under `restart: unless-stopped`.
  Restoring browser tabs never restarts capture. It requires a toolbar click.

## Open questions

- How much echo reaches the transcript through speakers in a live meeting?
  The extension requests echo cancellation. Headphones reduce the risk.
- Does the full workflow work in Edge? Its Chromium APIs appear compatible,
  but there's no separate live acceptance test on record.
- How do word error rate (WER) and latency compare across models on an
  approved sample of Russian meetings? The original test confirmed that
  `large-v3` ran successfully. It didn't measure comparative accuracy.
