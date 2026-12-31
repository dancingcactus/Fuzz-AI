"""What you type on Fuzz's own questions that are no card in the core, and putting off his first permission questions."""
import unittest
from unittest import mock

from fuzz import answers, cards, connectors, onboarding
from fuzz.db import FuzzError
import test_onboarding
from helpers import CoreCase


class Aside(CoreCase):
    def test_kept_and_read_with_the_other_notes(self):
        answers.aside(self.core, "When do you work?", "Weekdays", " I start late on Mondays ")
        n = answers.notes_on_cards(self.core)[0]
        self.assertEqual((n["asked"], n["answered"], n["note"]), ("When do you work?", "Weekdays", "I start late on Mondays"))

    def test_nothing_typed_is_refused(self):
        with self.assertRaises(FuzzError):
            answers.aside(self.core, "When do you work?", "Weekdays", "  ")


class PutOff(CoreCase):
    def setUp(self):
        super().setUp()
        cfg = self.core.config
        cfg["engine"] = {"client": "claude-code", "model": None}
        self.core.save_config(cfg)
        run = mock.patch("fuzz.engine.run_now")
        self.run_now = run.start()
        self.addCleanup(run.stop)
        connectors._save(self.core, {"claude-code": test_onboarding.Kickoff.FOUND})
        tid = self.tid = onboarding.kickoff(self.core)["kickoff_task"]
        onboarding.start_kickoff(self.core, tid, next(c for c in cards.open_cards(self.core, tid) if c["kind"] == "task"))
        onboarding.after_discovery(self.core, tid)

    def test_reading_starts_with_what_you_allowed(self):
        from fuzz import actions
        first, second = [c for c in cards.open_cards(self.core, self.tid) if c["kind"] == "permission"]
        actions.answer_card(self.core, first["id"], "always_allow")
        self.run_now.assert_not_called()
        actions.answer_card(self.core, second["id"], "later")
        self.run_now.assert_called_once()
        self.assertTrue(cards.get(self.core, second["id"])["payload"]["hold_until"])

    def test_nothing_allowed_reads_nothing(self):
        from fuzz import actions
        for c in [c for c in cards.open_cards(self.core, self.tid) if c["kind"] == "permission"]:
            actions.answer_card(self.core, c["id"], "later")
        self.run_now.assert_not_called()


if __name__ == "__main__":
    unittest.main()
