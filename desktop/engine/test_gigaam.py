import unittest

import gigaam
import numpy as np


class GigaamTest(unittest.TestCase):
    def test_parts_cover_everything_and_are_cut_in_a_pause(self):
        samples = np.full(50 * gigaam.RATE, 1000, dtype=np.int16)
        samples[20 * gigaam.RATE : 20 * gigaam.RATE + 3200] = 0
        parts = gigaam.cut(samples)
        self.assertEqual((parts[0][0], parts[-1][1]), (0, len(samples)))
        self.assertTrue(all(a[1] == b[0] for a, b in zip(parts, parts[1:])))
        self.assertTrue(all(b - a <= 24 * gigaam.RATE for a, b in parts))
        self.assertTrue(20 <= parts[0][1] / gigaam.RATE <= 20.2)
        self.assertEqual(gigaam.cut(samples[:100]), [(0, 100)])

    def test_pieces_become_words_on_the_time_of_the_meeting(self):
        found = gigaam.words_of([" ", "ка", "к", " да", ","], [0, 0.1, 0.2, 0.5, 0.6], [0.1, 0.2, 0.3, 0.6, 0.7], 100)
        self.assertEqual(found, [{"start": 100, "end": 100.3, "text": " как"}, {"start": 100.5, "end": 100.6, "text": " да,"}])

    def test_silence_is_not_sent_to_the_model(self):
        class Model:
            calls = 0

            def recognize(self, samples, sample_rate):
                self.calls += 1
                return type("R", (), {"tokens": [" да"], "timestamps": [1.0], "end_timestamps": [1.5]})

        # Every part with speech is kept, in order and on its own time.
        speech, pause = np.full(20 * gigaam.RATE, 900, dtype=np.int16), np.zeros(1600, dtype=np.int16)
        found = gigaam.recognise(Model(), np.concatenate([speech, pause, speech, pause, speech]), lambda part: None)
        self.assertEqual([w["text"] for w in found], [" да"] * 3)
        self.assertEqual([round(w["start"]) for w in found], [1, 21, 41])
        with self.assertRaises(ValueError):
            gigaam.words_of([" a", " b"], [0, 1], [0.5], 0)

        samples = np.zeros(30 * gigaam.RATE, dtype=np.int16)
        samples[-100:] = -400
        model, seen = Model(), []
        self.assertEqual([w["text"] for w in gigaam.recognise(model, samples, seen.append)], [" да"])
        self.assertEqual((model.calls, seen), (1, [0.5, 1.0]))


    def test_a_word_ends_with_its_last_letter(self):
        # The full stop comes when the silence after the sentence is over.
        found = gigaam.words_of([" да", "."], [0.5, 4], [0.6, 4.1], 0)
        self.assertEqual(found, [{"start": 0.5, "end": 0.6, "text": " да."}])

    def test_an_unknown_model_is_named(self):
        with self.assertRaisesRegex(ValueError, "gigaam-v9 is not known.*gigaam-v4"):
            gigaam.load("gigaam-v9", "")


if __name__ == "__main__":
    unittest.main()
