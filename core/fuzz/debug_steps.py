"""Jump to any step of the first sitting, to iterate on it (fuzz serve --debug-clock, with the clock).

jump() starts the sitting over and walks the real steps (core/fuzz/sitting.py): while the step it's at isn't the one
asked for, it does what completes that step (COMPLETE) and works the step out again. So it reaches a step the way a
person would, and it can't drift from the flow: reorder STEPS and jumping follows. A step that doesn't apply in this
world (the calendar question when there's a calendar tool, the wait when nothing gathers) can't be reached; jump stops at
the step that comes instead and says why in `notes`.

It only makes what is missing, so jumping again doesn't pile tasks up: Fuzz's own tasks are kept, and so is the dump's
when the step asked for comes after the dump. The sitting's own state (acks, tips, setup answers, the pointers seen)
starts over each time, so every pointer and card plays again. It never deletes a task. Use it on a throwaway store.
"""

from . import actions, config, dump, onboarding, sitting, tasks, tools, triage_time
from .db import FuzzError

SAMPLE = "- Reply to Dana about the venue\n- Book the offsite hotel\nNote: the printer is out of toner\n" \
         "Already sent the invoice to Riverbend\nsomeday learn to bake bread"
# What the splitter would make of SAMPLE: a jump hands it in itself, so it needs no engine run
SAMPLE_SPLIT = [{"group": "task", "text": "Reply to Dana about the venue"}, {"group": "task", "text": "Book the offsite hotel"},
                {"group": "note", "text": "The printer is out of toner"}, {"group": "done", "text": "Sent the invoice to Riverbend"},
                {"group": "later", "text": "Learn to bake bread"}]
MAX_MOVES = 3 * len(sitting.STEPS)


def _ack(name):
    return lambda core: onboarding.update(core, {"ack": name})


def _form(core):
    st = onboarding.load(core)
    onboarding.update(core, {"name": st.get("name") or "Sam",
                             "app": st.get("app") or (core.config.get("engine") or {}).get("client") or "claude-code"})


def _hours(core):
    onboarding.set_hours(core, {"hours": [9, 17.5], "weekends": False})
    triage_time.retime(core)


def _hand_over(core):
    triage_time.start_triage_time(core, triage_time.triage_task_id(core))


def _dump(core):
    """Dump mode with review, as the page starts it during the sitting, and the split back at once."""
    did = dump.start(core, SAMPLE, review=True)
    onboarding.note_dump(core, did)
    dump.submit(core, did, SAMPLE_SPLIT)


def _commit(core):
    did = onboarding.load(core)["dump_id"]
    if dump.view(core, did)["state"] not in ("ready", "undone"):   # a split still on its way, or failed: a canned one instead
        _dump(core)
        did = onboarding.load(core)["dump_id"]
    dump.commit(core, did)


def _gather(core):
    """What an executor run ends with: Fuzz has looked into each task waiting for him, so they come to Triage."""
    while True:
        r = tools.claim_next_task(core)
        if not r["task"]:
            return
        t = r["task"]["id"]
        tools.update_brief(core, t, context_md="Found the thread.", effort_mins=10, steps=2)
        tools.finish_gathering(core, t)


# What completes each step, as a person would: every step but the last has one (core/tests/test_debug_steps.py checks)
COMPLETE = {
    "intro": _ack("intro"),
    "form": _form,
    "ask": lambda core: actions.ask_triage_time(core, triage_time.STARTER),
    "hours": _hours,
    "triage_time": _hand_over,
    "calendar": lambda core: triage_time.finish_triage_time(core, "file"),   # a throwaway store has no calendar tool
    "booked": _ack("booked"),
    "dump": _dump,
    "review": _commit,
    "wait": _gather,
    "first_cards": _ack("first_cards"),
    "tour": _ack("tour"),
}
# What a step shows that it makes on arrival (the page asks for these too; both are made once)
ENTER = {
    "sources": onboarding.kickoff,
}

WHY = {
    "calendar": "There's a calendar tool, or Triage time is already booked, so the calendar question isn't asked",
    "booked": "Triage time wasn't booked by Fuzz here",
    "triage_time": "Triage time is already handed over, and it's made once",
    "wait": "No app is set, so there is nothing for Fuzz to look into: the dump lands in Triage at once",
}


def _skipped_here(core):
    """The steps a jump can't reach in this store, and why: they're passed over by the sitting itself."""
    out = {}
    tid = triage_time.triage_task_id(core)
    state = (tasks.get(core, tid) or {}).get("state") if tid else None
    if state == "done":
        out["triage_time"] = out["calendar"] = "Triage time is already booked here (jump to 3 to ask again)"
    elif triage_time._can_hold(core):
        out["calendar"] = "There's a calendar tool, so Fuzz books Triage time without asking"
    if not config.gathers(core.config):
        out["wait"] = "No app can look into the dump here, so it lands in Triage at once"
    return out


def steps(core):
    """The steps a jump can go to, in order (core/fuzz/sitting.py), for the debug menu: each with its label, whether it's
    where the sitting is now, and why it can't be reached in this store, if it can't. {steps, at}"""
    at = onboarding.step(core)
    skip = _skipped_here(core)
    return {"at": at, "steps": [{"step": s.name, "label": s.label, "current": s.name == at, "skipped": skip.get(s.name)}
                                for s in sitting.STEPS]}


def jump(core, step):
    if step not in sitting.BY_NAME:
        raise FuzzError("step is one of " + ", ".join(sitting.BY_NAME), "step")
    target, notes = sitting.index(step), []
    old = onboarding.load(core)
    st = onboarding._blank()
    keep = ["kickoff_task", "blocker_task"]   # Fuzz's own tasks are made once, whatever the jump
    if target > sitting.index("ask"):
        keep += ["triage_task", "triage_at", "triage_via", "triage_options", "triage_asked"]
    else:   # asking again: the earlier Triage time task is let go if it's still waiting (never deleted), and forgotten
        tid = old.get("triage_task")
        t = tasks.get(core, tid) if tid else None
        if t and t["state"] in ("triage", "queued"):
            tasks.let_go(core, tid)
            notes.append("Let go of the earlier Triage time task, so it can be asked for again")
    if target > sitting.index("review"):
        keep += ["dump_id", "task_ids", "dumped"]   # before then, the dump is forgotten (its tasks stay)
    for k in keep:
        if old.get(k) is not None:
            st[k] = old[k]
    st["started_at"] = core.now_iso()
    onboarding.save(core, st)
    core.update_config(lambda cfg: cfg.setdefault("extract", {}).update(hours=None))   # the hours question asks again

    at = onboarding.step(core)
    for _ in range(MAX_MOVES):
        if at == step or sitting.index(at) > target:
            break
        COMPLETE[at](core)
        now = onboarding.step(core)
        if now == at:
            notes.append(f"Couldn't get past {sitting.BY_NAME[at].label} here")
            break
        at = now
    if at != step:
        notes.append(WHY.get(step) or f"{sitting.BY_NAME[step].label} doesn't apply here")
    if at in ENTER:
        ENTER[at](core)
    out = triage_time.decorate(onboarding.view(core), core)
    out["notes"] = notes
    return out
