"""answer(card_id, option, value): one call for every card kind.

The table below mirrors "What each answer writes" in the design doc. A new kind or answer is a
code change here; the AI only fills in wording.
"""

import json
from datetime import timedelta

from . import cards, drafts, events, groups, tasks
from .config import gathers
from .db import FuzzError

POSTPONE_LIMIT = cards.POSTPONE_LIMIT
UNCLEAR = ("This keeps getting put off, so something about it is probably unclear. Work out what's actually being "
           "asked and what done looks like, and find the smallest first step. If one thing is still unclear, hand it "
           "back with that one question.")


def _dict(value):
    """An answer's value as a dict: {} when it's anything else."""
    return value if isinstance(value, dict) else {}


def _field(value, key):
    """An answer's value is either the field itself or a dict holding it: {"anchor": …} or the anchor."""
    return value.get(key) if isinstance(value, dict) else value


def _text(value):
    """An answer's value when it's text (a name, a note), else None."""
    return value if isinstance(value, str) else None


def _task_answer(core, card, t, option, value):
    hold = groups.holds(core, t)   # working through its group: Fuzz starts once it has every answer
    return TASK_ANSWERS[option](core, card, t, value, hold)


def _quick(core, card, t, value, hold):
    """One of the quick answers a handback offered (or your own, with custom): Fuzz goes on with it."""
    text = _field(value, "text")
    if not text or text not in (t.get("quick_answers") or []) and not _dict(value).get("custom"):
        raise FuzzError("value is one of the quick answers on this card", "value")
    with core.tx("human"):
        ch = events.Changes()
        cards.mark_answered(core, ch, card, "quick", text)
        events.emit(core, "card.answered", task_id=t["id"], changes=ch, data={"kind": "task", "option": "quick"},
                    log=("guidance", f"You answered: {text}"))
        tasks.assign(core, t["id"], instructions=text, hold=hold)


def _keep_going(core, card, t, value, hold):
    """The block's over and you're on a roll: it runs on, if the calendar is free."""
    from . import booking
    return booking.keep_going(core, t["id"], card=card)


def _nudge(core, card, t, value, hold):
    who = t.get("waiting_on") or "them"
    return tasks.assign(core, t["id"], card=card, option="nudge", hold=hold,
                        instructions=f"Draft a short, friendly nudge to {who} (a nudge.* draft in the same thread) "
                                     f"asking where this stands.")


# A task card's answers: option -> fn(core, card, task, value, hold). Every option cards.task_options() can
# offer has one (tests/test_actions.py checks).
TASK_ANSWERS = {
    # a late ask joins the thread's reply waiting for your OK
    "add_to_reply": lambda core, card, t, value, hold: drafts.add_to_reply(core, card, t),
    # working sessions: a big task's four choices, the working card's Pause, and "What's in the way?"
    "book": lambda core, card, t, value, hold: tasks.book(core, t["id"], _field(value, "anchor"), card=card),
    "pause": lambda core, card, t, value, hold: tasks.pause(core, t["id"], card=card, left_off=value),
    "after_others": lambda core, card, t, value, hold: tasks.after_others(core, t["id"], card=card),
    "first_step": lambda core, card, t, value, hold: tasks.first_step(core, t["id"], card=card),
    "keep_going": _keep_going,
    # can't decide: Fuzz lays out the options with a suggested default
    "decide": lambda core, card, t, value, hold: tasks.find_out(core, t["id"], tasks.DECIDE, card=card),
    # don't want to write it: Fuzz drafts it for your OK
    "draft_it": lambda core, card, t, value, hold: tasks.assign(core, t["id"], instructions=tasks.DRAFT_IT, card=card,
                                                                option="draft_it", hold=hold),
    "assign": lambda core, card, t, value, hold: tasks.assign(core, t["id"], instructions=_field(value, "instructions"),
                                                              refs=_dict(value).get("refs"), card=card, value=value,
                                                              hold=hold),
    "quick": _quick,
    "session": lambda core, card, t, value, hold: tasks.session(core, t["id"], card=card),
    "schedule": lambda core, card, t, value, hold: tasks.schedule(core, t["id"], _dict(value).get("anchor"), card=card,
                                                                  instructions=_dict(value).get("instructions"),
                                                                  gather=gathers(core.config)),
    "done": lambda core, card, t, value, hold: tasks.done(core, t["id"], card=card),
    "park": lambda core, card, t, value, hold: tasks.park(core, t["id"], card=card),
    "wait": lambda core, card, t, value, hold: tasks.wait(core, t["id"], on=_text(value), card=card,
                                                          plan=gathers(core.config)),
    "someone_else": lambda core, card, t, value, hold: tasks.theirs(core, t["id"], on=_text(value), card=card),
    "drop": lambda core, card, t, value, hold: tasks.let_go(core, t["id"], card=card),
    "keep": lambda core, card, t, value, hold: tasks.keep_stale(core, t["id"], card),
    "keep_parked": lambda core, card, t, value, hold: tasks.keep_parked(core, t["id"], card),
    "now": lambda core, card, t, value, hold: tasks.clarify(core, t["id"], card),
    "got_it": lambda core, card, t, value, hold: tasks.clarify(core, t["id"], card, "got_it",
                                                               f"{t.get('waiting_on') or 'They'} got back to you."),
    "keep_waiting": lambda core, card, t, value, hold: tasks.wait(core, t["id"], on=t.get("waiting_on"), card=card,
                                                                  option="keep_waiting", plan=gathers(core.config)),
    # it keeps coming back: Fuzz works out what's actually asked and the first step
    "unclear": lambda core, card, t, value, hold: tasks.assign(core, t["id"], card=card, option="unclear",
                                                               instructions=UNCLEAR, hold=hold),
    "nudge": _nudge,
}


def _duplicate(core, card, t, option, value):
    """One answer for every task the card asks about (the same ask may have come in several times)."""
    from . import matching
    from .matching import dupes
    ids = [d["id"] for d in dupes.card_dupes(core, card)] or [card["task_id"]]
    for i, tid in enumerate(ids):
        if option == "merge":
            matching.merge(core, tid, card["other_id"], card=card if i == 0 else None)
        elif option == "keep_separate":
            matching.keep_separate(core, tid, card["other_id"], card=card if i == 0 else None)


def _entity_person(core, card, t, option, value):
    """Same person: b (the name-only one) joins the one you picked, a by default. Different, or someone else:
    kept apart from every one the card offered, and when you name them ("Nick Moreno") the name-only one
    becomes that person, so the next "Nick" has two to choose from."""
    p = card.get("payload") or {}
    a, b = p.get("entity_a"), p.get("entity_b")
    offered = p.get("candidates") or [a]
    with core.tx("human"):
        ch = events.Changes()
        if option == "same":
            into = int(value) if isinstance(value, (int, str)) and str(value).isdigit() else a
            if into not in offered:
                raise FuzzError("value is one of the people the card offered", "value")
            cards.mark_answered(core, ch, card, option, into if into != a else None)
            core.q("UPDATE entities SET redirect_to=?, provisional=0 WHERE id=? AND user_id=?", (into, b, core.user_id))
            events.emit(core, "entity.merged", task_id=card["task_id"], changes=ch, data={"from": b, "into": into})
        else:
            name = value.strip() if option == "different" and isinstance(value, str) else ""
            if name and len(name.split()) < 2:
                raise FuzzError("value is their full name, first and last", "value")
            cards.mark_answered(core, ch, card, option, name or None)
            for o in offered:
                core.q("INSERT OR IGNORE INTO entity_links VALUES (?,?,?)", (o, b, "different"))
            data = {"a": a, "b": b, "others": [o for o in offered if o != a]}
            if name:
                old = core.one("SELECT name FROM entities WHERE id=?", (b,))["name"]
                have = {r["alias"] for r in core.all("SELECT alias FROM aliases WHERE entity_id=?", (b,))}
                core.q("UPDATE entities SET name=? WHERE id=? AND user_id=?", (name, b, core.user_id))
                added = [x for x in dict.fromkeys([name.lower(), name.split()[0].lower()]) if x not in have]
                for x in added:
                    core.q("INSERT OR IGNORE INTO aliases VALUES (?,?)", (b, x))
                data["renamed"] = {"from": old, "to": name, "aliases": added}
            events.emit(core, "entity.kept_separate", task_id=card["task_id"], changes=ch, data=data)
        if card["task_id"]:
            cards.sync(core, card["task_id"])


def _entity_term(core, card, t, option, value):
    from .memory import facts
    p = card.get("payload") or {}
    eid = p.get("entity_id")
    with core.tx("human"):
        if option == "define":
            if not isinstance(value, str) or not value.strip():
                raise FuzzError("value is the definition", "value")
            e = facts.require_entity(core, eid)
            # a fact you wrote: it wins over Fuzz's guess, and Undo takes it back
            facts.edit(core, eid, "what_it_is" if e["type"] == "tool" else "definition", value, card=card, option="define")
            core.q("UPDATE entities SET provisional=0 WHERE id=? AND user_id=?", (eid, core.user_id))
            events.emit(core, "entity.defined", task_id=card["task_id"], data={"entity_id": eid})
        else:
            if not isinstance(value, int):
                raise FuzzError("value is the id of the existing entity", "value")
            ch = events.Changes()
            cards.mark_answered(core, ch, card, option, value)
            core.q("UPDATE entities SET redirect_to=? WHERE id=? AND user_id=?", (value, eid, core.user_id))
            events.emit(core, "entity.merged", task_id=card["task_id"], changes=ch, data={"from": eid, "into": value})
        if card["task_id"]:
            cards.sync(core, card["task_id"])


def _decision(core, card, t, option, value):
    from .memory import mcards
    return mcards.answer_decision(core, card, option, value)


def _fact_conflict(core, card, t, option, value):
    from .memory import mcards
    return mcards.answer_conflict(core, card, option, value)


def _missed(core, card, t, option, value):
    from . import missed
    return missed.answer(core, card, t, option, value)


def _spot(core, card, t, option, value):
    from . import spotcheck
    return spotcheck.answer(core, card, option, value)


def _is_task(core, card, t, option, value):
    """One card can ask about several asks from the same message. Mine takes the ids you ticked (all of
    them without a list); the ones you didn't tick are someone else's. The other answers cover them all."""
    many = cards.asks(core, card) or [t]
    if option == "mine":
        ids = {a["id"] for a in many}
        pick = set(value) if isinstance(value, list) else ids
        if not pick or pick - ids:
            raise FuzzError(f"value is the ids of the asks that are yours, from {sorted(ids)}", "value")
        with core.tx("human"):
            for a in many:
                if a["id"] not in pick:
                    tasks.theirs(core, a["id"], card=card if a["id"] == t["id"] else None, option="mine")
                    _not_task(core, a["id"], "is_task card: not ticked")
            for a in many:
                if a["id"] in pick:
                    ch = events.Changes()
                    if a["id"] == t["id"]:
                        cards.mark_answered(core, ch, card, option, value)
                    ch.task(a["id"], owner="me", variant_tags=tasks._tags(a, remove=("unconfirmed",)), question=None)
                    events.emit(core, "task.confirmed", task_id=a["id"], changes=ch, log=("status", "You said this is yours."))
                    cards.sync(core, a["id"])
        return
    if option == "not_task":
        with core.tx("human"):
            for a in many:
                tasks.let_go(core, a["id"], card=card if a["id"] == t["id"] else None, option="not_task",
                             why="You said this isn't a task.")
            for a in many:   # after they're all let go, so the message reads as holding no ask of yours
                _not_task(core, a["id"], "is_task card", case=True)
        return
    if option == "someone_else":
        with core.tx("human"):
            for a in many:
                tasks.theirs(core, a["id"], on=_text(value),
                             card=card if a["id"] == t["id"] else None)
        return


def _not_task(core, task_id, note, case=False):
    """case: the message held nothing for you, so it becomes an eval case (docs/self-improving.md). An ask you
    didn't tick is someone else's from a message that did hold yours: feedback only."""
    fid = core.q("INSERT INTO feedback (user_id, ts, kind, a, note) VALUES (?,?,?,?,?)",
                 (core.user_id, core.now_iso(), "not_task", task_id, note)).lastrowid
    if case:
        from . import evals
        evals.from_not_task(core, task_id, fid)


def _draft(core, card, t, option, value):
    if option == "approve":
        return drafts.approve(core, card)
    if option == "edit":
        return drafts.edit(core, card, value)
    if option == "send_back":
        return drafts.send_back(core, card, value)
    if option == "not_yet":
        return drafts.not_yet(core, card)
    if option == "done":   # you sent it yourself, so Fuzz doesn't
        return drafts.done_myself(core, card)
    if option == "schedule":   # not now: the draft waits, and asks for your OK again at that time
        return tasks.schedule(core, t["id"], _dict(value).get("anchor"), card=card)


def _permission(core, card, t, option, value):
    return drafts.answer_permission(core, card, option)


def _hold(core, card, t, option, value):
    from . import booking
    return booking.answer_hold(core, card, option)


def _rhythm_best(core, card, t, option, value):
    from . import rhythm
    return rhythm.answer_best(core, card, t, option, value)


def _rhythm_plan(core, card, t, option, value):
    from . import rhythm
    return rhythm.answer_plan(core, card, t, option, value)


def _deliverable(core, card, t, option, value):
    from . import deliverables
    return deliverables.answer(core, card, option, value)


def _series(core, card, t, option, value):
    from .series import ask
    return ask.answer(core, card, option, value)


def _one_on_one(core, card, t, option, value):
    from . import things   # here, not at the top: things reads tasks and cards, which answers sits beside
    if card["kind"] == "one_on_one_ask":
        return things.answer_ask(core, card, option)
    if card["kind"] == "one_on_one_followup":
        return things.answer_followup(core, card, option, value)
    if card["kind"] == "things_done":
        return things.answer_done(core, card, option, value)
    if card["kind"] == "things_send":
        return things.answer_send(core, card, option)
    if card["kind"] == "thing_stale":
        return things.answer_stale(core, card, option)
    if card["kind"] == "thing_due":
        return things.answer_due(core, card, option)
    return things.answer_before(core, card, option)


HANDLERS = {"one_on_one": _one_on_one, "one_on_one_ask": _one_on_one, "one_on_one_followup": _one_on_one,
            "thing_stale": _one_on_one, "things_done": _one_on_one, "things_send": _one_on_one, "thing_due": _one_on_one, "series_new": _series, "series_role": _series, "series_next": _series, "series_season": _series,
            "task": _task_answer, "duplicate": _duplicate, "entity_person": _entity_person,
            "entity_term": _entity_term, "is_task": _is_task, "draft": _draft, "nudge": _draft,
            "permission": _permission, "hold": _hold, "rhythm_best": _rhythm_best, "rhythm_plan": _rhythm_plan, "part_of": _deliverable, "deliverable": _deliverable,
            "deliverable_new": _deliverable, "week_plan": _deliverable, "decision": _decision,
            "fact_conflict": _fact_conflict, "missed": _missed, "spot_message": _spot, "spot_run": _spot}


def _note(core, card, t, option, note, made=None):
    """What you typed for Fuzz on the card goes along with whatever you pressed (docs/card-actions.md, rule 13). On a
    card about a task, or one whose answer made a task, it's in that task's notes. Any other card has no task to keep it, so it's
    logged with the question and your answer, and Fuzz reads the newest ones (whoami's notes_on_cards)."""
    text = (note if isinstance(note, str) else "").strip()
    if not text:
        return
    tid = made or (t or {}).get("id")
    if tid:
        return tasks.tell(core, tid, text)
    shown = cards.view(core, card)
    events.emit(core, "card.noted", log=("guidance", f"You said: {text[:1000]}"),
                data={"card_id": card["id"], "kind": card["kind"], "about": shown["prompt"], "option": option,
                      "note": text[:1000]})


def aside(core, about, answered, note):
    """What you typed on one of Fuzz's own questions that is no card in the core (a setup card, the check-in): kept and read
    like a note on any other card without a task."""
    text, about = (note if isinstance(note, str) else "").strip(), (about if isinstance(about, str) else "").strip()
    if not text or not about:
        raise FuzzError("about and note are both needed", "note")
    with core.tx("human"):
        events.emit(core, "card.noted", log=("guidance", f"You said: {text[:1000]}"),
                    data={"card_id": None, "kind": "aside", "about": about[:200], "option": str(answered or "")[:100],
                          "note": text[:1000]})
    return {"noted": True}


def notes_on_cards(core, days=30, most=10):
    """The newest things you told Fuzz on cards that aren't about a task, newest first, for every run to read."""
    since = (core.now() - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = core.conn.execute("SELECT id, ts, type, caused_by, payload FROM events WHERE user_id=? AND ts>=? AND "
                             "type IN ('card.noted', 'task.restored') ORDER BY id DESC", (core.user_id, since)).fetchall()
    undone, out = set(), []
    for r in rows:
        d = json.loads(r["payload"])["data"]
        if r["type"] == "task.restored":   # an answer you undid takes its note back with it
            undone.add(d.get("undoes"))
        elif (r["caused_by"] or r["id"]) not in undone:
            out.append({"asked": d["about"], "answered": d["option"], "note": d["note"], "at": r["ts"]})
    return out[:most]


def _later(core, card):
    """Not now: the card sits out until tomorrow, then asks again. No limit, and nothing is decided. A hold for a block
    that starts before then only goes to the end of the list, so it can still be answered in time."""
    ch = events.Changes()
    until = cards.tomorrow(core)
    if card["kind"] == "hold":
        start = ((tasks.get(core, card["task_id"]) or {}).get("schedule_anchor") or {}).get("start")
        if start and start <= until:
            until = None
    ch.card(card["id"], order_key=cards.next_order(core),
            **({"payload": dict(card.get("payload") or {}, hold_until=until)} if until else {}))
    events.emit(core, "card.postponed", task_id=card["task_id"], changes=ch,
                data={"kind": card["kind"], "hold_until": until, "option": cards.LATER})


def answer(core, card_id, option, value=None, note=None):
    card = cards.get(core, card_id)
    if card["status"] != "open":
        raise FuzzError(f"Card {card_id} is already {card['status']}", "card_id", 409)
    t = tasks.get(core, card["task_id"]) if card["task_id"] else None
    allowed = cards.options(card, t or {})
    if option not in allowed:
        raise FuzzError(f"option must be one of {', '.join(allowed)}", "option")
    line = None
    with core.tx("human"):
        made = None
        if option == "not_sure":
            _postpone(core, card, t)
        elif option == cards.LATER:
            _later(core, card)
        else:
            made = HANDLERS[card["kind"]](core, card, t, option, value)
        _note(core, card, t, option, note, made.get("task_id") if isinstance(made, dict) else None)
        if card["kind"] in groups.ROUTING and t:   # working through a group: the run goes on, or it's collected
            line = groups.after_answer(core, t["id"])
    out = {"card_id": card_id, "option": option}
    if line:
        out["collected"] = line
    return out


def _postpone(core, card, t):
    if card["postponed"] >= POSTPONE_LIMIT:
        safe = cards.CARD_KINDS[card["kind"]].safe
        with core.tx("system"):
            ch = events.Changes()
            ch.card(card["id"], status="expired", answer={"option": safe, "value": None})
            events.emit(core, "card.expired", task_id=card["task_id"], changes=ch,
                        data={"kind": card["kind"], "safe_answer": safe},
                        log=("status", "Fuzz took the safe answer, since this was postponed twice."))
            if card["kind"] == "duplicate":
                from . import matching
                from .matching import dupes
                for d in dupes.card_dupes(core, card) or [{"id": card["task_id"]}]:
                    matching.keep_separate(core, d["id"], card["other_id"], card=None, feedback=False)
            many = cards.asks(core, card) if card["kind"] == "is_task" else []
            for a in many:
                ch = events.Changes()
                ch.task(a["id"], variant_tags=tasks._tags(a, remove=("unconfirmed",)))
                events.emit(core, "task.confirmed", task_id=a["id"], changes=ch, data={"by": "expiry"})
            for tid in [a["id"] for a in many] or ([card["task_id"]] if card["task_id"] else []):
                cards.sync(core, tid)
        return
    # "Ask me again later" means a later day: the card sits out of the deck until tomorrow, then comes back at
    # the end. Just moving it to the end brought it straight back whenever it was the only card open.
    ch = events.Changes()
    until = cards.tomorrow(core)
    ch.card(card["id"], postponed=card["postponed"] + 1, order_key=cards.next_order(core),
            payload=dict(card.get("payload") or {}, hold_until=until))
    events.emit(core, "card.postponed", task_id=card["task_id"], changes=ch,
                data={"kind": card["kind"], "hold_until": until})
