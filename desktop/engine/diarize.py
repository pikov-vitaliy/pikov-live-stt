"""Who speaks when: NVIDIA Nemotron 3 Diarization through Transformers.

Usage: python diarize.py INPUT.wav OUTPUT.json
INPUT must be 16 kHz mono. OUTPUT is a list of [start, end, speaker number].
"""
import json
import sys
import wave

import numpy as np
import torch
from transformers import AutoModelForAudioFrameClassification, AutoProcessor

MODEL = "nvidia/Nemotron-3-Diarization"


def main(source: str, target: str) -> None:
    with wave.open(source, "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            sys.exit(f"{source}: expected 16 kHz mono 16-bit audio")
        audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    device = "cuda" if torch.cuda.is_available() else "cpu"
    processor = AutoProcessor.from_pretrained(MODEL)
    model = AutoModelForAudioFrameClassification.from_pretrained(MODEL).to(device).eval()
    inputs = processor(audio, sampling_rate=16000).to(device, dtype=model.dtype)
    with torch.inference_mode():
        logits = model(**inputs).logits
    segments = processor.extract_speaker_dict(logits, inputs.attention_mask, threshold=0.5)[0]
    result = sorted(
        (round(float(s["Start"]), 3), round(float(s["End"]), 3), int(s["Speaker"])) for s in segments
    )
    with open(target, "w", encoding="utf-8") as out:
        json.dump(result, out)


if __name__ == "__main__":
    main(*sys.argv[1:])
