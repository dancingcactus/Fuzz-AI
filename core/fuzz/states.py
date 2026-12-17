"""Task states and the moves between them. Undo (task.restored) is the only thing that skips this table."""

from .db import FuzzError

STATES = ("triage", "queued", "working", "review", "sending", "session", "deepwork", "scheduled", "waiting",
          "parked", "done", "letgo", "merged")

CLOSED = ("done", "letgo")
LIVE = ("triage", "queued", "working", "review", "sending", "session", "deepwork", "scheduled", "waiting", "parked")

ASSIGNEE = {"triage": "human", "queued": "fuzz", "working": "fuzz", "review": "human", "sending": "fuzz",
            "session": "session", "deepwork": "human", "scheduled": "human", "waiting": None, "parked": None,
            "done": None, "letgo": None, "merged": None}

_ANY_HUMAN = {"triage", "queued", "session", "deepwork", "scheduled", "waiting", "parked", "done", "letgo", "merged"}

MOVES = {
    "triage": _ANY_HUMAN,
    "queued": {"working", "triage", "done", "letgo", "parked", "merged", "session", "scheduled", "waiting"},
    # scheduled: Fuzz looked into one you put off, and it waits until the time you picked
    # waiting: Fuzz worked out when to check back on someone you're waiting on
    "working": {"queued", "review", "triage", "done", "letgo", "merged", "scheduled", "waiting"},
    # session: you work on it with Claude while its draft still waits for your OK (it comes back to review after)
    "review": {"done", "queued", "triage", "waiting", "letgo", "parked", "merged", "sending", "scheduled", "session"},
    # approved: Fuzz's sender sends it with its own connectors, or it comes back to review if it can't
    "sending": {"done", "waiting", "review", "triage", "letgo", "merged"},
    "session": {"done", "triage", "queued", "parked", "letgo", "scheduled", "waiting", "merged", "review"},
    # deepwork: yours, and it takes real time, so it is in a Focus time session: it comes in when you start and leaves when you wrap up
    "deepwork": {"done", "triage", "queued", "parked", "letgo", "session", "scheduled", "waiting", "merged"},
    # review: a draft you put off comes back for your OK
    # waiting (from scheduled, parked, done, letgo): the thread hands the next move to someone else (the
    # extractor's waiting_on); from done or letgo only with a new ask that reopens it
    # deepwork (from scheduled): the calendar link to booked time (#/work/<id>) starts Focus time on it
    "scheduled": {"triage", "review", "done", "letgo", "merged", "queued", "parked", "waiting", "deepwork"},
    "waiting": {"triage", "done", "letgo", "queued", "review", "parked", "merged"},
    "parked": {"triage", "done", "letgo", "queued", "merged", "waiting"},
    "done": {"triage", "waiting"},
    "letgo": {"triage", "waiting"},
    "merged": set(),
}


def check(frm, to):
    if to not in STATES:
        raise FuzzError(f"Unknown state {to!r}", "state")
    if frm != to and to not in MOVES[frm]:
        raise FuzzError(f"A task can't move from {frm} to {to}", "state", 409)
