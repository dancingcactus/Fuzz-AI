"""The first sitting's order, as a table (core/fuzz/sitting.py, docs/onboarding-architecture.md R4).

Each world walks the sitting the way a person would (debug_steps.COMPLETE for the step it's at) and checks the steps it
passes through, in order. The undo rows check that Undo rewinds the sitting by itself: the step is worked out from the
tasks, so nothing on the page has to notice. These run in milliseconds; reordering STEPS shows up here first.
"""

import json
import os
import unittest

from helpers import CoreCase

from fuzz import actions, cards, config, debug_steps, dump, onboarding, sitting, tasks, triage_time
from fuzz.db import FuzzError


def engine(case, calendar=False):
    cfg = config.load(case.home)
    cfg["engine"] = {"client": "claude-code", "model": None}
    if calendar:
        cfg["send"]["tools"]["claude-code"] = ["mcp__gcal__create_event"]
    config.save(case.home, cfg)
    case.core = case.make_core()


class Order(CoreCase):
    def walk(self):
        seen = []
        for _ in range(debug_steps.MAX_MOVES):
            at = onboarding.step(self.core)
            seen.append(at)
            if at == "sources":
                return seen
            debug_steps.COMPLETE[at](self.core)
        self.fail(f"the sitting never reached sources: {seen}")

    def test_with_an_app_and_no_calendar_tool_every_step_is_passed(self):
        engine(self)
        self.assertEqual(self.walk(), ["intro", "form", "ask", "hours", "triage_time", "calendar", "booked", "dump",
                                       "review", "wait", "first_cards", "tour", "sources"])

    def test_with_a_calendar_tool_the_calendar_question_is_skipped(self):
        engine(self, calendar=True)
        self.assertEqual(self.walk(), ["intro", "form", "ask", "hours", "triage_time", "booked", "dump", "review",
                                       "wait", "first_cards", "tour", "sources"])

    def test_with_nothing_to_look_into_the_dump_lands_at_once_and_there_is_no_wait(self):
        self.assertEqual(self.walk(), ["intro", "form", "ask", "hours", "triage_time", "calendar", "booked", "dump",
                                       "review", "first_cards", "tour", "sources"])

    def test_every_step_but_the_last_can_be_completed_by_a_jump(self):
        self.assertEqual(set(debug_steps.COMPLETE), {s.name for s in sitting.STEPS[:-1]})
        self.assertEqual(sitting.NAMES[-1], "done")

    def test_the_view_says_where_each_step_lives(self):
        engine(self)
        v = debug_steps.jump(self.core, "triage_time")
        self.assertEqual(v["at"]["route"], "#/triage")
        self.assertEqual(v["at"]["hides"], ["schedule", "book"])
        self.assertTrue(v["at"]["blocks_capture"])
        v = debug_steps.jump(self.core, "review")
        self.assertEqual((v["at"]["route"], v["at"]["blocks_capture"]), ("#/capture", False))


    def test_the_docs_list_the_steps_in_the_same_order(self):
        """docs/onboarding-flow.md and docs/onboarding.md each have a step table with an id column: it must be STEPS, in
        order, so a reorder or a rename can't pass with the docs left behind."""
        import re
        root = os.path.join(os.path.dirname(__file__), "..", "..", "docs")
        for doc in ("onboarding-flow.md", "onboarding.md"):
            text = open(os.path.join(root, doc), encoding="utf-8").read()
            ids = re.findall(r"^\| \d+a? \| `([a-z_]+)` \|", text, re.M)
            self.assertEqual(ids, list(sitting.NAMES), f"{doc}: its step table's ids aren't core/fuzz/sitting.py's STEPS")


class Rewinds(CoreCase):
    """Undo, or a different answer, moves the sitting with no help from the page."""

    def tid(self):
        return triage_time.triage_task_id(self.core)

    def test_undo_of_a_booking_with_a_calendar_tool_puts_triage_time_back(self):
        engine(self, calendar=True)
        self.assertEqual(debug_steps.jump(self.core, "booked")["step"], "booked")
        actions.undo(self.core)
        self.assertEqual(tasks.get(self.core, self.tid())["state"], "triage")
        self.assertEqual(onboarding.step(self.core), "triage_time")
        actions.task_action(self.core, self.tid(), "assign")
        self.assertEqual(onboarding.step(self.core), "booked", "booked again: the booked page shows again")

    def test_undo_of_a_calendar_file_goes_back_to_the_calendar_question_then_to_the_card(self):
        engine(self)
        debug_steps.jump(self.core, "booked")
        actions.undo(self.core)   # the file
        self.assertEqual(onboarding.step(self.core), "calendar")
        actions.undo(self.core)   # the hand-over
        self.assertEqual(onboarding.step(self.core), "triage_time")

    def test_saying_no_to_triage_time_another_way_goes_on_to_the_dump(self):
        engine(self)
        debug_steps.jump(self.core, "triage_time")
        actions.task_action(self.core, self.tid(), "done")
        self.assertEqual(onboarding.step(self.core), "dump")

    def test_undo_of_a_dump_lets_its_tasks_go_and_puts_the_split_back_for_review(self):
        engine(self)
        ids = debug_steps.jump(self.core, "wait")["task_ids"]
        self.assertTrue(ids)
        actions.undo(self.core)
        for t in ids:
            row = tasks.get(self.core, t)
            self.assertEqual((row["state"], row["reason"]), ("letgo", "Undone"))
        self.assertEqual(onboarding.step(self.core), "review")
        dump.commit(self.core, onboarding.load(self.core)["dump_id"])   # kept again
        self.assertEqual(onboarding.step(self.core), "wait")

    def test_a_plain_capture_is_a_dump_of_one(self):
        engine(self)
        debug_steps.jump(self.core, "dump")
        onboarding.update(self.core, {"ack": "dump"})   # on its way: the core doesn't have it yet
        self.assertEqual(onboarding.step(self.core), "wait")
        tid = actions.capture(self.core, "Plan the offsite")[0]
        onboarding.update(self.core, {"task_id": tid})
        v = onboarding.view(self.core)
        self.assertEqual((v["step"], v["task_ids"]), ("wait", [tid]))

    def test_deciding_the_last_card_in_triage_moves_on_without_waiting_for_the_page(self):
        debug_steps.jump(self.core, "first_cards")
        for t in onboarding.view(self.core)["task_ids"]:
            actions.task_action(self.core, t, "park")
        self.assertEqual(onboarding.step(self.core), "tour")

    def test_a_skipped_hours_question_is_an_answer(self):
        debug_steps.jump(self.core, "hours")
        onboarding.update(self.core, {"ack": "hours"})
        self.assertEqual(onboarding.step(self.core), "triage_time")



class AskForTriageTime(CoreCase):
    """Step 3 and 5: you ask, Fuzz comes back with times to choose from."""

    def setUp(self):
        super().setUp()
        engine(self)
        debug_steps.jump(self.core, "ask")

    def tid(self):
        return triage_time.triage_task_id(self.core)

    def test_the_starter_as_it_was_is_your_ask_and_the_task_is_yours(self):
        actions.ask_triage_time(self.core, "find 20 minutes for my daily triage.")
        t = tasks.get(self.core, self.tid())
        self.assertEqual(t["title"], "find 20 minutes for my daily triage.")
        self.assertIn("You asked me for 20 minutes", t["summary"])
        self.assertEqual(onboarding.step(self.core), "hours")

    def test_other_words_are_your_own_task_and_fuzz_makes_triage_time_himself(self):
        actions.ask_triage_time(self.core, "Reply to Dana about the venue")
        titles = {t["title"] for t in self.core.all("SELECT title FROM tasks")}
        self.assertIn("Reply to Dana about the venue", titles)
        self.assertEqual(tasks.get(self.core, self.tid())["title"], triage_time.STARTER)
        self.assertNotIn("You asked", tasks.get(self.core, self.tid())["summary"])
        self.assertEqual(onboarding.step(self.core), "hours", "the sitting goes on either way")

    def test_the_times_follow_your_hours_while_the_card_waits(self):
        actions.ask_triage_time(self.core, triage_time.STARTER)
        self.assertEqual(tasks.get(self.core, self.tid())["quick_answers"], ["3 pm", "11 am", "4 pm"], "no hours yet")
        onboarding.set_hours(self.core, {"hours": [8, 18.5], "weekends": False})
        triage_time.retime(self.core)
        self.assertEqual(tasks.get(self.core, self.tid())["quick_answers"], ["2:30 pm", "10 am", "5:30 pm"])

    def test_choosing_a_time_books_that_one(self):
        actions.ask_triage_time(self.core, triage_time.STARTER)
        debug_steps.COMPLETE["hours"](self.core)
        card = next(c for c in cards.open_cards(self.core, self.tid()) if c["kind"] == "task")
        actions.answer_card(self.core, card["id"], "quick", {"text": "11 am"})
        self.assertEqual(onboarding.step(self.core), "calendar")
        triage_time.finish_triage_time(self.core, "file")
        self.assertEqual(triage_time.view(self.core)["at"], "11:00")
        self.assertEqual(onboarding.step(self.core), "booked")
        triage_time.retime(self.core)
        self.assertEqual(triage_time.view(self.core)["at"], "11:00", "a booked time is never moved")

    def test_a_time_that_isnt_on_the_card_is_refused(self):
        actions.ask_triage_time(self.core, triage_time.STARTER)
        card = next(c for c in cards.open_cards(self.core, self.tid()) if c["kind"] == "task")
        with self.assertRaises(FuzzError):
            actions.answer_card(self.core, card["id"], "quick", {"text": "midnight"})

    def test_handing_it_over_before_the_hours_card_never_strands_the_sitting(self):
        actions.ask_triage_time(self.core, triage_time.STARTER)
        actions.task_action(self.core, self.tid(), "assign")
        self.assertEqual(onboarding.step(self.core), "hours", "the hours card is still first")
        onboarding.update(self.core, {"ack": "hours"})
        self.assertEqual(onboarding.step(self.core), "calendar")


class Acks(CoreCase):
    def test_the_step_itself_is_never_sent(self):
        with self.assertRaises(FuzzError):
            onboarding.update(self.core, {"step": "tour"})

    def test_only_what_the_page_sees_can_be_acked(self):
        for bad in ("triage_time", "review", "done", "nope", "how", "question"):
            with self.assertRaises(FuzzError):
                onboarding.update(self.core, {"ack": bad})
        v = onboarding.update(self.core, {"ack": ["intro", "tour"]})
        self.assertEqual(v["acks"], {"intro": True, "tour": True})

    def test_show_me_around_again_keeps_triage_time_booked(self):
        engine(self)
        debug_steps.jump(self.core, "sources")
        onboarding.update(self.core, {"done": True})
        v = onboarding.update(self.core, {"again": True})
        self.assertEqual(v["step"], "intro")
        onboarding.update(self.core, {"ack": ["intro"]})
        self.assertEqual(onboarding.step(self.core), "dump", "app and hours are kept, and Triage time isn't booked twice")

    def test_acks_saved_under_a_steps_old_name_carry_over(self):
        json.dump({"acks": {"intro": True, "how": True, "question": True, "cards": True}}, open(onboarding._path(self.core), "w"))
        self.assertEqual(onboarding.load(self.core)["acks"], {"intro": True, "hours": True, "first_cards": True})

    def test_a_file_an_earlier_build_saved_carries_on_from_its_cursor(self):
        engine(self)
        debug_steps.jump(self.core, "dump")
        st = json.load(open(onboarding._path(self.core)))
        st.pop("acks")
        st["step"] = "checkin"   # an earlier build's name for the tour
        json.dump(st, open(onboarding._path(self.core), "w"))
        self.assertEqual(onboarding.step(self.core), "tour")
        for old, acked in (("capture", "booked"), ("card", "dump")):
            st["step"] = old
            json.dump(st, open(onboarding._path(self.core), "w"))
            self.assertTrue(onboarding.load(self.core)["acks"].get(acked), old)
        self.assertTrue(os.path.exists(onboarding._path(self.core)))



class RevealRecord(CoreCase):
    """The slow reveal's own record (js/reveal.js): kept by the core, so it holds across browsers."""

    def test_said_used_and_hours_are_added_to_and_the_day_replaced(self):
        onboarding.update(self.core, {"reveal": {"said": ["offer_book"], "used": ["park"], "hours": [9], "day": "Mon Nov 30 2026"}})
        v = onboarding.update(self.core, {"reveal": {"said": ["offer_book", "undo"], "hours": [9, 13], "day": "Tue Dec 01 2026"}})
        self.assertEqual(v["reveal"], {"said": ["offer_book", "undo"], "used": ["park"], "day": "Tue Dec 01 2026", "hours": [9, 13],
                                       "log": []})

    def test_the_log_says_what_came_of_each_offer(self):
        at = "2026-11-30T15:00:00Z"
        onboarding.update(self.core, {"reveal": {"log": [
            {"at": at, "offer": "offer_book", "card": "t4", "what": "took"},
            {"at": at, "offer": "offer_book", "card": "t4", "what": "then:scheduled"},
            {"at": at, "offer": "offer_later", "card": "t5", "what": "passed"},
            {"at": at, "offer": "offer_later", "card": "t5", "what": "then:done"},
            {"at": at, "offer": "park", "card": None, "what": "told"}]}})
        got = onboarding.reveal_summary(self.core)["offers"]
        self.assertEqual(got["offer_book"], {"made": 1, "took": 1, "passed": 0, "told": 0, "then": {"scheduled": 1}})
        self.assertEqual(got["offer_later"]["then"], {"done": 1})
        self.assertEqual(got["park"]["told"], 1)

    def test_the_log_keeps_the_last_two_hundred_and_refuses_nonsense(self):
        e = {"at": "2026-11-30T15:00:00Z", "offer": "offer_book", "card": None, "what": "passed"}
        onboarding.update(self.core, {"reveal": {"log": [e] * 250}})
        self.assertEqual(len(onboarding.load(self.core)["reveal"]["log"]), 200)
        for bad in ({"log": "x"}, {"log": [dict(e, what="loved it")]}, {"log": [dict(e, offer="Offer Book")]}, {"log": [dict(e, at="")]}):
            with self.assertRaises(FuzzError, msg=bad):
                onboarding.update(self.core, {"reveal": bad})

    def test_only_a_dozen_hours_are_kept(self):
        for h in range(20):
            onboarding.update(self.core, {"reveal": {"hours": [h]}})
        self.assertEqual(onboarding.load(self.core)["reveal"]["hours"], list(range(8, 20)))

    def test_nonsense_is_refused(self):
        for bad in ("x", {"said": "offer_book"}, {"said": ["Offer Book"]}, {"hours": [24]}, {"hours": [True]}, {"day": 5}):
            with self.assertRaises(FuzzError, msg=bad):
                onboarding.update(self.core, {"reveal": bad})

    def test_seeing_the_tour_again_keeps_what_was_offered(self):
        onboarding.update(self.core, {"done": True, "reveal": {"said": ["offer_book"], "used": ["later"]}})
        v = onboarding.update(self.core, {"again": True})
        self.assertEqual((v["reveal"]["said"], v["reveal"]["used"]), (["offer_book"], ["later"]))

    def test_a_jump_starts_it_over_so_every_offer_plays_again(self):
        onboarding.update(self.core, {"reveal": {"said": ["offer_book"]}})
        self.assertEqual(debug_steps.jump(self.core, "intro")["reveal"]["said"], [])

    def test_an_earlier_builds_tips_move_to_the_record_once(self):
        json.dump({"step": "done", "done": True, "tips": ["cardtour", "offer_book", "used_park", "undo"]},
                  open(onboarding._path(self.core), "w"))
        st = onboarding.load(self.core)
        self.assertEqual(st["tips"], ["cardtour"])
        self.assertEqual((st["reveal"]["said"], st["reveal"]["used"]), (["offer_book", "undo"], ["park"]))


if __name__ == "__main__":
    unittest.main()
