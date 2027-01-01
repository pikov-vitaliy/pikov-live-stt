# Pikov LiveSTT browser extension

> Modified in 2026 by Vitaly Pikov for Pikov LiveSTT, based on WhisperLiveKit.
> See [MODIFICATIONS.md](../MODIFICATIONS.md) for the project's history.

Click **Pikov LiveSTT** in the tab you want to transcribe. The side panel
shows live text from WhisperLiveKit running on your computer. You can close
the panel without interrupting capture. An offscreen document owns the tab
audio stream, `MediaRecorder`, and the WebSocket connection.

The extension captures one tab. You can also include your microphone with
a separate permission grant. It's off by default.

![The side panel during a recording](../docs/help/en/extension.webp)

## Requirements

- Chromium 116 or later. The service worker needs to pass a stream ID from
  `tabCapture.getMediaStreamId()` to an offscreen document. Chrome and Brave
  have been tested live. Edge still needs a separate live test.
- A local WhisperLiveKit service in WebM mode at `ws://127.0.0.1:8001/asr`.
- A meeting or video playing in a browser tab.

## Install and start

[The guide](../docs/windows-program.md#the-chrome-extension) shows the same steps with pictures.

1. Start the service from the repository root in PowerShell. Wait for the
   speech check to pass.

   ```powershell
   docker compose -f compose.conference.local.yml up -d --wait
   .\scripts\check-conference-service.ps1
   ```

2. Open `chrome://extensions` or `brave://extensions`. Turn on **Developer
   mode**, click **Load unpacked**, and select `<repository>\chrome-extension`.
3. If you already installed the extension, click **Reload** on its card
   after an update, especially when upgrading from the old popup. Save your
   transcript first because reloading ends capture.
4. Open your meeting tab, for example Kontur.Talk, and check that you can
   hear it. Click **Pikov LiveSTT** in the toolbar.
5. The side panel opens and transcription starts automatically. Leave
   **Local server** set to `ws://127.0.0.1:8001/asr` for the default profile.
6. Use the meeting controls as usual. You can switch tabs or close the
   panel. Clicking the icon in the original tab reopens the panel without
   restarting capture. Clicking it in another tab ends this
   session and starts a new one. The last words of the first still arrive.
   Closing the meeting tab ends capture.

See [Transcribe a browser tab on Windows](../docs/browser-transcription.md)
for Docker Desktop startup, recovery after a reboot, and troubleshooting.

## Interface language

The panel is in English. The **Русский** button switches it to Russian and back.
It is available between recordings, once the live file is disconnected, so that
one meeting is always written in one language.
Exported and linked files use the language of the panel. The text of the meeting itself is never
translated.

## Recording controls

| Control | Effect |
|---|---|
| **Pause** | Mutes the recording and disables the microphone track. Playback continues, the tab stays captured, the WebSocket stays open, and the file stays linked. |
| **Resume** | Restarts transcription and marks a new section using the current tab title. |
| **Finish** | Stops recording, waits for the server to process the last audio, releases the tab and microphone, and detaches the file. |
| **Clear screen** | Hides the text already displayed. Capture, the archive, the linked file, and autosave continue. |

Use **Pause** and **Resume** to transcribe selected parts of several videos
in one tab and keep them in a single file. The toolbar shows `REC` while
recording and `II` while paused.

The extension mutes the recording immediately and feeds the encoder up to
6.5 seconds of silence before pausing `MediaRecorder`. Dropping chunks would
break the WebM stream. A live test confirmed that the server recognized
speech after a 30-second pause.

When you resume, the extension uses the tab title if it can read it.
For example, the exported sections might look like this.

```markdown
### 20:10 - Data breach review
...

### 20:41 - Configuring a SIEM
...
```

A session with no pauses has no section headings. Only sections with
transcript lines appear. If you resume too quickly for the server to detect
more than five seconds of silence, it may keep adding words to the same line.

**Clear screen** remembers how many characters you've seen in each line.
If the server appends more words to that line, only the new text appears.
The panel has no undo button for this action. You can still export the
whole transcript.

## Include your microphone

Tab capture picks up the voices the meeting plays back to you. To include
your own voice, select **Record my microphone** before starting capture.
If you already started, the setting applies to the next capture.

The browser can't show a permission prompt in an offscreen document, so
the extension opens a separate tab to request access. Grant permission
there. You only need to do this again if the browser no longer has the grant.

- The extension opens its own microphone stream alongside the meeting's
  stream. If access fails or there's no device, it reports the error and
  keeps transcribing the tab.
- The microphone feeds only the recording mix. You still hear just the tab
  through your speakers or headphones.
- The extension requests echo cancellation, noise suppression, and automatic
  gain control. Headphones reduce the risk of picking up the other
  participants twice.

> **Muting your microphone in the meeting leaves the extension's microphone
> active.** Unchecking the box also takes effect only on the next capture.
> Click **Pause** to mute the current recording or **Finish** to release
> the device.

## Read and copy text

The panel updates individual lines in place, so you can select text with
the mouse while people speak.

- Hover over a line and click **Copy**, or double-click it to copy the text.
- Ctrl-click lines to select or deselect them. Click **Copy selected**
  at the bottom of the panel. A normal click is available for text selection.
- Scroll up to stop following new text. Click **New lines** to catch up.
- Use `A−` or `A+` to change only the transcript font. The default is
  18 px, adjustable from 14 to 28 px in 2 px steps. The browser remembers
  the setting.

## Export the transcript

Click **Finish** and wait for confirmation if you need a final copy. An
export made earlier is marked as interim and lists any tentative text
separately. The **Format** menu controls **Copy all** and **Save .md**.

| Format | Output |
|---|---|
| **Dialogue** (default) | Paragraphs with a timestamp at the start of each turn or after a gap longer than 20 seconds. Single-speaker sections omit speaker labels. |
| **Timestamps** | One entry per line with a time range and a speaker number. |
| **Plain text** | Speech without Markdown styling or escaping. The file still includes session details and timestamps. |

**Copy all** puts the entire session on the clipboard. **Save .md** downloads
the same content using the local date, time, and tab title, for example
`2026-08-16 14-05 Kontur.Talk.md`. Both include lines that have scrolled
out of view or disappeared from the server's five-minute window.
The source field always lists tab audio, even when you included the microphone.

## Write to a file during capture

Click **Write to file…** and choose a new `.md` file. The browser remembers
the last folder. Choose a file for each new meeting.

The extension rewrites the file in Dialogue format because the recognizer
can revise earlier words. **Selecting an existing file replaces its contents.**
You can follow the updates in VS Code. Chrome may briefly create a `.crswap`
file during each replacement.

Check the status under the button. If the offscreen document can't take over
writing, leave the panel open for updates. If the browser lacks the File
System Access API or reports a write failure, use **Save .md** instead.
Click **Disconnect file** to stop writing without stopping the session.

## Recover a transcript

During capture, the extension saves changed transcripts to
`chrome.storage.local` at most once every 15 seconds. These copies survive a
browser or Windows restart. A crash can still cost you the most recent text.

Open the panel before starting another capture. If it already shows a
transcript, you can export it directly. The panel also offers the latest
session that broke off or that you left for another tab. Choose **Open here** to read it and save a file,
or **Delete permanently** to remove that recovery copy.

The store keeps up to 10 sessions and prunes entries older than 7 days when
it reads the session list or writes changes. Use **Save .md** or a linked
file for long-term storage.

## Privacy

- The extension accepts only `ws://` URLs with the path `/asr` on
  `127.0.0.1`, `localhost`, or `[::1]`. Keep the Docker port bound to
  `127.0.0.1:8001` and off the LAN.
- The extension doesn't save audio to disk or sync recovery copies through
  Chrome Sync. Your operating system may keep or sync clipboard history.
- Tell participants about transcription before the meeting and follow your
  organization's data handling policy. Review the text and speaker labels
  before sharing it.
