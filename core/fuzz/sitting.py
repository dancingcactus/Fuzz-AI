"""The first sitting's steps, in order, in one place (docs/onboarding-architecture.md).

The step you're at isn't stored. It's worked out: the first step in STEPS that is still pending. Each step says when it
is pending from what has really happened (a task's state, your hours, the dump), and the steps where Fuzz only talks are
pending until the page acknowledges them (acks). So:

  - Reordering the sitting, or adding a step, is a change to STEPS and nothing else in the core.
  - Undo rewinds the sitting by itself: undoing Triage time's booking puts its task back in Triage, so that step is
    pending again; undoing a dump puts it back up for review (core/fuzz/dump.py), so the review is pending again.
  - Jumping to a step for debugging (debug_steps.jump) walks these same steps, doing what completes each in turn, so it
    can't drift from the flow.

This module imports nothing from the package: the task rows come in through get_task, and the sitting's dump (Dump mode,
core/fuzz/dump.py, started with review) through get_dump, so it stays out of the domain's import cycle
(core/tests/test_layers.py).

The demo has no core; its shorter list is in js/onboarding.js (DEMO_STEPS).
"""

BUSY = ("queued", "working")      # Fuzz is still looking into it
UNDONE = ("letgo", "Undone")      # what Undo makes of a task its command made (events.TABLES["tasks"].absent)
REVIEWING = ("splitting", "ready", "failed", "undone")   # a dump's states while its split waits for you (dump.py)


class Ctx:
    """What the steps look at, read once per derivation."""

    def __init__(self, st, get_task, get_dump=None):
        self.st, self._get = st, get_task
        self.acks = st.get("acks") or {}
        self._rows = {}
        self.dump = get_dump(st["dump_id"]) if get_dump and st.get("dump_id") else None   # None once it's deleted

    def row(self, tid):
        if not tid:
            return None
        if tid not in self._rows:
            self._rows[tid] = self._get(tid)
        return self._rows[tid]

    def state(self, tid):
        t = self.row(tid)
        return t["state"] if t else None

    def acked(self, name):
        return bool(self.acks.get(name))

    @property
    def triage_state(self):
        return self.state(self.st.get("triage_task"))

    @property
    def reviewing(self):
        """The dump's split is on its way, waiting for you, failed, or back after an Undo."""
        return bool(self.dump) and self.dump["state"] in REVIEWING

    @property
    def committed(self):
        return bool(self.dump) and self.dump["state"] == "committed"

    @property
    def dump_ids(self):
        """The tasks your own words made: the dump's, or a plain capture's, unless Undo took the capture back."""
        if self.committed:
            return [t for t in self.dump.get("task_ids") or [] if self.row(t)]
        ids = [t for t in (self.st.get("task_ids") or []) if self.row(t)]
        if ids and all((self.row(t)["state"], self.row(t).get("reason")) == UNDONE for t in ids):
            return []
        return ids

    @property
    def capture_undone(self):
        return not self.committed and bool(self.st.get("task_ids")) and not self.dump_ids

    @property
    def dumped(self):
        """You've handed over your own words: a dump was made (even one with nothing to act on), or a plain capture was,
        or one is on its way."""
        if self.reviewing or self.capture_undone:
            return False
        return self.committed or bool(self.dump_ids) or bool(self.st.get("dumped")) or self.acked("dump")

    def any_state(self, states):
        return any(self.state(t) in states for t in self.dump_ids)


class Step:
    def __init__(self, name, label, route, pending, talk=False, hides=(), blocks_capture=False):
        self.name, self.label, self.route, self.pending = name, label, route, pending
        self.talk, self.hides, self.blocks_capture = talk, tuple(hides), blocks_capture

    def at(self):
        """What the page needs to know about the step it's at."""
        return {"route": self.route, "label": self.label, "hides": list(self.hides), "blocks_capture": self.blocks_capture}


# ---------------------------------------------------------------- the steps, in order (docs/onboarding-flow.md)

HIDE = ("schedule", "book")   # Later and Book time aren't shown until the slow reveal offers them

STEPS = [
    Step("intro", "1 · Fuzz introduces himself", "#/welcome", lambda c: not c.acked("intro"), talk=True, blocks_capture=True),
    Step("form", "2 · Name and app", "#/welcome", lambda c: not c.st.get("app"), blocks_capture=True),
    # New, with "Find 20 minutes for my daily triage" in the box: handing it over makes the Triage time task (or, if you
    # wrote something else, your task and Fuzz's own Triage time task). Dump mode isn't offered yet.
    Step("ask", "3 · Ask for Triage time", "#/welcome", lambda c: c.triage_state is None),
    # The way to Triage is the Guide; the hours card comes first there, and walks the parts of a card. Answered, or
    # skipped (the page acks it): either way Fuzz has hours to place Triage time in.
    Step("hours", "4 · Working hours", "#/guide", lambda c: not c.st.get("hours_set") and not c.acked("hours"),
         hides=HIDE, blocks_capture=True),
    # The Triage time card, with Fuzz's times as its choices. Chosen, handed over, or answered some other way (Done,
    # Park...), it's behind you.
    Step("triage_time", "5 · Pick a Triage time", "#/triage", lambda c: c.triage_state == "triage", hides=HIDE, blocks_capture=True),
    # 5a: handed over with no calendar tool, it waits on this question
    Step("calendar", "5a · Calendar check", "#/welcome", lambda c: c.triage_state == "queued", blocks_capture=True),
    Step("booked", "5 · Triage time booked", "#/welcome",
         lambda c: c.triage_state == "done" and bool(c.st.get("triage_via")) and not c.acked("booked"), talk=True, blocks_capture=True),
    # "Nothing right now" (the nodump ack) passes it, the wait and the first cards, on to the Guide tour
    Step("dump", "6 · New, in Dump mode", "#/welcome", lambda c: not c.dumped and not c.reviewing and not c.acked("nodump")),
    # Fuzz's split, before anything is made: on its way, waiting for you, or back after an Undo of the dump
    Step("review", "6 · Check Fuzz’s split", "#/capture", lambda c: c.reviewing),
    # Fuzz is looking into the dump (or a plain capture hasn't reached the core yet), and nothing has landed in Triage
    Step("wait", "7 · The wait", "#/guide",
         lambda c: c.dumped and not c.acked("first_cards") and not c.any_state(("triage",))
         and (c.any_state(BUSY) or (not c.dump_ids and c.acked("dump"))), hides=HIDE),
    # The first of them is in Triage: one decision (the page acks it once that card has left the queue)
    Step("first_cards", "8 · First dump cards", "#/triage",
         lambda c: c.dumped and not c.acked("first_cards") and c.any_state(("triage",)), hides=HIDE),
    Step("tour", "9 · The Guide tour", "#/guide", lambda c: not c.acked("tour"), talk=True),
    # The last step: it ends when the page says the sitting is done
    Step("sources", "10 · Sources: find your asks", "#/triage", lambda c: True, hides=HIDE),
]
BY_NAME = {s.name: s for s in STEPS}
NAMES = tuple(s.name for s in STEPS) + ("done",)
TALK = tuple(s.name for s in STEPS if s.talk)
ACKABLE = TALK + ("hours", "dump", "nodump", "first_cards")   # the facts only the page sees: skipped hours, a capture on its way, the first decision
RENAMED = {"question": "hours", "cards": "first_cards", "how": "ask", "capture": "dump", "card": "first_cards",
           "checkin": "tour"}   # step names an earlier build saved, and what they are now


def index(name):
    return NAMES.index(name)


def current(st, get_task, get_dump=None):
    """The step you're at: the first that's still pending, or done. get_task(id) is the task's row, or None; get_dump(id)
    is the dump's view (dump.view), or None."""
    if st.get("done"):
        return "done"
    c = Ctx(st, get_task, get_dump)
    for s in STEPS:
        if s.pending(c):
            return s.name
    return "done"


def at(name):
    return BY_NAME[name].at() if name in BY_NAME else {"route": "#/guide", "label": "Done", "hides": [],
                                                      "blocks_capture": False}


def acks_before(name):
    """The acks a sitting saved as a cursor at `name` had already given: how an earlier build's file carries on."""
    i = index(name)
    return {a: True for a in ACKABLE if a in NAMES and index(a) < i}   # nodump is a fact, not a step: no earlier build saved it


def made(st, get_task, get_dump=None):
    """The tasks your own words made in the sitting (the dump's, or a plain capture's), for the page."""
    return Ctx(st, get_task, get_dump).dump_ids
