"""Jumping to a step of the first sitting (fuzz serve --debug-clock): each step gets what it needs, and jumping again makes nothing twice."""

import json
import threading
import unittest
import urllib.error
import urllib.request

from helpers import CoreCase

from fuzz import debug_steps, dump, onboarding, tasks, triage_time
from fuzz.db import FuzzError


class Jump(CoreCase):
    def n(self):
        return self.core.one("SELECT COUNT(*) n FROM tasks")["n"]

    def test_every_step_but_done_can_be_jumped_to(self):
        self.core.update_config(lambda c: c.update(engine={"client": "claude-code", "model": None}))   # so the wait has something to wait on
        for step in onboarding.STEPS:
            if step == "done":
                continue
            v = debug_steps.jump(self.core, step)
            self.assertEqual((v["step"], v["done"]), (step, False), step)

    def test_early_steps_have_no_hours_and_no_tasks(self):
        v = debug_steps.jump(self.core, "hours")
        self.assertEqual((v["hours_set"], v["hours"]["hours"], self.n()), (False, None, 2), "only the Triage time you asked for, and Fuzz's question made with the app")
        v = debug_steps.jump(self.core, "intro")
        self.assertEqual((v["name"], v["app"]), (None, None))

    def test_later_steps_have_a_name_an_app_and_hours(self):
        v = debug_steps.jump(self.core, "triage_time")
        self.assertEqual((v["name"], v["hours_set"], v["hours"]["hours"]), ("Sam", True, [9, 17.5]))
        self.assertIsNotNone(triage_time.triage_task_id(self.core))

    def test_calendar_hands_triage_time_over_and_booked_books_it_by_file(self):
        v = debug_steps.jump(self.core, "calendar")
        self.assertEqual(tasks.get(self.core, triage_time.triage_task_id(self.core))["state"], "queued")
        v = debug_steps.jump(self.core, "booked")
        self.assertEqual(v["step"], "booked")
        self.assertEqual(tasks.get(self.core, triage_time.triage_task_id(self.core))["state"], "done")
        v = debug_steps.jump(self.core, "calendar")   # already booked: can't ask again, and it says so
        self.assertTrue(v["notes"])

    def test_review_keeps_a_split_waiting(self):
        v = debug_steps.jump(self.core, "review")
        self.assertEqual(v["step"], "review")
        self.assertEqual(dump.view(self.core, v["dump_id"])["state"], "ready")
        self.assertTrue(len(dump.view(self.core, v["dump_id"])["items"]) >= 4)

    def test_wait_says_so_when_there_is_no_app_to_look_into_the_dump(self):
        v = debug_steps.jump(self.core, "wait")
        self.assertEqual(v["step"], "first_cards", "the step that comes instead")
        self.assertTrue(v["notes"])

    def test_sources_makes_fuzzs_own_task_once(self):
        debug_steps.jump(self.core, "sources")
        first = onboarding.kickoff_id(self.core)
        self.assertTrue(first)
        debug_steps.jump(self.core, "sources")
        self.assertEqual(onboarding.kickoff_id(self.core), first)

    def test_the_steps_menu_is_the_sitting_in_order_and_says_where_you_are(self):
        m = debug_steps.steps(self.core)
        self.assertEqual([s["step"] for s in m["steps"]], list(onboarding.STEPS[:-1]))
        self.assertEqual([s["step"] for s in m["steps"] if s["current"]], ["intro"])
        debug_steps.jump(self.core, "hours")
        self.assertEqual(debug_steps.steps(self.core)["at"], "hours")

    def test_the_menu_says_which_steps_this_store_passes_over(self):
        skip = {s["step"]: s["skipped"] for s in debug_steps.steps(self.core)["steps"] if s["skipped"]}
        self.assertEqual(set(skip), {"wait"}, "no app: nothing gathers")
        debug_steps.jump(self.core, "booked")
        skip = {s["step"] for s in debug_steps.steps(self.core)["steps"] if s["skipped"]}
        self.assertEqual(skip, {"triage_time", "calendar", "wait"}, "booked once, made once")

    def test_wait_has_dump_tasks_and_cards_has_them_looked_into(self):
        self.core.update_config(lambda c: c.update(engine={"client": "claude-code", "model": None}))
        v = debug_steps.jump(self.core, "wait")
        ids = v["task_ids"]
        self.assertTrue(ids)
        states = lambda: sorted(tasks.get(self.core, t)["state"] for t in ids)
        self.assertEqual(states(), ["parked", "queued", "queued"], "the later item is parked (dump.py)")
        v = debug_steps.jump(self.core, "first_cards")
        self.assertEqual(v["task_ids"], ids, "the same tasks, not new ones")
        self.assertEqual(states(), ["parked", "triage", "triage"])

    def test_jumping_again_makes_nothing_twice_and_resets_the_sitting(self):
        debug_steps.jump(self.core, "first_cards")
        onboarding.update(self.core, {"tips": ["cardtour"]})
        before = self.n()
        v = debug_steps.jump(self.core, "first_cards")
        self.assertEqual(self.n(), before)
        self.assertEqual(v["tips"], [], "the pointers play again")

    def test_done_and_nonsense_are_refused(self):
        for bad in ("done", "nope", None):
            with self.assertRaises(FuzzError):
                debug_steps.jump(self.core, bad)


if __name__ == "__main__":
    unittest.main()
