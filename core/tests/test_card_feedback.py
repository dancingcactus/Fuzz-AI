"""What you say is wrong with a card: kept in the store's folder with its context, listed and closed by the CLI."""

import contextlib
import io
import json
import os
import stat
from unittest import mock

from test_http import Server

from fuzz import card_feedback, cli
from fuzz.db import FuzzError


class CardFeedback(Server):
    def card(self, text="Plan the offsite agenda"):
        self.req("POST", "/tasks", {"text": text})
        return self.req("GET", "/cards")[1]["cards"][0]

    def test_saves_the_card_with_its_context(self):
        c = self.card()
        before = self.core.one("SELECT COUNT(*) n FROM events")["n"]
        status, s = self.req("POST", "/card-feedback", {"text": " Wrong title ", "card_id": c["id"],
                                                        "task_id": c["task"]["id"], "page": {"route": "#/triage"}})
        self.assertEqual(status, 200)
        self.assertEqual((s["id"], s["status"], s["text"], s["card_kind"]), (1, "open", "Wrong title", c["kind"]))
        rec = card_feedback.get(self.core, 1)
        ctx = rec["context"]
        self.assertEqual(rec["page"], {"route": "#/triage"})
        self.assertEqual(ctx["card"]["id"], c["id"])
        self.assertEqual(ctx["card_as_sent"]["prompt"], c["prompt"])
        t = ctx["tasks"][0]
        self.assertEqual(t["row"]["id"], c["task"]["id"])
        self.assertTrue(t["events"] and t["as_sent"]["log"])
        self.assertEqual(ctx["queue"]["cards"][0]["id"], c["id"])
        self.assertNotIn('"error"', json.dumps(ctx))
        self.assertEqual(self.core.one("SELECT COUNT(*) n FROM events")["n"], before)   # outside the event log

    def test_only_you_can_read_it(self):
        self.req("POST", "/card-feedback", {"text": "x"})
        path = card_feedback._path(self.core, 1)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(self.home, "feedback")).st_mode), 0o700)
        self.assertEqual(self.req("POST", "/card-feedback", {"text": "x"}, token=False)[0], 401)
        self.assertEqual(self.req("GET", "/feedback/u1/0001.json", token=False)[0], 404)
        self.assertEqual(card_feedback.listing(self.make_core(2)), [])

    def test_another_users_card_is_not_copied(self):
        c = self.card()
        ctx = card_feedback.context(self.make_core(2), c["id"], c["task"]["id"])
        self.assertNotIn("card", ctx)
        self.assertNotIn("tasks", ctx)

    def test_refuses_no_words_and_bad_ids_but_not_a_missing_card(self):
        for body in ({}, {"text": "  "}, {"text": "x", "card_id": "7"}, {"text": "x", "page": []}):
            self.assertEqual(self.req("POST", "/card-feedback", body)[0], 400)
        self.assertEqual(self.req("POST", "/card-feedback", {"text": "x", "card_id": 999, "task_id": 999})[0], 200)

    def test_a_part_that_breaks_does_not_lose_the_rest(self):
        c = self.card()
        with mock.patch("fuzz.cards.view", side_effect=RuntimeError("boom")):
            ctx = card_feedback.context(self.core, c["id"], c["task"]["id"])
        self.assertEqual(ctx["card_as_sent"], {"error": "RuntimeError: boom"})
        self.assertEqual(ctx["card"]["id"], c["id"])

    def test_the_runs_behind_it_come_with_their_transcript(self):
        c = self.card()
        self.core.q("INSERT INTO runs (id, user_id, role, started_at) VALUES (5, 1, 'executor', ?)",
                    (self.core.now_iso(),))
        self.core.q("UPDATE events SET run_id=5 WHERE task_id=?", (c["task"]["id"],))
        os.makedirs(os.path.join(self.home, "runs", "5"))
        with open(os.path.join(self.home, "runs", "5", "transcript.log"), "w") as f:
            f.write("a" * card_feedback.LOG_TAIL + "the end")
        runs = card_feedback.context(self.core, c["id"])["runs"]
        self.assertEqual([r["id"] for r in runs], [5])
        self.assertTrue(runs[0]["transcript_end"].endswith("the end"))
        self.assertEqual(len(runs[0]["transcript_end"]), card_feedback.LOG_TAIL)

    def cli(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["--home", self.home, "feedback", *args])
        return json.loads(out.getvalue())

    def test_the_cli_lists_shows_and_closes(self):
        for t in ("one", "two"):
            card_feedback.save(self.core, t)
        self.assertEqual([r["text"] for r in self.cli()], ["one", "two"])
        self.assertEqual(self.cli("show", "2")["text"], "two")
        self.assertEqual(self.cli("done", "1", "--note", "fixed")["status"], "done")
        self.assertEqual([r["id"] for r in self.cli()], [2])
        self.assertEqual([r["note"] for r in self.cli("--all")], ["fixed", None])
        with self.assertRaises(FuzzError):
            card_feedback.get(self.core, 9)

    def test_closed_ones_go_after_a_while_and_open_ones_stay(self):
        for t in ("closed", "open"):
            card_feedback.save(self.core, t)
        card_feedback.done(self.core, 1)
        self.clock.advance(days=card_feedback.KEEP_DAYS + 1)
        self.assertEqual(card_feedback.save(self.core, "new")["id"], 3)
        self.assertEqual([r["text"] for r in card_feedback.listing(self.core, all=True)], ["open", "new"])


del Server   # test_http runs its own
