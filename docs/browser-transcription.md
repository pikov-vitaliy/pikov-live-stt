# Transcribe a browser tab on Windows

Pikov LiveSTT sends audio from one Chromium tab to WhisperLiveKit on your
computer. You can read the transcript in the browser's side panel, copy it,
or save it as Markdown. By default, the transcript includes only what the
tab plays. To include your voice, [enable the microphone](#include-your-voice)
before you start capture.

You'll need Docker Desktop, an NVIDIA GPU, and Chrome or Brave based on
Chromium 116 or later. Replace `<repository>` in the PowerShell examples with
the path to your checkout.

> Keep the service on `127.0.0.1:8001`. Don't publish the port on `0.0.0.0`
> or a LAN address, even with an API token. This profile runs speech
> recognition locally and doesn't use a cloud transcription API.

![The side panel during a recording](help/en/extension.webp)

## Install or update the extension

1. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select `<repository>\chrome-extension`.
4. If the extension is already installed, click **Reload** on its card after
   updating the files. Save any transcript first. Reloading stops capture.

The side panel works directly from the checkout. Skip `scripts/sync_extension.py`,
which copies assets for the old popup.

## Start the service before a meeting

The container uses `restart: unless-stopped`. Docker Desktop normally brings
it back after a reboot unless you stopped it manually. Run these checks either
way. The Compose command also starts the service if it's down.

1. Open **Docker Desktop** from the Windows Start menu and wait for **Running**.
2. In PowerShell, run the following commands.

   ```powershell
   Set-Location -LiteralPath '<repository>'
   docker version
   docker compose -f compose.conference.local.yml up -d --wait
   docker compose -f compose.conference.local.yml ps
   Invoke-RestMethod http://127.0.0.1:8001/health
   ```

3. Look for a **Server** section in `docker version` and a `healthy`
   `whisperlivekit-conference` container in `ps`. With the default profile,
   `/health` should return `"status":"ok"`, `"backend":"faster-whisper"`,
   and `"ready":true`.
4. Test speech recognition before relying on it.

   ```powershell
   pwsh -File scripts\check-conference-service.ps1
   ```

   The [check script](../scripts/check-conference-service.ps1) checks Docker,
   the port binding, restart policy, and GPU visibility. It submits a speech
   sample to `/v1/audio/transcriptions`, checks for text, times a second request
   when it can determine the sample duration, and scans the last 400 log lines
   by default. If the cached sample is missing or fails SHA-256 verification,
   the script downloads a pinned WAV from GitHub. Run it once while online
   before you need to work offline.

   **If the script exits with a nonzero code, fix the reported problems and
   rerun it before the meeting.** Check that it printed recognized speech.
   Docker's health check requests `/`, and `ready=true` only means the
   server has initialized its transcription engine. Both checks can pass
   while every transcription request fails.

## Start capture

Open the meeting in a browser tab, for example in Kontur.Talk, and check
that you can hear it through your headphones or speakers. With that tab
active, click **Pikov LiveSTT** in the browser toolbar. The side panel
opens and capture starts. Leave **Local server** set to
`ws://127.0.0.1:8001/asr` unless you've changed the port.

You can click outside the panel, close it, or switch tabs. The extension
keeps transcribing the original tab in the background. Click the icon again
in that tab to reopen the panel. **Clicking the icon in a different tab
starts a new capture** and ends the previous one. Its last words still arrive
from the server and go to its own file and its recovery copy. Closing the meeting
tab ends capture.

After a browser restart, Windows reboot, or extension reload, click the icon
again to start a new session. Restoring browser tabs won't resume capture.

### Include your voice

Tab capture picks up what the tab plays. Your microphone normally sends your
voice to the meeting without playing it back to you.

1. Before the meeting, open the panel and select **Record my microphone**.
   If necessary, use a test tab to open the panel.
2. Grant access on the extension page that opens. If no prompt appears, use
   the permission button there. The extension remembers your choice.
3. End any test capture and start a new one in the meeting tab. You can
   change the checkbox at any time, but the change takes effect on the
   **next capture**, including when you turn it off.

The extension opens a separate microphone stream and mixes it with the tab
audio for transcription. If permission is denied or no device is available,
capture continues with tab audio alone. Check the panel for errors. Use
headphones to reduce echo. Echo cancellation may still let the microphone
pick up speech from your speakers.

> **Muting yourself in the meeting doesn't mute the extension.** Click
> **Pause** to silence both inputs for transcription, or **Finish** to end
> capture and release the microphone.

### Record selected parts of a session

Use **Pause** to skip part of a meeting or video. Playback continues and the
tab stays connected. The toolbar badge changes from `REC` to `II`. Click
**Resume** to keep recording in the same session.

Each resume marks a new section using the local time and the tab title at
that moment. For example, one file might contain sections for a **20:10**
incident review and a **20:41** SIEM configuration demo. Empty sections are
omitted. A very short pause may leave the next words in the previous
section. Allow 6.5 seconds for the extension to send silence if you need a
clean break.

**Clear screen** hides the text already displayed. New words still appear,
even if the speaker continues the same sentence. Clearing the panel leaves
the archive, recovery copy, and linked file intact.

### Read and copy text

- Drag to select text while people are talking. Hover over a line and click
  **Copy**, or double-click the line to copy it immediately.
- Ctrl-click several lines, then click **Copy selected** at the bottom of
  the panel.
- Scroll up to stop following the live transcript. Click **New lines** to
  jump back to the latest speech.
- Use `A−` and `A+` to resize the transcript. The browser profile remembers
  the size.

## Save the transcript

Click **Finish** and wait for the server to process the last audio. The
extension keeps waiting while the server makes progress. Check the status
before sharing the file, especially if the connection dropped.

Choose a **Format**, then click **Copy all** or **Save .md**. **Dialogue**
groups speech into paragraphs. **Timestamps** shows a time range for each
line. **Plain text** removes Markdown styling from the speech. Downloads
use the browser's usual download folder and a name such as
`2026-08-16 14-05 Kontur.Talk.md`.

Exports include the entire session, even though the panel displays only
the last 300 archived lines and the server keeps a five-minute window.
You can export while the meeting is still running. Until the server
confirms completion, the export is marked as interim and any tentative
text appears separately.

The export lists the browser tab as the audio source even when the
microphone was on. Don't rely on that field to tell whether the transcript
includes your voice.

### Keep a Markdown file up to date

Click **Write to file…** during capture and choose a new `.md` file in the
meeting folder. You can keep it open in VS Code. The browser remembers
the last folder, but you choose a file for each meeting.

The extension rewrites the **whole file** in Dialogue format as the
recognizer revises earlier text. Choosing an existing file replaces its
contents. Chrome may briefly create a `.crswap` file alongside it.

Check the status below the button before closing the panel. If only the
panel can write, keep it open. If the browser doesn't support file access
or reports a write error, use **Save .md**. **Disconnect file** stops
updates without ending capture.

### Recover an interrupted meeting

When the transcript changes, the extension saves a recovery copy in the
browser profile at most once every 15 seconds during capture. Recent words
may be missing after a crash. Reopen the panel before starting a new session.
If the transcript is already visible, save it. The panel also offers the most
recent session that broke off or that you left for another tab. Choose **Open here** to read and
save it or **Delete permanently** to discard that recovery copy.

Recovery copies survive browser and Windows restarts. The extension keeps
up to 10 sessions and removes entries older than 7 days when it lists or
updates them. For long-term storage, save the file yourself.

## Manage the service

Run these commands from the repository root.

```powershell
Set-Location -LiteralPath '<repository>'
```

| Task | PowerShell command |
|---|---|
| Start and wait for the health check | `docker compose -f compose.conference.local.yml up -d --wait` |
| Check container status | `docker compose -f compose.conference.local.yml ps` |
| Check HTTP readiness | `Invoke-RestMethod http://127.0.0.1:8001/health` |
| Read recent logs | `docker compose -f compose.conference.local.yml logs --tail 200` |
| Follow the log | `docker compose -f compose.conference.local.yml logs -f --tail 100` |
| Stop and keep the container | `docker compose -f compose.conference.local.yml stop` |
| Apply configuration changes | `docker compose -f compose.conference.local.yml up -d --force-recreate --wait` |
| Rebuild after Dockerfile or dependency changes | `docker compose -f compose.conference.local.yml up -d --build --force-recreate --wait` |
| Remove the container and keep the model cache | `docker compose -f compose.conference.local.yml down` |

To verify the host binding, run `docker port whisperlivekit-conference`.
Port `8000/tcp` should be published only on `127.0.0.1:8001` with the defaults.

Compose stores the weights in the named volume `wlk-hf-cache`, prefixed
with the Compose project name. For example, a project named `whisperlivekit`
uses `whisperlivekit_wlk-hf-cache`. To keep downloaded models, avoid
`docker compose down -v`, `docker volume rm whisperlivekit_wlk-hf-cache`,
and Docker cleanup commands that remove volumes.

## Change the model, language, or port

The [conference profile](../compose.conference.local.yml) runs
`faster-whisper` with `localagreement`, Russian (`ru`), and `large-v3`.
Allow about 10 GiB of free GPU memory for this model. The profile
retains 300 seconds of server history.

Open `notepad .env` in the repository root. Git ignores this file.

```dotenv
WLK_PORT=8001
WLK_MODEL=large-v3
WLK_LANGUAGE=ru
# Enable only after the selected model has downloaded successfully.
# WLK_OFFLINE=1
```

Save the file and recreate the container.

```powershell
docker compose -f compose.conference.local.yml up -d --force-recreate --wait
```

- `WLK_OFFLINE=1` disables Hugging Face Hub downloads in the container.
  Leave it off for the first download and when switching to an uncached
  model. It doesn't control the PowerShell script's sample download.
- If memory is tight or the transcript falls behind, try
  `WLK_MODEL=large-v3-turbo`. Check accuracy and latency on an approved,
  nonsensitive recording.
- If you change `WLK_PORT`, update the HTTP URL, pass the matching
  `-BaseUrl` to the check script, and change **Local server** under
  **Settings and help** in the panel while capture is stopped. The new
  WebSocket URL applies to the next capture.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `docker version` has no Server section | Wait for Docker Desktop to report **Running**, then try again. |
| `/health` doesn't respond | Check `docker compose -f compose.conference.local.yml logs --tail 200` and confirm the published port. The default is `8001`. |
| The panel stays blank | Run the speech check. Confirm you clicked the icon in the meeting tab and that you can hear audio from it. Check for the paused badge. |
| The panel closed | Click the icon in the same tab. Capture continues while the panel is closed. |
| Windows or the browser restarted | Check the service, recover any unfinished transcript, then start a new capture. |
| Your voice is missing | Grant the extension microphone access and start a new capture with the checkbox selected. |

### The service looks healthy but CUDA fails

On August 16, 2026, an NVIDIA driver update left a running container with
a stale CUDA context. Requests failed with `CUDA failed with error unknown error`
even though `/health` returned `ready=true`. Starting a new container could
also fail with `nvidia-container-cli: initialization error: WSL environment detected but no adapters were found`.

**Save your work in all WSL distributions first.** In that incident,
`wsl --terminate docker-desktop` left the WSL virtual machine running with
the old driver libraries. Shutting down the entire VM let Windows load the
updated libraries on the next start.

```powershell
wsl --shutdown
# Wait for Docker Desktop to restart its engine, usually 30 to 60 seconds.
Set-Location -LiteralPath '<repository>'
docker compose -f compose.conference.local.yml up -d --wait
pwsh -File scripts\check-conference-service.ps1
```

If the problem persists and your system uses `LxssManager`, the next
fallback is `Restart-Service LxssManager -Force`. If necessary, restart
Windows and repeat the service checks.

## Protect meeting data

The extension captures one browser tab. It can't capture a desktop meeting
client, other applications, or system audio, and it never switches to the
microphone as a fallback. It saves text without retaining audio for replay.

Before a work meeting, agree on the recording procedure with the data owner,
security team, and legal counsel. Establish the legal basis for processing
personal data, notify participants, and follow your organization's policy
for access, retention, and deletion. Clipboard history and OS synchronization
can retain copies. Save sensitive transcripts in approved local storage.

Check names, technical terms, and speaker attribution before sharing an
automated transcript. The default profile mixes both sources and doesn't
identify individual speakers. For enterprise deployment, review dependencies,
model weights, and licenses through your software composition analysis (SCA)
and software bill of materials (SBOM) processes under Russian national
standard 56939-2024. See [Changes from upstream](changes-from-upstream.md)
for the scope of the existing inventory.
