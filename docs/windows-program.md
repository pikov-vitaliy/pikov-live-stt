# Record and transcribe meetings on Windows

Pikov LiveSTT for Windows records your computer's audio and your microphone, shows the text while people speak, then creates a transcript with speaker labels and, if you like, the minutes: a summary, decisions and action items. It does not depend on the calling app: Zoom, Teams and calls in a browser all work. Recording and transcription happen on your computer. The internet is needed only once, for the setup.

If you need only one browser tab, there is also a [Chrome extension](browser-transcription.md). Both can be installed side by side.

## What you need

| | |
|---|---|
| System | Windows 11 |
| Disk | about 6 GB for the models and Python libraries with an NVIDIA card, 2.5 GB without |
| Graphics card | optional; an NVIDIA card makes telling speakers apart faster |
| Language | Russian out of the box; [other languages](#another-language) need a different model |

## Install

You need [Node.js](https://nodejs.org/) 20 or later. Open **Terminal** from the Start menu and run:

```powershell
npx pikov-live-stt
```

If PowerShell answers that running scripts is disabled, type `npx.cmd` instead of `npx`.

The command

1. puts the program into `%LOCALAPPDATA%\Programs\Pikov LiveSTT`, with shortcuts on the desktop and in the Start menu;
2. says what transcription still needs and how much would be downloaded, and asks before it downloads. If Python or ffmpeg is missing, winget installs it;
3. starts the program.

If the connection drops, run the same command again and it continues. `npx pikov-live-stt check` tells what is installed and what is missing.

### Build it yourself

1. Install the tools. Skip the ones you have.

   ```powershell
   winget install Git.Git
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

3. See what is missing, then install it. The first command changes nothing.

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup.ps1
   powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Download
   ```

4. Start the program.

   ```powershell
   .\target\release\pikov-live-stt.exe
   ```

To keep the program somewhere else, copy `pikov-live-stt.exe` and the `engine` folder there together.

## Try it on a short recording

The program records the default playback and communications devices of Windows, and the default communications microphone. If your calling app uses another headset, choose that headset in **Settings > System > Sound** as well.

1. Play any video with speech, or better, start a test call in the app you use for meetings.
2. Press **Record** and say a few sentences yourself. Both level meters, **Computer sound** and **Microphone**, should move. Press **Stop** after half a minute.
3. The text appears while people speak, a few seconds behind them. After **Stop** the whole recording is transcribed once more, and the final text replaces the live one. Your lines are marked **Me**; the voices from the video are numbered, and a click on a number gives it a name.

## Record from the icon near the clock

A minimised window goes to the notification area. If you do not see the icon, it is under the arrow there; drag it next to the clock to keep it in sight.

- Right-click the icon: **Start recording**, **Stop recording**, **Open Pikov LiveSTT**, **Exit**. The recording starts at once, without the window. If a device does not work, the window opens and says so.
- Click it to open the window. Starting the program a second time does the same.
- A red dot on the icon means that a recording is running.
- Closing the window during a recording hides it here, and the recording goes on. **Exit** is not available until the recording is stopped.

## Read along during the meeting

The **Transcript** tab shows who says what while the recording goes on.

- Words in italics may still change. The other lines rarely change: a speaker number may be corrected a little later, or a line may turn out to be your microphone hearing the loudspeakers.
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
- Check every owner and due date against the transcript. The model may name anyone who took part in the meeting. Other names and dates are looked up in the lines nearby, and a similar word can mislead the check. An empty cell means that nothing suitable was found there.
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
& "$env:LOCALAPPDATA\Programs\Pikov LiveSTT\pikov-live-stt.exe" --export C:\Notes\meetings 2027-01-31 | Out-Host
```

- Each meeting gets `<id>.md` with the title, notes and transcript, and `<id>-minutes.md` if it has minutes. The id begins with the date and never changes. Running the command again writes the files anew, so keep nothing of your own in them.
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
| The meeting says that recognition failed | The audio is still there. Close the program and run the installation again: it finds what is missing. Then open the meeting and press **Transcribe**, or **Transcribe again** if it already has a text |
| "No speech was found" | Listen to the recording in the meeting. If it is silent, check that the call plays through the default device of Windows and that the right microphone is selected |
| All lines say "Unknown speaker" | The part that tells speakers apart did not work. Run `npx pikov-live-stt check`: it checks that part too |
| The window has disappeared | It is the icon near the clock, perhaps under the arrow there. Click it, or start the program once more: the same window comes back |
| "The minutes were not created" | The reason is next to it. Most often Ollama or its model is missing: see [Minutes](#minutes). The transcript is not affected |
| A warning that a track ended early | The track is shorter than the meeting: a device was disconnected, or the disk was full. Listen to the recording to see where it ends, and read the other warnings of the meeting |

## Update and remove

To update, right-click the icon of the program near the clock, choose **Exit** (version 1.0.0 has no icon there: close the window), and run `npx pikov-live-stt@latest`. Meetings and settings stay as they are.

To remove it, run `npx pikov-live-stt uninstall`. The program and its shortcuts go; the meetings, the settings and the downloaded models stay in `%LOCALAPPDATA%\Pikov LiveSTT`. Delete that folder as well if you do not need them.

If you built it yourself: run `git pull` and `cargo build --release` to update. To remove it, delete the program folder and `%LOCALAPPDATA%\Pikov LiveSTT`. The second folder also holds your meetings: copy `meetings` first if you need them.
