"""Turn recognised words into turns of speech. No models here, only rules."""
import re
from bisect import bisect_left

PAUSE = 1.5
"""Seconds of silence after which the same speaker starts a new turn."""
BREATH = 0.6
"""Seconds of silence after which somebody else may have answered."""
SAME_MOMENT = 0.6
"""Recognised word times differ by this much between two tracks."""
NEGATIONS = {"не", "нет", "ни", "no", "not", "never", "don't", "doesn't", "can't", "won't"}


def assign_speakers(words, segments, max_gap=1.0):
    """Give each word the speaker whose segment covers most of it."""
    result = []
    for word in words:
        start, end = word["start"], max(word["end"], word["start"] + 0.01)
        # Speech of one speaker may come in several pieces.
        shares = {}
        for left, right, speaker in segments:
            overlap = min(end, right) - max(start, left)
            if overlap > 0:
                shares[speaker] = shares.get(speaker, 0.0) + overlap
        best = max(shares, key=shares.get, default=None)
        if best is None:
            middle = (start + end) / 2
            distance, nearest = min(
                ((max(left - middle, middle - right, 0.0), speaker) for left, right, speaker in segments),
                default=(None, None),
            )
            if distance is not None and distance <= max_gap:
                best = nearest
        result.append({**word, "speaker": best})
    return result


def number_speakers(words):
    """Number speakers from 1 in the order in which they first speak."""
    numbers = {}
    for word in words:
        if word["speaker"] is not None:
            numbers.setdefault(word["speaker"], str(len(numbers) + 1))
    return [{**word, "speaker": numbers.get(word["speaker"], "?")} for word in words]


def phrases(words, answers=()):
    """Split one track where the speaker changes, takes a breath or is answered.

    `answers` are the word times of the other tracks: a word that fits between
    two words of this track was said there.
    """
    answers = sorted(answers)
    result = []
    for word in words:
        last = result[-1][-1] if result else None
        if last and last.get("speaker") == word.get("speaker") and word["start"] - last["end"] <= BREATH:
            nearest = bisect_left(answers, (last["end"], 0))
            if nearest == len(answers) or answers[nearest][1] > word["start"]:
                result[-1].append(word)
                continue
        result.append([word])
    return result


def _plain(text):
    return re.findall(r"\w+", text.lower())


def drop_echo(mine, others):
    """Set apart microphone phrases that are the computer's own loudspeakers.

    An echo sounds at the same moment as the original. Somebody who repeats or
    corrects a sentence speaks after it, so the time decides, not the words
    alone. In doubt the phrase stays. Returns the remaining words and those
    set apart: this is a guess, so nothing is thrown away.
    """
    heard = {}
    for word in others:
        for token in _plain(word["text"]):
            heard.setdefault(token, []).append(word["start"])
    kept, echo = [], []
    for phrase in phrases(mine):
        said = [(token, word["start"]) for word in phrase for token in _plain(word["text"])]
        echoed = [any(abs(start - at) <= SAME_MOMENT for at in heard.get(token, ())) for token, start in said]
        # A word that only one side has may be the whole point of the answer.
        here = {token for token, _ in said}
        there = {
            token
            for token, times in heard.items()
            if any(phrase[0]["start"] - SAME_MOMENT <= at <= phrase[-1]["start"] + SAME_MOMENT for at in times)
        }
        decisive = any(token in NEGATIONS or token.isdigit() for token in here ^ there)
        # Recognition errs once in about ten words even in a true echo.
        if len(said) < 4 or decisive or echoed.count(False) > len(said) // 10:
            kept += phrase
        else:
            echo += phrase
    return kept, echo


def conversation(*tracks):
    """Turns of all tracks in the order in which they were spoken.

    Whole phrases are ordered rather than single words, otherwise two people
    talking at once would be cut into alternating words.
    """
    spoken = []
    for number, words in enumerate(tracks):
        others = [(w["start"], w["end"]) for n, track in enumerate(tracks) if n != number for w in track]
        spoken += phrases(words, others)
    spoken.sort(key=lambda p: (p[0]["start"], p[-1]["end"]))
    result = []
    for phrase in spoken:
        speaker, start, end = phrase[0]["speaker"], phrase[0]["start"], max(w["end"] for w in phrase)
        text = "".join(w["text"] for w in phrase).strip()
        if not text:
            continue
        last = result[-1] if result else None
        if last and last["speaker"] == speaker and start - last["end"] <= PAUSE:
            last["text"] += " " + text
            last["end"] = max(last["end"], end)
        else:
            result.append({"speaker": speaker, "start": start, "end": end, "text": text})
    return result
