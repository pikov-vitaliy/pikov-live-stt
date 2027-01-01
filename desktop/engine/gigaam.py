"""Speech recognition with GigaAM: v4 knows Russian and English, v3 Russian. It runs on the processor."""
import os

import numpy as np

RATE = 16000
LONGEST = 24
"""Seconds the model takes at once."""
SEARCH = 6
"""A cut is made at the quietest place in this many last seconds."""
SILENT = 50
"""Parts whose loudest sample is below this are not speech (about -56 dB)."""


def cut(samples):
    """Boundaries of parts that fit the model and do not split words."""
    edges, step = [0], RATE // 10
    while len(samples) - edges[-1] > LONGEST * RATE:
        first = edges[-1] + (LONGEST - SEARCH) * RATE
        window = samples[first : first + SEARCH * RATE].astype(np.float64)
        loudness = np.add.reduceat(window**2, np.arange(0, len(window), step))
        edges.append(first + int(loudness.argmin()) * step + step // 2)
    return list(zip(edges, edges[1:] + [len(samples)]))


def words_of(tokens, starts, ends, offset):
    """Join the pieces the model returns; a piece with a space begins a word."""
    words = []
    for token, start, end in zip(tokens, starts, ends, strict=True):
        if words and not token.startswith(" "):
            words[-1]["text"] += token
            # A full stop may come at the end of a long silence: the word ends with its last letter.
            if any(sign.isalnum() for sign in token):
                words[-1]["end"] = round(offset + end, 2)
        else:
            words.append({"start": round(offset + start, 2), "end": round(offset + end, 2), "text": " " + token.strip()})
    return [word for word in words if word["text"].strip()]


MODELS = {"gigaam-v3": ("gigaam-v3-e2e-rnnt", None), "gigaam-v4": ("gigaam-v4-e2e-rnnt", "int8")}
"""Names in the settings: the name that onnx-asr knows, and the files to take."""


def load(name, folder):
    if name not in MODELS:
        raise ValueError(f"the model {name} is not known, only {', '.join(MODELS)}")
    import onnx_asr
    import onnxruntime

    options = onnxruntime.SessionOptions()
    # Leave the computer usable, above all during the next call.
    options.intra_op_num_threads = max(1, (os.cpu_count() or 2) // 3)
    known, files = MODELS[name]
    model = onnx_asr.load_model(
        known, folder or None, quantization=files, sess_options=options, providers=["CPUExecutionProvider"]
    )
    return model.with_timestamps()


def recognise(model, samples, progress):
    words, parts = [], cut(samples)
    for number, (first, last) in enumerate(parts, 1):
        part = samples[first:last]
        if len(part) and np.abs(part.astype(np.int32)).max() >= SILENT:
            found = model.recognize(part.astype(np.float32) / 32768, sample_rate=RATE)
            words += words_of(found.tokens, found.timestamps, found.end_timestamps, first / RATE)
        progress(number / len(parts))
    return words
