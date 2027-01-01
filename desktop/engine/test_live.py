import io
import json
import os
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

import live
import numpy as np

RATE = live.RATE


def word(text, start, end):
    return {"text": " " + text, "start": start, "end": end}


def levels(samples):
    """[value, count] of every stretch: a difference in millions of samples takes forever to print."""
    edges = [0, *(np.flatnonzero(np.diff(samples)) + 1).tolist(), len(samples)]
    return [[int(samples[a]), b - a] for a, b in zip(edges, edges[1:], strict=False) if b > a]


class Nobody:
    """Voices that were never told apart."""

    problem = ""

    def known(self, stream, since):
        return [], float("inf")


class Known:
    problem = ""

    def __init__(self, segments, until):
        self.answer = segments, until

    def known(self, stream, since):
        return self.answer


class LiveTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = Path(self.folder.name) / "system.wav"

    def grow(self, samples, path=None):
        path = path or self.path
        if not path.exists():
            path.write_bytes(bytes(live.HEADER))
        with open(path, "ab") as file:
            file.write(np.asarray(samples, dtype="<i2").tobytes())

    def test_a_growing_track_is_read_once_and_not_to_its_very_end(self):
        side = live.Side(self.path)
        self.assertEqual(len(side.listen()), 0)
        sound = np.arange(1, 3 * live.LATE + 1, dtype=np.int16)
        self.grow(sound[: live.LATE])
        self.assertEqual(len(side.listen()), 0)
        self.grow(sound[live.LATE :])
        self.assertEqual(side.listen().tolist(), sound[: 2 * live.LATE].tolist())
        self.assertEqual(len(side.listen()), 0)
        self.grow([7] * live.LATE)
        self.assertEqual(side.listen().tolist(), sound[2 * live.LATE :].tolist())

    def test_in_a_pause_the_last_words_are_not_held_back(self):
        side = live.Side(self.path)
        self.grow([300] * 3 * live.LATE)
        self.assertEqual(len(side.listen()), 2 * live.LATE)
        heard = []

        def recognise(sound, progress):
            heard.append(len(sound))
            return [word("last", 0, 0.9)]

        side.recognise(recognise)
        side.tracks[0].grew -= live.STILL + 1
        self.assertEqual(len(side.listen()), live.LATE)
        # Half a second alone would not be enough to look again.
        side.recognise(recognise)
        self.assertEqual(heard[-1], 3 * live.LATE)
        count = len(heard)
        side.listen()
        side.recognise(recognise)
        self.assertEqual(len(heard), count)

    def test_a_microphone_switched_on_late_is_not_behind(self):
        path = self.path.with_name("microphone.wav")
        them, me = live.Side(self.path), live.Side(path)
        self.grow([1] * 600 * RATE)
        silence = 0
        for _ in range(30):
            them.listen()
            them.drop(len(them.sound))
            self.assertEqual(len(me.listen()), 0)
            silence += len(me.follow(them))
        self.assertEqual(silence, me.start)
        self.assertEqual(me.start, them.start - live.WAIT)
        self.assertGreater(me.start, 590 * RATE)
        # The file begins with the silence before the microphone was switched on.
        self.grow([0] * 600 * RATE + [5] * RATE, path)
        new = me.listen()
        self.assertEqual(levels(new), [[0, 600 * RATE - silence], [5, RATE - live.LATE]])
        self.assertEqual(len(me.follow(them)), 0)
        # A file that is there is read, however far behind it is.
        them.start += 60 * RATE
        self.assertEqual(len(me.follow(them)), 0)

    def test_words_are_settled_by_a_pause(self):
        words = [word("a", 0, 0.5), word("b", 0.6, 1), word("c", 2, 2.4)]
        self.assertEqual(live.settled(words, 2.6, False), 2)
        self.assertEqual(live.settled(words, 3.2, False), 3)
        self.assertEqual(live.settled(words[:2], 1.2, False), 0)
        self.assertEqual(live.settled([], 9, True), 0)

    def test_long_speech_without_a_pause_is_settled_at_its_longest_breath(self):
        words = [word(str(n), n, n + 0.9) for n in range(10)]
        words[6]["end"] = 6.5
        self.assertEqual(live.settled(words, 10, False), 0)
        self.assertEqual(live.settled(words, 10, True), 7)
        self.assertEqual(live.settled(words[:1], 1, True), 1)
        # Equal breaths: still at least a half is settled, so the sound does not pile up.
        even = [word(str(n), n * 0.25, n * 0.25 + 0.25) for n in range(72)]
        self.assertGreaterEqual(live.settled(even, 18, True), 36)

    def test_settled_sound_is_not_recognised_again(self):
        side, heard = live.Side(self.path), []

        def model(samples, progress):
            heard.append(len(samples))
            return [word("one", 0.5, 1.0), word("two", 2.5, 2.9)][: len(heard) + 1 if len(heard) > 1 else 2]

        self.grow(np.full(3 * RATE + live.LATE, 900))
        side.listen()
        self.assertTrue(side.recognise(model))
        self.assertEqual(([w["text"] for w in side.words], [w["text"] for w in side.soon]), ([" one"], [" two"]))
        # Cut after the first word and before the second.
        self.assertTrue(1.0 * RATE < side.start < 2.5 * RATE, side.start)
        self.assertFalse(side.recognise(model), "nothing new was said")
        self.grow(np.full(RATE, 900))
        side.listen()
        side.recognise(model)
        self.assertEqual(heard, [3 * RATE, 4 * RATE - side.start] if len(side.words) == 1 else [3 * RATE, heard[1]])
        self.assertLess(heard[1], 3 * RATE)
        self.assertAlmostEqual(side.words[1]["start"], heard[0] / RATE + 1 - heard[1] / RATE + 0.5, places=3)

    def test_silence_is_forgotten_and_the_time_goes_on(self):
        side = live.Side(self.path)
        self.grow(np.zeros(25 * RATE + live.LATE))
        side.listen()
        self.assertFalse(side.recognise(lambda *_: self.fail("there is nothing to recognise")))
        self.assertEqual((side.start, len(side.sound)), (25 * RATE - RATE // 2, RATE // 2))

    def test_the_program_and_the_call_are_one_side(self):
        calls = Path(self.folder.name) / "calls.wav"
        side, late = live.Side(self.path, calls), live.LATE
        self.grow(np.full(25 * RATE + late, 100))
        self.assertEqual(len(side.listen()), 25 * RATE)
        side.drop(25 * RATE)
        # A call begins later: silence up to now, then its sound.
        self.grow(np.concatenate([np.zeros(25 * RATE), np.full(RATE + late, 200)]), calls)
        self.grow(np.full(RATE, 100))
        self.assertEqual(levels(side.listen()), [[300, RATE]])
        # The device of the calls goes away. The other one is waited for, but not for long.
        self.grow(np.full(RATE, 100))
        self.assertEqual(len(side.listen()), 0)
        self.grow(np.full(4 * RATE, 100))
        self.assertEqual(levels(side.listen()), [[100, 5 * RATE - live.WAIT]])
        # It comes back, and its sound stands where it was said.
        self.grow(np.concatenate([np.zeros(5 * RATE), np.full(RATE, 200)]), calls)
        self.grow(np.full(RATE, 100))
        self.assertEqual(levels(side.listen()), [[100, live.WAIT + late], [300, RATE - late]])

    def test_a_long_delay_is_caught_up_in_pieces(self):
        side = live.Side(self.path)
        self.grow(np.arange(200 * RATE + live.LATE) % 1000)
        heard = []
        for _ in range(30):
            side.listen()
            heard.append(len(side.sound))
            side.drop(len(side.sound) // 2)
        self.assertLessEqual(max(heard), live.MOST)
        self.assertEqual(side.start + len(side.sound), 200 * RATE)
        self.assertEqual(side.sound[0], side.start % 1000)

    def test_why_the_speakers_are_not_told_apart_is_said(self):
        self.assertTrue(live.Voices("no-such-python", "").problem)
        with mock.patch.dict(os.environ, HF_HUB_OFFLINE="1"):
            voices = live.Voices(sys.executable, str(self.path))
        self.addCleanup(voices.process.stdin.close)
        self.addCleanup(voices.process.stdout.close)
        self.addCleanup(voices.process.stderr.close)
        self.addCleanup(voices.end)
        for _ in range(300):
            if voices.problem:
                break
            time.sleep(0.1)
        # Either torch or the model is missing here.
        self.assertIn("rror", voices.problem)
        voices.hear("them", np.zeros(10, dtype=np.int16))
        self.assertTrue(voices.sound.empty())

    def test_only_what_changed_is_printed(self):
        them, me = live.Side(), live.Side()
        shown, out = live.Conversation(), io.StringIO()
        with redirect_stdout(out):
            them.words, them.spoke = [word("Hello", 0, 1)], True
            shown.update(them, me, Nobody())
            shown.update(them, me, Nobody())
            me.words = [word("Hi", 3, 3.5)]
            me.soon = [word("there", 9, 9.5)]
            shown.update(them, me, Nobody())
        events = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual([event["from"] for event in events], [0, 1])
        self.assertEqual([turn["speaker"] for turn in events[1]["turns"]], ["me"])
        self.assertEqual(events[1]["soon"], {"them": "", "me": "there"})

    def test_a_settled_speaker_stays(self):
        them, me, shown = live.Side(), live.Side(), live.Conversation()
        them.words, them.spoke = [word("one", 0, 1), word("two", 5, 6)], True
        with redirect_stdout(io.StringIO()):
            shown.update(them, me, Known([(0, 1, 4), (5, 6, 2)], 6.5))
            self.assertEqual([turn["speaker"] for turn in shown.shown], ["1", "2"])
            # The first word is settled by now, the second one is not.
            shown.update(them, me, Known([(0, 1, 2), (5, 6, 4)], 6.5))
            self.assertEqual([turn["speaker"] for turn in shown.shown], ["1", "1"])

    def test_with_the_microphone_alone_its_voices_are_told_apart(self):
        them, me, shown = live.Side(), live.Side(), live.Conversation()
        me.words, me.spoke = [word("one", 0, 1), word("two", 5, 6)], True
        with redirect_stdout(io.StringIO()):
            shown.update(them, me, Known([(0, 1, 0), (5, 6, 1)], 60))
            self.assertEqual([turn["speaker"] for turn in shown.shown], ["1", "2"])
            # A turn that was finished before the others joined was said by the same person.
            shown.done, me.words = shown.shown[:1], me.words[1:]
            them.words, them.spoke = [word("three", 8, 9)], True
            shown.update(them, me, Known([(8, 9, 0)], 60))
        self.assertEqual([turn["speaker"] for turn in shown.shown], ["me", "me", "1"])

    def test_a_long_meeting_does_not_slow_it_down(self):
        them, me, shown = live.Side(), live.Side(), live.Conversation()
        # They answer one another without a real pause.
        them.words = [word(f"w{n % 900}", n * 0.5, n * 0.5 + 0.4) for n in range(15000) if n // 20 % 2]
        me.words = [word(f"m{n % 900}", n * 0.5, n * 0.5 + 0.4) for n in range(15000) if not n // 20 % 2]
        them.spoke = me.spoke = True
        with redirect_stdout(io.StringIO()):
            shown.update(them, me, Nobody())
            turns = len(shown.shown)
            them.words.append(word("new", 7600, 7601))
            begun = time.perf_counter()
            shown.update(them, me, Nobody())
        self.assertLess(time.perf_counter() - begun, 0.2)
        self.assertEqual((turns, len(shown.shown)), (750, 751))
        self.assertLess(len(them.words) + len(me.words), 300)

    def test_a_long_monologue_does_not_slow_it_down(self):
        them, me, shown = live.Side(), live.Side(), live.Conversation()
        them.words, them.spoke = [word(f"w{n % 900}", n * 0.5, n * 0.5 + 0.4) for n in range(15000)], True
        with redirect_stdout(io.StringIO()):
            shown.update(them, me, Nobody())
            begun = time.perf_counter()
            shown.update(them, me, Nobody())
        self.assertLess(time.perf_counter() - begun, 0.5)

    def test_an_echo_is_not_cut_in_two(self):
        # One microphone phrase repeats what two people said, and a turn of the second one begins inside it.
        them = [word("one", 100, 100.2), word("two", 101, 101.2), word("three", 101.3, 101.5), word("four", 101.6, 101.8)]
        echo = [word("one", 100.3, 100.6), word("two", 101.1, 101.25), word("three", 101.4, 101.55), word("four", 101.7, 101.9)]
        later = [word("later", 300 + n, 300.5 + n) for n in range(60)]
        both, mine, shown = live.Side(), live.Side(), live.Conversation()
        both.words, mine.words, both.spoke = them + later, echo, True
        with redirect_stdout(io.StringIO()):
            for _ in range(3):
                shown.update(both, mine, Known([(100, 100.2, 0), (101, 101.8, 1), (300, 360, 0)], 400))
        self.assertNotIn("me", [turn["speaker"] for turn in shown.shown])

    def test_an_echo_is_not_cut_in_two_after_a_long_silence(self):
        them = [word("one", 100, 100.2), word("two", 101, 101.2), word("three", 101.3, 101.5), word("four", 101.6, 101.8)]
        echo = [word("one", 100.3, 100.6), word("two", 101.1, 101.25), word("three", 101.4, 101.55), word("four", 101.7, 101.9)]
        both, mine, shown = live.Side(), live.Side(), live.Conversation()
        both.words, mine.words, both.spoke = them + [word("later", 500 + n, 500.5 + n) for n in range(20)], echo, True
        with redirect_stdout(io.StringIO()):
            for _ in range(3):
                shown.update(both, mine, Known([(100, 100.2, 0), (101, 101.8, 1), (500, 520, 0)], 600))
        self.assertNotIn("me", [turn["speaker"] for turn in shown.shown])

    def test_an_echo_keeps_what_it_repeats(self):
        them = [word(text, 10 + n * 0.3, 10.1 + n * 0.3) for n, text in enumerate(("one", "two", "three", "four"))]
        echo = [word("one", 10.35, 10.4), word("two", 10.5, 10.55), word("three", 10.75, 10.8), word("four", 11.05, 11.1)]
        both, mine, shown = live.Side(), live.Side(), live.Conversation()
        both.words, mine.words, both.spoke = them + [word("later", 500 + n, 500.5 + n) for n in range(20)], echo, True
        with redirect_stdout(io.StringIO()):
            for _ in range(3):
                shown.update(both, mine, Known([(10, 10.15, 0), (10.3, 11, 1), (500, 520, 0)], 600))
        self.assertNotIn("me", [turn["speaker"] for turn in shown.shown])

    def test_people_who_talked_at_once_are_not_repeated(self):
        both, mine, shown = live.Side(), live.Side(), live.Conversation()
        both.words = [word("a", 100, 100.2), word("b", 100.5, 100.8), word("z", 500, 501)]
        mine.words, both.spoke, mine.spoke = [word("no", 100.3, 100.7)], True, True
        with redirect_stdout(io.StringIO()):
            shown.update(both, mine, Known([(0, 700, 0)], 700))
            first = list(shown.shown)
            shown.update(both, mine, Known([(0, 700, 0)], 700))
        self.assertEqual(shown.shown, first)

    def test_before_anybody_has_spoken(self):
        both, mine, shown = live.Side(), live.Side(), live.Conversation()
        with redirect_stdout(io.StringIO()):
            shown.update(both, mine, Nobody())
            mine.soon = [word("hm", 1, 2)]
            shown.update(both, mine, Nobody())
        self.assertEqual((shown.shown, shown.soon["me"]), ([], "hm"))

    def test_a_full_window_is_always_recognised(self):
        # A pause near the beginning takes away little, and then speech goes on without a pause.
        side = live.Side(self.path)
        self.grow(np.full(100 * RATE, 3000))
        asked = []

        def model(sound, _):
            asked.append(len(sound))
            length = len(sound) / RATE
            return [word("x", n * 0.5, n * 0.5 + (0.05 if n == 1 and len(asked) == 1 else 0.49)) for n in range(int(length * 2)) if n != 2 or len(asked) > 1]

        side.listen()
        side.recognise(model)
        self.assertLess(side.start, 2 * RATE)
        for _ in range(60):
            side.listen()
            side.recognise(model)
        self.assertGreater(side.start, 60 * RATE)

    def test_a_speaker_that_is_not_known_yet_is_not_finished(self):
        both, mine, shown = live.Side(), live.Side(), live.Conversation()
        both.words, both.spoke = [word(str(n), n * 3, n * 3 + 1) for n in range(100)], True
        with redirect_stdout(io.StringIO()):
            shown.update(both, mine, Known([], 30))
            self.assertLess(len(shown.done), 11)
            shown.update(both, mine, Known([(0, 300, 5)], 300))
        self.assertEqual(shown.shown[-1]["speaker"], "1")

    def test_finishing_old_turns_changes_nothing(self):
        words = [word(f"w{n}", at, at + 0.4) for n in range(1000) for at in [n * 0.5 + sum(k % 4 for k in range(n // 9))]]
        mine = [word(f"m{n}", n * 7.3, n * 7.3 + 1.2) for n in range(80)]
        segments = [(n * 11.0, n * 11.0 + 10.9, n % 3) for n in range(80)]
        whole = live.Conversation()
        pieces, them, me = live.Conversation(), live.Side(), live.Side()
        them.spoke = me.spoke = True
        with redirect_stdout(io.StringIO()):
            for until in range(10, 900, 5):
                for side, all_words in ((them, words), (me, mine)):
                    side.words += [w for w in all_words if until - 5 <= w["end"] < until]
                pieces.update(them, me, Known(segments, until))
            self.assertGreater(len(pieces.done), 20)
            self.assertLess(len(them.words) + len(me.words), 500)
            whole.finish = lambda turns, *_: turns
            them.words, me.words = [[w for w in some if 5 <= w["end"] < 895] for some in (words, mine)]
            whole.update(them, me, Known(segments, 900))
        self.assertEqual(pieces.shown, whole.shown)


if __name__ == "__main__":
    unittest.main()
