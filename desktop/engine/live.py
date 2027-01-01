"""The text of a meeting while it is being recorded.

Only reads the tracks that the program is writing. What it prints is a draft: after the
meeting transcribe_meeting.py makes the transcript from the whole sound. One JSON object
per line: {"from": N, "turns": [...], "soon": {...}} replaces all turns from number N on.
"soon" holds the words that may still change, for "them" and for "me"; "voices" says why
the speakers are not told apart.

Ends when its standard input is closed.
"""
import argparse
import json
import os
import queue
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
MOST = 30 * RATE
"""Never more than this at once, however far the text is behind."""
WAIT = 2 * RATE
"""A track this far behind the other one is taken for silent."""
STILL = 2.0
"""Seconds without new sound after which a track is complete: a pause, or a source that is switched off."""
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
        self.path = path
        self.held = np.zeros(0, dtype=np.int16)
        self.end = 0
        """Position in the meeting up to which the samples are read."""
        self.begun = False
        self.size, self.grew = 0, time.monotonic()

    @property
    def still(self):
        return time.monotonic() - self.grew > STILL

    def read(self, since):
        """Hold everything that was recorded after this position."""
        self.end = max(self.end, since)
        try:
            with open(self.path, "rb") as file:
                self.begun = True
                size = os.fstat(file.fileno()).st_size
                if size != self.size:
                    self.size, self.grew = size, time.monotonic()
                end = (size - HEADER) // 2 - (0 if self.still else LATE)
                if end <= self.end:
                    return
                file.seek(HEADER + self.end * 2)
                new = np.frombuffer(file.read((end - self.end) * 2), dtype="<i2")
        except FileNotFoundError:
            return
        self.held = np.concatenate([self.held, new])
        self.end += len(new)

    def take(self, count):
        """The next samples, with silence in place of those that did not come."""
        taken, self.held = self.held[:count], self.held[count:]
        return np.pad(taken, (0, count - len(taken)))


class Side:
    """One side of the conversation: settled words, and the sound after them."""

    def __init__(self, *paths):
        self.tracks = [Track(path) for path in paths]
        self.sound = np.zeros(0, dtype=np.int16)
        self.start = 0
        """Position of the first sample of `sound` in the meeting."""
        self.words, self.soon, self.fresh = [], [], 0
        self.spoke = False

    def listen(self):
        """Take over what was recorded since the last time, and return it."""
        now = self.start + len(self.sound)
        for track in self.tracks:
            track.read(now)
        ends = [track.end for track in self.tracks if track.begun]
        # A track may begin late or stop growing, and must not hold up the other one.
        count = min(max(min(ends), max(ends) - WAIT) - now, MOST - len(self.sound)) if ends else 0
        new = mix([track.take(count) for track in self.tracks]) if count else np.zeros(0, dtype=np.int16)
        self.sound = np.concatenate([self.sound, new])
        self.fresh += count
        return new

    def follow(self, other):
        """Until the microphone is switched on for the first time it has no file, and is
        silent. Without this it would begin hours behind. Returns the silence."""
        count = other.start + len(other.sound) - WAIT - self.start
        if any(track.begun for track in self.tracks) or count <= 0:
            return np.zeros(0, dtype=np.int16)
        self.start += count
        return np.zeros(count, dtype=np.int16)

    def drop(self, count):
        self.sound, self.start = self.sound[count:], self.start + count

    def recognise(self, model):
        """Settle what will not change any more. Returns whether anything is new."""
        # The longer the sound, the more it costs to look at it again.
        # During a pause nothing more will come: the last words must not wait for it.
        enough = 1 if all(track.still for track in self.tracks) else max(RATE * 0.8, len(self.sound) / 8)
        if self.fresh < enough and len(self.sound) < MOST:
            return False
        self.fresh = 0
        before = (len(self.words), self.soon)
        if not len(self.sound) or np.abs(self.sound.astype(np.int32)).max() < QUIET:
            self.soon = []
            self.drop(max(len(self.sound) - RATE // 2, 0))
            return before[1] != self.soon
        found, offset, end = model(self.sound, lambda part: None), self.start / RATE, len(self.sound) / RATE
        cut = settled(found, end, len(self.sound) >= WINDOW)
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
    # At the longest breath. Not in the first half, or the sound would only grow,
    # and not at the last words: they may be cut off.
    last = max(len(words) - 3, 1)
    first = min(sum(word["end"] < end / 2 for word in words), last - 1)
    return 1 + max(range(first, last), key=gaps.__getitem__)


class Voices:
    """live_speakers.py in a process of its own. Without it the speakers are not told apart."""

    def __init__(self, python, cache):
        environment = {**os.environ, **({"HF_HOME": cache} if cache else {})}
        self.until, self.segments, self.lock = {}, {"them": [], "me": []}, threading.Lock()
        self.problem = ""
        """Why it does not work, for the user."""
        # A process that hangs must not stop the text, so the sound goes there from a thread.
        self.sound = queue.Queue(maxsize=600)
        script = Path(__file__).with_name("live_speakers.py")
        try:
            self.process = subprocess.Popen(
                [python, "-X", "utf8", str(script)], env=environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as error:
            self.process, self.problem = None, str(error)
            return
        self.errors = [""]
        for work in (self.follow, self.feed, self.collect):
            threading.Thread(target=work, daemon=True).start()

    def collect(self):
        for line in self.process.stderr:
            if line.strip():
                self.errors.append(line.decode("utf-8", "replace").strip())
                del self.errors[:-1]

    def follow(self):
        for line in self.process.stdout:
            event = json.loads(line)
            with self.lock:
                self.segments[event["stream"]] += [tuple(segment) for segment in event["segments"]]
                self.until[event["stream"]] = event["until"]
        self.process.wait()
        time.sleep(0.2)
        self.problem = self.problem or self.errors[-1] or "the process ended"

    def feed(self):
        try:
            while sound := self.sound.get():
                self.process.stdin.write(sound)
                self.process.stdin.flush()
        except OSError:
            pass

    def hear(self, stream, samples):
        if self.problem or not len(samples):
            return
        try:
            self.sound.put_nowait(f"{stream} {len(samples) * 2}\n".encode() + samples.astype("<i2").tobytes())
        except queue.Full:
            self.problem = "the process does not answer"
            self.end()

    def end(self):
        if self.process:
            self.process.kill()
            self.process.wait()

    def known(self, stream, since):
        """Segments that end after `since`, and the time up to which they are complete."""
        with self.lock:
            self.segments[stream] = [segment for segment in self.segments[stream] if segment[1] >= since - 30]
            return list(self.segments[stream]), float("inf") if self.problem else self.until.get(stream, 0)


class Conversation:
    """Turns as the transcript will have them, as far as that is known now."""

    def __init__(self):
        self.shown, self.soon = [], {}
        self.voices, self.until = "", 0
        self.done = []
        """Turns that are finished. Their words are no longer kept."""
        self.numbers, self.named, self.room = {}, [], None

    def speakers(self, words, voices, stream):
        """Words with speakers. Those far enough behind are never looked at again."""
        fixed = len(self.named)
        rest = words[fixed:]
        segments, until = voices.known(stream, rest[0]["start"] if rest else 0)
        self.until = until
        found = merge.assign_speakers(rest, segments)
        for number, word in enumerate(found):
            if word["speaker"] is not None:
                word["speaker"] = self.numbers.setdefault((stream, word["speaker"]), str(len(self.numbers) + 1))
            else:
                word["speaker"] = "?"
            if number == len(self.named) - fixed and word["end"] < until - KEEP:
                self.named.append(word)
        return self.named + found[len(self.named) - fixed :]

    def finish(self, turns, them, me, echo, until):
        """Put old turns aside together with their words. Returns the other turns.

        `until` is the time up to which the speakers are known.
        """
        newest = max((turn["end"] for turn in turns), default=0)
        # Nobody may be cut off: neither a turn, nor a word, nor a microphone phrase that
        # may be an echo, because half of an echo would look like speech.
        heard = [(word["start"], word["end"]) for side in (them, me) for word in side.words]
        if not self.room:
            heard += [(phrase[0]["start"], max(w["end"] for w in phrase)) for phrase in merge.phrases(me.words)]
        heard.sort()
        ended, cut, second, seen = 0.0, 0, [], 0
        for number, turn in enumerate(turns):
            if turn["start"] > min(newest - OLD, until - KEEP):
                break
            while seen < len(heard) and heard[seen][0] < turn["start"]:
                ended = max(ended, heard[seen][1])
                seen += 1
            # Of turns that begin together, the first: their words are told apart by time.
            if turn["start"] > turns[number - 1]["start"]:
                # Best in a pause, so that an echo is not parted from what it repeats.
                if turn["start"] - ended >= merge.SAME_MOMENT:
                    cut = number
                elif turn["start"] >= ended:
                    second.append(number)
            ended = max(ended, turn["end"])
        if not cut and turns and newest - turns[0]["start"] > OLD * 4:
            # An echo that loses what it repeats would become speech.
            near = merge.SAME_MOMENT
            spans = [(phrase[0]["start"] - near, phrase[-1]["end"] + near) for phrase in merge.phrases(echo)]
            cut = next(
                (n for n in reversed(second) if not any(a < turns[n]["start"] < b for a, b in spans)),
                0,
            )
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
            self.room, self.named, self.numbers = room, [], {}
            # It was the user who spoke before the others joined.
            self.done = [{**turn, "speaker": "me"} for turn in self.done]
        if room:
            turns, echo = merge.conversation(self.speakers(me.words, voices, "me")), []
        else:
            mine, echo = merge.drop_echo(me.words, them.words + them.soon)
            turns = merge.conversation(
                self.speakers(them.words, voices, "them"), [{**word, "speaker": "me"} for word in mine]
            )
        rest = self.finish(turns, them, me, echo, self.until)
        turns = self.done + rest
        later, _ = merge.drop_echo(me.soon, them.words[-60:] + them.soon) if me.soon else ([], [])
        soon = {
            name: "".join(word["text"] for word in words).strip() for name, words in (("them", them.soon), ("me", later))
        }
        same = 0
        while same < min(len(turns), len(self.shown)) and turns[same] == self.shown[same]:
            same += 1
        if same < max(len(turns), len(self.shown)) or (soon, voices.problem) != (self.soon, self.voices):
            event = {"from": same, "turns": turns[same:], "soon": soon, "voices": voices.problem}
            print(json.dumps(event, ensure_ascii=False), flush=True)
        self.shown, self.soon, self.voices = turns, soon, voices.problem


def wait_for_end(ended):
    """Without the buffer of sys.stdin: a thread that holds it breaks the exit of Python and hides the real error."""
    while os.read(0, 1024):
        pass
    ended.set()
    # A model that hangs must not stay in the memory after the recording.
    time.sleep(5)
    os._exit(0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("meeting", type=Path)
    for name in ("model", "model-folder", "language", "vocabulary", "speakers-python", "speakers-cache"):
        parser.add_argument(f"--{name}", default="")
    options = parser.parse_args()

    ended = threading.Event()
    threading.Thread(target=wait_for_end, args=[ended], daemon=True).start()
    model = open_model(options)
    if ended.is_set():
        return
    voices = Voices(options.speakers_python or sys.executable, options.speakers_cache)
    them = Side(options.meeting / "system.wav", options.meeting / "calls.wav")
    me = Side(options.meeting / "microphone.wav")
    conversation = Conversation()
    while not ended.is_set():
        begun = time.monotonic()
        voices.hear("them", them.listen())
        mine = np.concatenate([me.listen(), me.follow(them)])
        if not them.spoke:
            voices.hear("me", mine)
        new = [side.recognise(model) for side in (them, me)]
        if any(new) or conversation.shown or voices.problem:
            conversation.update(them, me, voices)
        ended.wait(max(0.2, 0.8 - (time.monotonic() - begun)))
    voices.end()


if __name__ == "__main__":
    main()
