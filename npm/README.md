# Pikov LiveSTT

![Pikov LiveSTT: a record player, a tape recorder and a cat in headphones typing what it hears](https://raw.githubusercontent.com/pikov-vitaliy/pikov-live-stt/main/docs/cover.png)

Records a meeting on Windows, shows who says what while people speak, and then prepares the transcript and the minutes. Everything happens on your computer: no account, no cloud, no bot in the call.

![The window during a meeting: lines of speech, each speaker with a portrait](https://raw.githubusercontent.com/pikov-vitaliy/pikov-live-stt/main/npm/window.png)

```
npx pikov-live-stt
```

The command installs the program for the current user, puts shortcuts on the desktop and in the Start menu, asks before it downloads the models, and starts the program.

[На русском](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/npm/README.ru.md)

## What it does

- Hears every calling app: Zoom, Teams, a browser, a softphone. It records what the computer plays, and your microphone as a separate track.
- Shows live text with the speakers told apart. Any line can be copied at once.
- Starts a recording from the icon near the clock: right-click, **Start recording**. A red dot on the icon means that a recording is running.
- After **Stop** it transcribes the whole recording again, more accurately. Name a speaker once, and the name appears everywhere.
- Drafts the minutes with a language model on your computer: summary, decisions, action items with owners and due dates, open questions.
- Keeps a library: search through everything that was said, folders, notes, corrections with the earlier text kept, trash.
- Saves Word, Markdown, plain text, subtitles and sound.
- Opens recordings you already have: wav, mp3, m4a, ogg, opus, flac, mp4, webm, mkv.

The table at the top shows what is going on: the reels turn while a meeting is recorded, the record spins while you listen to one, and the cat types while the transcript is being prepared. Every meeting is a cassette.

The window is in English and Russian, light and dark.

## What you need

- Windows 11, 64 bit, and Node.js 20 or later for the installation.
- 2.5 GB of disk space, 6 GB with an NVIDIA card. The card is optional.
- Speech in Russian works out of the box. For [other languages](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/docs/windows-program.md#another-language) use a Whisper model.
- For the minutes: a language model of about 7 GB. Turn the minutes on in **Settings**, and the program downloads it itself.

## Commands

| Command | Does |
|---|---|
| `npx pikov-live-stt` | installs or updates, then starts |
| `npx pikov-live-stt check` | tells what is installed and what is missing |
| `npx pikov-live-stt start` | starts the program |
| `npx pikov-live-stt uninstall` | removes the program and the shortcuts; your meetings stay |

`--yes` downloads without asking, `--no-parts` installs only the program, `--folder PATH` puts it somewhere else.

Tell people that you are recording them: the law and the rules of your workplace may require it.

[Guide](https://github.com/pikov-vitaliy/pikov-live-stt/blob/main/docs/windows-program.md) · [Source](https://github.com/pikov-vitaliy/pikov-live-stt) · Apache-2.0
