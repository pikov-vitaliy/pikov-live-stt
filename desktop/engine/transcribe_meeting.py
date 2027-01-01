"""Recognise one recorded meeting and write transcript.new next to it.

Progress goes to stdout, one JSON object per line; the last line has "done".
The audio is only read. Models are taken from the local cache.
"""
import argparse
import json
import os
import shutil
import site
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import merge
import numpy as np

RATE = 16000


def report(**event):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def ffmpeg(*arguments):
    program = shutil.which("ffmpeg")
    if not program:
        sys.exit("ffmpeg was not found in PATH")
    done = subprocess.run([program, "-v", "error", "-y", *map(str, arguments)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if done.returncode:
        sys.exit(f"ffmpeg: {done.stderr.strip()}")


def read_wav(path):
    with wave.open(str(path), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
            sys.exit(f"{path}: expected 16 kHz mono 16-bit audio")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
        if len(samples) != wav.getnframes():
            sys.exit(f"{path}: {len(samples)} samples instead of {wav.getnframes()}")
        return samples


def write_wav(path, samples):
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(samples.astype("<i2").tobytes())


def mix(tracks):
    total = np.zeros(max(map(len, tracks)), dtype=np.int32)
    for track in tracks:
        total[: len(track)] += track
    return np.clip(total, -32768, 32767).astype(np.int16)


def load_cuda():
    """faster-whisper needs the CUDA libraries that pip packages bring along."""
    for root in [*site.getsitepackages(), site.getusersitepackages()]:
        for folder in Path(root).glob("nvidia/*/bin"):
            os.add_dll_directory(str(folder))
            os.environ["PATH"] = f"{folder}{os.pathsep}{os.environ['PATH']}"


def open_model(options):
    """Return a function from samples to words with their times."""
    if options.model.startswith("gigaam"):
        import gigaam

        model = gigaam.load(options.model, options.model_folder)
        return lambda samples, progress: gigaam.recognise(model, samples, progress)

    load_cuda()
    from faster_whisper import WhisperModel

    model = WhisperModel(options.model_folder or options.model, device="auto", compute_type="auto")
    return lambda samples, progress: whisper(model, samples, options, progress)


def whisper(model, samples, options, progress):
    segments, _ = model.transcribe(
        samples.astype(np.float32) / 32768,
        language=options.language if options.language != "auto" else None,
        hotwords=options.vocabulary or None,
        word_timestamps=True,
        vad_filter=True,
        beam_size=5,
        # A wrong guess must not feed the next one: this is what makes
        # Whisper repeat one phrase for a minute.
        condition_on_previous_text=False,
    )
    words = []
    for segment in segments:
        words += [{"start": round(w.start, 2), "end": round(w.end, 2), "text": w.word} for w in segment.words or []]
        progress(min(segment.end * RATE / len(samples), 1))
    return words


def find_speakers(samples, options, folder):
    """Segments with speakers, or an explanation of why there are none.

    The text is already recognised here, so nothing may end the run.
    """
    try:
        return run_diarization(samples, options, folder), ""
    except Exception as error:  # reason: a text without speakers beats no text
        return [], f"Speakers were not separated: {error}"


def run_diarization(samples, options, folder):
    source, target = folder / "speakers.wav", folder / "speakers.json"
    write_wav(source, samples)
    environment = dict(os.environ)
    if options.speakers_cache:
        environment["HF_HOME"] = options.speakers_cache
    script = Path(__file__).with_name("diarize.py")
    done = subprocess.run(
        [options.speakers_python, "-X", "utf8", str(script), str(source), str(target)],
        env=environment, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if done.returncode:
        raise RuntimeError((done.stderr.strip().splitlines() or ["no message"])[-1])
    found = [(float(a), float(b), int(c)) for a, b, c in json.loads(target.read_text(encoding="utf-8"))]
    length = len(samples) / RATE
    if not all(0 <= start <= end <= length + 1 for start, end, _ in found):
        raise ValueError("segments outside the recording")
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("meeting", type=Path)
    parser.add_argument("--audio", action="append", required=True, help="file name inside the meeting folder")
    parser.add_argument("--run", default="", help="stored in the transcript to tell it from older ones")
    parser.add_argument("--model", default="gigaam-v4", help="gigaam-v4, gigaam-v3, or a faster-whisper model such as large-v3")
    parser.add_argument("--model-folder", default="", help="where the model lies, if not in the Hugging Face cache")
    parser.add_argument("--language", default="ru")
    parser.add_argument("--vocabulary", default="")
    parser.add_argument("--speakers-python", default=sys.executable)
    parser.add_argument("--speakers-cache", default="")
    options = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="live-stt-") as name:
        folder = Path(name)
        report(stage="preparing", progress=0)
        mine = np.zeros(0, dtype=np.int16)
        imported = [name for name in options.audio if name.startswith("import.")]
        if imported:
            # A file may claim to be audio and be a playlist that makes ffmpeg
            # open other files or addresses: only real containers are read.
            only = ["-protocol_whitelist", "file", "-format_whitelist", "wav,mp3,mov,ogg,flac,matroska"]
            try:
                ffmpeg(*only, "-i", options.meeting / imported[0], "-vn", "-ac", "1", "-ar", RATE, "-c:a", "pcm_s16le", folder / "import.wav")
            except SystemExit as failed:
                if any(x in str(failed) for x in ("Invalid data found", "does not contain any stream")):
                    sys.exit("The file has no sound that the program can read.")
                raise
            others = read_wav(folder / "import.wav")
        else:
            tracks = {name: read_wav(path) for name in options.audio if (path := options.meeting / name).exists()}
            if not tracks:
                sys.exit("there is no audio to recognise")
            mine = tracks.pop("microphone.wav", mine)
            others = mix(list(tracks.values())) if tracks else np.zeros(0, dtype=np.int16)
        everything = mix([mine, others])
        seconds = len(everything) / RATE
        write_wav(folder / "listen.wav", everything)
        ffmpeg("-i", folder / "listen.wav", "-c:a", "libopus", "-b:a", "32k", folder / "listen.ogg")
        part = options.meeting / "listen.part"
        shutil.copyfile(folder / "listen.ogg", part)
        os.replace(part, options.meeting / "listen.ogg")

        report(stage="loading the model", progress=0)
        recognise = open_model(options)
        found = []
        for samples, stage in ((others, "recognising the meeting"), (mine, "recognising the microphone")):
            if samples.any():
                report(stage=stage, progress=0)
            found.append(recognise(samples, lambda part: report(stage=stage, progress=part)) if samples.any() else [])
        their_words, my_words = found
        del recognise

        notes = []
        # A conversation in the room reaches the microphone only, so the voices
        # to tell apart are there.
        room = not their_words and bool(my_words)
        words, sound = (my_words, mine) if room else (their_words, others)
        named = []
        if words:
            report(stage="telling speakers apart", progress=0)
            segments, problem = find_speakers(sound, options, folder)
            notes += [problem] if problem else []
            named = merge.number_speakers(merge.assign_speakers(words, segments))
        mine_kept, echo = merge.drop_echo([] if room else my_words, their_words)
        mine_kept, echo = ([{**word, "speaker": "me"} for word in words] for words in (mine_kept, echo))
        turns = merge.conversation(named, mine_kept)
        if not turns:
            notes.append("No speech was found.")
        result = {
            "run": options.run,
            "model": options.model,
            "language": options.language,
            "seconds": round(seconds, 2),
            "turns": turns,
            "echo": merge.conversation(echo),
        }
        # The program checks this file and takes it over as transcript.json.
        (options.meeting / "transcript.new").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        report(done=True, seconds=round(seconds, 2), note=" ".join(notes))


if __name__ == "__main__":
    main()
