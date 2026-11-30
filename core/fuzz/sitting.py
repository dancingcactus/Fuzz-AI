"""The first sitting's steps, in order, in one place (docs/onboarding-architecture.md).

The step you're at isn't stored. It's worked out: the first step in STEPS that is still pending. Each step says when it
is pending from what has really happened (a task's state, your hours, the dump), and the steps where Fuzz only talks are
pending until the page acknowledges them (acks). So:

  - Reordering the sitting, or adding a step, is a change to STEPS and nothing else in the core.
  - Undo rewinds the sitting by itself: undoing Triage time's booking puts its task back in Triage, so that step is
    pending again; undoing a dump lets its tasks go, so the dump is pending again.
  - Jumping to a step for debugging (debug_steps.jump) walks these same steps, doing what completes each in turn, so it
    can't drift from the flow.

This module imports nothing from the package: the task rows come in through get_task, so it stays out of the domain's
import cycle (core/tests/test_layers.py).

The demo has no core; its shorter list is in js/onboarding.js (DEMO_STEPS).
"""

BUSY = ("queued", "working")      # Fuzz is still looking into it
UNDONE = ("letgo", "Undone")      # what Undo makes of a task its command made (events.TABLES["tasks"].absent)


class Ctx:
    """What the steps look at, read once per derivation."""

    def __init__(self, st, get_task):
        self.st, self._get = st, get_task
        self.acks = st.get("acks") or {}
        self._rows = {}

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
    def dump_ids(self):
        """The dump's tasks, unless Undo took the whole dump back."""
        ids = [t for t in (self.st.get("task_ids") or []) if self.row(t)]
        if ids and all((self.row(t)["state"], self.row(t).get("reason")) == UNDONE for t in ids):
            return []
        return ids

    @property
    def undone(self):
        return bool(self.st.get("task_ids")) and not self.dump_ids

    @property
    def dumped(self):
        """You've handed over your own words: tasks were made, or nothing needed making, or a plain capture is on its way."""
        if self.undone:
            return False
        return bool(self.dump_ids) or bool(self.st.get("dumped")) or self.acked("dump")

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
    Step("intro", "1 · Intro", "#/welcome", lambda c: not c.acked("intro"), talk=True, blocks_capture=True),
    Step("form", "2 · Name and app", "#/welcome", lambda c: not c.st.get("app"), blocks_capture=True),
    Step("how", "3 · How it works", "#/welcome", lambda c: not c.acked("how"), talk=True, blocks_capture=True),
    # Answered, or skipped (the page acks it): either way Fuzz has hours to place Triage time in
    Step("question", "4 · Hours question", "#/triage", lambda c: not c.st.get("hours_set") and not c.acked("question"), blocks_capture=True),
    # Fuzz's own task, waiting in Triage. Handed over, or answered some other way (Done, Park...), it's behind you.
    Step("triage_time", "5 · Triage time", "#/triage", lambda c: c.triage_state in (None, "triage"), hides=HIDE, blocks_capture=True),
    # 5a: handed over with no calendar tool, it waits on this question
    Step("calendar", "5a · Calendar", "#/welcome", lambda c: c.triage_state == "queued", blocks_capture=True),
    Step("booked", "5 · Booked", "#/welcome",
         lambda c: c.triage_state == "done" and bool(c.st.get("triage_via")) and not c.acked("booked"), talk=True, blocks_capture=True),
    Step("dump", "6 · Your own words", "#/welcome", lambda c: not c.dumped and c.st.get("dump") is None),
    Step("review", "6 · Fuzz’s split", "#/capture", lambda c: c.st.get("dump") is not None),
    # Fuzz is looking into the dump (or a plain capture hasn't reached the core yet), and nothing has landed in Triage
    Step("wait", "7 · The wait", "#/guide",
         lambda c: c.dumped and not c.acked("cards") and not c.any_state(("triage",))
         and (c.any_state(BUSY) or (not c.dump_ids and c.acked("dump"))), hides=HIDE),
    # The first of them is in Triage: one decision (the page acks it once that card has left the queue)
    Step("cards", "8 · First card", "#/triage",
         lambda c: c.dumped and not c.acked("cards") and c.any_state(("triage",)), hides=HIDE),
    Step("tour", "9 · Guide tour", "#/guide", lambda c: not c.acked("tour"), talk=True),
    # The last step: it ends when the page says the sitting is done
    Step("sources", "10 · Sources task", "#/triage", lambda c: True, hides=HIDE),
]
BY_NAME = {s.name: s for s in STEPS}
NAMES = tuple(s.name for s in STEPS) + ("done",)
TALK = tuple(s.name for s in STEPS if s.talk)
ACKABLE = TALK + ("question", "dump", "cards")   # the facts only the page sees: a skipped question, a capture on its way, the first decision


def index(name):
    return NAMES.index(name)


def current(st, get_task):
    """The step you're at: the first that's still pending, or done. get_task(id) is the task's row, or None."""
    if st.get("done"):
        return "done"
    c = Ctx(st, get_task)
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
    return {a: True for a in ACKABLE if index(a) < i}
