"""Who you are, learned from your connectors (me.py): whoami asks for a missing Slack ID or email, submit_me adds
it when the profile is plainly you, and the replies Fuzz couldn't tell were yours close their tasks."""

import unittest
from datetime import timedelta

from helpers import CoreCase

from fuzz import answers, config, events, me, tasks, tools
from fuzz.db import FuzzError

YOU = {"name": "Justin Grover", "slack_id": "U0ME"}
JENELLE = {"name": "Jenelle Coberly", "email": "jenelle@acme.example", "slack_id": "U0JEN"}


class LearnMe(CoreCase):
    def setUp(self):
        super().setUp()
        # the state the bug was found in: a name, no Slack ID
        self.core.update_config(lambda cfg: config.update_me(cfg, replace={"slack_ids": []}))

    def dm(self, sid, ts, frm, quote, **extra):
        return dict({"source": "slack", "source_id": f"D1:{sid}", "version": sid, "anchor": "slack:D1:100.1",
                     "ts": ts, "from": frm, "quote": quote, "candidates": []}, **extra)

    def check_in(self):
        """Jenelle asks, and a later run brings your Slack reply that answers it."""
        tools.submit_signals(self.core, [self.dm("100.1", "2026-10-20T08:00:00Z", JENELLE,
                                                 "Welcome to the end of week one! How are you doing?",
                                                 candidates=[{"ask": "Reply to Jenelle's check-in"}])])
        tools.submit_signals(self.core, [self.dm("100.2", "2026-10-20T08:40:00Z", YOU,
                                                 "Doing well, just finished compliance training.", answers=True)])
        [t] = [t for t in tasks.list_tasks(self.core) if "Jenelle" in t["title"]]
        return t["id"]

    def whoami(self):
        return tools.whoami(self.core, "extractor")

    def test_your_slack_reply_does_not_count_without_your_slack_id(self):
        self.assertEqual(self.task(self.check_in())["state"], "triage")

    def test_whoami_asks_for_what_is_missing_once_a_day(self):
        self.assertEqual(self.whoami()["me_wanted"], ["slack_id"])
        self.assertNotIn("me_wanted", self.whoami())
        self.clock.t += timedelta(days=1, minutes=1)
        self.assertEqual(self.whoami()["me_wanted"], ["slack_id"])
        self.assertNotIn("me_wanted", tools.whoami(self.core, "executor"))

    def test_nothing_is_asked_once_fuzz_knows_you(self):
        self.core.update_config(lambda cfg: config.update_me(cfg, add={"slack_ids": ["U0ME"]}))
        self.assertNotIn("me_wanted", self.whoami())

    def test_your_profile_is_added_and_your_reply_closes_the_task(self):
        tid = self.check_in()
        out = tools.submit_me(self.core, [dict(YOU, source="slack", email="justin@acme.example")])
        self.assertEqual(out["added"], {"names": ["Justin Grover"], "slack_ids": ["U0ME"]})
        self.assertEqual(out["closed"], [tid])
        self.assertEqual(self.core.config["me"]["slack_ids"], ["U0ME"])
        self.assertEqual(self.task(tid)["state"], "done")
        self.assertFalse([c for c in self.open_cards() if c["task_id"] == tid])
        log = events.task_log(self.core, tid, 1)[0]["text"]
        self.assertIn("You answered in Slack", log)
        self.assertIn("knows that account is yours", log)

    def test_your_next_reply_closes_its_task_as_it_comes_in(self):
        tools.submit_me(self.core, [dict(YOU, source="slack")])
        self.assertEqual(self.task(self.check_in())["state"], "done")

    def test_someone_elses_profile_is_not_added(self):
        tid = self.check_in()
        out = tools.submit_me(self.core, [{"source": "slack", "name": "Shared Bot", "slack_id": "U0BOT"}])
        self.assertEqual(out["added"], {})
        self.assertIn("Shared Bot", out["not_added"])
        self.assertEqual(self.core.config["me"]["slack_ids"], [])
        self.assertEqual(self.task(tid)["state"], "triage")

    def test_a_task_you_touched_since_the_reply_stays_as_you_left_it(self):
        tid = self.check_in()
        answers.answer(self.core, self.card_for(tid, "task")["id"], "park")
        tools.submit_me(self.core, [dict(YOU, source="slack")])
        self.assertEqual(self.task(tid)["state"], "parked")

    def test_a_task_asked_again_after_your_reply_stays_open(self):
        tid = self.check_in()
        tools.submit_signals(self.core, [self.dm("100.3", "2026-10-20T09:00:00Z", JENELLE,
                                                 "Did you get an onboarding plan?")])
        tools.submit_me(self.core, [dict(YOU, source="slack")])
        self.assertEqual(self.task(tid)["state"], "triage")

    def test_adding_your_slack_id_by_hand_rechecks_too(self):
        tid = self.check_in()
        self.core.update_config(lambda cfg: config.update_me(cfg, add={"slack_ids": ["U0ME"]}))
        self.assertEqual(me.recheck(self.core, "human"), [tid])
        self.assertEqual(self.task(tid)["state"], "done")

    def test_cant_read_asks_again_tomorrow(self):
        self.assertEqual(self.whoami()["me_wanted"], ["slack_id"])
        self.assertEqual(tools.submit_me(self.core, cant_read="No Slack profile tool"), {"added": {}, "closed": []})
        self.assertNotIn("me_wanted", self.whoami())

    def test_a_profile_needs_an_id(self):
        with self.assertRaises(FuzzError) as e:
            tools.submit_me(self.core, [{"source": "slack", "name": "Justin Grover"}])
        self.assertEqual(e.exception.field, "profiles[0]")
        with self.assertRaises(FuzzError) as e:
            tools.submit_me(self.core, [{"source": "teams", "slack_id": "U0ME"}])
        self.assertEqual(e.exception.field, "profiles[0].source")


if __name__ == "__main__":
    unittest.main()
