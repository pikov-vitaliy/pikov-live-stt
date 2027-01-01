# Pikov LiveSTT

![Pikov LiveSTT: a record player, a tape recorder and a cat in headphones typing what it hears](https://raw.githubusercontent.com/pikov-vitaliy/pikov-live-stt/main/docs/cover.png)

Records a meeting on Windows, shows who says what while people speak, and then prepares the transcript and the minutes. Everything happens on your computer: no account, no cloud, no bot in the call.

![The window during a meeting: lines of speech, each speaker with a portrait](https://raw.githubusercontent.com/pikov-vitaliy/pikov-live-stt/main/docs/help/en/live.webp)

```
npx pikov-live-stt
```

The command installs the program for the current user, puts shortcuts on the desktop and in the Start menu, asks before it downloads the models, and starts the program. If you decline to download missing parts, setup ends there. Open the program from the Start menu: it can record, but without the missing parts it may not transcribe or tell the speakers apart.

[На русском](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/npm/README.ru.md)

## What it does

- Records calls in Zoom, Teams, a browser or any other app that uses the default Windows audio devices. Your microphone is a separate track.
- Records only what you choose: switch the computer sound or the microphone off and on, even during a recording, or pause it.
- Shows a live transcript with speaker labels. Copy any line as you go.
- Starts a recording from the icon near the clock: right-click, **Start recording**. During a recording the icon shows whether both sides are heard.
- After **Stop** it transcribes the whole recording again, more accurately. Name a speaker once, and the name appears throughout the transcript.
- Drafts the minutes with a language model on your computer, if you turn them on: summary, decisions, action items with owners and due dates, open questions.
- Keeps a library: search through everything that was said, folders, notes, corrections with the earlier text kept, trash.
- Saves Word, Markdown, plain text, subtitles and sound.
- Opens recordings you already have: wav, mp3, m4a, ogg, opus, flac, mp4, webm, mkv.
- Records a single browser tab, also in a virtual machine, with a [Chrome extension](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/docs/windows-program.md#the-chrome-extension). Its files come with the program; you add it to Chrome yourself.

The animated studio at the top shows what the program is doing: the reels turn while a meeting is recorded, the record spins while you listen to one, and the cat types while the transcript is being prepared. Every meeting is a cassette.

Choose English or Russian, a light or a dark theme.

## What you need

- Windows 11 on an x64 computer, and Node.js 20 or later for x64 to install the program.
- 2 GB of disk space, 5.5 GB with an NVIDIA card. The card is optional.
- Speech in Russian and English works out of the box. For [other languages](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/docs/windows-program.md#another-language) use a Whisper model.
- For the minutes: a language model of about 7 GB; the download needs 9.2 GB of free space. Turn the minutes on in **Settings**, and the program downloads the model itself.

## Commands

| Command | Does |
|---|---|
| `npx pikov-live-stt` | installs or updates, then starts |
| `npx pikov-live-stt check` | tells what is installed and what is missing |
| `npx pikov-live-stt start` | starts the program |
| `npx pikov-live-stt uninstall` | removes the program and the shortcuts; your meetings stay |

`--yes` downloads without asking, `--no-parts` installs only the program, `--folder PATH` puts it somewhere else; add the same option to every later command.

Tell people that you are recording them: the law and the rules of your workplace may require it.

[Guide](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/docs/windows-program.md) · [Source](https://github.com/pikov-vitaliy/pikov-live-stt) · Apache-2.0
