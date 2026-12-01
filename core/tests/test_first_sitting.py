"""The first sitting (docs/onboarding-flow.md): Fuzz's Triage time task (steps 5 and 5a), Dump mode (steps 6 and 8),
the get-to-know-you cards (step 7) and the steps an earlier build saved."""

import json
import unittest

from helpers import CoreCase
from test_http import Server

from fuzz import actions, cards, config, debug_steps, dump, onboarding, review, rhythm, scheduler, tasks, tools, triage_time
from fuzz.db import FuzzError, parse_iso


def with_calendar(case):
    cfg = config.load(case.home)
    cfg["engine"] = {"client": "claude-code", "model": None}
    cfg["send"]["tools"]["claude-code"] = ["mcp__gcal__create_event"]
    config.save(case.home, cfg)
    case.core = case.make_core()


class Steps(CoreCase):
    def test_every_step_resumes_after_closing_the_page(self):
        # the order itself is checked as a table in test_sitting.py
        for step in ("ask", "hours", "triage_time", "calendar", "booked", "dump", "review", "first_cards", "tour", "sources"):
            debug_steps.jump(self.core, step)
            self.assertEqual(onboarding.view(self.make_core())["step"], step)


class TriageTime(CoreCase):
    def setUp(self):
        super().setUp()
        onboarding.set_hours(self.core, {"hours": [9, 17.5], "weekends": False})
        onboarding.update(self.core, {"app": "claude-code", "ack": ["intro"]})   # at step 3; making the task moves it to Triage time

    def task(self):
        return tasks.get(self.core, triage_time.triage_task_id(self.core))

    def test_it_is_fuzzs_own_task_in_triage_made_once(self):
        v = triage_time.make(self.core)
        again = triage_time.make(self.core)
        self.assertEqual(v["triage"]["task_id"], again["triage"]["task_id"])
        t = self.task()
        self.assertEqual((t["title"], t["state"]), (triage_time.STARTER, "triage"))
        self.assertTrue(triage_time.is_triage_time(self.core, t["id"]))
        self.assertEqual(t["question"], "Which time works for Triage?")
        self.assertEqual(t["quick_answers"], ["2 pm", "11 am", "4:30 pm"], "the one Fuzz would pick first")

    def test_the_time_is_later_in_the_working_day_never_its_start(self):
        self.assertEqual(triage_time.default_time(self.core), "14:00")   # 9 to 17:30, 60% in, to the half hour
        onboarding.set_hours(self.core, {"hours": [8, 18.5], "weekends": False})
        self.assertEqual(triage_time.default_time(self.core), "14:30")
        onboarding.set_hours(self.core, {"hours": [9, 10], "weekends": False})
        self.assertEqual(triage_time.default_time(self.core), "09:30")   # a short day still ends inside it

    def test_no_fixed_hours_is_mid_afternoon_on_weekdays(self):
        onboarding.set_hours(self.core, {"hours": None, "weekends": True})
        self.assertEqual(triage_time.default_time(self.core), "15:00")
        triage_time.make(self.core)
        with_calendar(self)
        tid = triage_time.triage_task_id(self.core)
        actions.task_action(self.core, tid, "assign")
        from fuzz import rhythm
        days = {parse_iso(s["start"]).weekday() for s in rhythm.load(self.core)["slots"] if s["kind"] == "triage"}
        self.assertTrue(days and max(days) < 5, "weekdays only, though Fuzz reads around the clock")

    def test_the_executor_never_picks_it_up(self):
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        actions.task_action(self.core, tid, "assign")   # no calendar tool: it waits, queued, for the question
        self.assertNotIn(tid, [t["id"] for t in scheduler._eligible(self.core)])

    def test_with_a_calendar_tool_handing_it_over_books_two_weeks_in_one_command(self):
        with_calendar(self)
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        out, follow = actions.task_action(self.core, tid, "assign")
        self.assertEqual((out["booked"], out["calendar"], follow), (True, False, []))
        t = self.task()
        self.assertEqual(t["state"], "done")
        v = triage_time.decorate(onboarding.view(self.core), self.core)
        self.assertEqual((v["step"], v["triage"]["via"]), ("booked", "calendar"))
        drafts = self.core.all("SELECT * FROM drafts WHERE kind='calendar_hold' AND status='approved'")
        self.assertGreaterEqual(len(drafts), 9)
        for d in drafts:
            meta = json.loads(d["meta"]) if isinstance(d["meta"], str) else d["meta"]
            h = parse_iso(meta["start"])
            self.assertLess(h.weekday(), 5)
            self.assertEqual((h.hour, h.minute), (14, 0))
            self.assertEqual((parse_iso(meta["end"]) - h).total_seconds(), 20 * 60)
            self.assertIn("#/triage?until=14:20", d["body"])

    def test_undo_takes_all_of_it_back(self):
        with_calendar(self)
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        actions.task_action(self.core, tid, "assign")
        self.assertTrue(self.core.all("SELECT id FROM drafts WHERE status='approved'"))
        actions.undo(self.core)
        self.assertEqual(self.task()["state"], "triage")
        from fuzz import rhythm
        self.assertEqual(rhythm.load(self.core)["slots"], [])
        self.assertFalse([d for d in self.core.all("SELECT status FROM drafts") if d["status"] == "approved"])

    def test_undo_cant_take_back_what_has_reached_the_calendar(self):
        # the pointer says Undo puts it back "until it reaches your calendar": after the sender has added it, it is refused
        with_calendar(self)
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        actions.task_action(self.core, tid, "assign")
        send = tools.claim_next_send(self.core)["send"]
        tools.mark_sent(self.core, send["task_id"], send["draft_id"], "Google Calendar", "evt-1")
        with self.assertRaises(FuzzError) as e:
            actions.undo(self.core)
        self.assertEqual(e.exception.status, 409)
        self.assertEqual(self.task()["state"], "done")

    def test_triage_time_keeps_going_past_two_weeks_though_focus_time_was_never_asked_about(self):
        with_calendar(self)
        triage_time.make(self.core)
        actions.task_action(self.core, triage_time.triage_task_id(self.core), "assign")
        self.assertIsNone(rhythm.load(self.core)["best"])
        before = {s["id"] for s in rhythm.load(self.core)["slots"]}
        self.clock.advance(days=13)
        got = rhythm.propose(self.core)
        self.assertIsNotNone(got, "a top-up is proposed with no answer to the Focus time question")
        card = cards.get(self.core, got["card"])
        self.assertEqual(card["prompt"], "Keep your Triage time on your calendar?")
        slots = card["payload"]["slots"]
        self.assertTrue(slots and {s["kind"] for s in slots} == {"triage"}, "only Triage time: Focus time waits for its question")
        self.assertFalse({s["id"] for s in slots} & before)

    def test_a_calendar_file_repeats_on_its_own_so_nothing_is_topped_up(self):
        triage_time.make(self.core)
        actions.task_action(self.core, triage_time.triage_task_id(self.core), "assign")
        triage_time.finish_triage_time(self.core, "file")
        self.clock.advance(days=13)
        self.assertIsNone(rhythm.propose(self.core), "no weekly file to download again")

    def test_without_a_calendar_tool_it_asks_first_and_the_task_waits(self):
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        out, _ = actions.task_action(self.core, tid, "assign")
        self.assertEqual((out["booked"], out["calendar"]), (False, True))
        self.assertEqual(onboarding.view(self.core)["step"], "calendar")
        self.assertEqual(self.task()["state"], "queued")
        self.assertEqual(self.core.all("SELECT id FROM drafts"), [])

    def test_a_calendar_file_is_the_way_out_and_carries_the_slots(self):
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        actions.task_action(self.core, tid, "assign")
        v = triage_time.finish_triage_time(self.core, "file")
        self.assertEqual((v["step"], v["triage"]["via"], self.task()["state"]), ("booked", "file", "done"))
        slots = v["triage"]["slots"]
        self.assertTrue(slots)
        self.assertTrue(all(s["status"] == "ics" and s["title"] == "Triage time" and "#/triage?until=" in s["link"] for s in slots))
        self.assertEqual(self.core.all("SELECT id FROM drafts"), [], "nothing goes to a calendar tool")

    def test_allowing_a_calendar_that_isnt_there_is_refused_calmly(self):
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        actions.task_action(self.core, tid, "assign")
        with self.assertRaises(FuzzError):
            triage_time.finish_triage_time(self.core, "calendar")
        with self.assertRaises(FuzzError):
            triage_time.finish_triage_time(self.core, "yes")

    def test_answering_its_card_works_like_the_assign_key(self):
        with_calendar(self)
        triage_time.make(self.core)
        tid = triage_time.triage_task_id(self.core)
        card = next(c for c in cards.open_cards(self.core, tid) if c["kind"] == "task")
        out, _ = actions.answer_card(self.core, card["id"], "assign")
        self.assertTrue(out["booked"])


class Dump(CoreCase):
    TEXT = ("- Reply to Dana about the venue\n- Book the offsite hotel\nNote: the printer is out of toner\n"
            "Already sent the invoice to Riverbend\nsomeday learn to bake bread\n- Reply to Dana about the venue")

    def test_splitting_makes_nothing_and_groups_what_it_finds(self):
        out = dump.split(self.TEXT)
        kinds = {i["text"]: i["kind"] for i in out["items"]}
        self.assertEqual(kinds["Reply to Dana about the venue"], "task")
        self.assertEqual(kinds["Book the offsite hotel"], "task")
        self.assertEqual(kinds["the printer is out of toner"], "note")
        self.assertEqual(kinds["Already sent the invoice to Riverbend"], "done")
        self.assertEqual(kinds["someday learn to bake bread"], "later")
        self.assertEqual(len(out["items"]), 5, "the repeated line is one item")
        self.assertEqual([i["keep"] for i in out["items"] if i["kind"] == "done"], [False])
        self.assertEqual(self.core.one("SELECT COUNT(*) n FROM tasks")["n"], 0)

    def test_a_long_run_of_prose_becomes_sentences(self):
        text = "I need to call the dentist about the crown and rebook it. " * 2 + "Then email Priya the numbers. " * 3
        self.assertGreaterEqual(len(dump.split(text)["items"]), 2)

    def test_nothing_to_split_is_asked_for_kindly(self):
        with self.assertRaises(FuzzError):
            dump.split("   \n ")

    def test_twenty_thoughts_do_not_become_twenty_cards(self):
        out = dump.split("\n".join(f"someday idea number {n}" for n in range(20)))
        self.assertEqual({i["kind"] for i in out["items"]}, {"later"})

    def test_commit_makes_tasks_and_parks_the_rest(self):
        debug_steps.jump(self.core, "dump")
        items = dump.split(self.TEXT)["items"]
        got, _ = actions.dump_commit(self.core, items)
        self.assertEqual((len(got["tasks"]), got["notes"], got["later"], got["left"]), (2, 1, 1, 1))
        states = {tasks.get(self.core, i)["title"]: tasks.get(self.core, i)["state"] for i in got["tasks"]}
        self.assertEqual(set(states.values()), {"triage"}, "no gathering configured here: straight to Triage")
        parked = self.core.all("SELECT title, variant_tags FROM tasks WHERE state='parked'")
        self.assertEqual(sorted(p["title"] for p in parked), ["someday learn to bake bread", "the printer is out of toner"])
        v = onboarding.view(self.core)
        self.assertEqual((v["step"], v["dump_tasks"], v["dump"]), ("first_cards", 2, None), "nothing to look into: the first card")

    def test_unticked_items_are_left_out(self):
        items = dump.split("- Pay the parking fine\n- Water the plants")["items"]
        items[1]["keep"] = False
        got, _ = actions.dump_commit(self.core, items)
        self.assertEqual((len(got["tasks"]), got["left"]), (1, 1))

    def test_a_dump_with_nothing_to_act_on_goes_straight_on_to_the_guide_tour(self):
        debug_steps.jump(self.core, "dump")
        got, _ = actions.dump_commit(self.core, dump.split("Note: the garden gate sticks\nsomeday repaint the shed")["items"])
        self.assertEqual(got["tasks"], [])
        self.assertEqual(onboarding.view(self.core)["step"], "tour")

    def test_a_note_is_never_asked_about_but_a_later_item_is(self):
        actions.dump_commit(self.core, dump.split("Note: the garden gate sticks\nsomeday repaint the shed")["items"])
        self.clock.advance(days=40)
        titles = [t["title"] for t in review.due(self.core, 5)]
        self.assertEqual(titles, ["someday repaint the shed"])

    def test_the_split_waits_for_a_closed_page_and_the_raw_text_is_not_kept(self):
        debug_steps.jump(self.core, "dump")
        dump.start(self.core, "Pay the parking fine\n\nsomeday paint the shed")
        v = onboarding.view(self.make_core())
        self.assertEqual(v["step"], "review")
        self.assertEqual(len(v["dump"]["items"]), 2)
        raw = open(onboarding._path(self.core)).read()
        self.assertNotIn("\\n\\n", raw, "only the candidates are kept, not the text as typed")
        dump.discard(self.core)
        v = onboarding.view(self.core)
        self.assertEqual((v["step"], v["dump"]), ("dump", None))

    def test_a_bad_kind_is_refused(self):
        with self.assertRaises(FuzzError):
            actions.dump_commit(self.core, [{"text": "x y z", "kind": "urgent", "keep": True}])


class GetToKnowYou(CoreCase):
    def at_wait(self):
        self.core.update_config(lambda c: c.update(engine={"client": "claude-code", "model": None}))
        self.assertEqual(debug_steps.jump(self.core, "wait")["step"], "wait")

    def test_cards_come_in_order_only_during_the_wait_and_skipped_ones_come_back_later(self):
        self.assertIsNone(onboarding.view(self.core)["know_card"])
        self.at_wait()
        names = []
        for _ in range(5):
            c = onboarding.view(self.core)["know_card"]
            if not c:
                break
            names.append(c["name"])
            onboarding.answer_setup(self.core, c["name"], "not_now")   # skipped: it isn't asked again here
        # how Fuzz writes is held back; what gets in your way is a task in Triage; what a task offers is a bubble
        self.assertEqual(names, ["theme"])
        onboarding.update(self.core, {"done": True})
        onboarding.answer_setup(self.core, "lookup", "yes")
        onboarding.answer_setup(self.core, "folder", "yes")
        self.clock.advance(days=1)
        c = onboarding.view(self.core)["setup_card"]
        self.assertEqual((c["name"], c["again"]), ("theme", True))   # back once, as a setup card
        onboarding.answer_setup(self.core, "theme", "yes")
        self.assertIsNone(onboarding.view(self.core)["setup_card"], "style never comes back while it's held")

    def test_answers_are_kept_and_checked(self):
        self.at_wait()
        onboarding.answer_know(self.core, "style", "fuller_warm")
        self.assertEqual(onboarding.load(self.core)["answers"]["style"], "fuller_warm")
        self.assertEqual(self.core.config["me"]["writing"], "fuller_warm")
        with self.assertRaises(FuzzError):
            onboarding.answer_know(self.core, "blocker", "laziness")

    def test_an_unanswered_know_card_never_holds_up_the_first_cards(self):
        # leaving the wait leaves the questions for later; what you can do with a task is a bubble on the first card
        debug_steps.jump(self.core, "first_cards")
        self.assertIsNone(onboarding.view(self.core)["know_card"])
        self.assertNotIn("blocker", onboarding.view(self.core)["setup"])


class Routes(Server):
    def test_dump_and_triage_time_over_http(self):
        self.assertEqual(self.req("PUT", "/onboarding", {"step": "dump"})[0], 400, "the step is worked out, never sent")
        status, v = self.req("PUT", "/onboarding", {"ack": ["intro"], "app": "claude-code"})
        self.assertEqual((status, v["step"]), (200, "ask"))
        status, out = self.req("POST", "/dump/split", {"text": "Pay the parking fine\nsomeday paint the shed"})
        self.assertEqual((status, len(out["items"])), (200, 2))
        self.assertEqual(len(self.req("GET", "/onboarding")[1]["dump"]["items"]), 2)
        status, got = self.req("POST", "/dump/commit", {"items": out["items"]})
        self.assertEqual((status, len(got["tasks"]), got["later"]), (201, 1, 1))
        status, v = self.req("POST", "/onboarding/triage-time", {})
        self.assertEqual((status, v["triage"]["state"]), (201, "triage"))
        status, v = self.req("POST", "/onboarding/know/blocker", {"answer": "remembering"})
        self.assertEqual(status, 200)
        self.assertEqual(self.req("POST", "/onboarding/know/blocker", {"answer": "nope"})[0], 400)
        self.assertEqual(self.req("POST", "/dump/split", {"text": ""})[0], 400)


if __name__ == "__main__":
    unittest.main()


class GetsInTheWay(CoreCase):
    """"What usually gets in your way?" is a task of Fuzz's in Triage, made when the app is set up."""
    def test_made_once_when_the_app_is_set_with_its_answers(self):
        self.assertIsNone(onboarding.blocker_task_id(self.core))
        onboarding.update(self.core, {"ack": "intro", "name": "Sam", "app": "claude-code"})
        tid = onboarding.blocker_task_id(self.core)
        t = tasks.get(self.core, tid)
        self.assertEqual(t["state"], "triage")
        self.assertEqual(t["question"], "What usually gets in your way?")
        self.assertEqual(t["quick_answers"], list(onboarding.BLOCKER_LABELS.values()))
        onboarding.update(self.core, {"name": "Sam"})
        self.assertEqual(onboarding.blocker_task_id(self.core), tid, "made once")
        self.assertNotIn(tid, onboarding.load(self.core)["task_ids"], "not part of the dump")

    def test_an_answer_is_kept_and_clears_the_task(self):
        onboarding.update(self.core, {"ack": "intro", "app": "claude-code"})
        tid = onboarding.blocker_task_id(self.core)
        with self.assertRaises(FuzzError):
            actions.task_action(self.core, tid, "assign", {"instructions": "Laziness."})
        out, _ = actions.task_action(self.core, tid, "assign", {"instructions": "Too many things at once.\nmostly mornings"})
        self.assertEqual((out["answer"], out["state"]), ("too_many", "done"))
        self.assertEqual(onboarding.load(self.core)["answers"]["blocker"], "too_many")
        self.assertEqual(self.core.config["me"]["gets_in_the_way"], "too_many")


class NothingToDumpYet(CoreCase):
    def test_nothing_right_now_goes_on_to_the_guide_tour(self):
        self.assertEqual(debug_steps.jump(self.core, "dump")["step"], "dump")
        self.assertEqual(onboarding.update(self.core, {"ack": "nodump"})["step"], "tour")
