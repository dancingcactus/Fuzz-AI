"""Step 5 of the first sitting (docs/onboarding-flow.md): Fuzz's own task, Triage time.

A task in Triage that is Fuzz's own, and the first thing he does for you. Handing it over (the yes) puts a recurring
30 minutes of Triage time on the calendar, or, with no calendar tool, asks first (5a) and falls back to a calendar file.
It reuses the rhythm's Triage slot (docs/book-then-work.md): the same time every working day, kept.

This sits beside onboarding, not in it: rhythm already reads the onboarding state, so the onboarding can't reach back.
"""

from . import events, onboarding, rhythm, tasks
from .db import FuzzError

TAG = "triage_time"
TITLE = "Schedule 30 minutes of Triage time"
MINUTES = 30
NO_HOURS_AT = "15:00"       # Triage time when your hours are "no fixed hours": mid-afternoon, on weekdays


def decorate(v, core):
    """An onboarding view with Triage time's state, for the page."""
    return dict(v, triage=view(core, onboarding.load(core)))


def _clock(at):
    h, m = (int(x) for x in at.split(":"))
    return f"{(h % 12) or 12}:{m:02d} {'am' if h < 12 else 'pm'}" if m else f"{(h % 12) or 12} {'am' if h < 12 else 'pm'}"


def default_time(core):
    """Where Triage time goes with nothing learned yet: later in the working day, never at its start (that's the likeliest
    place for your best hours), then kept fixed. With no fixed hours: mid-afternoon on weekdays."""
    h = onboarding.hours(core)["hours"]
    if not h:
        return NO_HOURS_AT
    h0, h1 = float(h[0]), float(h[1])
    t = round((h0 + (h1 - h0) * 0.6) * 2) / 2
    t = max(min(t, h1 - MINUTES / 60), min(h0 + 1.0, h1 - MINUTES / 60))
    return "%02d:%02d" % (int(t), int(round((t % 1) * 60)))


def view(core, st=None):
    st = st or onboarding.load(core)
    tid = st.get("triage_task")
    t = tasks.get(core, tid) if tid else None
    if not t:
        return None
    at = (st.get("triage_at") or default_time(core))
    return {"task_id": tid, "state": t["state"], "at": at, "label": _clock(at), "via": st.get("triage_via"),
            "can_hold": _can_hold(core), "slots": _triage_slots(core) if st.get("triage_via") == "file" else []}


def _can_hold(core):
    from . import booking
    return booking.can_hold(core)


def _triage_slots(core):
    return [s for s in rhythm.load(core)["slots"] if s["kind"] == "triage" and s["status"] in rhythm.LIVE_STATUS]


def triage_task_id(core):
    tid = onboarding.load(core).get("triage_task")
    t = tasks.get(core, tid) if tid else None
    return t["id"] if t else None


def is_triage_time(core, task_id):
    t = tasks.get(core, task_id) if task_id else None
    return bool(t and TAG in (t.get("variant_tags") or []))


def make(core):
    """Step 5: a task in Triage that is Fuzz's own, and the first thing he does for you. Handing it over puts a recurring
    30 minutes of Triage time on your calendar (or makes a calendar file). Made once."""
    if triage_task_id(core):
        return decorate(onboarding.view(core), core)
    at = default_time(core)
    tid = tasks.capture(core, TITLE, actor="fuzz:onboarding")
    with core.tx("fuzz:onboarding"):
        ch = events.Changes()
        ch.task(tid, variant_tags=[TAG], question="Shall I put Triage time on your calendar?",
                reason="Triage is where you decide things, so you don’t have to hold them in your head. The same time each "
                       "working day matters more than the time itself.",
                summary=f"Hand it to me and I’ll book 30 minutes at {_clock(at)}, every working day. "
                        f"You can move it any time. Nothing else on your calendar changes.",
                effort_mins=MINUTES)
        events.emit(core, "task.brief_updated", task_id=tid, changes=ch, data={"fields": ["question", "reason", "summary"]})
    st = onboarding.load(core)
    st["triage_task"], st["triage_at"] = tid, at
    onboarding.save(core, st)
    return decorate(onboarding.view(core), core)


def start_triage_time(core, task_id, card=None):
    """You handed Fuzz the Triage time task: that was the yes. With a calendar tool he puts it on your calendar now (one
    command, so Undo takes all of it back). Without one he asks first (5a): {calendar: True} means that question is next."""
    with core.tx("human"):
        tasks.assign(core, task_id, card=card)
        if _can_hold(core):
            _book(core, task_id, "calendar")
            return {"task_id": task_id, "booked": True, "calendar": False}
    return {"task_id": task_id, "booked": False, "calendar": True}


def finish_triage_time(core, mode):
    """5a answered. mode: "calendar" (a calendar tool is now allowed, so the sender adds it) or "file" (a calendar
    file the page makes from the slots this returns)."""
    if mode not in ("calendar", "file"):
        raise FuzzError("mode is calendar or file", "mode")
    tid = triage_task_id(core)
    t = tasks.get(core, tid) if tid else None
    if not t or t["state"] != "queued":
        raise FuzzError("Triage time isn't waiting for a calendar: hand it to Fuzz first", "task_id", 409)
    if mode == "calendar" and not _can_hold(core):
        raise FuzzError("No calendar tool is allowed yet", "mode", 409)
    with core.tx("human"):
        _book(core, tid, mode)
    return decorate(onboarding.view(core), core)


def _book(core, task_id, via):
    """Keep Triage time on the calendar: the next two weeks of slots at the chosen time (a recurring event in the
    calendar file), the task done. Inside the caller's command."""
    st = onboarding.load(core)
    at = st.get("triage_at") or default_time(core)
    r = rhythm.load(core)
    r["triage"] = {"at": at, "minutes": MINUTES}
    every_day = bool(onboarding.hours(core)["hours"]) and onboarding.hours(core)["weekends"]
    tz = rhythm._tz(core)
    slots = [x for x in rhythm.plan(core, r)["slots"] if x["kind"] == "triage"
             and (every_day or rhythm.parse_iso(x["start"]).astimezone(tz).weekday() < 5)]
    rhythm._apply(core, r, slots, via, by="human")
    st["triage_via"] = "calendar" if via == "calendar" else "file"
    st["acks"].pop("booked", None)   # booked again after an Undo: the booked page shows again
    onboarding.save(core, st)
    where = "on your calendar" if via == "calendar" else "in a calendar file"
    t = tasks.require(core, task_id)
    tasks._one(core, "fuzz:onboarding", "task.done", t, "done",
               ("action", f"Done. Triage time is {where}: {_clock(at)}, every working day."), question=None)


