"""Your own Claude and your Fuzz tasks (docs/work-from-claude.md), slice 1: finding and adding."""

import unittest

from helpers import CoreCase

from fuzz import actions, cards, config, outputs, scheduler, tasks, timeres, tools
from fuzz.db import FuzzError
from test_dupes import TICKET, slack


class Finding(CoreCase):
    def setUp(self):
        super().setUp()
        self.offsite = tasks.capture(self.core, "Book the offsite venue")
        self.budget = tasks.capture(self.core, "Send Dana the offsite budget", due="2026-10-21T16:00:00Z")
        self.pricing = tasks.capture(self.core, "Decide the pricing page copy")

    def test_find_by_words_best_match_first(self):
        found = tools.find_tasks(self.core, "offsite budget")["tasks"]
        self.assertEqual([t["id"] for t in found], [self.budget, self.offsite])
        self.assertEqual(found[0]["where"], "in your triage")
        self.assertNotIn("ask", found[0], "short lines: never the whole ask or the sources")

    def test_due_is_said_in_human_time(self):
        found = tools.find_tasks(self.core, "Dana")["tasks"]
        self.assertEqual(found[0]["due"], timeres.label(self.core, {"type": "exact", "at": "2026-10-21T16:00:00Z"}))
        self.assertTrue(found[0]["due"][0].isupper(), found[0]["due"])
        self.assertNotIn("2026", found[0]["due"])

    def test_without_words_in_queue_order_with_a_limit(self):
        out = tools.find_tasks(self.core, limit=2)
        self.assertEqual([t["id"] for t in out["tasks"]], [self.offsite, self.budget])
        self.assertEqual(out["more"], 1)

    def test_by_state_and_closed_ones_only_when_asked(self):
        tasks.let_go(self.core, self.pricing)
        self.assertEqual(tools.find_tasks(self.core, "pricing")["tasks"], [])
        found = tools.find_tasks(self.core, "pricing", state="letgo")["tasks"]
        self.assertEqual([(t["id"], t["where"]) for t in found], [(self.pricing, "let go")])
        with self.assertRaises(FuzzError) as e:
            tools.find_tasks(self.core, state="merged")
        self.assertEqual(e.exception.field, "state")

    def test_fuzz_working_is_flagged_until_the_lease_runs_out(self):
        tasks.assign(self.core, self.offsite)
        t, _ = scheduler.claim_next(self.core)
        self.assertEqual(t["id"], self.offsite)
        found = tools.find_tasks(self.core, "venue")["tasks"][0]
        self.assertTrue(found["fuzz_working"])
        self.assertEqual(found["where"], "Fuzz is working on it")
        self.clock.advance(hours=6)   # well past any lease
        self.assertNotIn("fuzz_working", tools.find_tasks(self.core, "venue")["tasks"][0])

    def test_whats_next_is_triages_front_card(self):
        nxt = tools.whats_next(self.core)["task"]
        self.assertEqual(nxt["id"], cards.queue(self.core)[0][0]["task_id"])
        tasks.let_go(self.core, nxt["id"])
        self.assertNotEqual(tools.whats_next(self.core)["task"]["id"], nxt["id"])

    def test_whats_next_with_nothing_waiting(self):
        for tid in (self.offsite, self.budget, self.pricing):
            tasks.done(self.core, tid)
        out = tools.whats_next(self.core)
        self.assertIsNone(out["task"])
        self.assertIn("Nothing", out["say"])

    def test_my_sessions(self):
        self.assertEqual(tools.my_sessions(self.core)["tasks"], [])
        tasks.session(self.core, self.pricing)
        out = tools.my_sessions(self.core)["tasks"]
        self.assertEqual([t["id"] for t in out], [self.pricing])
        self.assertEqual(out[0]["where"], "open in a working session")
        self.assertIn("since", out[0])


class Adding(CoreCase):
    def gathering(self, on):
        cfg = self.core.config
        cfg["gather"]["enabled"] = on
        self.core.save_config(cfg)

    def setUp(self):
        super().setUp()
        self.gathering(False)

    def test_add_one_lands_in_triage_as_yours(self):
        out = tools.add_tasks(self.core, [{"ask": "Send Dana the offsite numbers", "due": "2026-10-23T17:00:00+01:00",
                                           "context": "Dana needs them for the Friday finance review."}])
        self.assertFalse(out["gathering"])
        tid = out["added"][0]["id"]
        t = self.task(tid)
        self.assertEqual((t["state"], t["due"]), ("triage", "2026-10-23T16:00:00Z"))
        self.assertEqual(t["notes"], "Dana needs them for the Friday finance review.")
        log = [x["text"] for x in tasks.events.task_log(self.core, tid)]
        self.assertTrue(any("You added this from Claude." in x for x in log), log)
        self.assertTrue(any(c["task_id"] == tid for c in self.open_cards()))

    def test_a_batch_is_one_undo(self):
        out = tools.add_tasks(self.core, [{"ask": "Book the offsite venue"}, {"ask": "Order the team lunch"},
                                          {"ask": "Draft the offsite agenda"}])
        ids = [a["id"] for a in out["added"]]
        self.assertEqual(len(ids), 3)
        actions.undo(self.core)   # a task that never existed comes back as let go: nothing is deleted
        self.assertEqual([self.task(i)["state"] for i in ids], ["letgo"] * 3)
        self.assertEqual(tools.find_tasks(self.core)["tasks"], [])

    def test_links_become_sources(self):
        out = tools.add_tasks(self.core, [{"ask": "Review the offsite plan",
                                           "links": ["https://docs.example.com/plan",
                                                     {"title": "Budget", "link": "https://docs.example.com/budget"}]}])
        tid = out["added"][0]["id"]
        srcs = self.core.all("SELECT title, link FROM sources WHERE task_id=? AND link IS NOT NULL ORDER BY id", (tid,))
        self.assertEqual([s["link"] for s in srcs], ["https://docs.example.com/plan", "https://docs.example.com/budget"])
        self.assertEqual(srcs[1]["title"], "Budget")

    def test_a_duplicate_is_caught(self):
        # two things you typed yourself are yours to tell apart, so the match is with one that came from Slack
        tools.submit_signals(self.core, [slack(1, "Find the thread explaining how to test the plugin", [TICKET])])
        items = tools.get_pending_judgments(self.core)["items"]
        if items:
            tools.submit_verdicts(self.core, [{"candidate_id": i["candidate_id"], "verdict": "new", "confidence": 0.6}
                                              for i in items])
        first = tasks.list_tasks(self.core)[0]["id"]
        out = tools.add_tasks(self.core, [{"ask": "Set up the plugin from PROJ-1234"}])
        self.assertEqual(out["added"][0].get("duplicate_of"), first)

    def test_with_gathering_fuzz_looks_first(self):
        self.gathering(True)
        cfg = self.core.config
        cfg["engine"]["client"] = "claude-code"   # gathering needs an engine to run Fuzz on
        self.core.save_config(cfg)
        self.assertTrue(config.gathers(self.core.config))
        out = tools.add_tasks(self.core, [{"ask": "Find the offsite venue options"}])
        self.assertTrue(out["gathering"])
        self.assertEqual(self.task(out["added"][0]["id"])["state"], "queued")

    def test_errors_name_the_field(self):
        cases = [([], "items"), ([{"ask": " "}], "items[0].ask"), ([{"ask": "x", "due": "Friday"}], "items[0].due"),
                 ([{"ask": "x"}, {"ask": "y", "links": ["not a link"]}], "items[1].links[0]"),
                 ([{"ask": "x", "context": "y" * 501}], "items[0].context"), ([{"ask": "x"}] * 21, "items")]
        for items, field in cases:
            with self.assertRaises(FuzzError, msg=field) as e:
                tools.add_tasks(self.core, items)
            self.assertEqual(e.exception.field, field)
        self.assertEqual(tools.find_tasks(self.core)["tasks"], [], "nothing half-added")


class Working(CoreCase):
    """Slice 2: taking a task on, keeping it current and handing it back."""

    def setUp(self):
        super().setUp()
        self.tid = tasks.capture(self.core, "Decide the pricing page copy")

    def state(self, tid=None):
        return self.task(tid or self.tid)["state"]

    def log(self, tid=None):
        return [x["text"] for x in tasks.events.task_log(self.core, tid or self.tid)]

    def test_start_moves_it_into_a_session_with_its_brief(self):
        out = tools.start_task(self.core, self.tid)
        self.assertEqual((out["started"], out["title"], self.state()), (True, "Decide the pricing page copy", "session"))
        t = self.task(self.tid)
        self.assertIsNone(t["session_launch"], "no window of Fuzz's to watch")
        self.assertTrue(any("working session with Claude" in x for x in self.log()), self.log())
        self.assertEqual([x["id"] for x in tools.my_sessions(self.core)["tasks"]], [self.tid])
        again = tools.start_task(self.core, self.tid)
        self.assertFalse(again["started"])

    def test_one_undo_puts_it_back(self):
        tools.start_task(self.core, self.tid)
        actions.undo(self.core)
        self.assertEqual(self.state(), "triage")

    def test_from_parked_waiting_or_put_off_by_way_of_triage(self):
        tasks.park(self.core, self.tid)
        tools.start_task(self.core, self.tid)
        self.assertEqual(self.state(), "session")
        actions.undo(self.core)
        self.assertEqual(self.state(), "parked", "one Undo for the whole move")
        other = tasks.capture(self.core, "Chase the contract")
        tasks.wait(self.core, other, on="Sam")
        tools.start_task(self.core, other)
        self.assertEqual(self.state(other), "session")

    def test_refused_while_fuzz_works_on_it_then_allowed(self):
        tasks.assign(self.core, self.tid)
        scheduler.claim_next(self.core)
        tools.log_step(self.core, self.tid, "research", "Read the three competitor pricing pages.")
        with self.assertRaises(FuzzError) as e:
            tools.start_task(self.core, self.tid)
        self.assertEqual(e.exception.status, 409)
        self.assertIn("Read the three competitor pricing pages.", str(e.exception))
        self.assertEqual(self.state(), "working", "a refusal changes nothing")
        self.clock.advance(hours=6)   # the lease runs out
        tools.start_task(self.core, self.tid)
        self.assertEqual(self.state(), "session")

    def draft(self):
        tasks.assign(self.core, self.tid)
        scheduler.claim_next(self.core)
        tools.save_draft(self.core, self.tid, "email.new", "dana@example.com", "Here's the copy.")
        self.assertEqual(self.state(), "review")

    def draft_status(self):
        return self.core.one("SELECT status FROM drafts WHERE task_id=? ORDER BY id DESC", (self.tid,))["status"]

    def test_a_draft_waiting_for_your_ok_stays_pending_through_the_session(self):
        self.draft()
        out = tools.start_task(self.core, self.tid)
        self.assertEqual(self.state(), "session")
        self.assertEqual(out["draft_waiting"]["body"], "Here's the copy.")
        self.assertIn("in Fuzz", out["draft_waiting"]["note"])
        self.assertEqual(self.draft_status(), "pending")
        self.assertFalse([c for c in self.open_cards() if c["task_id"] == self.tid], "no card while you work on it")

    def test_any_ending_but_pause_brings_it_back_for_your_ok(self):
        for outcome, extra in (("done", {}), ("fuzz", {"next_step": "Shorten it"}), ("waiting", {"waiting_on": "Sam"})):
            with self.subTest(outcome=outcome):
                self.tid = tasks.capture(self.core, f"Reply to Dana ({outcome})")
                self.draft()
                tools.start_task(self.core, self.tid)
                out = tools.session_end(self.core, self.tid, outcome, "Talked it through.", **extra)
                self.assertTrue(out["draft_waiting"])
                self.assertEqual((self.state(), self.draft_status()), ("review", "pending"))
                self.assertTrue([c for c in self.open_cards() if c["task_id"] == self.tid], "its card is back")
                self.assertIn("still waiting for your OK", " ".join(self.log()))

    def test_paused_it_comes_back_for_your_ok_at_its_time(self):
        self.draft()
        tools.start_task(self.core, self.tid)
        tools.session_end(self.core, self.tid, "pause", "Not today.", come_back_at="2026-10-21T09:00:00Z")
        self.assertEqual(self.state(), "scheduled")
        self.clock.advance(days=1, hours=1)
        scheduler.tick(self.core)
        self.assertEqual((self.state(), self.draft_status()), ("review", "pending"))

    def test_closed_tasks_are_refused(self):
        done = tasks.capture(self.core, "Old thing")
        tasks.done(self.core, done)
        with self.assertRaises(FuzzError) as e:
            tools.start_task(self.core, done)
        self.assertIn("Lineup", str(e.exception))

    def test_keeping_it_current_only_in_a_session(self):
        with self.assertRaises(FuzzError) as e:
            tools.session_log(self.core, self.tid, "Picked option B")
        self.assertEqual(e.exception.status, 409)
        tools.start_task(self.core, self.tid)
        tools.session_log(self.core, self.tid, "Picked option B")
        tools.session_next_step(self.core, self.tid, "Write the headline")
        tools.session_add_source(self.core, self.tid, "Pricing doc", "https://docs.example.com/pricing")
        brief = tools.look_at_task(self.core, self.tid)
        self.assertEqual(brief["next_step"], "Write the headline")
        self.assertIn("Picked option B", self.log())

    def test_reading_works_on_any_task(self):
        other = tasks.capture(self.core, "Chase the contract")
        tasks.add_link(self.core, other, "Contract", "https://docs.example.com/contract", actor="human")
        brief = tools.look_at_task(self.core, other)
        self.assertEqual((brief["title"], brief["where"]), ("Chase the contract", "in your triage"))
        sid = self.core.one("SELECT id FROM sources WHERE task_id=? AND link IS NOT NULL", (other,))["id"]
        self.assertIn("contract", json_text(tools.read_task_source(self.core, other, sid)).lower())
        self.assertEqual(self.state(other), "triage", "reading changes nothing")

    def test_handing_back(self):
        tools.start_task(self.core, self.tid)
        out = tools.session_end(self.core, self.tid, "fuzz", "Picked the layout.", next_step="Draft the headline options")
        self.assertEqual(out["state"], "queued")
        other = tasks.capture(self.core, "Chase the contract")
        tools.start_task(self.core, other)
        tools.session_end(self.core, other, "waiting", "Asked Sam for the redlines.", waiting_on="Sam")
        self.assertEqual(self.state(other), "waiting")

    def test_left_open_it_comes_back_after_a_quiet_day(self):
        from fuzz import sessions
        tools.start_task(self.core, self.tid)
        self.clock.advance(hours=25)
        self.assertEqual(sessions.quiet(self.core), 1)
        self.assertEqual(self.state(), "triage")


class Editing(CoreCase):
    """Slice 3: rewriting the ask and description, follow-ups, and files."""

    def setUp(self):
        super().setUp()
        cfg = self.core.config
        cfg["gather"]["enabled"] = False
        self.core.save_config(cfg)
        self.tid = tasks.capture(self.core, "Decide the pricing page copy")
        tools.start_task(self.core, self.tid)

    def log(self, tid=None):
        return [x["text"] for x in tasks.events.task_log(self.core, tid or self.tid)]

    def test_rewrite_the_ask_keeping_the_old_text_with_undo(self):
        out = tools.update_task(self.core, self.tid, ask="Pick between the two pricing page layouts")
        self.assertEqual(out["changed"], ["ask"])
        t = self.task(self.tid)
        self.assertEqual((t["ask"], t["title"]), ("Pick between the two pricing page layouts", "Decide the pricing page copy"))
        self.assertIn("It used to say: “Decide the pricing page copy”", self.log()[0])
        actions.undo(self.core)
        self.assertEqual(self.task(self.tid)["ask"], "Decide the pricing page copy")

    def test_rewrite_the_description(self):
        out = tools.update_task(self.core, self.tid, description="## Options\n- Layout A\n- Layout B")
        self.assertEqual(out["changed"], ["description"])
        self.assertEqual(self.task(self.tid)["context_md"], "## Options\n- Layout A\n- Layout B")
        self.assertEqual(tools.update_task(self.core, self.tid, description="## Options\n- Layout A\n- Layout B"),
                         {"changed": []}, "the same text again changes nothing")

    def test_edits_only_in_a_session_and_errors_name_the_field(self):
        other = tasks.capture(self.core, "Chase the contract")
        with self.assertRaises(FuzzError) as e:
            tools.update_task(self.core, other, ask="Something else")
        self.assertEqual(e.exception.status, 409)
        for kw, field in (({}, "ask"), ({"ask": " "}, "ask"), ({"description": "x" * 20000}, "description")):
            with self.assertRaises(FuzzError, msg=field) as e:
                tools.update_task(self.core, self.tid, **kw)
            self.assertEqual(e.exception.field, field)

    def test_a_follow_up_joins_the_tasks_group(self):
        out = tools.add_tasks(self.core, [{"ask": "Ask Sam for the new prices"}], parent_task_id=self.tid)
        new = self.task(out["added"][0]["id"])
        self.assertEqual(new["parent_id"], self.tid)
        self.assertIsNotNone(new["group_id"])
        self.assertEqual(self.task(self.tid)["group_id"], new["group_id"])
        self.assertIn("as a follow-up to “Decide the pricing page copy”", " ".join(self.log(new["id"])))
        actions.undo(self.core)
        self.assertEqual(self.task(new["id"])["state"], "letgo", "one Undo takes it back")

    def test_a_follow_up_needs_an_open_parent(self):
        tools.session_end(self.core, self.tid, "done", "Picked one.")
        with self.assertRaises(FuzzError) as e:
            tools.add_tasks(self.core, [{"ask": "x"}], parent_task_id=self.tid)
        self.assertEqual(e.exception.field, "parent_task_id")

    def test_save_a_file_in_the_tasks_folder(self):
        import os
        import tempfile
        with self.assertRaises(FuzzError) as e:
            tools.save_file(self.core, self.tid, "Options.md", text="# Options")
        self.assertIn("Fuzz folder", str(e.exception))
        root = tempfile.mkdtemp()
        self.addCleanup(__import__("shutil").rmtree, root, True)
        cfg = self.core.config
        cfg["output"] = {"folder": root}
        self.core.save_config(cfg)
        path = tools.save_file(self.core, self.tid, "Options.md", text="# Options")["path"]
        self.assertEqual(open(path).read(), "# Options")
        made = os.path.join(root, "made-elsewhere.csv")
        with open(made, "w") as f:
            f.write("a,b\n")
        copied = tools.save_file(self.core, self.tid, "Prices.csv", from_path=made)["path"]
        self.assertEqual(open(copied).read(), "a,b\n")
        names = sorted(x["name"] for x in outputs.listing(self.core, self.tid))
        self.assertEqual(names, ["Options.md", "Prices.csv"], "the card links to both")
        for kw, field in (({"name": "../x.md", "text": "x"}, "name"), ({"name": ".hidden", "text": "x"}, "name"),
                          ({"name": "x.md"}, "text"), ({"name": "x.md", "text": "a", "from_path": made}, "text"),
                          ({"name": "x.md", "from_path": "/no/such/file"}, "from_path")):
            with self.assertRaises(FuzzError, msg=kw) as e:
                tools.save_file(self.core, self.tid, **kw)
            self.assertEqual(e.exception.field, field)


class Deciding(CoreCase):
    """Slice 4: letting a task go and its due date, on the person's word."""

    def setUp(self):
        super().setUp()
        self.tid = tasks.capture(self.core, "Book the offsite venue")

    def log(self):
        return [x["text"] for x in tasks.events.task_log(self.core, self.tid)]

    def test_let_go_as_yours_with_undo_and_no_session_needed(self):
        out = tools.let_task_go(self.core, self.tid, "We're doing it remotely.")
        self.assertEqual(out["state"], "letgo")
        self.assertIn("You let this go, in Claude. We're doing it remotely.", self.log())
        actions.undo(self.core)
        self.assertEqual(self.task(self.tid)["state"], "triage")

    def test_set_and_clear_a_due_date_reorders_now_with_undo(self):
        other = tasks.capture(self.core, "Order the lunch")
        self.assertEqual(tools.whats_next(self.core)["task"]["id"], self.tid)
        out = tools.set_task_due(self.core, other, "2026-10-20T13:00:00Z")   # four hours away
        self.assertEqual(out["due"], timeres.label(self.core, {"type": "exact", "at": "2026-10-20T13:00:00Z"}))
        t = self.task(other)
        self.assertEqual((t["due"], t["deadline_level"]), ("2026-10-20T13:00:00Z", 2))
        self.assertIn("time_sensitive", t["variant_tags"])
        self.assertEqual(tools.whats_next(self.core)["task"]["id"], other, "a deadline comes first")
        tools.set_task_due(self.core, other, "")
        t = self.task(other)
        self.assertEqual((t["due"], t["deadline_level"]), (None, 0))
        self.assertNotIn("time_sensitive", t["variant_tags"])
        actions.undo(self.core)
        self.assertEqual(self.task(other)["due"], "2026-10-20T13:00:00Z", "Undo puts the date back")

    def test_a_bare_date_is_5pm_your_time(self):
        cfg = self.core.config
        cfg["tz"] = "America/Los_Angeles"
        self.core.save_config(cfg)
        tools.set_task_due(self.core, self.tid, "2026-10-23")
        self.assertEqual(self.task(self.tid)["due"], "2026-10-24T00:00:00Z")
        with self.assertRaises(FuzzError) as e:
            tools.set_task_due(self.core, self.tid, "Friday")
        self.assertEqual(e.exception.field, "due")

    def test_not_while_fuzz_works_on_it_nor_on_a_closed_task(self):
        tasks.assign(self.core, self.tid)
        scheduler.claim_next(self.core)
        for fn, args in ((tools.let_task_go, ()), (tools.set_task_due, ("2026-10-23",))):
            with self.assertRaises(FuzzError) as e:
                fn(self.core, self.tid, *args)
            self.assertEqual(e.exception.status, 409)
        self.assertEqual(self.task(self.tid)["state"], "working")
        done = tasks.capture(self.core, "Old thing")
        tasks.done(self.core, done)
        with self.assertRaises(FuzzError):
            tools.let_task_go(self.core, done)


def json_text(x):
    import json
    return json.dumps(x)


if __name__ == "__main__":
    unittest.main()
