import io
import json
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import live
import numpy as np

RATE = live.RATE


def word(text, start, end):
    return {"text": " " + text, "start": start, "end": end}


class Nobody:
    """Voices that were never told apart."""

    def known(self, stream, since):
        return [], float("inf")


class Known:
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
        track = live.Track(self.path)
        self.assertEqual(len(track.news()), 0)
        sound = np.arange(1, 3 * live.LATE + 1, dtype=np.int16)
        self.grow(sound[: live.LATE])
        self.assertEqual(len(track.news()), 0)
        self.grow(sound[live.LATE :])
        self.assertEqual(track.news().tolist(), sound[: 2 * live.LATE].tolist())
        self.assertEqual(len(track.news()), 0)
        self.grow([7] * live.LATE)
        self.assertEqual(track.news().tolist(), sound[2 * live.LATE :].tolist())

    def test_words_are_settled_by_a_pause(self):
        words = [word("a", 0, 0.5), word("b", 0.6, 1), word("c", 2, 2.4)]
        self.assertEqual(live.settled(words, 2.6, False), 2)
        self.assertEqual(live.settled(words, 3.2, False), 3)
        self.assertEqual(live.settled(words[:2], 1.2, False), 0)
        self.assertEqual(live.settled([], 9, True), 0)

    def test_long_speech_without_a_pause_is_settled_at_its_longest_breath(self):
        words = [word(str(n), n, n + 0.9) for n in range(10)]
        words[4]["end"] = 4.5
        self.assertEqual(live.settled(words, 10, False), 0)
        self.assertEqual(live.settled(words, 10, True), 5)
        self.assertEqual(live.settled(words[:1], 1, True), 1)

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
        self.grow(np.zeros(60 * RATE + live.LATE))
        side.listen()
        self.assertFalse(side.recognise(lambda *_: self.fail("there is nothing to recognise")))
        self.assertEqual((side.start, len(side.sound)), (60 * RATE - RATE // 2, RATE // 2))

    def test_the_program_and_the_call_are_one_side(self):
        calls = Path(self.folder.name) / "calls.wav"
        side = live.Side(self.path, calls)
        self.grow(np.full(4 * live.LATE, 100))
        self.assertEqual(len(side.listen()), 3 * live.LATE)
        # The second track begins later and is already as long as the first one.
        self.grow(np.full(4 * live.LATE, 200), calls)
        self.grow(np.full(live.LATE, 100))
        self.assertEqual(side.listen().tolist(), [300] * live.LATE)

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
            them.words, them.spoke = [word("three", 8, 9)], True
            shown.update(them, me, Known([(8, 9, 0)], 60))
        self.assertEqual([turn["speaker"] for turn in shown.shown], ["me", "me", "1"])

    def test_a_long_meeting_does_not_slow_it_down(self):
        them, me, shown = live.Side(), live.Side(), live.Conversation()
        # Somebody stops for two seconds every half a minute.
        them.words = [word(f"w{n % 900}", at, at + 0.4) for n in range(15000) for at in [n * 0.5 + n // 60 * 2]]
        them.spoke = me.spoke = True
        with redirect_stdout(io.StringIO()):
            shown.update(them, me, Nobody())
            turns = len(shown.shown)
            them.words.append(word("new", 8100, 8101))
            begun = time.perf_counter()
            shown.update(them, me, Nobody())
        self.assertLess(time.perf_counter() - begun, 0.2)
        self.assertEqual((turns, len(shown.shown)), (250, 251))
        self.assertLess(len(them.words), 300)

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
            whole.finish = lambda turns, *_: turns
            them.words, me.words = [[w for w in some if 5 <= w["end"] < 895] for some in (words, mine)]
            whole.update(them, me, Known(segments, 900))
        self.assertEqual(pieces.shown, whole.shown)


if __name__ == "__main__":
    unittest.main()
