# Pikov LiveSTT for Windows

Records what the computer plays and what the microphone hears, then creates a transcript with speaker labels. If a language model is installed, it also drafts the minutes. Everything happens on this computer. Audio stays until you delete it in the program.

## Use

1. Start `pikov-live-stt.exe` and press **Record** before the call. It hears every program that plays through the default playback or communications device of Windows: desktop clients, browsers, players.
2. The text appears while people speak. It is a draft: each line can be copied, and the recording does not depend on it. Press **Stop**, and the whole recording is transcribed again, more accurately; the next meeting can be recorded meanwhile.
3. Read, listen from any line, name the speakers, correct a line, add notes. A corrected text never replaces the recognised one: it is under **Earlier texts**.

4. Open **Minutes** and press **Create minutes** for a summary, decisions, action items and open questions. Check and correct them, then save them as Word, Markdown or text.

The list on the left is the library:

- the search looks through titles, notes, minutes and everything that was said, and opens the meeting at the line it found;
- a meeting can lie in a folder; tick several to move, save or remove them together;
- **Save transcript as** writes Markdown, plain text or Word, and for a single meeting also subtitles or the sound; several meetings become one ZIP;
- **Move to trash** hides a meeting. There it can be taken out again or deleted from the disk for good, alone or with everything else in the trash. **Delete the audio** keeps the text.

**Open a recording** does the same for a file: wav, mp3, m4a, ogg, opus, flac, mp4, webm, mkv.

A minimised window stays as an icon near the clock. Right-click the icon to start or stop a recording at once; a red dot on it means that a recording is running. Closing the window during a recording hides it there as well.

## Set up

Start with [Record and transcribe meetings on Windows](../docs/windows-program.md). In short: `.\setup.ps1` says what is missing, and `.\setup.ps1 -Download` installs it. Settings that already work are left alone.

To set it up by hand you need `ffmpeg` in `PATH` and two Python environments, because the two models want different libraries:

- recognition: `onnx-asr`, `onnxruntime`, `numpy`. For Whisper models `faster-whisper` instead, and for an NVIDIA card `nvidia-cublas-cu12` and `nvidia-cudnn-cu12`;
- speakers: `torch`, `transformers`, `numpy`. Without it the text is still produced, with "Unknown speaker".

The program never downloads anything, so the models must already be here:

| Setting `model` | Model | Runs on | For |
|---|---|---|---|
| `gigaam-v3` (default) | `istupakov/gigaam-v3-onnx`, files `v3_e2e_rnnt_*`, `v3_e2e_rnnt.yaml` and `config.json` | processor | Russian |
| `large-v3` and other faster-whisper names | `Systran/faster-whisper-large-v3` | graphics card | other languages, many foreign terms |

Set `model_folder` if the model is not in the Hugging Face cache. `nvidia/Nemotron-3-Diarization` tells speakers apart and is taken from the cache in `speakers_cache`.

The first start writes `%LOCALAPPDATA%\Pikov LiveSTT\settings.json`. Set `python` and `speakers_python` there. `vocabulary` takes names and terms for Whisper models to expect. Meetings are in the `meetings` folder next to it.

`live` turns the text during the recording on and off.

The minutes need a model server on this computer. `minutes_server` is Ollama's usual address by default; an address that ends in `/v1` is used as an OpenAI-compatible one, for example llama.cpp. `minutes_model` is `gemma4:12b-it-qat`. With `minutes_at_once` set to `true` the minutes of every meeting are created as soon as its text is ready.

## Develop

```
cargo test
python -m unittest discover -s engine -p "test_*.py"
cargo build --release
```

`pikov-live-stt.exe --no-window 8941` prints an address to open in a browser instead of a window. `LIVE_STT_HOME` moves settings and meetings elsewhere.

| Part | Does |
|---|---|
| `src/capture.rs`, `src/track.rs` | record devices on one timeline; silence and device changes included |
| `src/meetings.rs` | meetings on the disk, corrections, earlier texts, recovery after a crash, deletion |
| `src/minutes.rs` | minutes on the disk, corrections, the document made from them |
| `src/library.rs`, `src/export.rs` | search and sizes; Markdown, text, Word, subtitles, ZIP |
| `src/app.rs` | recording, queue, recognition process |
| `src/server.rs`, `ui/index.html` | the window |
| `engine/` | recognition, speakers, merging of both sides; `live.py` does the same while the recording grows; `minutes.py` asks the language model and checks its answer against the transcript |

## Limits

- The minutes are a draft. The model may name any participant as the owner of a task, other names and dates are checked against the lines nearby only roughly, and a task can be missed or misunderstood, so compare them with the transcript.
- The folder of a meeting belongs to the program: files in it with the names of its tracks are repaired, transcribed and deleted with the meeting. Keep your own files elsewhere.
- "Me" is whoever the microphone hears. If nothing was played by the computer, the voices in the room are told apart instead.
- Sentences that the microphone picked up from loudspeakers are recognised by comparing the text and listed under the transcript instead of inside it. Headphones give a cleaner result.
- A recording that lost its device, or a track that ends early, is marked in the meeting and in the saved Markdown.
- When Windows switches to another device, the first fraction of a second on the new one may be missing.
- The text during the recording is a draft: it is replaced after **Stop** and cannot be corrected.
