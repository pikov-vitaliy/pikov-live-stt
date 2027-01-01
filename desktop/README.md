# Pikov LiveSTT for Windows

Records what the computer plays and what the microphone hears, then creates a transcript with speaker labels. It can also draft the minutes with a language model on this computer. Everything happens on this computer. Audio stays until you delete it in the program.

## Use

1. Start `pikov-live-stt.exe` and press **Record** before the call. It hears every program that plays through the default playback or communications device of Windows: desktop clients, browsers, players.
2. The text appears while people speak. It is a draft: each line can be copied, and the recording does not depend on it. Press **Stop**, and the whole recording is transcribed again, more accurately; the next meeting can be recorded meanwhile.
3. Read, listen from any line, name the speakers, correct a line, add notes. A corrected text never replaces the recognized one: it is under **Earlier texts**.

4. Open **Minutes** and press **Create minutes** for a summary, decisions, action items and open questions. Check and correct them, then save them as Word, Markdown or text.

The list on the left is the library:

- the search looks through titles, notes, minutes and everything that was said, and opens the meeting at the line it found;
- a meeting can lie in a folder; tick several to move, save or remove them together;
- **Save transcript as** writes Markdown, plain text or Word, and for a single meeting also subtitles or the sound; several meetings become one ZIP;
- **Move to trash** hides a meeting. There it can be taken out again or deleted from the disk for good, alone or with everything else in the trash. **Delete the audio** keeps the text.

**Open a recording** does the same for a file: wav, mp3, m4a, ogg, opus, flac, mp4, webm, mkv.

A minimized window stays as an icon near the clock. Right-click the icon to start, pause or stop a recording. During a recording it has a red dot and two bars that tell whether the computer and the microphone are heard. Closing the window during a recording hides it there as well.

## Set up

Start with the [guide](../docs/windows-program.md), which is also the Help inside the program. In short: `.\setup.ps1` says what is missing, and `.\setup.ps1 -Download` installs it. Settings that already work are left alone.

To set it up by hand you need `ffmpeg` in `PATH` and two Python environments, because the two models want different libraries:

- recognition: `onnx-asr`, `onnxruntime`, `numpy`. For Whisper models `faster-whisper` instead, and for an NVIDIA card `nvidia-cublas-cu12` and `nvidia-cudnn-cu12`;
- speakers: `torch`, `transformers`, `numpy`. Without it the text is still produced, with "Unknown speaker".

Recognition never downloads anything, so its models must already be here:

| Setting `model` | Model | Runs on | For |
|---|---|---|---|
| `gigaam-v4` (default) | `istupakov/gigaam-v4-onnx`, files `v4_rnnt_encoder.int8.onnx`, `v4_rnnt_e2e_decoder.int8.onnx`, `v4_rnnt_e2e_joint.int8.onnx`, `v4_rnnt_e2e_vocab.txt` and `config.json` | processor | Russian and English |
| `gigaam-v3` (up to 1.2.0) | `istupakov/gigaam-v3-onnx`, files `v3_e2e_rnnt_*`, `v3_e2e_rnnt.yaml` and `config.json` | processor | Russian |
| `large-v3` and other faster-whisper names | `Systran/faster-whisper-large-v3` | graphics card | other languages, many foreign terms |

Set `model_folder` if the model is not in the Hugging Face cache. `nvidia/Nemotron-3-Diarization` tells speakers apart and is taken from the cache in `speakers_cache`.

## Settings

The first start writes `%LOCALAPPDATA%\Pikov LiveSTT\settings.json`. Set `python` and `speakers_python` there. `vocabulary` takes names and terms for Whisper models to expect. Meetings are in the `meetings` folder next to it.

`live` turns the text during the recording on and off. `live`, `minutes_at_once`, `minutes_download` and `extension_network` can also be changed in the **Settings** of the window; the rest is read when the program starts.

The Chrome extension reaches the program at `extension_port`, 47610 by default. If you change it, enter the new address in the settings of the extension. `extension_network` lets the extension in from other computers at the next port, with `extension_key`; the program makes the key when you turn this on in **Settings**. Delete the key from the file to get a new one after a restart.

The minutes: as long as `minutes_server` and `minutes_model` have their default values, the program uses its own model. `engine/local_model.py` downloads [llama.cpp](https://github.com/ggml-org/llama.cpp) and [Gemma 4 12B](https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf) into `engine-data\minutes` after the user has agreed (`minutes_download`), checks their SHA-256 and runs the model only while minutes are being written. If Ollama already has `gemma4:12b-it-qat`, that one is used instead. To choose another model, set both values: `minutes_server` is the address of Ollama or, if it ends in `/v1`, of any server with the OpenAI API; `minutes_model` is the name of the model there. With `minutes_at_once` set to `true` the minutes of every meeting are created as soon as its text is ready.

## Build it yourself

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

4. If step 3 installed anything, open a new terminal in the same folder. Start the program.

   ```powershell
   .\target\release\pikov-live-stt.exe
   ```

To keep the program somewhere else, copy `pikov-live-stt.exe`, the `engine` folder and, for Chrome, the `chrome-extension` folder from the root of the repository into one folder.

To update, run `git pull` and `cargo build --release`. To remove the program, delete its folder and `%LOCALAPPDATA%\Pikov LiveSTT`. The second folder also holds your meetings: copy `meetings` first if you need them.

## Develop

```
cargo test
python -m pip install numpy
python -m unittest discover -s engine -p "test_*.py"
cargo build --release
```

`.\target\release\pikov-live-stt.exe --no-window 8941` prints an address to open in a browser instead of a window. `LIVE_STT_HOME` moves settings and meetings elsewhere.

| Part | Does |
|---|---|
| `src/capture.rs`, `src/track.rs` | record devices on one timeline; silence and device changes included |
| `src/meetings.rs` | meetings on the disk, corrections, earlier texts, recovery after a crash, deletion |
| `src/minutes.rs` | minutes on the disk, corrections, the document made from them |
| `src/model.rs`, `engine/local_model.py` | the language model for the minutes: download, start, stop |
| `src/library.rs`, `src/export.rs` | search and sizes; Markdown, text, Word, subtitles, ZIP |
| `src/app.rs` | recording, queue, recognition process |
| `src/tab.rs` | the sound of a browser tab from the [extension](../docs/browser-architecture.md) |
| `src/server.rs`, `ui/index.html` | the window |
| `icon.svg` | the source of `icon.ico` |
| `build.rs`, `../docs/windows-program*.md`, `../docs/help` | the Help: the build turns the guides into pages and puts them into the program |
| `engine/` | recognition, speakers, merging of both sides; `live.py` does the same while the recording grows; `minutes.py` asks the language model and checks its answer against the transcript |

## Limits

- The minutes are a draft. The model may name any participant as the owner of a task, other names and dates are checked against the lines nearby only roughly, and a task can be missed or misunderstood, so compare them with the transcript.
- The folder of a meeting belongs to the program: files in it with the names of its tracks are repaired, transcribed and deleted with the meeting. Keep your own files elsewhere.
- "Me" is whoever the microphone hears. If nothing was played by the computer, the voices in the room are told apart instead.
- Sentences that the microphone picked up from loudspeakers are recognized by comparing the text and listed under the transcript instead of inside it. Headphones give a cleaner result.
- A recording that lost its device, or a track that ends early, is marked in the meeting and in the saved Markdown.
- When Windows switches to another device, the first fraction of a second on the new one may be missing.
- The text during the recording is a draft: it is replaced after **Stop** and cannot be corrected.
