"""Who speaks, while they are speaking: the same model as diarize.py, fed in steps of a second.

Input: for every piece of sound a line with the name of its stream and the number of
bytes, then these bytes (16 kHz mono 16 bit). Output: one JSON object per line with the
stream, the time it is known up to, and new [start, end, speaker number] segments.
"""
import json
import sys

import numpy as np
import torch
from transformers import AutoModelForAudioFrameClassification, AutoProcessor

MODEL = "nvidia/Nemotron-3-Diarization"
RATE = 16000


class Stream:
    def __init__(self):
        self.sound = np.zeros(0, dtype=np.float32)
        self.dropped = 0
        """Samples that were used and thrown away."""
        self.frame = 0
        self.cache = None


def step(stream, processor, model):
    """One step if there is enough sound for it, otherwise None."""
    first = stream.frame == 0
    start = 0 if first else processor.audio_chunk_start(stream.frame)
    size = processor.num_samples_first_audio_chunk if first else processor.num_samples_per_audio_chunk
    at = start - stream.dropped
    if len(stream.sound) < at + size:
        return None
    inputs = processor(
        stream.sound[at : at + size], sampling_rate=RATE, is_streaming=True, is_first_audio_chunk=first
    ).to(model.device, dtype=model.dtype)
    with torch.inference_mode():
        found = model(**inputs, speaker_cache=stream.cache)
    stream.cache = found.speaker_cache
    begin = stream.frame / 100
    stream.frame += processor.num_mel_frames_per_step
    used = max(processor.audio_chunk_start(stream.frame) - stream.dropped, 0)
    stream.sound, stream.dropped = stream.sound[used:], stream.dropped + used
    segments = processor.extract_speaker_dict(found.logits, threshold=0.5)[0]
    return {
        "until": round(stream.frame / 100, 2),
        "segments": [[round(begin + s["Start"], 2), round(begin + s["End"], 2), int(s["Speaker"])] for s in segments],
    }


def main():
    device = "cuda" if torch.cuda.is_available() else "cpu"
    processor = AutoProcessor.from_pretrained(MODEL)
    model = AutoModelForAudioFrameClassification.from_pretrained(MODEL).to(device).eval()
    streams = {}
    while head := sys.stdin.buffer.readline():
        name, size = head.decode().split()
        bytes_ = sys.stdin.buffer.read(int(size))
        stream = streams.setdefault(name, Stream())
        stream.sound = np.concatenate([stream.sound, np.frombuffer(bytes_, dtype="<i2").astype(np.float32) / 32768])
        while found := step(stream, processor, model):
            print(json.dumps({"stream": name, **found}), flush=True)


if __name__ == "__main__":
    main()
