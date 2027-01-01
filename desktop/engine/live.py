"""The text of a meeting while it is being recorded.

Only reads the tracks that the program is writing. What it prints is a draft: after the
meeting transcribe_meeting.py makes the transcript from the whole sound. One JSON object
per line: {"from": N, "turns": [...], "soon": {...}} replaces all turns from number N on.
"soon" holds the words that may still change, for "them" and for "me".

Ends when its standard input is closed.
"""
import argparse
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import merge
import numpy as np
from transcribe_meeting import RATE, mix, open_model

HEADER = 44
LATE = RATE // 2
"""The end of a track may still change: a packet that comes late replaces silence."""
PAUSE = 0.7
"""After a pause this long the words before it will not change any more."""
WINDOW = 18 * RATE
"""Without a pause the words are settled after this much speech."""
QUIET = 50
"""The same limit as in gigaam.py: below it there is no speech."""
KEEP = 2.0
"""Seconds the voices may lag behind before the speaker of a word is settled."""
OLD = 90.0
"""Turns this many seconds before the newest word are finished. Otherwise every
word of a long meeting would be looked at again every second."""


class Track:
    """New samples of a file that is still growing."""

    def __init__(self, path):
        self.path, self.read = path, 0

    def news(self):
        try:
            with open(self.path, "rb") as file:
                end = (os.fstat(file.fileno()).st_size - HEADER) // 2 - LATE
                if end <= self.read:
                    return np.zeros(0, dtype=np.int16)
                file.seek(HEADER + self.read * 2)
                samples = np.frombuffer(file.read((end - self.read) * 2), dtype="<i2")
        except FileNotFoundError:
            return np.zeros(0, dtype=np.int16)
        self.read += len(samples)
        return samples


class Side:
    """One side of the conversation: settled words, and the sound after them."""

    def __init__(self, *paths):
        self.tracks = [Track(path) for path in paths]
        self.waiting = [np.zeros(0, dtype=np.int16) for _ in paths]
        self.sound = np.zeros(0, dtype=np.int16)
        self.start = 0
        """Position of the first sample of `sound` in the meeting."""
        self.words, self.soon, self.fresh = [], [], 0
        self.spoke = False

    def listen(self):
        """Take over what was recorded since the last time, and return it."""
        for number, track in enumerate(self.tracks):
            self.waiting[number] = np.concatenate([self.waiting[number], track.news()])
        begun = [number for number, track in enumerate(self.tracks) if track.read]
        ready = min((len(self.waiting[number]) for number in begun), default=0)
        new = mix([self.waiting[number][:ready] for number in begun]) if ready else np.zeros(0, dtype=np.int16)
        for number in begun:
            self.waiting[number] = self.waiting[number][ready:]
        self.sound = np.concatenate([self.sound, new])
        self.fresh += len(new)
        return new

    def drop(self, count):
        self.sound, self.start = self.sound[count:], self.start + count

    def recognise(self, model, last=False):
        """Settle what will not change any more. Returns whether anything is new."""
        if not last and self.fresh < RATE * 0.8:
            return False
        self.fresh = 0
        before = (len(self.words), self.soon)
        if not len(self.sound) or np.abs(self.sound.astype(np.int32)).max() < QUIET:
            self.soon = []
            self.drop(max(len(self.sound) - RATE // 2, 0))
            return before[1] != self.soon
        found, offset, end = model(self.sound, lambda part: None), self.start / RATE, len(self.sound) / RATE
        cut = settled(found, end, len(self.sound) >= WINDOW or last)
        shifted = [{**w, "start": w["start"] + offset, "end": w["end"] + offset} for w in found]
        self.words += shifted[:cut]
        self.spoke = self.spoke or cut > 0
        self.soon = shifted[cut:]
        if cut:
            # Between the last settled word and the next one, never inside a word.
            after = found[cut]["start"] if cut < len(found) else end
            self.drop(int(min((found[cut - 1]["end"] + after) / 2, found[cut - 1]["end"] + PAUSE / 2) * RATE))
        elif not found:
            self.drop(max(len(self.sound) - RATE, 0))
        return before != (len(self.words), self.soon)


def settled(words, end, now):
    """How many of the words are followed by a pause. With `now` at least some are settled."""
    edges = [*(word["start"] for word in words[1:]), end]
    gaps = [after - word["end"] for word, after in zip(words, edges, strict=False)]
    for number in range(len(words), 0, -1):
        if gaps[number - 1] >= PAUSE:
            return number
    if not now or not words:
        return 0
    # The last words may be cut off, so the longest breath before them is the place.
    usable = gaps[: max(len(words) - 3, 1)]
    return 1 + max(range(len(usable)), key=usable.__getitem__)


class Voices:
    """live_speakers.py in a process of its own. Without it the speakers are not told apart."""

    def __init__(self, python, cache):
        environment = {**os.environ, **({"HF_HOME": cache} if cache else {})}
        self.until, self.segments, self.lock = {}, {"them": [], "me": []}, threading.Lock()
        script = Path(__file__).with_name("live_speakers.py")
        try:
            self.process = subprocess.Popen(
                [python, "-X", "utf8", str(script)], env=environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError:
            self.process = None
            return
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        for line in self.process.stdout:
            event = json.loads(line)
            with self.lock:
                self.segments[event["stream"]] += [tuple(segment) for segment in event["segments"]]
                self.until[event["stream"]] = event["until"]
        self.process = None

    def hear(self, stream, samples):
        process = self.process
        if process and len(samples):
            try:
                process.stdin.write(f"{stream} {len(samples) * 2}\n".encode() + samples.astype("<i2").tobytes())
                process.stdin.flush()
            except OSError:
                self.process = None

    def known(self, stream, since):
        """Segments that end after `since`, and the time up to which they are complete."""
        with self.lock:
            self.segments[stream] = [segment for segment in self.segments[stream] if segment[1] >= since - 30]
            return list(self.segments[stream]), self.until.get(stream, 0) if self.process else float("inf")


class Conversation:
    """Turns as the transcript will have them, as far as that is known now."""

    def __init__(self):
        self.shown, self.soon = [], {}
        self.done = []
        """Turns that are finished. Their words are no longer kept."""
        self.numbers, self.named, self.room = {}, [], None

    def speakers(self, words, voices, stream):
        """Words with speakers. Those far enough behind are never looked at again."""
        fixed = len(self.named)
        rest = words[fixed:]
        segments, until = voices.known(stream, rest[0]["start"] if rest else 0)
        found = merge.assign_speakers(rest, segments)
        for number, word in enumerate(found):
            if word["speaker"] is not None:
                word["speaker"] = self.numbers.setdefault((stream, word["speaker"]), str(len(self.numbers) + 1))
            else:
                word["speaker"] = "?"
            if number == len(self.named) - fixed and word["end"] < until - KEEP:
                self.named.append(word)
        return self.named + found[len(self.named) - fixed :]

    def finish(self, turns, them, me):
        """Put old turns aside together with their words. Returns the other turns."""
        newest = max((turn["end"] for turn in turns), default=0)
        ended, cut = 0.0, 0
        for number, turn in enumerate(turns):
            if turn["start"] > newest - OLD:
                break
            # Only where nobody was speaking, so that no turn is cut in two.
            if turn["start"] - ended > merge.PAUSE:
                cut = number
            ended = max(ended, turn["end"])
        if not cut:
            return turns
        border = turns[cut]["start"]
        for side in (them, me):
            kept = [word for word in side.words if word["start"] >= border]
            if side is (me if self.room else them):
                self.named = self.named[len(side.words) - len(kept) :]
            side.words = kept
        self.done += turns[:cut]
        return turns[cut:]

    def update(self, them, me, voices):
        # Nothing but the microphone: a conversation in the room, its voices are told apart.
        room = me.spoke and not them.spoke
        if room != self.room:
            self.room, self.named = room, []
            if not self.done:
                self.numbers = {}
        if room:
            turns = merge.conversation(self.speakers(me.words, voices, "me"))
        else:
            mine, _ = merge.drop_echo(me.words, them.words + them.soon)
            turns = merge.conversation(
                self.speakers(them.words, voices, "them"), [{**word, "speaker": "me"} for word in mine]
            )
        rest = self.finish(turns, them, me)
        turns = self.done + rest
        later, _ = merge.drop_echo(me.soon, them.words[-60:] + them.soon) if me.soon else ([], [])
        soon = {
            name: "".join(word["text"] for word in words).strip() for name, words in (("them", them.soon), ("me", later))
        }
        same = 0
        while same < min(len(turns), len(self.shown)) and turns[same] == self.shown[same]:
            same += 1
        if same < max(len(turns), len(self.shown)) or soon != self.soon:
            print(json.dumps({"from": same, "turns": turns[same:], "soon": soon}, ensure_ascii=False), flush=True)
        self.shown, self.soon = turns, soon


def wait_for_end(ended):
    """Without the buffer of sys.stdin: a thread that holds it breaks the exit of Python and hides the real error."""
    while os.read(0, 1024):
        pass
    ended.set()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("meeting", type=Path)
    for name in ("model", "model-folder", "language", "vocabulary", "speakers-python", "speakers-cache"):
        parser.add_argument(f"--{name}", default="")
    options = parser.parse_args()

    ended = threading.Event()
    threading.Thread(target=wait_for_end, args=[ended], daemon=True).start()
    voices = Voices(options.speakers_python or sys.executable, options.speakers_cache)
    model = open_model(options)
    them = Side(options.meeting / "system.wav", options.meeting / "calls.wav")
    me = Side(options.meeting / "microphone.wav")
    conversation = Conversation()
    while not ended.is_set():
        begun = time.monotonic()
        voices.hear("them", them.listen())
        mine = me.listen()
        if not them.spoke:
            voices.hear("me", mine)
        new = [side.recognise(model) for side in (them, me)]
        if any(new) or conversation.shown:
            conversation.update(them, me, voices)
        ended.wait(max(0.2, 0.8 - (time.monotonic() - begun)))


if __name__ == "__main__":
    main()
