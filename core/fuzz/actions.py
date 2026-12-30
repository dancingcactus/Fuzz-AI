"""The human commands every interface shares: answering a card and acting on a task directly.

Each returns (result, follow-ups). The result is what the interface shows; the follow-ups are the runs
the command should start, which the interface hands to followups.run() once the command has committed.
HTTP, the CLI and anything else that answers for you go through here, so they can't drift apart.
"""

from . import answers, cards, config, dump, engine, evals, events, matching, missed, onboarding, tasks, triage_time
from .db import FuzzError
from .memory import facts as mfacts

GATHER_AFTER = ("schedule", "wait", "keep_waiting", "nudge")   # answers that give Fuzz something to look into or draft
GATHER = [{"kind": "gather"}]   # after a file lands: a task captured with files waits for them before it's gathered


def capture(core, text, docs=None, due=None, missed=False, uploading=False, deep_work=False):
    """New task. It goes to Fuzz first when gathering is on (or Fuzz missed it), except one typed in Deep Work,
    which goes straight to the pool. Returns (task id, gathering, follow-ups)."""
    gather = (config.gathers(core.config) or bool(missed)) and not deep_work
    tid = tasks.capture(core, text, docs, due=due, gather=gather, uploading=uploading, missed=missed,
                        deep_work=deep_work)
    return tid, gather, (list(GATHER) if gather else [])


def _kickoff(core, task_id, card=None):
    """You handed Fuzz the onboarding's kickoff task: it asks the app what it can reach (one slow run, as a
    follow-up), then puts one permission card per source in front of you."""
    client = onboarding.start_kickoff(core, task_id, card)
    out = {"task_id": task_id, "state": tasks.get(core, task_id)["state"], "kickoff": True}
    return out, ([{"kind": "discover", "task_id": task_id, "client": client}] if client else [])


def ask_triage_time(core, text):
    """Step 3: what you handed over from New. The starter as it was ("Find 20 minutes for my daily triage") is your ask for
    Triage time, and Fuzz comes back with times. Anything else is your own task, captured as usual, and Fuzz makes his own
    Triage time task beside it, so the sitting goes on either way. Returns (the onboarding view, follow-ups)."""
    if not isinstance(text, str) or not text.strip():
        raise FuzzError("Write what you'd like me to do", "text")
    same = " ".join(text.lower().split()).rstrip(".") == " ".join(triage_time.STARTER.lower().split())
    follow = []
    if same:
        v = triage_time.make(core, title=text, asked=True)
    else:
        _tid, gather, follow = capture(core, text)
        v = triage_time.make(core)
    return v, follow


def _triage_time(core, task_id, card=None, label=None):
    """You handed Fuzz the onboarding's Triage time task, or chose one of its times: the calendar event now, or the
    question about the calendar."""
    at = triage_time.at_for(core, label) if label else None
    if label and not at:
        raise FuzzError("value is one of the times on this card", "value")
    out = triage_time.start_triage_time(core, task_id, card, at=at)
    out["state"] = tasks.get(core, task_id)["state"]
    return out, []


def answer_card(core, card_id, option, value=None, note=None):
    """Answer a card: the kickoff's own rules, the answer itself, and what it starts."""
    card = cards.get(core, card_id)
    if card["status"] == "open" and card["kind"] == "task" and option in ("assign", "quick") \
            and triage_time.is_triage_time(core, card["task_id"]):
        label = (value or {}).get("text") if option == "quick" and isinstance(value, dict) else None
        return _triage_time(core, card["task_id"], card, label=label)
    if card["status"] == "open" and card["kind"] == "task" and option in ("assign", "quick") \
            and onboarding.is_blocker(core, card["task_id"]):
        v = value if isinstance(value, dict) else {}
        return onboarding.answer_blocker(core, card["task_id"], v.get("text") or v.get("instructions")), []
    kickoff = card["status"] == "open" and onboarding.is_kickoff(core, card["task_id"])
    if kickoff and card["kind"] == "task" and option in ("assign", "quick"):
        return _kickoff(core, card["task_id"], card)
    asked = option
    if kickoff and card["kind"] == "permission" and option == "allow_once":
        option = "always_allow"   # reading is the point of these cards: allowing turns its tools on
    out = answers.answer(core, card_id, option, value, note)
    if kickoff and card["kind"] == "permission":
        onboarding.after_answer(core, card["task_id"])
    follow = []
    if asked in GATHER_AFTER:
        follow.append({"kind": "gather"})
    if out.get("collected") or option == "add_to_reply":   # Fuzz can start on the ones you handed it
        follow.append({"kind": "group_run"})
    if option == "decide":   # at once, not at the next scheduled run: the card comes back as soon as the options land
        follow.append({"kind": "find_out", "task_id": card["task_id"]})
    return out, follow


def _reopen(core, tid, body):
    where = body.get("where", "front")
    if where not in ("front", "back"):
        raise FuzzError("where must be front or back", "where")
    tasks.bring_back(core, tid, where=where, reason="You brought this back.", type="task.reopened",
                     tags=("returning",))


# verb -> (what it does, what it starts). body is the request's JSON object.
TASK_VERBS = {
    "assign": (lambda core, tid, body: tasks.assign(core, tid, body.get("instructions"), refs=body.get("refs")), ()),
    "done": (lambda core, tid, body: tasks.done(core, tid), ()),
    "park": (lambda core, tid, body: tasks.park(core, tid), ()),
    "wait": (lambda core, tid, body: tasks.wait(core, tid, body.get("on"), plan=config.gathers(core.config)),
             ("gather",)),
    "theirs": (lambda core, tid, body: tasks.theirs(core, tid, body.get("on")), ()),
    "letgo": (lambda core, tid, body: tasks.let_go(core, tid), ()),
    "session": (lambda core, tid, body: tasks.session(core, tid), ()),
    "deep_work": (lambda core, tid, body: tasks.deep_work(core, tid, left_off=body.get("left_off")), ()),
    # Book time with no card: the wrap-up's "Book time to finish", from GET /tasks/{id}/book_options
    "book": (lambda core, tid, body: tasks.book(core, tid, body.get("anchor")), ()),
    "schedule": (lambda core, tid, body: tasks.schedule(core, tid, body.get("anchor"),
                                                        instructions=body.get("instructions"),
                                                        gather=config.gathers(core.config)), ("gather",)),
    "back": (lambda core, tid, body: tasks.to_back(core, tid), ()),
    "reopen": (_reopen, ()),
    # Tell Fuzz: a note sent just before your choice on the card, so it goes along with it
    "note": (lambda core, tid, body: tasks.tell(core, tid, body.get("text")), ()),
    # Things for someone (docs/one-on-ones.md): Save for Dana closes it as a thing to discuss; for links it to her
    "save_for": (lambda core, tid, body: _things().save_task(core, tid, body.get("person")), ()),
    "for": (lambda core, tid, body: _things().link_task(core, tid, body.get("person")), ()),
    "not_for": (lambda core, tid, body: _things().unlink_task(core, tid), ()),
}


def link_first_for(core, task_id, people):
    """New task's + → Person "For Dana": the first person it's for gets it on their page, as You owe Dana
    (docs/one-on-ones.md). A task that's already someone's keeps them. Here, not in tasks, so the domain never
    imports things (tests/test_layers.py)."""
    first = next((p for p in people or [] if isinstance(p, dict) and (p.get("role") or "for") == "for" and (p.get("name") or "").strip()), None)
    if not first or (tasks.get(core, task_id) or {}).get("person_id"):
        return None
    try:
        return _things().link_task(core, task_id, {k: first.get(k) for k in ("name", "email") if first.get(k)}, quiet=True)
    except FuzzError:
        return None   # yourself, or a name that isn't a person


def _things():
    from . import things
    return things


def task_action(core, task_id, verb, body=None):
    """Act on a task directly, not through its card: POST /tasks/{id}/<verb> and `fuzz task`."""
    body = body or {}
    if verb not in TASK_VERBS:
        raise FuzzError(f"action must be one of {', '.join(TASK_VERBS)}", "action")
    if verb == "assign" and onboarding.is_kickoff(core, task_id) and tasks.get(core, task_id)["state"] == "triage":
        return _kickoff(core, task_id)
    if verb == "assign" and triage_time.is_triage_time(core, task_id) and tasks.get(core, task_id)["state"] == "triage":
        return _triage_time(core, task_id)
    if verb == "assign" and onboarding.is_blocker(core, task_id) and tasks.get(core, task_id)["state"] == "triage":
        return onboarding.answer_blocker(core, task_id, body.get("instructions")), []
    do, starts = TASK_VERBS[verb]
    do(core, task_id, body)
    follow = [{"kind": k, "task_id": task_id} for k in starts]
    return {"task_id": task_id, "state": tasks.get(core, task_id)["state"]}, follow


def _spot_undo(core, e):
    from . import spotcheck   # here, not at the top: spotcheck reads tasks, which reach back to actions
    return spotcheck.undo(core, e)


# What undo puts back outside the projection, by the event that changed it (see events.undo)
UNDO_HOOKS = {
    # the side tables a merge moved
    "task.merged": lambda core, e: matching.unmerge_side_tables(core, e["payload"]["data"]["merge_id"]),
    # the entity tables are derived, not replayed
    "entity.merged": mfacts.undo_entity_event,
    "entity.kept_separate": mfacts.undo_entity_event,
    # Not a task taken back: its eval case was a wrong label
    "task.let_go": lambda core, e: evals.retire_for_task(core, e["task_id"]),
    # Yes taken back: the case waits on the card again
    "task.missed_confirmed": missed.undo_confirmed,
    # a spot check's answer taken back: its case and label go
    "eval.spot_checked": lambda core, e: _spot_undo(core, e),
    "dump.committed": lambda core, e: dump.undo_committed(core, e),
    "engine.selected": lambda core, e: engine.restore_selection(core, e["payload"]["data"].get("prior")),
}


def tick(core):
    """The clock: the scheduler's tick, then Focus time (rhythm), then series (quiet ones rest, moving ones wake, next steps are suggested),
    then the people files.
    Series run from here, not from the scheduler, so the domain never imports them (tests/test_layers.py)."""
    from . import rhythm, runs, scheduler
    from .series import suggest
    out = scheduler.tick(core)
    out["rhythm"] = rhythm.tick(core)   # Focus time: what was kept, the one question, two weeks kept scheduled
    out["series"] = suggest.tick(core)
    out["one_on_one"] = len(_things().raise_before_cards(core))   # the morning of a 1:1: what's between you
    out["one_on_one_after"] = len(_things().raise_after_cards(core))   # after it: read the transcript, or follow up
    out["things_send"] = len(_things().raise_send_offers(core))   # no 1:1, and things piling up: offer once to send them
    out["thing_due"] = len(_things().raise_due_cards(core))   # due before the next talk: one card ahead of the date
    out["things"] = _things().write_files(core)   # the people/<Name>.md files (docs/one-on-ones.md); things sits above the domain
    out["runs_reaped"] = runs.reap(core)
    out["runs_pruned"] = runs.prune(core)
    return out


def undo(core, group=None):
    """Undo one of your commands (the newest, or the group named): POST /undo and `fuzz undo`."""
    return events.undo(core, group, hooks=UNDO_HOOKS)
