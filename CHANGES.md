# Changelog

Release notes for Pikov LiveSTT for Windows. The WhisperLiveKit server and the browser extension in this repository have their own versions; see [Changes from upstream](docs/changes-from-upstream.md).

## 1.2.0

- Minutes without extra installations: turn them on in **Settings** or in the **Minutes** tab, and the program downloads the language model itself, in the background. Ollama is no longer needed. If you use Ollama or another model server already, it keeps working.
- **Settings** window: minutes on this computer, minutes after every meeting, live text.
- **Help** inside the program, with pictures, in English and Russian. Press F1.
- The version and the commit are shown in the lower left corner and by `pikov-live-stt.exe --version`.
- Finished minutes are kept even if the model cannot be unloaded afterwards. A due date "after Friday" is no longer taken for "by Friday".
- Helper processes end together with the program.

## 1.1.0 (2027-01-01)

- Start and stop a recording from the icon near the clock; a red dot shows that a recording is running.
- Starting the program again brings its window back. The language of the window is remembered.
- The folder that is open is used for new recordings. Every audio device that fails is reported.
- A warning before the only audio of a meeting without a final transcript is deleted.

## 1.0.0 (2027-01-01)

- Record the sound of the computer and the microphone, transcribe them on this computer, tell speakers apart.
- Live text during the recording, minutes, library with search, folders, notes, export to Word, Markdown, text and subtitles.
- Installation with `npx pikov-live-stt`.
