# Pikov LiveSTT

Pikov LiveSTT is a free, open-source meeting recorder for Windows 11.
It records computer audio and your microphone on separate tracks and shows
a live transcript with speaker labels. Transcription of Russian and English runs locally on
your CPU by default. You don’t need a GPU, Docker, or a bot in the call.

![The recording studio with a tape deck, a turntable, and a cat in headphones](docs/cover.png)

## Install on Windows

On Windows 11 x64 with [Node.js](https://nodejs.org/) 20 or later, open Terminal and run:

```powershell
npx pikov-live-stt
```

The installer adds shortcuts to your desktop and Start menu. If prompted,
accept the downloads to set up transcription and launch the app.
If PowerShell blocks scripts, use `npx.cmd` in place of `npx`.

**[Guide with pictures](docs/windows-program.md)** · [Руководство на русском](docs/windows-program.ru.md) · [Video tour in Russian](https://pikov-live-stt.pikov.expert/)

## Record your first call

Tell everyone you’re recording. Start a test call and click **Record**.
Play some speech and say a few words. The **Computer** and **Microphone** meters
should move; click one to switch that side off or on. If a meter stays flat, check the
[default audio devices](docs/windows-program.md#your-first-recording).

Click **Stop**. The app transcribes the full recording again and replaces
the live draft. Click a speaker number to give that speaker a name.

![A live transcript with speaker portraits](docs/help/en/live.webp)

- Right-click the icon in the Windows notification area to start, pause or stop recording. The icon shows whether both sides are heard.
- Open an existing recording, play back a line, correct it, or restore an earlier transcript.
- Search meetings, add notes, and organize recordings into folders.
- Get [minutes](docs/windows-program.md#minutes) from a language model on your computer:
  a summary, decisions, action items. Turn them on in **Settings**, and the app downloads
  the model itself. Check owners and due dates before sharing.
- Export Word documents, Markdown, plain text, SRT subtitles, or Ogg audio.
  Scripts can [export meetings as Markdown](docs/windows-program.md#let-an-assistant-or-a-script-read-the-meetings).

## Requirements

- Allow about 2 GB for transcription, or 5.5 GB with the NVIDIA setup,
  plus space for recordings. The optional model for minutes takes about 7 GB more; its download needs 9.2 GB free.
- Setup needs internet access and uses WinGet if Python or FFmpeg is missing.
  The window uses the Microsoft WebView2 Runtime.
- GigaAM-v4 recognizes Russian and English. For [other languages](docs/windows-program.md#another-language),
  set up Whisper separately. The interface supports English and Russian.

## Privacy

The app records audio from the default Windows playback and communications
devices, including sounds from other apps. Switch off **Microphone** at the top
if you only want computer audio. Muting the call alone won’t do this.

Recordings and transcripts stay on your PC by default. With the built-in model
nothing leaves your PC. If you enter another model server in `settings.json`, transcripts go there. If you let the extension in from other computers, the sound of the tab
comes over your network without encryption and the text goes back to that browser; this is off by default. Exported files are
separate copies. Moving a meeting to the trash won’t remove those copies.

## Record a single browser tab

The optional [Chrome extension](docs/windows-program.md#the-chrome-extension) comes with the app.
It sends the sound of one tab and, if you switch it on, your microphone to the app, which stores and transcribes it like any other meeting.
The extension can also run [in a virtual machine or on a second computer](docs/windows-program.md#a-meeting-in-a-virtual-machine) and send the sound to your PC.

## Project and license

Vitaly Pikov maintains this derivative of [WhisperLiveKit](https://github.com/QuentinFuxa/WhisperLiveKit)
(© 2025 Quentin Fuxa). Modified by Vitaly Pikov in 2026 and 2027.
The [server](docs/docker-server.md) is not needed for the app. It retains the `whisperlivekit` package name and `wlk` command.
This fork is not affiliated with or endorsed by OpenAI, WhisperLiveKit, or its author.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache-2.0](LICENSE) · [Notice](NOTICE) · [Changelog](CHANGES.md) · [Changes from upstream](MODIFICATIONS.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [License texts](THIRD_PARTY_LICENSES.md)

[Original WhisperLiveKit README at the fork base](https://github.com/pikov-vitaliy/pikov-live-stt/blob/7772ad0e5264252ce0d62c525d008e6b6982f98a/README.md)
