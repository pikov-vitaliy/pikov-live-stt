# Pikov LiveSTT for Windows: guide

The program records your computer's sound and your microphone, shows who says what while people speak, and after the meeting prepares an accurate transcript and the minutes. It works with any calling app: Zoom, Teams, a call in the browser. Recording and transcription happen on your computer; the internet is needed only to install the program and to download the model for the minutes.

![The window of the program with an open meeting; the numbers are explained below](help/en/window.webp)

This guide is also in the program: press **Help** or F1. Also in [Russian](windows-program.ru.md).

## Install

You need Windows 11 on an x64 computer, [Node.js](https://nodejs.org/) 20 or later for x64, and 2 GB of free disk space, or about 5.5 GB with an NVIDIA card. Such a card is not required; it makes telling speakers apart faster. Open **Terminal** from the Start menu and run:

```powershell
npx pikov-live-stt
```

If PowerShell answers that running scripts is disabled, type `npx.cmd` instead of `npx`.

The command

1. puts the program into `%LOCALAPPDATA%\Programs\Pikov LiveSTT`, with shortcuts on the desktop and in the Start menu;
2. says what transcription still needs and how much would be downloaded, and asks `Download the missing parts now? [Y/n]`. Press Enter to agree. If you answer `n`, only the program and the shortcuts are installed: setup ends there. Open the program from the Start menu: it can record, but without the missing parts it may not transcribe or tell the speakers apart. If Python or ffmpeg is missing, winget installs it;
3. starts the program.

If the connection drops, run the same command again and it continues. `npx pikov-live-stt check` tells what is installed and what is missing. To build the program from the source, see its [README](../desktop/README.md#build-it-yourself).

## Your first recording

Try it on a test call before the first important meeting. It takes two minutes.

![The window after the first start: the record button, the title and the two switches](help/en/first.webp)

1. Start a test call in the app you use for meetings, or play a video with speech. The model that is installed understands Russian and English. For other speech set up [another language](#another-language) first. The language of the window does not matter.
2. Type a title, leave **Computer** and **Microphone** switched on and press **Record**.
3. Say a few sentences. The **Computer** meter moves when the others speak, the **Microphone** meter when you do.
4. Press **Stop**. The final text is ready soon after and replaces the live one.

If a meter does not move, the sound goes through another device. The program records the devices that Windows uses by default: for playback and for communications, and the default microphone for communications. Choose your headset for both in **Settings > System > Sound**, or choose the default devices in the calling app.

## The window

The numbers are those in the first picture.

| | |
|---|---|
| 1 | **Record** starts and stops a recording |
| 2 | The title of the next meeting. Next to it are the switches for the sound of the computer and for your microphone, with their level meters |
| 3 | **Open a recording** transcribes a file you already have: wav, mp3, m4a, ogg, opus, flac, mp4, webm, mkv |
| 4 | Settings, the language of the window, light or dark |
| 5 | The studio shows what is going on: the reels turn while a meeting is recorded, the record spins while you listen, the cat types while the text or the minutes are being prepared |
| 6 | Search and folders |
| 7 | The meetings. Each one is a cassette |
| 8 | Help, and the version of the program with the commit it was built from. Mention the version when you report a problem |
| 9 | The open meeting: **Transcript**, **Minutes**, **Notes** |

## Choose what is recorded

Click **Computer** or **Microphone** at the top to switch that side on or off, before a recording or at any moment during it.

- A talk or a video: switch the microphone off, and only what the computer plays is recorded. Switch it on when you want to take part.
- A conversation in the room: turn **Computer** off and leave **Microphone** on.
- What is switched off is silent in the recording, and the other side goes on. The program keeps your choice for the next recording.
- If both are off while a recording runs, the sign in the studio says **ALL OFF**.

**Pause**, next to **Stop**, stops both sides. The pause is left out: after **Resume** the recording continues where it stopped, and the clock too.

Muting yourself in the calling app does not switch the microphone off here.

## During the meeting

![Live text: each speaker has a portrait, the last words may still change](help/en/live.webp)

The **Transcript** tab follows the conversation, a few seconds behind.

- Words in italics may still change. The other lines rarely change: a speaker number may be corrected a little later, or a line may turn out to be your microphone hearing the loudspeakers.
- **Copy** next to a line copies that line, **Copy all** the whole conversation so far.
- Scroll up to read, and the text stops following the speech. Scroll back to the end, and it follows again.
- Write in **Notes** at any time.

The live text is a draft, and the program does not store it. The recording does not depend on it: if the live text stops, the sound is still recorded.

**Tell people that you are recording.** The law and the rules of your workplace may require it.

## The icon near the clock

![The icon without a recording, during a recording and during a pause, and its menu](help/en/tray.webp)

When you minimize the window, it goes to the notification area. If you do not see the icon, it is under the arrow there; drag it next to the clock to keep it in sight.

- Right-click the icon to start, pause or stop a recording, or to switch the computer sound or the microphone. You do not need to open the window. If a device does not work, the window opens and says so.
- Click the icon to open the window. Starting the program a second time does the same.
- A red dot means that a recording is running, two yellow strokes mean a pause.
- The two bars under the dot tell whether both sides are heard: the left one is the computer, the right one the microphone. Green: there was sound in the last ten seconds. Gray: silence. Empty: switched off. Red: the device does not work. Point at the icon to read the same in words.
- Closing the window during a recording hides it here, and the recording goes on. **Exit** is not available until the recording is stopped.

## After the meeting

![A finished transcript: playing a line, naming a speaker, correcting words](help/en/transcript.webp)

- **Listen to any line:** click its time. The line that is playing is highlighted.
- **Name the speakers:** click a name or a number, and the new name appears throughout the transcript and next to the action items of that speaker. Minutes made before you transcribed the meeting again keep the earlier names. Names in the summary, in the decisions and those you typed yourself are ordinary text. In a call your own lines are marked **Me**; when only the microphone hears speech, all speakers get numbers.
- **Correct a line:** point at it and choose **Edit**. Product names are often misspelled. **Speaker** assigns the line to somebody else.
- **Go back:** the text before your first correction and the texts replaced by a new transcription are under **Earlier texts…**.
- **Wear headphones.** Otherwise your microphone hears the other side as well. The program moves the repeats it finds below the transcript, but short ones may remain.

## Minutes

![Minutes: a summary, decisions, action items with owners and due dates, open questions](help/en/minutes.webp)

A language model on your computer drafts the minutes from the transcript. Open **Settings**, check **Minutes on this computer**, and the program downloads the model once, in the background. The model takes about 7 GB, and the download needs 9.2 GB of free space. You can record in the meantime. If the connection breaks or you close the program, the download resumes later.

![Settings: the model for the minutes is being downloaded](help/en/settings.webp)

When the model is ready, open a meeting with a finished transcript, go to **Minutes** and press **Create minutes**. You can also begin there: without the model the tab has the button **Turn on minutes**, and the minutes of this meeting follow the download if the program stays open. If the download stops with an error, the reason is shown with the button **Try again**. With a graphics card this is quick; without one the processor does the work, and an hour-long meeting can take many minutes.

Name the speakers first: the names appear in the action items at once.

**Read the draft before you send it.** A model can miss a task or misunderstand one. The time next to each point opens the place in the transcript it comes from. Check every owner and due date: the model may pick the wrong person or take a nearby date for the deadline. An empty cell means that nothing suitable was found.

Click **Edit** to correct the draft. **Save minutes as…** saves the minutes as a Word, Markdown or plain text file, without the transcript and the times. New minutes never erase the old ones: they stay under **Earlier minutes…**.

To get the minutes automatically after every meeting, also check **Create the minutes after every meeting** in **Settings**. Another model or server, such as Ollama, is set in [`settings.json`](../desktop/README.md#settings).

## Keep meetings in order

![Search: the meetings found and the lines where the words were said](help/en/search.webp)

- **Search meetings** looks through titles, notes, minutes and everything that was said. Click a line from the transcript to jump to it; matches in the minutes or notes open their tab.
- **Folders:** open a meeting and choose **Folder…**. To move, save or delete several meetings, point at them in the list and check the boxes.
- **Save transcript as…** writes Word, Markdown or plain text; for a single meeting also subtitles or the sound.
- **Move to trash** hides a meeting. In the trash you can restore it or delete it for good. Nothing is deleted without your command.
- **Delete the audio** frees most of the space and keeps the text. Do it only when the meeting has its final text.

### Let an assistant or a script read the meetings

This writes the transcripts and minutes of all meetings on or after a given date as Markdown files. The program may stay open, even while it records.

```powershell
& "$env:LOCALAPPDATA\Programs\Pikov LiveSTT\pikov-live-stt.exe" --export C:\Notes\meetings 2027-01-31 | Out-Host
```

- Each meeting gets `<id>.md` with the title, notes and transcript, and `<id>-minutes.md` if it has minutes. The id begins with the date and never changes. Running the command again writes the files anew, so keep nothing of your own in them.
- The command prints one JSON line per meeting: id, title, start, length, state and files. A meeting without text yet is listed with no files. One that could not be read has `problem`, and the exit code is 1.
- Without a date it writes all meetings. The trash is left out.

## Your files

Everything is in `%LOCALAPPDATA%\Pikov LiveSTT`. **Open the files** in the window shows the meetings.

| | |
|---|---|
| `meetings` | a folder with ordinary files for each meeting. One hour takes about 250 MB, and the same again for a while when the final text is prepared |
| `settings.json` | the settings, described in the [program's README](../desktop/README.md#settings) |
| `engine-data` | the downloaded models and Python libraries |

- **Backup:** stop the recording, choose **Exit** and copy `meetings`. To restore it or to move to another computer, install the program there, close it and put the folder in the same place.
- **Who can read it:** the files are not encrypted. Anyone who can sign in as you, or who takes the disk, can read them. BitLocker protects the whole disk.
- **What leaves the computer:** nothing. The program has no servers of its own; it only downloads the models and the libraries they need, and only when you agree. If you enter the address of another computer for the minutes in `settings.json`, the transcript is sent there. If you let the extension in from another computer, that computer sends its sound to the program and gets the text back.

## The Chrome extension

The program records a meeting in any browser, so you rarely need the extension. Use it to record a single tab without the sound of other apps, or a browser on another computer.

![The panel of the extension next to the page: pause, finish, the microphone, saving, and the text](help/en/extension.webp)

The extension sends the sound of the tab to the program on your computer. The program stores it, shows the live text in the panel, and after the recording makes the final transcript, as with any other meeting. Keep the program running. You can minimize its window; before a recording, closing it ends the program. You need Google Chrome or Microsoft Edge 116 or later, or Brave based on Chromium 116 or later.

**1. Find the folder.** Its files come with the program. Open **Settings** and click **Show the folder** under **Chrome extension**. The folder is called `chrome-extension`; after a normal installation it is `%LOCALAPPDATA%\Programs\Pikov LiveSTT\chrome-extension`.

![Settings: the Chrome extension, the button that shows its folder, and the switch for other computers](help/en/extension-settings.webp)

**2. Add it to the browser.** Type `chrome://extensions` in the address bar (`edge://extensions` in Edge, `brave://extensions` in Brave). Turn on **Developer mode**, in Chrome in the upper right corner, in Edge at the bottom left: only then does the **Load unpacked** button appear. Click it and select the `chrome-extension` folder, the one with the file `manifest.json` in it. The card **Pikov LiveSTT** appears on the page.

![The chrome://extensions page: the Developer mode switch, the Load unpacked button and the Pikov LiveSTT card that appears after the installation](help/en/extension-install.webp)

**3. Pin the icon.** Click the puzzle piece next to the address bar and then the pin next to **Pikov LiveSTT**.

**4. Try it once.** Play a video with speech and click the icon: the panel opens. Click **Record**. After a few sentences click **Finish** and wait for the final text. If you skipped the download of the models, there is no text yet: click **Open the files** and play `system.wav` in the folder of the recording.

To record a meeting, open its tab, click the icon and then **Record**. Opening the panel alone records nothing. Pause and stop in the panel or in the program: both show the same recording. If the network or the browser is slow, use **Finish** in the panel: it sends the rest of the sound first, while the program waits only two seconds for it. Check **Record my microphone** to record your own words; the first time, allow access on the page that opens. You can switch the microphone at any moment. Muting yourself in the meeting does not mute the recording.

After **Finish** the program transcribes the whole recording again. The panel then shows the final text, which you can copy or save, and the meeting with its sound is in the library of the program. To record once more, click **Record** again. To record another tab, finish the current recording, go to that tab, click the icon there and then **Record**: Chrome hands over the sound of a tab only after a click on the icon. Click **Finish** before you close the browser. If the browser stops answering, the program ends the recording after about 30 seconds and keeps the sound it has received.

The format of the text, its size and **Write to file…** are under **Settings and help** at the bottom of the panel. The moon or the sun next to it switches between the light and the dark look, and the button to the left of it changes the language between recordings.

If the panel says that some of the sound is missing, the browser could not keep up. Close the programs you do not need; the library tells about how many seconds were lost.

During the recording the extension saves a draft in the browser from time to time. If the recording breaks off, open the panel again before you start a new one: it offers the last saved copy, if there is one. The profile of the browser keeps such copies of up to ten meetings, finished texts included, and removes those older than seven days the next time the extension is used.

**Updating.** After you update the program, click the round arrow on the card of the extension (**Reload** in Edge). In a virtual machine first replace the `chrome-extension` folder with the new one.

**If you used the extension before 1.4.0.** It needed Docker; this one does not. Save the texts you still need from the old panel, because they do not move to the new extension. Then click **Remove** on the old card and install the new one as described above. If you set up the recognition server only for the extension, [you can remove it](docker-server.md#manage-the-service).

## A meeting in a virtual machine

There are three ways.

**The program on the physical computer records the sound.** The physical computer plays the sound of the virtual machine, and the program records it as **Computer**. Your voice comes from **Microphone**. Nothing has to be set up in the machine. Its sound card must be connected, and its sound must go to the default playback device of the physical computer.

**The program on the physical computer, the extension in the virtual machine.** The browser in the machine sends the sound of a tab to the program over the network:

1. On the physical computer open **Settings** in the program and check **Accept the extension from other computers**. Windows may ask whether to let the program through the firewall: allow it for the kind of network that connects the two machines.
2. Copy the `chrome-extension` folder into the virtual machine and add it to the browser there: steps 2 and 3 of [The Chrome extension](#the-chrome-extension).
3. In the machine open a tab with a video and click the icon of the extension. The panel opens.
4. Open **Settings and help** in the panel. Put the address that the program shows into **Address of Pikov LiveSTT**. The **Key** field appears: paste the key from the program.
5. Click **Save and check** and allow the browser to reach the address. The panel answers that Pikov LiveSTT is there, or says what is wrong. If the program is not found, try the next address from its settings.
6. Click **Record**.

![The panel before a recording: the Record button, the address and the key of the other computer, and the answer after Save and check](help/en/extension-start.webp)

Switch the microphone on in the panel, with **Record my microphone**. The program on the physical computer can only switch it off.

The sound goes through the network without encryption, and whoever has the key can send recordings to the program. Use this only in a network you trust, and turn it off when you no longer need it.

**The program inside the virtual machine.** Install it there in the same way; the machine needs Windows 11 x64, Node.js and the internet for the installation. No graphics card is needed: speech is recognized on the processor. Telling speakers apart takes longer without a card, and the minutes are better left to a computer with one. Your voice is recorded only if the microphone is connected to the machine.

Record one minute and look at the levels before the first important meeting.

## Another language

The default model knows Russian and English. For other languages use Whisper, preferably with an NVIDIA card:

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

3. Close the program and point its settings to Whisper. `language` takes a code such as `de` or `fr`, or `auto`.

   ```powershell
   $file = "$env:LOCALAPPDATA\Pikov LiveSTT\settings.json"
   $settings = Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json
   $new = @{ python = "$whisper\Scripts\python.exe"; model = 'large-v3'; model_folder = "$whisper\large-v3"; language = 'auto' }
   foreach ($name in $new.Keys) { $settings | Add-Member $name $new[$name] -Force }
   if ($settings) { [IO.File]::WriteAllText($file, ($settings | ConvertTo-Json)) }
   ```

4. Run `npx pikov-live-stt check`: it checks the new settings. Then start the program again.

## When something goes wrong

| What you see | What to do |
|---|---|
| The live text lags behind or the computer is slow | Before the next recording, turn off **Show the text during the recording** in **Settings**: the text then appears after the meeting. With Whisper models an NVIDIA card is recommended |
| The meeting says that recognition failed | The audio is still there. Close the program and run the installation again: it finds what is missing. Then open the meeting and press **Transcribe**, or **Transcribe again** if it already has a text |
| "No speech was found" | Listen to the recording in the meeting. If it is silent, check the devices as described in [Your first recording](#your-first-recording) |
| All lines say "Unknown speaker" | The part that tells speakers apart did not work. Run `npx pikov-live-stt check`: it checks that part too |
| Two people have one number | The model tells up to eight voices apart. Name the speakers, then use **Speaker** next to the lines that are wrong |
| The window has disappeared | It is the icon near the clock, perhaps under the arrow there. Click it, or start the program once more: the same window comes back |
| "The minutes were not created" | The reason is next to it. The transcript is not affected |
| A warning that a track ended early | The track is shorter than the meeting: a device was disconnected, or the disk was full. Listen to the recording to see where it ends, and read the other warnings of the meeting |

Something else? [Open an issue](https://github.com/pikov-vitaliy/pikov-live-stt/issues) and name the version from the lower left corner. Do not attach recordings or texts of meetings.

## Update and remove

Before an update, stop the recording, right-click the icon near the clock and choose **Exit**. Version 1.0.0 has no icon there: close the window.

| Command | What it does |
|---|---|
| `npx pikov-live-stt@latest` | installs the newest version. Meetings and settings stay as they are. After a version before 1.3.0 it also offers the new recognition model, 250 MB; if you refuse, the former one keeps working |
| `npx pikov-live-stt uninstall` | removes the program and its shortcuts. Meetings, settings and the downloaded models stay in `%LOCALAPPDATA%\Pikov LiveSTT` |

If you want to remove the meetings as well, delete that folder.
