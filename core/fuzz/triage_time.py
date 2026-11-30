"""Steps 3 and 5 of the first sitting (docs/onboarding-flow.md): you ask Fuzz for Triage time, and he comes back with times.

Step 3: New opens with "Find 20 minutes for my daily triage" in the box, and handing it over makes this task (ask). Step
5: it waits in Triage with a few times that fit your working hours, as the card's choices (quick answers); the first is
the one Fuzz would pick. Choosing one, or handing it over, puts a recurring 20 minutes on the calendar, or, with no
calendar tool, asks first (5a) and falls back to a calendar file. Answering the hours card (step 4) re-times the choices.
It reuses the rhythm's Triage slot (docs/book-then-work.md): the same time every working day, kept.

This sits beside onboarding, not in it: rhythm already reads the onboarding state, so the onboarding can't reach back.
"""

import math

from . import events, onboarding, rhythm, tasks
from .db import FuzzError

TAG = "triage_time"
STARTER = "Find 20 minutes for my daily triage"   # what New says at step 3; also the task's title when Fuzz makes it himself
TITLE = STARTER
MINUTES = 20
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
    last = _last_start(h1)
    t = round((h0 + (h1 - h0) * 0.6) * 2) / 2
    t = max(min(t, last), min(h0 + 1.0, last))
    return _hhmm(t)


def _last_start(h1):
    """The latest half hour Triage time can start and still end inside the day."""
    return max(0.0, math.floor((h1 - MINUTES / 60) * 2) / 2)


def _hhmm(t):
    return "%02d:%02d" % (int(t), int(round((t % 1) * 60)))


def options(core):
    """The times Fuzz offers, best first: the one he'd pick (default_time), then one earlier and one later in the day,
    never at its very start. [{at, label}]"""
    first = default_time(core)
    h = onboarding.hours(core)["hours"] or [9, 17]
    h0, h1 = float(h[0]), float(h[1])
    last = _last_start(h1)
    picks = [first]
    for t in (h0 + min(2.0, (h1 - h0) / 3), last - 0.5):
        t = max(min(round(t * 2) / 2, last), min(h0 + 1.0, last))
        if _hhmm(t) not in picks:
            picks.append(_hhmm(t))
    return [{"at": at, "label": _clock(at)} for at in picks]


def _brief(core, opts, asked):
    labels = " or ".join(o["label"] for o in opts) if len(opts) < 3 else ", ".join(o["label"] for o in opts[:-1]) + " or " + opts[-1]["label"]
    return dict(question="Which time works for Triage?",
                reason="Triage is where you decide things, so you don’t have to hold them in your head. The same time each "
                       "working day matters more than the time itself.",
                summary=(f"You asked me for {MINUTES} minutes a day. " if asked else "")
                + f"{labels} fit your working hours. Pick one and I’ll put it on your calendar, every working day. "
                  f"You can move it any time. Nothing else on your calendar changes.",
                quick_answers=[o["label"] for o in opts])


def view(core, st=None):
    st = st or onboarding.load(core)
    tid = st.get("triage_task")
    t = tasks.get(core, tid) if tid else None
    if not t:
        return None
    at = (st.get("triage_at") or default_time(core))
    return {"task_id": tid, "state": t["state"], "at": at, "label": _clock(at), "via": st.get("triage_via"), "minutes": MINUTES,
            "options": st.get("triage_options") or [],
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


def make(core, title=None, asked=False):
    """The Triage time task, in Triage with Fuzz's times as its choices. asked: you asked for it in your own words (step 3),
    so the task is yours and is titled as you wrote it; otherwise it's Fuzz's own. Made once."""
    if triage_task_id(core):
        return decorate(onboarding.view(core), core)
    opts = options(core)
    who = "human" if asked else "fuzz:onboarding"
    tid = tasks.capture(core, (title or TITLE).strip(), actor=who)
    with core.tx(who):
        ch = events.Changes()
        ch.task(tid, variant_tags=[TAG], effort_mins=MINUTES, **_brief(core, opts, asked))
        events.emit(core, "task.brief_updated", task_id=tid, changes=ch,
                    data={"fields": ["question", "reason", "summary", "quick_answers"]})
    st = onboarding.load(core)
    st["triage_task"], st["triage_at"], st["triage_options"], st["triage_asked"] = tid, opts[0]["at"], opts, bool(asked)
    onboarding.save(core, st)
    return decorate(onboarding.view(core), core)


def retime(core):
    """Your working hours changed (the hours card, Settings): while the task still waits in Triage, its times follow them.
    A booked one is never touched."""
    tid = triage_task_id(core)
    t = tasks.get(core, tid) if tid else None
    if not t or t["state"] != "triage":
        return False
    st = onboarding.load(core)
    opts = options(core)
    if opts == st.get("triage_options"):
        return False
    with core.tx("fuzz:onboarding"):
        ch = events.Changes()
        ch.task(tid, **_brief(core, opts, st.get("triage_asked")))
        events.emit(core, "task.brief_updated", task_id=tid, changes=ch, data={"fields": ["summary", "quick_answers"]})
    st["triage_at"], st["triage_options"] = opts[0]["at"], opts
    onboarding.save(core, st)
    return True


def at_for(core, label):
    """The time a chosen answer stands for, or None."""
    for o in onboarding.load(core).get("triage_options") or []:
        if o["label"] == label:
            return o["at"]
    return None


def start_triage_time(core, task_id, card=None, at=None):
    """You handed Fuzz the Triage time task: that was the yes. With a calendar tool he puts it on your calendar now (one
    command, so Undo takes all of it back). Without one he asks first (5a): {calendar: True} means that question is next."""
    if at:   # you chose one of the times: that's the one booked
        st = onboarding.load(core)
        st["triage_at"] = at
        onboarding.save(core, st)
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


