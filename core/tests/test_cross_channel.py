"""A message about work, outside the work's thread (matcher.cross_channel): the doc sent in a DM, a status in
another channel, "it's done". The extractor says what it does (regarding); the matcher looks only at open tasks
its sender is on, and the judge says which one it's about."""

import unittest

from helpers import CoreCase

from unittest import mock

from fuzz import answers, cards, evals, events, tasks, tools, updates_evals
from fuzz.db import FuzzError
from fuzz.matching import matcher

DANA = {"name": "Dana Reyes", "email": "dana@acme.example", "slack_id": "UDANA"}
OMAR = {"name": "Omar Haddad", "email": "omar@acme.example", "slack_id": "UOMAR"}
ME = {"name": "Justin", "email": "justin@acme.example", "slack_id": "WEXAMPLE1"}


def meeting_ask(ask, ts="2026-10-20T08:30:00Z", row="spec", people=(DANA,)):
    return {"source": "meeting", "source_id": f"sync.md#{row}", "anchor": f"meeting:sync.md#{row}", "ts": ts,
            "from": {"name": "Platform Sync"}, "people": list(people), "quote": ask,
            "candidates": [{"ask": ask, "owner": "me"}]}


def dm(sid, ts, frm, quote, kind=None, about=None, **extra):
    s = {"source": "slack", "source_id": f"D9:{sid}", "version": sid, "anchor": f"slack:D9:{sid}", "ts": ts,
         "from": frm, "quote": quote, "candidates": []}
    if kind:
        s["regarding"] = {"kind": kind, **({"about": about} if about else {})}
    s.update(extra)
    return s


class CrossChannel(CoreCase):
    def task_titled(self, words):
        rows = [t for t in tasks.list_tasks(self.core) if words.lower() in t["title"].lower()]
        self.assertEqual(len(rows), 1, [r["title"] for r in rows])
        return rows[0]

    def pending(self):
        return [i for i in tools.get_pending_judgments(self.core)["items"] if i.get("update")]

    def judge_same(self, item, tid, conf=0.9):
        return tools.submit_verdicts(self.core, [{"candidate_id": item["candidate_id"], "task_id": tid,
                                                   "verdict": "same", "confidence": conf, "reason": "test"}])

    def decision(self, item):
        return self.core.one("SELECT * FROM decisions WHERE candidate_id=? ORDER BY id DESC LIMIT 1",
                             (item["candidate_id"],))

    def spec_task(self):
        tools.submit_signals(self.core, [meeting_ask("Get the annotation spec doc from Dana Reyes")])
        return self.task_titled("annotation spec")

    # ---- what reaches the judge

    def test_a_doc_sent_in_a_dm_goes_to_the_judge_with_the_task(self):
        t = self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "(doc link)", "delivered",
                                            "Annotation spec doc for endpoint annotations",
                                            links=["https://wiki.acme.example/docs/annotation-spec"])])
        items = self.pending()
        self.assertEqual(len(items), 1)
        self.assertEqual([s["task_id"] for s in items[0]["shortlist"]], [t["id"]])
        self.assertEqual(items[0]["update"], {"kind": "delivered", "about": "Annotation spec doc for endpoint annotations"})
        self.judge_same(items[0], t["id"])
        src = self.core.all("SELECT role, title FROM sources WHERE task_id=? AND role='update'", (t["id"],))
        self.assertEqual([s["title"] for s in src], ["Slack from Dana Reyes"])
        self.assertIn("https://wiki.acme.example/docs/annotation-spec",
                      [r["link"] for r in self.core.all("SELECT link FROM sources WHERE task_id=? AND role='link'", (t["id"],))])

    def test_the_doc_that_came_before_its_ask_is_found_when_the_task_is_made(self):
        # the DM is read first (an earlier run, or ahead in the batch): there's no task for it yet
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T08:20:00Z", DANA, "(doc link)", "delivered",
                                            "Annotation spec doc for endpoint annotations")])
        self.assertEqual(self.pending(), [])
        t = self.spec_task()
        items = self.pending()
        self.assertEqual(len(items), 1, "the earlier DM goes to the judge with the new task")
        self.assertEqual([s["task_id"] for s in items[0]["shortlist"]], [t["id"]])
        self.judge_same(items[0], t["id"])
        self.assertEqual(self.decision(items[0])["outcome"], "update")

    def test_the_look_back_stops_at_six_hours_before_the_ask(self):
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T01:00:00Z", DANA, "(doc link)", "delivered",
                                            "Annotation spec doc for endpoint annotations")])
        self.spec_task()   # asked at 8:30: the DM is 7.5 hours earlier
        self.assertEqual(self.pending(), [])

    def test_chatter_is_dropped(self):
        self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "Omar is the best.", "chatter")])
        self.assertEqual(self.pending(), [])
        row = self.core.one("SELECT reason FROM decisions ORDER BY id DESC LIMIT 1")
        self.assertTrue(row["reason"].startswith("Chatter"))

    def test_a_message_without_regarding_is_dropped_as_before(self):
        self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "(doc link)")])
        self.assertEqual(self.pending(), [])
        self.assertEqual(self.core.one("SELECT reason FROM decisions ORDER BY id DESC LIMIT 1")["reason"],
                         "No new ask and no known thread")

    def test_someone_on_none_of_your_tasks_is_dropped(self):
        self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", OMAR, "Spec is attached", "delivered",
                                            "Annotation spec doc for endpoint annotations")])
        self.assertEqual(self.pending(), [])
        self.assertIn("no open task involves Omar Haddad",
                      self.core.one("SELECT reason FROM decisions ORDER BY id DESC LIMIT 1")["reason"])

    def test_your_own_message_elsewhere_is_not_news_about_your_work(self):
        self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", ME, "Sent Dana the notes", "progress",
                                            "Annotation spec doc for endpoint annotations")])
        self.assertEqual(self.pending(), [])

    def test_a_wait_finds_its_person_by_name_too(self):
        """A task you wait on, with no source naming them: the wait's name still finds the sender."""
        tools.submit_signals(self.core, [meeting_ask("Collect the vendor list", row="vendors", people=())])
        t = self.task_titled("vendor list")
        answers.answer(self.core, self.card_for(t["id"], "task")["id"], "wait", "Omar Haddad")
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", OMAR, "Vendor list is in the drive",
                                            "delivered", "Vendor list")])
        self.assertEqual([s["task_id"] for s in self.pending()[0]["shortlist"]], [t["id"]])

    # ---- what the judge's answer does

    def test_the_judge_saying_new_drops_it(self):
        t = self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "Here's the lunch menu",
                                            "delivered", "Lunch menu for the offsite")])
        for item in self.pending():
            tools.submit_verdicts(self.core, [{"candidate_id": item["candidate_id"], "task_id": None,
                                               "verdict": "new", "confidence": 0.8, "reason": "test"}])
            self.assertEqual(self.decision(item)["outcome"], "discarded")
        self.assertEqual(self.task(t["id"])["state"], "triage")
        self.assertFalse(self.core.all("SELECT 1 FROM sources WHERE task_id=? AND role='update'", (t["id"],)))

    def test_the_judge_cant_place_it_on_a_task_off_its_shortlist(self):
        t = self.spec_task()
        tools.submit_signals(self.core, [meeting_ask("Plan the offsite", row="offsite", people=(OMAR,))])
        other = self.task_titled("offsite")
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "(doc link)", "delivered",
                                            "Annotation spec doc")])
        item = self.pending()[0]
        self.assertNotIn(other["id"], [s["task_id"] for s in item["shortlist"]])
        self.judge_same(item, other["id"])
        self.assertEqual(self.decision(item)["outcome"], "discarded")
        self.assertEqual(self.task(t["id"])["state"], "triage")

    def test_a_low_confidence_same_drops_it(self):
        t = self.spec_task()
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "(doc link)", "delivered",
                                            "Annotation spec doc")])
        item = self.pending()[0]
        self.judge_same(item, t["id"], conf=0.4)
        self.assertEqual(self.decision(item)["outcome"], "discarded")

    def waiting_on_dana(self):
        t = self.spec_task()
        answers.answer(self.core, self.card_for(t["id"], "task")["id"], "wait", "Dana Reyes")
        return self.task(t["id"])

    def place(self, t, kind, about, quote="update"):
        tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, quote, kind, about)])
        self.judge_same(self.pending()[0], t["id"])
        return self.task(t["id"])

    def test_delivered_brings_a_task_you_wait_on_back(self):
        t = self.waiting_on_dana()
        got = self.place(t, "delivered", "Annotation spec doc", "(doc link)")
        self.assertEqual(got["state"], "triage")
        self.assertIn("returning", got["variant_tags"])
        self.assertIn("Dana Reyes sent what this was waiting for", events.task_log(self.core, t["id"], 1)[0]["text"])

    def test_progress_keeps_it_waiting_and_checks_back_later(self):
        t = self.waiting_on_dana()
        before = t["schedule_fire_at"]
        self.clock.advance(days=2)
        got = self.place(t, "progress", "Annotation spec doc", "Halfway through the spec")
        self.assertEqual(got["state"], "waiting")
        self.assertGreater(got["schedule_fire_at"], before)
        log = events.task_log(self.core, t["id"], 1)[0]["text"]
        self.assertIn("Halfway through the spec", log)
        self.assertIn("Still waiting on Dana Reyes", log)

    def test_progress_on_a_task_in_triage_is_kept_as_history(self):
        t = self.spec_task()
        got = self.place(t, "progress", "Annotation spec doc", "Working on the spec")
        self.assertEqual(got["state"], "triage")
        self.assertEqual(self.card_for(t["id"], "task")["prompt"], None)

    def test_done_asks_before_closing(self):
        t = self.waiting_on_dana()
        got = self.place(t, "done", "Annotation spec doc", "Spec is all wrapped up")
        self.assertEqual(got["state"], "triage")
        self.assertIn("looks_done", got["variant_tags"])
        card = self.card_for(t["id"], "task")
        self.assertEqual(card["prompt"], cards.LOOKS_DONE_PROMPT)
        self.assertEqual(card["suggested"], "done")
        self.assertIn("Dana Reyes says it's finished", card["reason"])

    def test_done_on_a_task_in_triage_swaps_its_card(self):
        t = self.spec_task()
        first = self.card_for(t["id"], "task")
        self.place(t, "done", "Annotation spec doc", "Spec is all wrapped up")
        card = self.card_for(t["id"], "task")
        self.assertNotEqual(card["id"], first["id"])
        self.assertEqual(card["prompt"], cards.LOOKS_DONE_PROMPT)

    def test_looks_done_leaves_with_triage(self):
        t = self.waiting_on_dana()
        self.place(t, "done", "Annotation spec doc", "Spec is all wrapped up")
        answers.answer(self.core, self.card_for(t["id"], "task")["id"], "wait", "Dana Reyes")
        self.assertNotIn("looks_done", self.task(t["id"])["variant_tags"])


class Format(CoreCase):
    def test_regarding_is_for_a_message_with_no_ask(self):
        s = meeting_ask("Send the spec")
        s["regarding"] = {"kind": "delivered", "about": "Spec"}
        with self.assertRaises(FuzzError) as e:
            tools.submit_signals(self.core, [s])
        self.assertEqual(e.exception.field, "signals[0].regarding")

    def test_anything_but_chatter_says_what_its_about(self):
        with self.assertRaises(FuzzError) as e:
            tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "Done!", "done")])
        self.assertEqual(e.exception.field, "signals[0].regarding.about")
        tools.submit_signals(self.core, [dm("200.2", "2026-10-20T09:00:00Z", DANA, "Ha!", "chatter")])

    def test_an_unknown_kind_is_refused(self):
        with self.assertRaises(FuzzError):
            tools.submit_signals(self.core, [dm("200.1", "2026-10-20T09:00:00Z", DANA, "x", "maybe", "y")])


class RoutingEval(CoreCase):
    def test_every_case_passes_and_the_run_is_recorded(self):
        run = updates_evals.run(self.core)
        self.assertTrue(all(r["passed"] for r in run["results"]), updates_evals.summary(self.core, run)["wrong"])
        self.assertEqual((run["surface"], run["client"], run["model"]), ("updates", "rules", None))
        self.assertGreaterEqual(len(run["results"]), 12)

    def test_the_cases_catch_the_old_drop_everything_rule(self):
        updates_evals.run(self.core)   # the baseline the gate holds it to
        old = lambda ctx, cand, eligible, fam: matcher.record(ctx, cand, "rule", "discarded",
                                                              reason="No new ask and no known thread")
        with mock.patch.object(matcher, "cross_channel", old), \
                mock.patch.object(matcher, "replay_cross_channel", lambda *a: None):
            run = updates_evals.run(self.core)
        broke = {r["origin"] for r in run["results"] if not r["passed"]}
        for name in ("doc-sent-before-its-ask", "doc-sent-while-you-wait", "progress-in-another-channel-keeps-it-waiting",
                     "same-sender-two-tasks-placed-by-the-work", "done-asks-before-closing"):
            self.assertIn(f"seed:{name}", broke)
        self.assertIn("seed:praise-is-dropped", {r["origin"] for r in run["results"] if r["passed"]})
        self.assertFalse(run["gate_ok"], "a solved case broke")

    def test_the_cases_catch_progress_that_brings_a_wait_back(self):
        real = matcher._cross_effect
        with mock.patch.object(matcher, "_cross_effect", lambda core, ch, t, kind, who: real(
                core, ch, t, "delivered" if kind == "progress" else kind, who)):
            run = updates_evals.run(self.core)
        self.assertIn("seed:progress-in-another-channel-keeps-it-waiting",
                      {r["origin"] for r in run["results"] if not r["passed"]})

    def test_the_cases_catch_a_look_back_with_no_window(self):
        with mock.patch.object(matcher, "LOOKBACK_HOURS", 24):
            run = updates_evals.run(self.core)
        self.assertIn("seed:look-back-stops-at-six-hours", {r["origin"] for r in run["results"] if not r["passed"]})

    def test_no_personal_set_yet(self):
        with self.assertRaises(FuzzError):
            updates_evals.run(self.core, sets="personal")


class ExtractionJudge(unittest.TestCase):
    def test_a_regarding_case_needs_the_kind(self):
        want = {"has_my_ask": False, "regarding": "progress"}
        self.assertTrue(evals.judge('{"candidates": [], "regarding": {"kind": "progress", "about": "x"}}', want)["passed"])
        self.assertFalse(evals.judge('{"candidates": [], "regarding": {"kind": "chatter"}}', want)["passed"])
        self.assertFalse(evals.judge('{"candidates": []}', want)["passed"], "leaving it out is wrong too")

    def test_a_case_can_allow_more_than_one_kind(self):
        want = {"has_my_ask": False, "regarding": ["delivered", "done"]}
        self.assertTrue(evals.judge('{"candidates": [], "regarding": {"kind": "done", "about": "x"}}', want)["passed"])

    def test_cases_without_regarding_are_scored_as_before(self):
        got = evals.judge('{"candidates": [], "regarding": {"kind": "chatter"}}', {"has_my_ask": False})
        self.assertTrue(got["passed"])
        self.assertNotIn("regarding", got)

    def test_the_seed_cases_are_well_formed(self):
        kinds = set(__import__("fuzz.signals", fromlist=["x"]).REGARDING_KINDS)
        cases = [c for c in evals.global_cases("extract") if "regarding" in c["expected"]]
        self.assertGreaterEqual(len(cases), 14)
        for c in cases:
            want = c["expected"]["regarding"]
            self.assertTrue(set([want] if isinstance(want, str) else want) <= kinds, c["origin"])
            self.assertFalse(c["expected"]["has_my_ask"], c["origin"])


if __name__ == "__main__":
    unittest.main()
