import json
import unittest
from unittest import mock

import minutes


def meeting(*said, **more):
    turns = [{"speaker": s, "start": i * 5.0, "end": i * 5.0 + 4, "text": t} for i, (s, t) in enumerate(said)]
    return {"language": "en", "names": {}, "turns": turns, **more}


def answer(tasks=(), dropped=(), **more):
    filled = [{"who": "", "due": "", "replaces": "", **task} for task in tasks]
    return {"summary": "S.", "decisions": [], "tasks": filled, "questions": [], "dropped": list(dropped), **more}


class Given:
    """A model that says what it was told to say and remembers what it was asked."""

    def __init__(self, *answers):
        self.answers, self.asked = list(answers), []

    def ask(self, system, text, schema):
        self.asked.append(text)
        return self.answers.pop(0)


def draw_up(transcript, *answers):
    model = Given(*answers)
    return minutes.draw_up(transcript, model, lambda share: None), model


class MinutesTest(unittest.TestCase):
    def test_a_due_date_must_have_been_said_near_the_task(self):
        said = [("1", "Send the report by Friday.")] + [("2", "Well.")] * 9 + [("1", "And call them on Monday.")]
        for due, kept in (("by Friday", "by Friday"), ("by Friday, 9 January", ""), ("Monday", ""), ("", "")):
            found, _ = draw_up(meeting(*said), answer([{"text": "Send", "turn": 1, "due": due}]))
            self.assertEqual(found["tasks"][0]["due"], kept, due)
        self.assertEqual(minutes.check_due("к пятнице", "отчёт нужен в пятницу"), "к пятнице")
        self.assertEqual(minutes.check_due("до 15 мая", "сделаем до 5 мая"), "")
        self.assertEqual(minutes.check_due("до пт", "согласовать до пт"), "до пт")

    def test_an_owner_is_a_speaker_or_a_name_that_was_said(self):
        turns = [("1", "Поручим Ирине смету."), ("me", "Хорошо.")]
        cases = {"S1": ("1", ""), "ME": ("me", ""), "s1": ("1", ""), "Анна": ("1", ""), "Ирина": ("", "Ирина"),
                 "Сергей": ("", ""), "S9": ("", ""), "": ("", "")}
        for who, (speaker, name) in cases.items():
            found, _ = draw_up(meeting(*turns, names={"1": "Анна"}), answer([{"text": "Смета", "turn": 1, "who": who}]))
            self.assertEqual((found["tasks"][0]["speaker"], found["tasks"][0]["who"]), (speaker, name), who)

    def test_points_without_a_turn_or_a_text_are_left_out(self):
        point = {"text": "Ship", "turn": 2}
        said = answer([{"text": "x", "turn": 0}, {"text": "x", "turn": 3}, {"text": " ", "turn": 1}],
                      decisions=[point, {"text": "No", "turn": 7}], questions=[{"text": "", "turn": 1}])
        found, _ = draw_up(meeting(("1", "a"), ("2", "b")), said)
        self.assertEqual((found["tasks"], found["questions"]), ([], []))
        self.assertEqual(found["decisions"], [{"text": "Ship", "start": 5.0}])

    def test_later_parts_change_earlier_tasks_and_repeat_none(self):
        said = [("1", f"word {i} " * 20) for i in range(20)]
        with mock.patch.object(minutes, "PART", 2000), mock.patch.object(minutes.parts, "__defaults__", (2000,)):
            lines = list(minutes.written(meeting(*said)["turns"], {}))
            ranges = list(minutes.parts(lines))
            self.assertGreater(len(ranges), 2)
            self.assertEqual((ranges[0][0], ranges[-1][1]), (0, len(said)))
            for (_, before), (after, _) in zip(ranges, ranges[1:], strict=False):
                self.assertEqual(before - after, minutes.OVERLAP)
            shared = ranges[1][0] + 1
            first = answer([{"text": "Write the plan", "turn": 1}, {"text": "Book a room", "turn": shared},
                            {"text": "Call the bank", "turn": 2}])
            second = answer([{"text": "Book the room", "turn": shared}, {"text": "Write the plan", "turn": shared + 1, "replaces": "[T1]"}],
                            dropped=["T3", "T77"])
            rest = [answer() for _ in ranges[2:]]
            found, model = draw_up(meeting(*said), first, second, *rest, {"summary": "Whole."})
        self.assertEqual([t["text"] for t in found["tasks"]], ["Book a room", "Write the plan"])
        self.assertEqual(found["tasks"][1]["start"], shared * 5.0)
        self.assertEqual(found["summary"], "Whole.")
        self.assertIn("T1: Write the plan", model.asked[1])
        self.assertNotIn("T1:", model.asked[2])

    def test_one_endless_turn_still_fits(self):
        lines = list(minutes.written([{"speaker": "1", "text": "x" * (minutes.PART * 2)}], {}))
        self.assertGreater(len(lines), 2)
        self.assertEqual({number for number, _ in lines}, {1})
        ranges = list(minutes.parts(lines))
        self.assertTrue(all(sum(len(t) for _, t in lines[a:b]) <= minutes.PART for a, b in ranges))

    def test_an_answer_that_is_not_minutes_is_asked_for_once_more(self):
        model = minutes.Model("http://127.0.0.1:1", "m")
        good = json.dumps({"summary": "S."})
        for given, calls in (([good], 1), (["{", good], 2), (['["summary"]', good], 2)):
            replies = [{"message": {"content": text}} for text in given]
            with mock.patch.object(model, "send", side_effect=replies) as send:
                self.assertEqual(model.ask("", "", minutes.SUMMARY), {"summary": "S."})
                self.assertEqual(send.call_count, calls)
        with mock.patch.object(model, "send", return_value={"message": {"content": "no"}}), self.assertRaisesRegex(minutes.Problem, "did not return minutes"):
            model.ask("", "", minutes.SUMMARY)

    def test_two_tasks_of_one_turn_are_two_tasks(self):
        said = answer([{"text": "Prepare the budget", "turn": 1}, {"text": "Prepare the contract", "turn": 1}],
                      questions=[{"text": "Who pays for it?", "turn": 1}, {"text": "Who pays them?", "turn": 1}])
        found, _ = draw_up(meeting(("1", "I will prepare the budget and the contract.")), said)
        self.assertEqual((len(found["tasks"]), len(found["questions"])), (2, 2))

    def test_only_the_same_point_is_a_repetition(self):
        before = [{"text": "Prepare the budget", "start": 5.0}]
        for text, start, same in (("Prepare a budget", 5.0, True), ("Prepare the contract", 5.0, False), ("Prepare the budget", 9.0, False)):
            self.assertEqual(minutes.repeated({"text": text}, start, before), same, (text, start))

    def test_labels_of_speakers_do_not_reach_the_reader(self):
        said = answer([{"text": "Ask S1 and ME", "turn": 1}], summary="S2 agreed with S1.")
        found, _ = draw_up(meeting(("1", "a"), ("2", "b"), names={"1": "Anna"}), said)
        self.assertEqual((found["summary"], found["tasks"][0]["text"]), ("speaker 2 agreed with Anna.", "Ask Anna and me"))

    def test_an_answer_of_another_shape_is_not_minutes(self):
        good = answer([{"text": "a", "turn": 1}])
        self.assertTrue(minutes.fits(good, minutes.ANSWER))
        task = good["tasks"][0]
        for wrong in ({"tasks": {}}, {"tasks": None}, {"summary": 1}, {"tasks": [{**task, "turn": "1"}]}, {"tasks": [{"text": "a"}]}):
            self.assertFalse(minutes.fits({**good, **wrong}, minutes.ANSWER), wrong)

    def test_a_short_name_counts_when_it_was_said(self):
        self.assertEqual(minutes.check_who("Ли", [], {}, "Ли подготовит смету"), ("", "Ли"))
        self.assertEqual(minutes.check_who("Ли", [], {}, "Если подготовит смету"), ("", ""))

    def test_a_server_that_is_not_there_is_named(self):
        with self.assertRaisesRegex(minutes.Problem, "http://127.0.0.1:1 does not answer"):
            minutes.Model("http://127.0.0.1:1/", "m").send("/api/version")
        with self.assertRaisesRegex(minutes.Problem, "no speech"):
            draw_up(meeting())


if __name__ == "__main__":
    unittest.main()
