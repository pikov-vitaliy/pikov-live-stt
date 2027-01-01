import unittest

import merge


def words(text, start=0.0, step=0.5, speaker=None):
    return [
        {"start": start + i * step, "end": start + i * step + 0.4, "text": f" {w}", "speaker": speaker}
        for i, w in enumerate(text.split())
    ]


class MergeTest(unittest.TestCase):
    def test_words_go_to_the_speaker_who_covers_them(self):
        found = merge.assign_speakers(words("a b c d"), [[0, 0.95, 4], [0.95, 1.45, 2]])
        self.assertEqual([w["speaker"] for w in found], [4, 4, 2, 2])
        # Two pieces of one speaker count together.
        pieces = merge.assign_speakers([{"start": 0.27, "end": 0.92}], [[0.27, 0.52, 1], [0.52, 0.72, 0], [0.72, 0.92, 0]])
        self.assertEqual(pieces[0]["speaker"], 0)
        far = merge.assign_speakers(words("late", start=9), [[0, 1, 4]])
        self.assertIsNone(far[0]["speaker"])
        self.assertIsNone(merge.assign_speakers(words("x"), [])[0]["speaker"])

    def test_speakers_are_numbered_as_they_appear(self):
        given = [{"speaker": s} for s in (5, None, 0, 5)]
        self.assertEqual([w["speaker"] for w in merge.number_speakers(given)], ["1", "?", "2", "1"])

    def test_a_pause_or_another_speaker_starts_a_turn(self):
        found = merge.conversation(words("one two", speaker="1") + words("three", 1.0, speaker="2") + words("four", 9, speaker="2"))
        self.assertEqual([(t["speaker"], t["text"]) for t in found], [("1", "one two"), ("2", "three"), ("2", "four")])
        self.assertEqual((found[0]["start"], found[0]["end"]), (0.0, 0.9))

    def test_echo_goes(self):
        played = words("so we ship the new release on friday morning then")
        kept, removed = merge.drop_echo(words("so we ship the new release on friday warning then", 0.3), played)
        self.assertEqual((kept, len(removed)), ([], 10))

    def test_answers_that_repeat_the_words_stay(self):
        played = words("мы принимаем этот проект сегодня")
        for answer, start in (
            ("мы принимаем этот проект сегодня", 3.0),
            ("мы не принимаем этот проект сегодня", 0.1),
            ("проект сегодня", 1.5),
            ("мы принимаем", 0.0),
        ):
            mine = words(answer, start)
            self.assertEqual(merge.drop_echo(mine, played), (mine, []), answer)
        began = words("не переносим встречу на пятницу")
        mine = words("переносим встречу на пятницу", began[1]["start"])
        self.assertEqual(merge.drop_echo(mine, began), (mine, []))
        refused = words("мы не принимаем этот проект сегодня")
        mine = words("мы принимаем этот проект сегодня", 0.2)
        self.assertEqual(merge.drop_echo(mine, refused), (mine, []))
        spelled = words("мы сделаем эти работы за пять дней")
        mine = words("мы сделаем эти работы за семь дней")
        self.assertEqual(merge.drop_echo(mine, spelled), (mine, []))
        numbers = words("мы сделаем эти работы за 5 дней")
        mine = words("мы сделаем эти работы за 7 дней")
        self.assertEqual(merge.drop_echo(mine, numbers), (mine, []))

    def test_an_answer_between_two_phrases_stays_between_them(self):
        theirs = [{"start": 0.0, "end": 0.4, "text": " a", "speaker": "1"}, {"start": 1.4, "end": 1.8, "text": " c", "speaker": "1"}]
        mine = [{"start": 0.6, "end": 1.0, "text": " b", "speaker": "me"}]
        self.assertEqual([t["text"] for t in merge.conversation(theirs, mine)], ["a", "b", "c"])
        theirs[1].update(start=0.9, end=1.3)
        mine[0].update(start=0.5, end=0.7)
        self.assertEqual([t["text"] for t in merge.conversation(theirs, mine)], ["a", "b", "c"])
        self.assertEqual([t["text"] for t in merge.conversation(theirs)], ["a c"])

    def test_two_people_at_once_are_not_cut_into_words(self):
        found = merge.conversation(words("one two three", speaker="1"), words("four five six", 0.2, speaker="me"))
        self.assertEqual([t["text"] for t in found], ["one two three", "four five six"])


if __name__ == "__main__":
    unittest.main()
