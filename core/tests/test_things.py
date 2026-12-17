"""Things for someone (docs/one-on-ones.md): to discuss as its own record, owing and waiting as tasks with
person_id, the person's page and Your 1:1s, New task's "for Dana:", Save for Dana on a card, the Urgent label,
Undo and replay, and the people/<Name>.md file."""

import os

from helpers import CoreCase
from test_http import Server

from fuzz import actions, cards, events, states, tasks, things, tools
from fuzz.db import FuzzError

DANA = {"name": "Dana Lee", "email": "dana@acme.example"}


class Things(CoreCase):
    def setUp(self):
        super().setUp()
        cfg = self.core.config
        cfg["output"] = {"folder": os.path.join(self.home, "out")}
        self.core.save_config(cfg)
        self.dana = things.resolve(self.core, DANA)

    def weekly(self, when="2026-10-22T14:00:00Z"):
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": when, "every": "every Thursday"}])

    def titles(self, rows):
        return [r["title"] for r in rows]

    # ---- people and 1:1s
    def test_a_first_name_finds_the_person_you_already_have(self):
        self.assertEqual(things.resolve(self.core, "Dana"), self.dana)
        self.assertEqual(things.resolve(self.core, "dana@acme.example"), self.dana)

    def test_you_cant_have_things_for_yourself(self):
        with self.assertRaises(FuzzError):
            things.resolve(self.core, "Justin")

    def test_without_a_1on1_it_is_next_time_you_talk(self):
        self.assertEqual(things.talk(self.core, self.dana), "next time you talk")
        self.weekly()
        self.assertEqual(things.talk(self.core, self.dana), "Thursday’s 1:1")
        self.assertEqual(things.page(self.core, self.dana)["one_on_one"]["label"], "Thursday at 2")

    # ---- adding
    def test_for_dana_goes_on_her_page_not_into_the_queue(self):
        self.weekly()
        r = things.capture(self.core, "for Dana: reorg timeline, when do teams hear?")
        self.assertEqual(r["kind"], "discuss")
        self.assertEqual(r["said"], "That’s to discuss with Dana, so it’s on Dana’s page for Thursday, not in your queue.")
        self.assertEqual(tasks.list_tasks(self.core), [])
        self.assertEqual(self.titles(things.page(self.core, self.dana)["discuss"]), ["reorg timeline, when do teams hear?"])

    def test_i_owe_and_waiting_on_make_linked_tasks(self):
        a = things.capture(self.core, "I owe Dana: the Q1 risks doc")
        b = things.capture(self.core, "waiting on Dana: sign-off on the Northwind budget")
        self.assertEqual(tasks.get(self.core, a["task_id"])["state"], "triage")
        self.assertEqual(tasks.get(self.core, b["task_id"])["state"], "waiting")
        pg = things.page(self.core, self.dana)
        self.assertEqual(self.titles(pg["owe"]), ["the Q1 risks doc"])
        self.assertEqual(self.titles(pg["waiting"]), ["sign-off on the Northwind budget"])

    def test_an_ordinary_line_isnt_a_thing(self):
        self.assertIsNone(things.capture(self.core, "Write the launch note"))
        self.assertIsNone(things.parse("Ask about lunch: tomorrow"))

    def test_save_for_dana_closes_the_card_and_undo_reopens_it(self):
        self.weekly()
        tid = tasks.capture(self.core, "Ask Dana about the conference budget for March")
        card = self.card_for(tid, "task")
        out, _ = actions.task_action(self.core, tid, "save_for", {"person": self.dana})
        t = tasks.get(self.core, tid)
        self.assertEqual((t["state"], t["reason"], t["person_id"]), ("letgo", "Saved for Dana", self.dana))
        self.assertNotIn(card["id"], [c["id"] for c, _ in cards.queue(self.core)])
        disc = things.page(self.core, self.dana)["discuss"]
        self.assertEqual([(d["title"], d["task_id"]) for d in disc], [("Ask Dana about the conference budget for March", tid)])
        self.assertEqual(things.said_saved(self.core, self.dana),
                         "Saved for Dana, for Thursday’s 1:1. I’ll bring it up that morning.")
        actions.undo(self.core)
        self.assertEqual(tasks.get(self.core, tid)["state"], "triage")
        self.assertEqual(things.page(self.core, self.dana)["discuss"], [])

    # ---- one line, then the details; priority
    def test_tick_covers_it_and_undo_unticks(self):
        aid, _ = things.add(self.core, self.dana, "Conference budget")
        things.tick(self.core, aid)
        pg = things.page(self.core, self.dana)
        self.assertEqual(pg["discuss"], [])
        self.assertEqual([i["title"] for g in pg["history"] for i in g["items"]], ["Conference budget"])
        actions.undo(self.core)
        self.assertEqual(self.titles(things.page(self.core, self.dana)["discuss"]), ["Conference budget"])

    def test_your_order_wins_and_urgent_sits_on_top(self):
        self.weekly()
        a, _ = things.add(self.core, self.dana, "A")
        b, _ = things.add(self.core, self.dana, "B")
        c, _ = things.add(self.core, self.dana, "C")
        things.move(self.core, c, 0)
        self.assertEqual(self.titles(things.page(self.core, self.dana)["discuss"]), ["C", "A", "B"])
        things.set_urgent(self.core, b, True)
        disc = things.page(self.core, self.dana)["discuss"]
        self.assertEqual(self.titles(disc), ["B", "C", "A"])
        self.assertTrue(disc[0]["urgent"])
        things.set_urgent(self.core, b, False)   # taking it off leaves it where it is
        self.assertEqual(self.titles(things.page(self.core, self.dana)["discuss"]), ["B", "C", "A"])

    def test_due_before_the_1on1_after_next_is_urgent_and_fuzz_says_why(self):
        self.weekly()
        things.add(self.core, self.dana, "Plain")
        tid = tasks.capture(self.core, "Headcount form", due="2026-10-21")
        things.save_task(self.core, tid, self.dana)
        disc = things.page(self.core, self.dana)["discuss"]
        self.assertEqual(self.titles(disc), ["Headcount form", "Plain"])
        self.assertTrue(disc[0]["urgent"])
        self.assertEqual(disc[0]["sub"], "Moved up: due before your next one")

    def test_a_thing_can_become_a_task_you_owe_or_wait_on(self):
        aid, _ = things.add(self.core, self.dana, "Northwind recap")
        tid = things.to_task(self.core, aid, "owe")
        pg = things.page(self.core, self.dana)
        self.assertEqual((pg["discuss"], self.titles(pg["owe"])), ([], ["Northwind recap"]))
        self.assertEqual(tasks.get(self.core, tid)["person_id"], self.dana)

    # ---- where it lives
    def test_your_1on1s_lists_next_1on1_first_and_no_1on1_last(self):
        self.weekly()
        things.capture(self.core, "for Jo Park: is a staff role worth it?")
        things.add(self.core, self.dana, "Hiring plan")
        rows = things.people_with_things(self.core)
        self.assertEqual([r["person"]["name"] for r in rows], ["Dana Lee", "Jo Park"])
        self.assertEqual(rows[0]["counts"], "1 to discuss")

    def test_the_file_says_fuzz_writes_it(self):
        things.add(self.core, self.dana, "Hiring plan")
        path = things.file_path(self.core, "Dana Lee")
        self.assertTrue(path.endswith(os.path.join("out", "people", "Dana Lee.md")))
        body = open(path).read()
        self.assertIn("Fuzz writes this file", body)
        self.assertIn("1. [ ] Hiring plan", body)

    def test_replay_lands_on_the_same_tables(self):
        aid, _ = things.add(self.core, self.dana, "A")
        things.add(self.core, self.dana, "B")
        things.move(self.core, aid, 1)
        things.capture(self.core, "I owe Dana: the doc")
        self.assertEqual(events.check_replay(self.core), [])

    def test_the_calendar_read_reports_1on1s(self):
        out = tools.report_calendar(self.core, [], None, [{"person": DANA, "next_start": "2026-10-22T14:00:00Z"}])
        self.assertEqual(out["one_on_ones"], 1)
        self.assertIsNotNone(things.one_on_one(self.core, self.dana))


class ThingsHTTP(Server):
    def test_page_add_and_tick(self):
        s, r = self.req("POST", "/things", {"text": "for Dana Lee: hiring plan"})
        self.assertEqual(s, 201)
        pid = r["person"]["id"]
        s, pg = self.req("GET", f"/people/{pid}/things")
        self.assertEqual([d["title"] for d in pg["discuss"]], ["hiring plan"])
        s, pg = self.req("POST", f"/people/{pid}/things", {"title": "conference budget"})
        self.assertEqual(s, 201)
        s, pg = self.req("POST", f"/things/{pg['discuss'][0]['id']}/tick", {})
        self.assertEqual([d["title"] for d in pg["discuss"]], ["conference budget"])
        s, lst = self.req("GET", "/people/things")
        self.assertEqual(lst["people"][0]["person"]["name"], "Dana Lee")
        s, r = self.req("POST", "/things", {"text": "just a task"})
        self.assertEqual(s, 422)


class NewTaskPlus(CoreCase):
    def test_a_task_for_someone_goes_on_their_page(self):
        tid = tasks.capture(self.core, "Send the Q1 risks doc")
        people = [{"name": "Dana Lee", "role": "for"}]
        tasks.add_refs(self.core, tid, people=people)
        actions.link_first_for(self.core, tid, people)
        pid = tasks.get(self.core, tid)["person_id"]
        self.assertEqual([t["title"] for t in things.page(self.core, pid)["owe"]], ["Send the Q1 risks doc"])

    def test_about_someone_doesnt(self):
        tid = tasks.capture(self.core, "Read Dana's memo")
        people = [{"name": "Dana Lee", "role": "about"}]
        tasks.add_refs(self.core, tid, people=people)
        actions.link_first_for(self.core, tid, people)
        self.assertIsNone(tasks.get(self.core, tid)["person_id"])


class BeforeTheOneOnOne(CoreCase):
    """The morning of a 1:1: one card with what's between you (docs/one-on-ones.md, 5)."""

    def setUp(self):
        super().setUp()
        self.dana = things.resolve(self.core, DANA)
        # the clock starts Tuesday 20 October, 9:00 UTC: Dana's 1:1 is today at 2
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-20T14:00:00Z", "every": "every Tuesday"}])

    def kinds(self):
        return [c["kind"] for c, _ in cards.queue(self.core)]

    def test_nothing_open_no_card(self):
        self.assertEqual(things.raise_before_cards(self.core), [])

    def test_one_card_on_the_day_with_everything_between_you(self):
        things.add(self.core, self.dana, "Hiring plan")
        things.capture(self.core, "I owe Dana: the Q1 risks doc")
        [cid] = things.raise_before_cards(self.core)
        self.assertEqual(things.raise_before_cards(self.core), [], "once per 1:1")
        c = cards.get(self.core, cid)
        self.assertEqual(c["prompt"], "Your 1:1 with Dana is at 2. Here’s what’s between you.")
        self.assertEqual(cards.queue(self.core)[0][0]["id"], cid, "it comes first")
        v = things.card_view(self.core, cards.view(self.core, c))
        self.assertEqual([d["title"] for d in v["payload"]["things"]["discuss"]], ["Hiring plan"])
        self.assertEqual([d["title"] for d in v["payload"]["things"]["owe"]], ["the Q1 risks doc"])

    def test_looks_good_puts_it_away_and_sends_nothing(self):
        things.add(self.core, self.dana, "Hiring plan")
        [cid] = things.raise_before_cards(self.core)
        actions.answer_card(self.core, cid, "looks_good")
        self.assertEqual(cards.get(self.core, cid)["status"], "answered")
        self.assertEqual(self.core.all("SELECT * FROM drafts"), [])
        actions.undo(self.core)
        self.assertEqual(cards.get(self.core, cid)["status"], "open")

    def test_not_now_goes_to_the_end_and_stays(self):
        things.add(self.core, self.dana, "Hiring plan")
        tasks.capture(self.core, "Something else")
        [cid] = things.raise_before_cards(self.core)
        actions.answer_card(self.core, cid, "not_now")
        self.assertEqual(cards.get(self.core, cid)["status"], "open")
        self.assertEqual(cards.queue(self.core)[-1][0]["id"], cid)

    def test_once_it_starts_the_card_goes(self):
        things.add(self.core, self.dana, "Hiring plan")
        [cid] = things.raise_before_cards(self.core)
        self.clock.advance(hours=5, minutes=1)
        things.raise_before_cards(self.core)
        self.assertEqual(cards.get(self.core, cid)["status"], "expired")

    def test_another_day_no_card(self):
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-22T14:00:00Z"}])
        things.add(self.core, self.dana, "Hiring plan")
        self.assertEqual(things.raise_before_cards(self.core), [])


class AfterTheOneOnOne(CoreCase):
    """After a 1:1: Fuzz asks once to read transcripts, the executor reads one, and the follow-up card goes down
    the things with Fuzz's answers filled in (docs/one-on-ones.md, 6)."""

    def setUp(self):
        super().setUp()
        self.dana = things.resolve(self.core, DANA)
        # Tuesday 20 October, 9:00 UTC: Dana's 1:1 is today at 2, until 2:30
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-20T14:00:00Z",
                                               "next_end": "2026-10-20T14:30:00Z", "every": "every Tuesday"}])
        self.hiring, _ = things.add(self.core, self.dana, "Hiring plan")
        self.budget, _ = things.add(self.core, self.dana, "Conference budget")
        self.reorg, _ = things.add(self.core, self.dana, "Reorg timeline")
        self.owe = things.capture(self.core, "I owe Dana: the Q1 risks doc")["task_id"]

    def cards_of(self, kind):
        return [c for c, _ in cards.queue(self.core) if c["kind"] == kind]

    def end_meeting(self, tick_hiring=True):
        self.clock.advance(hours=5, minutes=10)   # 2:10, in the meeting
        actions.tick(self.core)
        if tick_hiring:
            things.tick(self.core, self.hiring)
        self.clock.advance(minutes=25)   # 2:35, it ended
        actions.tick(self.core)

    def item(self, aid):
        return self.core.one("SELECT * FROM agenda_items WHERE id=?", (aid,))

    def test_nothing_before_it_ends(self):
        self.clock.advance(hours=5, minutes=10)
        actions.tick(self.core)
        self.assertEqual(self.cards_of("one_on_one_ask"), [])

    def test_once_it_ends_fuzz_asks_to_read_transcripts(self):
        self.end_meeting()
        [c] = self.cards_of("one_on_one_ask")
        self.assertEqual(c["prompt"], "Can I read the transcripts of your 1:1s?")
        self.assertEqual(c["reason"], "1:1 · Dana Lee · ended 2:30")
        actions.tick(self.core)
        self.assertEqual(len(self.cards_of("one_on_one_ask")), 1, "asked once")

    def test_yes_for_my_1on1s_and_the_executor_reads_it(self):
        self.end_meeting()
        [c] = self.cards_of("one_on_one_ask")
        actions.answer_card(self.core, c["id"], "yes_all")
        [r] = tools.whoami(self.core, "executor")["one_on_one_transcripts"]
        self.assertEqual(r["person"]["name"], "Dana Lee")
        refs = {t["title"]: t["ref"] for t in r["things"]}
        self.assertEqual(set(refs), {"Hiring plan", "Conference budget", "Reorg timeline", "the Q1 risks doc"})
        self.assertTrue(next(t for t in r["things"] if t["title"] == "Hiring plan")["ticked"])
        out = tools.report_one_on_one(self.core, self.dana, r["start"], [
            {"ref": refs["Hiring plan"], "outcome": "covered", "line": "Sending the form with the new dates.", "at": "3:10"},
            {"ref": refs["Conference budget"], "outcome": "covered", "line": "It’s in budget.", "at": "9:45",
             "link": "https://meet.example/rec#t=585"},
            {"ref": refs["Reorg timeline"], "outcome": "covered", "line": "Teams hear in January.", "unsure": True},
        ], transcript_link="https://docs.example/t")
        f = cards.get(self.core, out["card_id"])
        self.assertEqual(f["kind"], "one_on_one_followup")
        self.assertEqual(f["prompt"], "How it went with Dana")
        self.assertTrue(f["reason"].endswith("· from the Meet transcript and your ticks"))
        rows = {r["title"]: r for r in f["payload"]["rows"]}
        self.assertEqual(rows["Hiring plan"]["pick"], "covered")
        self.assertEqual(rows["Hiring plan"]["line"], "You ticked it. I heard: Sending the form with the new dates.")
        self.assertEqual(rows["Conference budget"]["pick"], "covered")
        self.assertEqual(rows["Reorg timeline"]["pick"], "next", "unsure: it stays at Next time")
        self.assertEqual(rows["the Q1 risks doc"]["line"], "Not mentioned.")
        self.assertNotIn("one_on_one_transcripts", tools.whoami(self.core, "executor"), "read once")
        # Looks right, with one changed: the reorg timeline is waiting on Dana
        actions.answer_card(self.core, f["id"], "looks_right", {"picks": {rows["Reorg timeline"]["ref"]: "wait"}})
        self.assertEqual(self.item(self.budget)["state"], "covered")
        self.assertEqual(self.item(self.budget)["closed_note"], "It’s in budget.")
        self.assertEqual(self.item(self.budget)["closed_link"], "https://meet.example/rec#t=585")
        self.assertEqual(self.item(self.hiring)["closed_note"], "You ticked it. I heard: Sending the form with the new dates.")
        self.assertEqual(self.item(self.reorg)["state"], "tasked")
        self.assertEqual(tasks.get(self.core, self.item(self.reorg)["task_id"])["state"], "waiting")
        self.assertIn(tasks.get(self.core, self.owe)["state"], states.LIVE, "Next time: still yours")
        self.assertEqual(self.core.all("SELECT * FROM drafts"), [], "nothing goes to Dana")
        # one Undo puts it all back
        actions.undo(self.core)
        self.assertEqual(self.item(self.budget)["state"], "open")
        self.assertEqual(self.item(self.reorg)["state"], "open")
        self.assertEqual(cards.get(self.core, f["id"])["status"], "open")
        self.assertEqual(events.check_replay(self.core), [])

    def test_not_now_on_the_ask_follows_up_from_your_ticks(self):
        self.end_meeting()
        [c] = self.cards_of("one_on_one_ask")
        actions.answer_card(self.core, c["id"], "not_now")
        [f] = self.cards_of("one_on_one_followup")
        self.assertTrue(f["payload"]["blank"])
        self.assertEqual(f["payload"]["why"], "Without the transcript I only know what you ticked.")
        rows = {r["title"]: r for r in f["payload"]["rows"]}
        self.assertEqual((rows["Hiring plan"]["pick"], rows["Hiring plan"]["line"]), ("covered", "You ticked it."))
        self.assertIsNone(rows["Conference budget"]["pick"], "you pick the rest")
        self.assertEqual(cards.queue(self.core)[0][0]["id"], f["id"], "it's the next card")
        # Save with nothing else picked: they stay, for next time
        actions.answer_card(self.core, f["id"], "looks_right", {"picks": {rows["Conference budget"]["ref"]: "covered"}})
        self.assertEqual(self.item(self.budget)["state"], "covered")
        self.assertEqual(self.item(self.reorg)["state"], "open")
        # the next one isn't asked about for a month: its follow-up comes from your ticks
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-27T14:00:00Z"}])
        self.clock.advance(days=7)
        actions.tick(self.core)
        self.assertEqual(self.cards_of("one_on_one_ask"), [])
        self.assertEqual(len(self.cards_of("one_on_one_followup")), 1)

    def test_just_this_one_asks_again_next_time(self):
        self.end_meeting()
        [c] = self.cards_of("one_on_one_ask")
        actions.answer_card(self.core, c["id"], "just_this")
        self.assertEqual(len(tools.whoami(self.core, "executor")["one_on_one_transcripts"]), 1)
        tools.report_one_on_one(self.core, self.dana, "2026-10-20T14:00:00Z", no_transcript="No transcript was saved")
        [f] = self.cards_of("one_on_one_followup")
        self.assertEqual(f["payload"]["why"], "No transcript was saved, so I only know what you ticked.")
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-27T14:00:00Z"}])
        self.clock.advance(days=7)
        actions.tick(self.core)
        self.assertEqual(len(self.cards_of("one_on_one_ask")), 1, "Just this one: asked again")

    def test_a_transcript_not_ready_within_a_day(self):
        self.end_meeting()
        [c] = self.cards_of("one_on_one_ask")
        actions.answer_card(self.core, c["id"], "yes_all")
        self.clock.advance(hours=25)
        actions.tick(self.core)
        [f] = self.cards_of("one_on_one_followup")
        self.assertEqual(f["payload"]["why"], "The transcript wasn’t ready within a day, so I only know what you ticked.")

    def test_with_a_yes_already_fuzz_just_reads(self):
        self.end_meeting()
        [c] = self.cards_of("one_on_one_ask")
        actions.answer_card(self.core, c["id"], "yes_all")
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-27T14:00:00Z"}])
        self.clock.advance(days=7)
        actions.tick(self.core)
        self.assertEqual(self.cards_of("one_on_one_ask"), [])
        [r] = tools.whoami(self.core, "executor")["one_on_one_transcripts"]
        self.assertEqual(r["start"], "2026-10-27T14:00:00Z")
        self.assertEqual(len(self.cards_of("one_on_one_followup")), 1, "last week's wasn't read within a day")

    def test_the_calendar_read_after_it_started_still_gets_a_follow_up(self):
        self.clock.advance(hours=5, minutes=10)   # in the meeting, the calendar is read: next week's
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-27T14:00:00Z"}])
        self.clock.advance(minutes=25)
        actions.tick(self.core)
        self.assertEqual(len(self.cards_of("one_on_one_ask")), 1)

    def test_not_now_on_the_follow_up_changes_nothing(self):
        self.end_meeting(tick_hiring=False)
        [c] = self.cards_of("one_on_one_ask")
        actions.answer_card(self.core, c["id"], "not_now")
        [f] = self.cards_of("one_on_one_followup")
        actions.answer_card(self.core, f["id"], "not_now")
        self.assertEqual([self.item(a)["state"] for a in (self.hiring, self.budget, self.reorg)], ["open"] * 3)
        self.assertEqual([self.item(a)["carried"] for a in (self.hiring, self.budget, self.reorg)], [None] * 3)

    def test_carried_three_times_asks_if_still_worth_raising(self):
        for week in range(3):
            if week:
                things.report_one_on_ones(self.core, [{"person": DANA, "next_start": ["", "2026-10-27T14:00:00Z", "2026-11-03T14:00:00Z"][week]}])
                self.clock.advance(days=7, minutes=-35)
            self.end_meeting(tick_hiring=False)
            for c in self.cards_of("one_on_one_ask"):
                actions.answer_card(self.core, c["id"], "not_now")
            [f] = self.cards_of("one_on_one_followup")
            actions.answer_card(self.core, f["id"], "looks_right")
        self.assertEqual(self.item(self.reorg)["carried"], 3)
        stale = self.cards_of("thing_stale")
        self.assertEqual(sorted(c["prompt"] for c in stale), ["Conference budget", "Hiring plan", "Reorg timeline"])
        s = next(c for c in stale if c["prompt"] == "Reorg timeline")
        self.assertEqual(s["reason"], "For Dana · to discuss since 20 October")
        actions.answer_card(self.core, s["id"], "let_go")
        self.assertEqual(self.item(self.reorg)["state"], "let_go")
        k = next(c for c in stale if c["prompt"] == "Hiring plan")
        actions.answer_card(self.core, k["id"], "keep")
        self.assertEqual((self.item(self.hiring)["state"], self.item(self.hiring)["carried"]), ("open", 0))
        self.assertEqual(events.check_replay(self.core), [])

    def test_settings_turns_reading_off_and_on(self):
        self.assertEqual(things.settings(self.core), {"read_transcripts": False})
        things.set_transcripts(self.core, True)
        self.end_meeting()
        self.assertEqual(self.cards_of("one_on_one_ask"), [], "on in Settings: no need to ask")
        self.assertEqual(len(tools.whoami(self.core, "executor")["one_on_one_transcripts"]), 1)
        things.set_transcripts(self.core, False)
        self.assertEqual(things.settings(self.core), {"read_transcripts": False})
        actions.undo(self.core)
        self.assertEqual(things.settings(self.core), {"read_transcripts": True})


class WatchingForDone(CoreCase):
    """Fuzz watches for a thing for someone being done, and asks before closing it; with no 1:1, he offers once
    to send them what's been waiting (docs/one-on-ones.md, 7)."""

    def setUp(self):
        super().setUp()
        self.dana = things.resolve(self.core, DANA)
        self.recap = things.capture(self.core, "I owe Dana: Send Dana the Northwind recap")["task_id"]
        self.reorg = things.capture(self.core, "waiting on Dana: Reorg timeline")["task_id"]
        self.budget, _ = things.add(self.core, self.dana, "Conference budget")

    def watch(self):
        return {w["person"]["name"]: w for w in tools.whoami(self.core, "executor").get("things_to_watch", [])}

    def item(self, aid):
        return self.core.one("SELECT * FROM agenda_items WHERE id=?", (aid,))

    def kinds(self, kind):
        return [c for c, _ in cards.queue(self.core) if c["kind"] == kind]

    def report(self, refs_seen):
        refs = {t["title"]: t["ref"] for t in self.watch()["Dana Lee"]["things"]}
        return tools.report_things_done(self.core, self.dana, [dict(ref=refs[t], **f) for t, f in refs_seen.items()])

    def test_fuzz_asks_the_executor_to_look_once_a_day(self):
        w = self.watch()["Dana Lee"]
        self.assertEqual({t["kind"] for t in w["things"]}, {"discuss", "owe", "wait"})
        tools.report_things_done(self.core, self.dana, [])
        self.assertNotIn("Dana Lee", self.watch(), "looked today")
        self.clock.advance(days=1, minutes=1)
        self.assertIn("Dana Lee", self.watch())

    def test_looks_done_closes_nothing_until_you_say(self):
        out = self.report({"Send Dana the Northwind recap": {"seen": "You sent it in Slack on Monday at 4:10.", "where": "slack",
                                                             "link": "https://slack.example/m/1", "link_title": "Slack message"},
                           "Reorg timeline": {"seen": "Dana replied by email this morning: teams hear on 11 January.", "where": "email",
                                              "link": "https://mail.example/2", "link_title": "Email from Dana"}})
        c = cards.get(self.core, out["card_id"])
        self.assertEqual((c["prompt"], c["reason"]), ("Looks done with Dana", "For Dana · seen in Slack and email"))
        self.assertEqual(tasks.get(self.core, self.recap)["state"] in ("done",), False, "nothing closed yet")
        self.assertNotIn("Dana Lee", self.watch(), "one card at a time")
        actions.answer_card(self.core, c["id"], "looks_right")
        self.assertEqual(tasks.get(self.core, self.recap)["state"], "done")
        self.assertEqual(tasks.get(self.core, self.reorg)["state"], "done")
        actions.undo(self.core)
        self.assertNotEqual(tasks.get(self.core, self.recap)["state"], "done")
        self.assertEqual(cards.get(self.core, c["id"])["status"], "open")
        self.assertEqual(events.check_replay(self.core), [])

    def test_a_thing_to_discuss_closes_with_where_it_was_seen(self):
        out = self.report({"Conference budget": {"seen": "Dana said it’s in budget in #team on Tuesday.", "where": "slack",
                                                 "link": "https://slack.example/m/9"}})
        actions.answer_card(self.core, out["card_id"], "looks_right")
        it = self.item(self.budget)
        self.assertEqual((it["state"], it["closed_note"], it["closed_link"]),
                         ("covered", "Dana said it’s in budget in #team on Tuesday.", "https://slack.example/m/9"))

    def test_not_yet_on_a_line_and_it_isnt_brought_back_for_two_weeks(self):
        f = {"Send Dana the Northwind recap": {"seen": "You sent a draft.", "link": "https://slack.example/m/1"},
             "Reorg timeline": {"seen": "Dana replied.", "link": "https://mail.example/2"}}
        out = self.report(f)
        c = cards.get(self.core, out["card_id"])
        ref = next(r["ref"] for r in c["payload"]["rows"] if r["title"] == "Send Dana the Northwind recap")
        actions.answer_card(self.core, c["id"], "looks_right", {"picks": {ref: "not_yet"}})
        self.assertNotEqual(tasks.get(self.core, self.recap)["state"], "done")
        self.assertEqual(tasks.get(self.core, self.reorg)["state"], "done")
        self.clock.advance(days=2)
        again = self.report({"Send Dana the Northwind recap": f["Send Dana the Northwind recap"]})
        self.assertIsNone(again["card_id"], "the same evidence, declined lately")

    def test_not_now_leaves_them_all_open(self):
        out = self.report({"Reorg timeline": {"seen": "Dana replied."}})
        actions.answer_card(self.core, out["card_id"], "not_now")
        self.assertEqual(tasks.get(self.core, self.reorg)["state"], "waiting")

    def test_with_a_1on1_being_followed_up_fuzz_doesnt_watch_them(self):
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-20T08:30:00Z"}])
        actions.tick(self.core)
        self.assertNotIn("Dana Lee", self.watch())

    # ---- no 1:1
    def test_no_1on1_and_three_to_discuss_offers_once_to_send_them(self):
        jo = things.resolve(self.core, {"name": "Jo Park", "email": "jo@acme.example"})
        for t in ("Is a staff role worth it next year?", "Her take on the reorg"):
            things.add(self.core, jo, t)
        self.assertEqual(things.raise_send_offers(self.core), [], "two isn't a pile")
        things.add(self.core, jo, "The promo doc")
        [cid] = things.raise_send_offers(self.core)
        c = cards.get(self.core, cid)
        self.assertEqual((c["prompt"], c["reason"]), ("Send Jo what’s been waiting?", "For Jo Park · no 1:1 on your calendar"))
        self.assertEqual(c["payload"]["said"], "You have three things for Jo, and no 1:1 to raise them in.")
        self.assertEqual(things.raise_send_offers(self.core), [], "only once")
        actions.answer_card(self.core, cid, "draft")
        [t] = [t for t in self.core.all("SELECT * FROM tasks") if t["title"] == "Send Jo Park what’s been waiting"]
        self.assertEqual(t["state"], "queued", "Fuzz drafts it; the draft waits for your OK")
        self.assertIn("- The promo doc", t["notes"])

    def test_one_that_waited_three_weeks_is_enough(self):
        jo = things.resolve(self.core, "Jo Park")
        things.add(self.core, jo, "Is a staff role worth it next year?")
        self.clock.advance(days=22)
        made = [cards.get(self.core, c) for c in things.raise_send_offers(self.core)]
        self.assertEqual(sorted(c["prompt"] for c in made), ["Send Dana what’s been waiting?", "Send Jo what’s been waiting?"])
        self.assertEqual(next(c for c in made if "Jo" in c["prompt"])["payload"]["said"],
                         "This has waited a few weeks for Jo, and there’s no 1:1 to raise it in.")

    def test_someone_with_a_1on1_gets_no_offer(self):
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-22T14:00:00Z"}])
        for t in ("A", "B", "C"):
            things.add(self.core, self.dana, t)
        self.assertEqual(things.raise_send_offers(self.core), [])


class DueBeforeTheTalk(CoreCase):
    """A thing to discuss that's due before the next 1:1, or with no 1:1 at all: one card ahead of the date
    (docs/one-on-ones.md, 4). The clock starts Tuesday 20 October, 9:00 UTC; Dana's 1:1 is Thursday at 2."""

    def setUp(self):
        super().setUp()
        self.dana = things.resolve(self.core, DANA)
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-22T14:00:00Z", "every": "every Thursday"}])
        self.form = tasks.capture(self.core, "Headcount form")
        tasks.update_brief(self.core, self.form, due="2026-10-21", actor="human")   # Wednesday
        self.hiring, _ = things.add(self.core, self.dana, "Q1 hiring plan slipped two weeks", task_id=self.form,
                                    link="https://slack.example/c/hiring", link_title="#hiring thread")

    def item(self, aid):
        return self.core.one("SELECT * FROM agenda_items WHERE id=?", (aid,))

    def test_one_card_ahead_of_the_date(self):
        [cid] = things.raise_due_cards(self.core)
        self.assertEqual(things.raise_due_cards(self.core), [], "once")
        c = cards.get(self.core, cid)
        p = c["payload"]
        self.assertEqual((c["prompt"], c["reason"]), ("Q1 hiring plan slipped two weeks", "For Dana · to discuss · from #hiring thread"))
        self.assertEqual(p["said"], "This is due tomorrow, and your 1:1 with Dana is Thursday.")
        self.assertEqual(p["body"], "Headcount form is due tomorrow. Waiting for Thursday would be too late.")
        self.assertEqual(cards.queue(self.core)[0][0]["id"], cid)
        self.assertEqual(events.check_replay(self.core), [])

    def test_no_card_when_the_1on1_comes_first_or_the_date_is_far(self):
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-20T16:00:00Z", "every": "every Tuesday"}])
        self.assertEqual(things.raise_due_cards(self.core), [], "the 1:1 is before the date")
        jo, _ = things.add(self.core, "Jo Park", "Conference talk", due="2026-10-30T17:00:00Z")
        self.assertEqual(things.raise_due_cards(self.core), [], "not yet: it's ten days off")
        self.clock.advance(days=8, hours=9)   # Wednesday evening
        [cid] = things.raise_due_cards(self.core)
        p = cards.get(self.core, cid)["payload"]
        self.assertEqual(p["said"], "This is due Friday, and you don’t have a 1:1 with Jo before then.")
        self.assertEqual(p["body"], "It’s due Friday. Waiting for next time you talk would be too late.")

    def test_message_dana_is_a_draft_and_the_thing_stays(self):
        [cid] = things.raise_due_cards(self.core)
        actions.answer_card(self.core, cid, "message")
        t = self.core.one("SELECT * FROM tasks WHERE title LIKE 'Message Dana%'")
        self.assertEqual(t["title"], "Message Dana about Q1 hiring plan slipped two weeks")
        self.assertIn("It waits for my OK", t["notes"])
        self.assertEqual(self.item(self.hiring)["state"], "open", "it stays to discuss")
        self.assertEqual(self.core.all("SELECT * FROM drafts"), [], "nothing sent")
        self.assertEqual(things.raise_due_cards(self.core), [], "asked once")
        actions.undo(self.core)
        self.assertEqual(cards.get(self.core, cid)["status"], "open")
        self.assertEqual(events.check_replay(self.core), [])

    def test_its_a_task_now(self):
        [cid] = things.raise_due_cards(self.core)
        actions.answer_card(self.core, cid, "task")
        it = self.item(self.hiring)
        self.assertEqual((it["state"], it["task_id"]), ("tasked", self.form), "the task it came from carries it")
        self.assertEqual(tasks.get(self.core, self.form)["person_id"], self.dana)
        actions.undo(self.core)
        self.assertEqual(self.item(self.hiring)["state"], "open")
        self.assertEqual(events.check_replay(self.core), [])

    def test_its_a_task_now_with_its_own_date(self):
        aid, _ = things.add(self.core, self.dana, "Offsite venue", due="2026-10-21T12:00:00Z")
        cid = [c["id"] for c, _ in cards.queue(self.core) if c["kind"] == "thing_due" and c["payload"]["item_id"] == aid] \
            or [c for c in things.raise_due_cards(self.core) if cards.get(self.core, c)["payload"]["item_id"] == aid]
        actions.answer_card(self.core, cid[0], "task")
        it = self.item(aid)
        t = tasks.get(self.core, it["task_id"])
        self.assertEqual((it["state"], t["title"], t["due"], t["person_id"]), ("tasked", "Offsite venue", "2026-10-21T12:00:00Z", self.dana))

    def test_thursday_is_fine_asks_once_and_the_card_follows_the_date(self):
        [cid] = things.raise_due_cards(self.core)
        actions.answer_card(self.core, cid, "fine")
        self.assertEqual(self.item(self.hiring)["state"], "open")
        self.assertEqual(things.raise_due_cards(self.core), [], "asked once")
        tasks.update_brief(self.core, self.form, due="2026-10-20", actor="human")   # the date moved: today
        [again] = things.raise_due_cards(self.core)
        self.assertEqual(cards.get(self.core, again)["payload"]["said"], "This is due today, and your 1:1 with Dana is Thursday.")
        tasks.update_brief(self.core, self.form, due="2026-10-30", actor="human")   # moved past the 1:1
        self.assertEqual(things.raise_due_cards(self.core), [])
        self.assertEqual(cards.get(self.core, again)["status"], "expired")

    def test_on_its_date_it_follows_the_urgent_rules(self):
        [cid] = things.raise_due_cards(self.core)
        self.assertNotIn("urgent", dict((c["id"], c["categories"]) for c, _ in cards.queue(self.core))[cid])
        self.clock.advance(days=1)
        self.assertIn("urgent", dict((c["id"], c["categories"]) for c, _ in cards.queue(self.core))[cid])


class FuzzSuggestsIt(CoreCase):
    """A card that's a thing to say to someone, not do, leads with Save for Dana (docs/one-on-ones.md, 2).
    The clock starts Tuesday 20 October; Dana's 1:1 is Thursday at 2."""

    def setUp(self):
        super().setUp()
        self.dana = things.resolve(self.core, DANA)
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-22T14:00:00Z", "every": "every Thursday"}])
        self.n = 0

    def extract(self, ask, say_to=None, due=None):
        self.n += 1
        cand = {"ask": ask, "owner": "me", "due": due}
        if say_to:
            cand["say_to"] = say_to
        tools.submit_signals(self.core, [{"source": "email", "source_id": f"s{self.n}", "anchor": f"email:s{self.n}",
                                          "ts": "2026-10-19T16:00:00Z", "from": {"name": "Ana Ruiz"},
                                          "quote": ask, "candidates": [cand]}])
        return self.core.one("SELECT id FROM tasks WHERE ask=? ORDER BY id DESC", (ask,))["id"]

    def view(self, tid):
        for c, t in cards.queue(self.core):
            if c["task_id"] == tid:
                return things.card_view(self.core, cards.view(self.core, c, t))
        raise AssertionError("no card")

    def test_a_question_for_dana_leads_with_save_for_dana(self):
        tid = self.extract("Ask Dana about the conference budget for March",
                           {"person": {"name": "Dana Lee", "email": "dana@acme.example"}, "kind": "question"})
        s = self.view(tid)["payload"]["save_for"]
        self.assertEqual((s["name"], s["first"], s["person_id"]), ("Dana Lee", "Dana", self.dana))
        self.assertEqual(s["line"], "This can wait for Thursday’s 1:1 with Dana. It’s a question to ask, not something to do, "
                                    "and it isn’t due before then.")
        out = things.save_task(self.core, tid, s["name"])
        self.assertEqual(out["said"], "Saved for Dana, for Thursday’s 1:1. I’ll bring it up that morning.")
        self.assertNotIn(tid, [c["task_id"] for c, _ in cards.queue(self.core)])

    def test_no_suggestion_without_say_to_or_when_its_due_first(self):
        plain = self.extract("Renew the design tool licences")
        self.assertNotIn("save_for", self.view(plain)["payload"])
        due = self.extract("Ask Dana to sign the headcount form", {"person": {"name": "Dana Lee"}, "kind": "question"},
                           due="2026-10-21")
        self.assertNotIn("save_for", self.view(due)["payload"], "due Wednesday, before Thursday’s 1:1")

    def test_due_after_the_1on1_still_waits(self):
        later = self.extract("Ask Dana about the offsite date", {"person": {"name": "Dana Lee"}, "kind": "question"},
                             due="2026-10-30")
        self.assertIn("save_for", self.view(later)["payload"])

    def test_no_1on1_is_next_time_you_talk(self):
        tid = self.extract("Tell Jo the talk was accepted", {"person": {"name": "Jo Park"}, "kind": "tell"})
        s = self.view(tid)["payload"]["save_for"]
        self.assertEqual((s["name"], s["person_id"], s["talk"]), ("Jo Park", None, None))
        self.assertEqual(s["line"], "This can wait till you next talk with Jo. It’s something to tell, not to do.")

    def test_say_to_is_checked(self):
        with self.assertRaises(FuzzError):
            tools.submit_signals(self.core, [{"source": "email", "source_id": "bad", "anchor": "email:bad", "ts": "2026-10-19T16:00:00Z",
                                              "candidates": [{"ask": "Ask Dana", "say_to": {"person": {"name": "Dana"}, "kind": "chat"}}]}])


class FoundForTheOneOnOne(CoreCase):
    """Before a 1:1, Fuzz looks for things worth raising that aren't saved; the morning card shows them apart, each
    with Keep or Skip (docs/one-on-ones.md, 5). The clock starts Tuesday 20 October, 9:00; Dana's 1:1 is at 2."""

    def setUp(self):
        super().setUp()
        self.dana = things.resolve(self.core, DANA)
        self.at = "2026-10-20T14:00:00Z"
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": self.at, "every": "every Tuesday"}])
        things.add(self.core, self.dana, "Hiring plan")

    def prep(self):
        return {p["person"]["name"]: p for p in tools.whoami(self.core, "executor").get("one_on_one_prep", [])}

    def report(self):
        return tools.report_one_on_one_prep(self.core, self.dana, self.at, [
            {"title": "Dana asked about the offsite date, and it has no answer yet", "sub": "Slack, Monday",
             "link": "https://slack.example/m/7", "link_title": "Slack message"}])

    def card(self):
        [cid] = things.raise_before_cards(self.core)
        c = cards.get(self.core, cid)
        return cid, things.card_view(self.core, cards.view(self.core, c))["payload"]["things"]

    def test_fuzz_asks_the_executor_once_per_1on1(self):
        p = self.prep()["Dana Lee"]
        self.assertEqual((p["next_at"], p["open"]), (self.at, ["Hiring plan"]))
        from fuzz import scheduler
        self.assertTrue(scheduler._prep_waiting(self.core), "worth a run")
        tools.report_one_on_one_prep(self.core, self.dana, self.at, [])
        self.assertNotIn("Dana Lee", self.prep())
        self.assertFalse(scheduler._prep_waiting(self.core))

    def test_not_too_early(self):
        things.report_one_on_ones(self.core, [{"person": DANA, "next_start": "2026-10-27T14:00:00Z", "every": "every Tuesday"}])
        self.assertEqual(self.prep(), {})

    def test_the_card_shows_them_apart_and_keep_saves_one(self):
        self.report()
        cid, th = self.card()
        self.assertEqual([d["title"] for d in th["discuss"]], ["Hiring plan"])
        [f] = th["found"]
        self.assertEqual((f["title"], f["sub"]), ("Dana asked about the offsite date, and it has no answer yet", "Slack, Monday"))
        things.answer_found(self.core, self.dana, f["key"], True)
        v = things.card_view(self.core, cards.view(self.core, cards.get(self.core, cid)))["payload"]["things"]
        self.assertEqual(v["found"], [])
        it = next(d for d in v["discuss"] if d["title"].startswith("Dana asked"))
        self.assertEqual(it["link"], {"title": "Slack message", "href": "https://slack.example/m/7"})
        actions.undo(self.core)
        v = things.card_view(self.core, cards.view(self.core, cards.get(self.core, cid)))["payload"]["things"]
        self.assertEqual(([d["title"] for d in v["discuss"]], len(v["found"])), (["Hiring plan"], 1))
        self.assertEqual(events.check_replay(self.core), [])

    def test_skip_and_it_goes(self):
        self.report()
        cid, th = self.card()
        things.answer_found(self.core, self.dana, th["found"][0]["key"], False)
        v = things.card_view(self.core, cards.view(self.core, cards.get(self.core, cid)))["payload"]["things"]
        self.assertEqual((v["found"], len(v["discuss"])), ([], 1))
        with self.assertRaises(FuzzError):
            things.answer_found(self.core, self.dana, th["found"][0]["key"], True)

    def test_found_alone_is_enough_for_a_card(self):
        things.let_go(self.core, things.items(self.core, self.dana)[0]["id"])
        self.report()
        self.assertEqual(len(things.raise_before_cards(self.core)), 1)

    def test_at_most_three(self):
        with self.assertRaises(FuzzError):
            tools.report_one_on_one_prep(self.core, self.dana, self.at, [{"title": f"Thing {i}"} for i in range(4)])
