# Record and transcribe meetings on Windows

Pikov LiveSTT for Windows records what the computer plays and what your microphone hears, then writes the conversation down with speakers. It works with any call that you can hear: Zoom, Teams, a browser. Recording and recognition happen on your computer. The internet is needed only once, for the setup.

To get live text while a browser tab is playing, use the [Chrome extension](browser-transcription.md) instead. Both can be installed side by side.

## What you need

| | |
|---|---|
| System | Windows 11 |
| Disk | about 6 GB with an NVIDIA card, 2.5 GB without |
| Graphics card | optional; an NVIDIA card makes telling speakers apart faster |
| Language | Russian out of the box; [other languages](#another-language) need a different model |

## Install

Open **Terminal** from the Start menu.

1. Install the tools. Skip the ones you have.

   ```powershell
   winget install Git.Git
   winget install Gyan.FFmpeg
   winget install Python.Python.3.13
   winget install Rustlang.Rustup
   winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
   ```

   Close the terminal and open it again, otherwise the new commands are not found.

2. Get the source and build the program. This takes a few minutes.

   ```powershell
   git clone https://github.com/pikov-vitaliy/pikov-live-stt.git
   cd pikov-live-stt\desktop
   cargo build --release
   ```

3. See what is missing. This step changes nothing.

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup.ps1
   ```

4. Install the missing parts. The script says how much each of them downloads. If the connection drops, start it again and it continues.

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Download
   ```

5. Start the program.

   ```powershell
   .\target\release\pikov-live-stt.exe
   ```

To keep the program somewhere else, copy `pikov-live-stt.exe` and the `engine` folder there together.

## Try it on a short recording

1. Play any video with speech.
2. Press **Record**, say a few sentences yourself, and press **Stop** after half a minute.
3. The text appears by itself. Your lines are marked **Me**; the voices from the video are numbered, and a click on a number gives it a name.

If this works, a real call will too.

## Get a better transcript

- **Wear headphones.** Otherwise your microphone hears the other side as well. The program finds such repeats and moves them below the transcript, but headphones avoid them.
- **Press Record before the call starts**, and give the meeting a title. Both the title and the folder can be changed later.
- **Correct names and terms in the text.** The model for Russian often misspells English product names. Open **Edit** next to a line; the recognised text stays available under **Earlier texts**.
- **Tell people that you are recording.** The law and the rules of your workplace may require it.

## Keep meetings in order

- Search looks through titles, notes and everything that was said, and opens the meeting at the right line.
- Folders, a trash, notes, and saving as Markdown, plain text, Word, subtitles or sound are in the same window.
- Nothing is deleted without your command. **Delete the audio** frees most of the space and keeps the text.
- To make a backup, copy `%LOCALAPPDATA%\Pikov LiveSTT\meetings`. Each meeting is a folder with ordinary files.

One hour takes about 250 MB, almost all of it sound.

## Another language

The default model knows Russian. For other languages use Whisper, preferably with an NVIDIA card:

1. Install `faster-whisper`, `nvidia-cublas-cu12` and `nvidia-cudnn-cu12` into a Python environment, and download `Systran/faster-whisper-large-v3`.
2. In `%LOCALAPPDATA%\Pikov LiveSTT\settings.json` set `python` to the `python.exe` of that environment, `model` to `large-v3`, `model_folder` to the folder of the model, and `language` to a code such as `en`, or to `auto`.
3. Start the program again.

All settings are described in the [program's README](../desktop/README.md).

## When something goes wrong

| What you see | What to do |
|---|---|
| The meeting says that recognition failed | Run `setup.ps1`: it names a missing part. Then press **Transcribe again**; the audio is still there |
| "No speech was found" | Check in Windows sound settings that the call plays through the default output device and the right microphone is selected |
| All lines say "Unknown speaker" | The part that tells speakers apart did not work. Run `setup.ps1`: it checks that part too |
| "Pikov LiveSTT is already running" | The window may be minimised. It stays open while it records |
| A warning that a track ended early | A device was unplugged or switched off. Everything up to that moment is kept |

## Update and remove

To update, close the program, then run `git pull` and `cargo build --release` in the `desktop` folder. Meetings and settings stay as they are.

To remove it, delete the program folder and `%LOCALAPPDATA%\Pikov LiveSTT`. The second folder also holds your meetings: copy `meetings` first if you need them.
