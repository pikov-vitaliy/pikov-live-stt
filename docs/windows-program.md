# Record and transcribe meetings on Windows

Pikov LiveSTT for Windows records your computer's audio and your microphone, then creates a transcript with speaker labels and, if you like, the minutes: a summary, decisions and action items. It does not depend on the calling app: Zoom, Teams and calls in a browser all work. Recording and transcription happen on your computer. The internet is needed only once, for the setup.

To get live text while a browser tab is playing, use the [Chrome extension](browser-transcription.md) instead. Both can be installed side by side.

## What you need

| | |
|---|---|
| System | Windows 11 |
| Disk | about 6 GB for the models and Python libraries with an NVIDIA card, 2.5 GB without, plus the build tools from step 1 |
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

The program records the default playback and communications devices of Windows, and the default communications microphone. If your calling app uses another headset, choose that headset in **Settings > System > Sound** as well.

1. Play any video with speech, or better, start a test call in the app you use for meetings.
2. Press **Record** and say a few sentences yourself. Both level meters, **Computer sound** and **Microphone**, should move. Press **Stop** after half a minute.
3. The text appears while people speak, a few seconds behind them. After **Stop** the whole recording is transcribed once more, and the final text replaces the live one. Your lines are marked **Me**; the voices from the video are numbered, and a click on a number gives it a name.

## Read along during the meeting

The **Transcript** tab shows who says what while the recording goes on.

- Words in italics may still change. In the other lines the words stay; speaker numbers and the division into lines can be corrected a little later.
- **Copy** next to a line copies that line, **Copy all** the whole conversation so far.
- Scroll up to read, and the text stops following the speech. Scroll back to the end, and it follows again.
- The **Notes** tab works during the recording as well.

The live text is a draft, and the recording does not depend on it. It keeps the processor busy; if the computer is too slow for it, set `live` to `false` in `settings.json`. With Whisper models an NVIDIA card is recommended: on the processor the text can fall far behind.

## Minutes

The **Minutes** tab of a meeting holds a summary, decisions, action items with owners and due dates, and open questions. A language model on your computer drafts them from the transcript; nothing leaves the computer.

Set it up once:

1. Install [Ollama](https://ollama.com/download) and download the model, about 7 GB. It needs a graphics card with at least 10 GB of memory to be quick; without one it works, slowly.

   ```powershell
   winget install Ollama.Ollama
   ```

   Close the terminal and Pikov LiveSTT, then open a new terminal:

   ```powershell
   ollama pull gemma4:12b-it-qat
   ```

2. Start Pikov LiveSTT again, open a meeting, go to **Minutes** and press **Create minutes**. The program starts Ollama if it is not running.

Good to know:

- **Read the draft before you send it.** A model can miss a task or misunderstand one. The time next to each point opens the place in the transcript it comes from. **Edit** corrects everything in one window.
- An owner or a due date is filled in only if it was said near that place. An empty cell means that nothing suitable was found there.
- Name the speakers, yourself included: the names appear in the action items at once.
- **Save minutes as** writes Word, Markdown or plain text with the minutes only: no transcript, no times.
- New minutes never erase the old ones: they stay under **Earlier minutes**.

To have the minutes created after every meeting, set `minutes_at_once` to `true` in `settings.json`. The model is set there too, in `minutes_model`.

## Get a better transcript

- **Wear headphones.** Otherwise your microphone hears the other side as well. The program finds such repeats and moves them below the transcript, but headphones avoid them.
- **Enter a meeting title, then press Record before the call starts.** You can rename the meeting later.
- **Correct names and terms in the text.** The model for Russian often misspells English product names. Open **Edit** next to a line; the recognised text stays available under **Earlier texts**.
- **Tell people that you are recording.** The law and the rules of your workplace may require it.

## Keep meetings in order

- Search looks through titles, notes, minutes and everything that was said, and opens the meeting at the right line.
- Organize meetings into folders, add notes, or move meetings to the trash.
- Save transcripts as Markdown, plain text or Word. For a single meeting, you can also save subtitles or the audio.
- Nothing is deleted without your command. **Delete the audio** frees most of the space and keeps the text.
- To make a backup, copy `%LOCALAPPDATA%\Pikov LiveSTT\meetings`. Each meeting is a folder with ordinary files.

One hour takes about 250 MB, almost all of it sound.

### Let an assistant or a script read the meetings

This writes the transcripts and minutes of all meetings since a day as Markdown files. The program may stay open, even while it records.

```powershell
.\pikov-live-stt.exe --export C:\Notes\meetings 2027-01-31 | Out-Host
```

- Each meeting gets `<id>.md` with the title, notes and transcript, and `<id>-minutes.md` if it has minutes. The id begins with the date and never changes, so a file always belongs to the same meeting. Running the command again refreshes the files.
- The command prints one JSON line per meeting: id, title, start, length, state and files. A meeting without text yet is listed with no files. One that could not be read has `problem`, and the exit code is 1.
- Without the day it writes all meetings. The trash is left out.

## Another language

The default model knows Russian. For other languages use Whisper, preferably with an NVIDIA card:

1. In one terminal window, create a separate Python environment and download the model, about 3 GB. Keep the window open for the next steps. If you have another version of Python, `py -0` lists it; put its number in place of `3.13`.

   ```powershell
   $whisper = "$env:LOCALAPPDATA\Pikov LiveSTT\engine-data\whisper"
   py -3.13 -m venv $whisper
   & "$whisper\Scripts\python.exe" -m pip install faster-whisper
   & "$whisper\Scripts\python.exe" -c "import sys; from faster_whisper import download_model; download_model('large-v3', output_dir=sys.argv[1])" "$whisper\large-v3"
   ```

2. Only for an NVIDIA card, add its libraries:

   ```powershell
   & "$whisper\Scripts\python.exe" -m pip install nvidia-cublas-cu12 nvidia-cudnn-cu12
   ```

3. Close the program and point its settings to Whisper. `language` takes a code such as `en` or `de`, or `auto`.

   ```powershell
   $file = "$env:LOCALAPPDATA\Pikov LiveSTT\settings.json"
   $settings = Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json
   $new = @{ python = "$whisper\Scripts\python.exe"; model = 'large-v3'; model_folder = "$whisper\large-v3"; language = 'en' }
   foreach ($name in $new.Keys) { $settings | Add-Member $name $new[$name] -Force }
   if ($settings) { [IO.File]::WriteAllText($file, ($settings | ConvertTo-Json)) }
   ```

4. Run `setup.ps1` as in step 3 of the installation: it checks the new settings. Then start the program again.

All settings are described in the [program's README](../desktop/README.md).

## When something goes wrong

| What you see | What to do |
|---|---|
| The meeting says that recognition failed | The audio is still there. Run steps 3 and 4 of the installation again and restart the program. Then open the meeting and press **Transcribe**, or **Transcribe again** if it already has a text |
| "No speech was found" | Listen to the recording in the meeting. If it is silent, check that the call plays through the default device of Windows and that the right microphone is selected |
| All lines say "Unknown speaker" | The part that tells speakers apart did not work. Run `setup.ps1`: it checks that part too |
| "Pikov LiveSTT is already running" | The window may be minimised. It stays open while it records |
| "The minutes were not created" | The reason is next to it. Most often Ollama or its model is missing: see [Minutes](#minutes). The transcript is not affected |
| A warning that a track ended early | The track is shorter than the meeting: a device was disconnected, or the disk was full. Listen to the recording to see where it ends, and read the other warnings of the meeting |

## Update and remove

To update, close the program, then run `git pull` and `cargo build --release` in the `desktop` folder. If you keep the program in another folder, copy both `pikov-live-stt.exe` and the `engine` folder there again. Meetings and settings stay as they are.

To remove it, delete the program folder and `%LOCALAPPDATA%\Pikov LiveSTT`. The second folder also holds your meetings: copy `meetings` first if you need them.
