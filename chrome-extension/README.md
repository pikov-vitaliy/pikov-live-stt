# Pikov LiveSTT browser extension

> Modified in 2026 and 2027 by Vitaly Pikov for Pikov LiveSTT, based on WhisperLiveKit.
> See [MODIFICATIONS.md](../MODIFICATIONS.md) for the project's history.

Sends the sound of one browser tab, and of the microphone if the user wants it, to the
[Windows program](../desktop/README.md). The program stores and transcribes it;
the extension shows the text in a side panel and saves it as Markdown.

**[How to install and use it, with pictures](../docs/windows-program.md#the-chrome-extension)** ·
[How it works](../docs/browser-architecture.md)

![The side panel during a recording](../docs/help/en/extension.webp)

## For development

Load this folder on `chrome://extensions` with **Load unpacked**. The `key` in the manifest
gives every copy the same ID, which the program checks. Chromium 116 or later is needed.

The version in `manifest.json` is the version of the program. `npm/prepack.js` puts the
extension into the npm package, without the tests and this file.

```
node --test "chrome-extension/test/*.test.mjs"
```

| File | Does |
|---|---|
| `background.js` | the click on the icon, the start of a recording, the badge, storage |
| `offscreen.js`, `capture-meetings.js` | keep the recording alive while the panel is closed; one recording at a time |
| `capture-session.js` | one recording: sound, pause, microphone, text |
| `program.js` | the requests to the program |
| `sound-input.js`, `sound-worklet.js` | the sound of the tab and the microphone as 16 kHz samples |
| `sidepanel.*`, `transcript-view.js`, `transcript-actions.js` | the panel |
| `transcript-archive.js` | the text and its export as dialogue, timestamps or plain text |
| `transcript-store.js`, `transcript-file-writer.js` | recovery copies and the live file |
| `language.js` | English and Russian |
| `theme.js`, `studio/` | light by day, dark at night; the drawings of the panel |

## What the panel keeps

- During a recording the text is saved in `chrome.storage.local` at most once every 15 seconds.
  The panel offers it after a crash. Finished texts are kept there too. Up to 10 sessions
  are kept; those older than 7 days are removed the next time the list is read or written.
- **Write to file…** saves the text at once, then in the background at most once every
  15 seconds while it grows, and again at the end. If Chrome does not let the background page
  write the file, the panel writes every change while it is open. Choosing an existing file replaces its contents.
- **Clear screen** hides the text only on the screen.
- The language can be switched between recordings, so that one meeting is written in one language.
- The sound is not kept in the browser. It waits there for up to 30 seconds if the program is busy.
