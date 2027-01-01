# Changelog

Release notes for Pikov LiveSTT for Windows. Starting with 1.4.0, the Chrome extension and the program share one version number. The WhisperLiveKit server is versioned separately; see [Changes from upstream](docs/changes-from-upstream.md).

## 1.4.1 (2027-01-01)

- The Chrome extension starts a recording only when you click **Record** in its panel. Clicking the icon just opens the panel. When a recording is finished, the same button starts the next one.
- Trouble with the speakers or a busy computer no longer cuts sound out of a recording made with the extension. If the browser falls behind all the same, the panel says so, and the library tells about how many seconds were lost.
- The panel of the extension looks like the program: the cassette turns while you record, everyone who speaks has a portrait, and it is light by day and dark at night, or as you choose.
- The extension also works in Microsoft Edge.
- **Save and check** in the panel keeps the address and the key of another computer and says at once whether the program there answers.
- The settings explain where the address and the key are entered and when they are not needed. The address that other computers usually reach comes first; the rest are under **Other addresses**.
- Notes typed just before the page is reloaded are saved. A file without sound, a broken connection and a pause are named in plain words, in Russian too.
- Setup no longer reports ffmpeg as missing in a window that was opened before ffmpeg was installed.

## 1.4.0 (2027-01-01)

- The Chrome extension now sends the sound of a tab straight to the program. The program saves the recording in your library and returns the final transcript with speaker labels to the side panel. You no longer need Docker, an NVIDIA card or a separate recognition server.
- The extension is included with the program. To find it, open **Settings** and click **Show the folder** under **Chrome extension**. If you used an earlier version of the extension, save the transcripts you still need before you remove it: they do not move to the new one.
- Pause or stop the recording in the side panel or in the program. Switch the microphone on or off during the recording.
- The extension can run in a virtual machine or on a second computer and send the sound to the program on this one. This is off by default and needs a key.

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
