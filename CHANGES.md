# Changelog

Release notes for Pikov LiveSTT for Windows. Since 1.4.0 the Chrome extension has the version of the program. The WhisperLiveKit server has its own; see [Changes from upstream](docs/changes-from-upstream.md).

## 1.4.0

- The Chrome extension records a tab into the program. Docker, an NVIDIA card and a separate recognition server are no longer needed. The sound is kept in the library, and the panel gets the final transcript with speakers.
- The extension comes with the program. **Settings** show its folder. Remove the earlier extension first; its saved texts do not move to the new one.
- Pause, microphone and finish work in the panel and in the program alike. The microphone can be switched during a recording.
- The extension can work in a virtual machine or on a second computer and send the sound to the program. This is off by default and needs a key.

## 1.3.0 (2027-01-01)

- Switch the computer sound and the microphone off or on with their level meters, before a recording and during it. Record a video without your own voice, and switch the microphone on when you need it.
- Pause and resume. The pause is left out of the recording.
- During a recording the icon near the clock shows whether both sides are heard, and its menu has the pause and both switches.
- A new recognition model, GigaAM-v4, for Russian and English. On the test computer it was three times as fast as the former one and took about half the memory. The installer offers it, 250 MB; until you agree, the former model keeps working.
- Words before a long silence end where they were spoken, not where the silence ends.

## 1.2.0 (2027-01-01)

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
