"""Things for someone: what's between you and a person, and your 1:1s (docs/one-on-ones.md).

Three kinds, all belonging to a person entity:
  To discuss       its own record (agenda_items): a thing to say or ask, in one ranked list with an Urgent label
  You owe Dana     an ordinary task with person_id
  Waiting on Dana  a Waiting on someone task with person_id

A recurring 1:1 is one way Fuzz queues them up. It's reported with the calendar (booking.report's one_on_ones)
and kept in user_state["one_on_ones"]: {person_id: {next_at, ends_at, every, title}}. Without one, a thing waits
for "next time you talk". Once one has started it's kept in user_state["one_on_ones_held"] until its follow-up.

Every change is an event, so Undo and replay work like everywhere else. Fuzz also writes each person's things
to <output folder>/people/<Name>.md, one way: the file says so at the top.
"""

import hashlib
import json
import os
import re
from datetime import timedelta

from . import cards, events, states, tasks, timeres
from .db import FuzzError, iso, parse_iso

TITLE_MAX = 120
DEFAULT_LENGTH = timedelta(minutes=30)   # a 1:1 the calendar read gave no end for
NOTE_MAX = 500
STEP = 1024.0                 # the gap between ranks when Fuzz places a thing at an end
KINDS = ("discuss", "owe", "wait")
# "for Dana: …", "I owe Dana: …", "waiting on Dana: …" in New task
PREFIX = re.compile(r"^\s*(for|i owe|owe|waiting on|wait on)\s+([^:\n]{1,60}?)\s*:\s*(.+)$", re.I | re.S)
KIND_OF = {"for": "discuss", "i owe": "owe", "owe": "owe", "waiting on": "wait", "wait on": "wait"}


# ---------------------------------------------------------------- people

def person(core, pid):
    """The person entity, followed through merges. 404 when it isn't a person."""
    from .matching import entities
    e = core.one("SELECT * FROM entities WHERE id=? AND user_id=?", (int(pid), core.user_id))
    if e and e.get("redirect_to"):
        e = core.one("SELECT * FROM entities WHERE id=? AND user_id=?", (entities._follow(core, e["id"]), core.user_id))
    if not e or e["type"] != "person":
        raise FuzzError(f"No person {pid}", "person_id", 404)
    e["name"] = entities.display_name(core.conn, e)
    e["email"] = (core.one("SELECT value FROM identifiers WHERE entity_id=? AND type='email' LIMIT 1", (e["id"],)) or {}).get("value")
    return e


def resolve(core, who):
    """A person entity for a name, an email or an id: the one Fuzz knows, or a new one for a new name."""
    from .matching import entities
    if isinstance(who, int) or (isinstance(who, str) and who.isdigit()):
        return person(core, int(who))["id"]
    if isinstance(who, dict):
        if who.get("entity_id") or who.get("person_id"):
            return person(core, who.get("entity_id") or who.get("person_id"))["id"]
        p = {k: who.get(k) for k in ("name", "email") if who.get(k)}
    else:
        name = (who or "").strip()
        p = {"email": name} if "@" in name else {"name": name}
    if not p.get("name") and not p.get("email"):
        raise FuzzError("Who is it for? Give a name or an email", "person")
    me = core.config.get("me", {})
    if entities._is_me(p, me):
        raise FuzzError("That's you. Things for someone are for other people", "person")
    eid = entities.lookup_person(core, p)
    if eid is None and p.get("name"):   # a first name you've used for one person already: "Dana" is Dana Lee
        from . import people
        hits = people.search(core, p["name"], limit=2)
        exact = [h for h in hits if h["name"].lower().split()[0] == p["name"].lower().split()[0]]
        if len(exact) == 1:
            eid = exact[0]["entity_id"]
    if eid is None:
        got = entities.resolve_person(core, p, me)
        if not got:
            raise FuzzError("That's you. Things for someone are for other people", "person")
        eid = got[0]
    return entities._follow(core, eid)


def known_people(core):
    """The people Fuzz knows things or 1:1s with, 1:1s first: whom a dump can save things for by name."""
    out, seen = [], set()
    for key, o in one_on_ones(core).items():
        try:
            p = person(core, int(key))
        except FuzzError:
            continue
        seen.add(p["id"])
        out.append({"name": p["name"], "email": p.get("email"), "one_on_one": o.get("every") or True})
    for r in people_with_things(core):
        if r["person"]["id"] not in seen:
            seen.add(r["person"]["id"])
            out.append({"name": r["person"]["name"], "email": r["person"].get("email"), "one_on_one": None})
    return out


def first_name(name):
    return (name or "").split()[0] if name else "them"


# ---------------------------------------------------------------- 1:1s

def one_on_ones(core):
    v = (core.one("SELECT value FROM user_state WHERE user_id=? AND key='one_on_ones'", (core.user_id,)) or {}).get("value")
    try:
        return json.loads(v) if v else {}
    except (TypeError, ValueError):
        return {}


def one_on_one(core, pid):
    """{next_at, every, title} for a recurring 1:1 with this person, or None."""
    return one_on_ones(core).get(str(pid))


def report_one_on_ones(core, found, actor="fuzz:executor"):
    """From the calendar read: recurring meetings with exactly two attendees, you and them. Each is
    {person: {name, email}, next_start, next_end?, every?, title?}. Replaces what Fuzz knew. Returns how many."""
    me = core.config.get("me", {})
    from .matching import entities
    out = {}
    for i, m in enumerate(found or []):
        who = (m or {}).get("person") or {}
        nxt = parse_iso((m or {}).get("next_start") or "")
        if not (who.get("name") or who.get("email")) or not nxt:
            raise FuzzError(f"one_on_ones[{i}] needs person {{name, email}} and next_start", f"one_on_ones[{i}]")
        if entities._is_me(who, me):
            continue
        end = parse_iso((m or {}).get("next_end") or "")
        pid = resolve(core, who)
        out[str(pid)] = {"next_at": iso(nxt), "ends_at": iso(end if end and end > nxt else nxt + DEFAULT_LENGTH),
                         "every": ((m.get("every") or "").strip()[:60] or None), "title": ((m.get("title") or "").strip()[:120] or None)}
    with core.tx(actor):
        ch = events.Changes()
        _note_held(core, ch, one_on_ones(core))   # one that started before this read still gets its follow-up
        ch.state("one_on_ones", json.dumps(out))
        events.emit(core, "people.one_on_ones", changes=ch, data={"n": len(out)})
    return len(out)


def _local(core, iso_s):
    return parse_iso(iso_s).astimezone(timeres.local_tz(core))


def _day(core, iso_s):
    """"today", "tomorrow", a weekday within the week, else "Thursday 24 December"."""
    d = _local(core, iso_s).date()
    today = core.now().astimezone(timeres.local_tz(core)).date()
    n = (d - today).days
    if n == 0:
        return "today"
    if n == 1:
        return "tomorrow"
    if 1 < n < 7:
        return d.strftime("%A")
    return f"{d.strftime('%A')} {d.day} {d.strftime('%B')}"


def _clock(core, iso_s):
    t = _local(core, iso_s)
    h = t.hour % 12 or 12
    return f"{h}:{t.minute:02d}" if t.minute else f"{h}"


def talk(core, pid):
    """When a thing to discuss comes up: "Thursday’s 1:1" or "next time you talk"."""
    o = one_on_one(core, pid)
    if not o or not o.get("next_at"):
        return "next time you talk"
    if parse_iso(o["next_at"]) <= core.now():   # it's begun: the calendar read hasn't said when the next one is yet
        return "your next 1:1"
    d = _day(core, o["next_at"])
    return "today’s 1:1" if d == "today" else "tomorrow’s 1:1" if d == "tomorrow" else f"{d}’s 1:1" if " " not in d \
        else f"your 1:1 on {d}"


def _after_next(core, pid):
    """The 1:1 after the next one: Urgent means due before it. Weekly unless Fuzz knows better."""
    o = one_on_one(core, pid)
    if not o or not o.get("next_at"):
        return None
    every = (o.get("every") or "").lower()
    days = 14 if "other" in every or "two weeks" in every or "fortnight" in every else 28 if "month" in every else 7
    return parse_iso(o["next_at"]) + timedelta(days=days)


# ---------------------------------------------------------------- reading

def items(core, pid, state="open"):
    return core.all("SELECT * FROM agenda_items WHERE user_id=? AND person_id=? AND state=? ORDER BY rank, id",
                    (core.user_id, pid, state))


def _due(core, it):
    """Its date: its own, or the task's, deliverable's or series' it links to."""
    if it.get("due"):
        return it["due"]
    if it.get("task_id"):
        t = tasks.get(core, it["task_id"])
        if t and t.get("due"):
            return t["due"]
        if t and t.get("deliverable_id"):
            d = core.one("SELECT due FROM deliverables WHERE id=? AND user_id=?", (t["deliverable_id"], core.user_id))
            if d and d.get("due"):
                return d["due"]
    return None


def is_urgent(core, it, pid=None):
    """The label: yours when you set it, else something it links to is due before the 1:1 after this one
    (or, with no 1:1, within the week)."""
    if it.get("urgent") is not None:
        return bool(it["urgent"])
    due = _due(core, it)
    if not due:
        return False
    limit = _after_next(core, pid or it["person_id"]) or core.now() + timedelta(days=7)
    return parse_iso(due) < limit


def ordered(core, pid):
    """To discuss, top first: the Urgent ones above the rest, and your order within each."""
    rows = items(core, pid)
    for it in rows:
        it["is_urgent"] = is_urgent(core, it, pid)
    return [x for x in rows if x["is_urgent"]] + [x for x in rows if not x["is_urgent"]]


def tasks_for(core, pid, live=True):
    rows = core.all("SELECT * FROM tasks WHERE user_id=? AND person_id=? AND state!='merged' ORDER BY order_key, id",
                    (core.user_id, pid))
    return [t for t in rows if (t["state"] in states.LIVE) == live]


def _link(core, it):
    if it.get("link"):
        return {"title": it.get("link_title") or "Link", "href": it["link"]}
    if it.get("task_id"):
        t = tasks.get(core, it["task_id"])
        if t:
            return {"title": "Task", "task_id": t["id"]}
    return None


def _item_view(core, it, pid):
    t = tasks.get(core, it["task_id"]) if it.get("task_id") else None
    sub = it.get("why")
    if not sub and t and t.get("series_id"):
        s = core.one("SELECT name FROM series WHERE id=? AND user_id=?", (t["series_id"], core.user_id))
        sub = f"Part of {s['name']}" if s else None
    due = _due(core, it)
    if not sub and due:
        sub = f"Due {_day(core, due)}"
    return {"id": it["id"], "kind": "discuss", "title": it["title"], "note": it.get("note"),
            "urgent": it.get("is_urgent", is_urgent(core, it, pid)), "urgent_set": it.get("urgent"),
            "sub": sub, "link": _link(core, it), "task_id": it.get("task_id")}


def _task_view(core, t, kind):
    sub = []
    if t.get("due"):
        sub.append(f"Due {_day(core, t['due'])}")
    if kind == "wait" and t.get("schedule_fire_at"):
        sub.append(f"I’ll check back {_day(core, t['schedule_fire_at'])}")
    return {"id": t["id"], "kind": kind, "title": t["title"], "state": t["state"], "sub": " · ".join(sub) or None,
            "link": {"title": "Task", "task_id": t["id"]}, "task_id": t["id"]}


def history(core, pid, limit=40):
    """What was closed, newest first, grouped by the day it closed (a 1:1's day says so)."""
    rows = []
    for it in core.all("SELECT * FROM agenda_items WHERE user_id=? AND person_id=? AND state IN ('covered','tasked','let_go') "
                       "ORDER BY closed_at DESC, id DESC LIMIT ?", (core.user_id, pid, limit)):
        rows.append({"at": it["closed_at"], "title": it["title"], "how": it["state"], "line": it.get("closed_note"),
                     "link": _link(core, it) if it["state"] != "tasked" else None, "moment": it.get("closed_link")})
    for t in tasks_for(core, pid, live=False):
        if t["state"] == "done":
            rows.append({"at": t["state_changed_at"], "title": t["title"], "how": "done", "line": None,
                         "link": {"title": "Task", "task_id": t["id"]}})
    rows.sort(key=lambda r: r["at"] or "", reverse=True)
    o = one_on_one(core, pid)
    weekday = _local(core, o["next_at"]).weekday() if o and o.get("next_at") else None
    groups, by = [], {}
    for r in rows[:limit]:
        d = _local(core, r["at"]).date() if r["at"] else None
        key = d.isoformat() if d else ""
        if key not in by:
            label = f"{d.strftime('%A')} {d.day} {d.strftime('%B')}" if d else "Earlier"
            by[key] = {"day": key, "label": ("1:1 · " + label) if d and d.weekday() == weekday else label, "items": []}
            groups.append(by[key])
        by[key]["items"].append(r)
    return groups


def page(core, pid):
    """The person's page: Things for Dana in three sections, then History."""
    p = person(core, pid)
    o = one_on_one(core, p["id"])
    meet = None
    if o and o.get("next_at"):
        meet = {"next_at": o["next_at"], "every": o.get("every"), "title": o.get("title"),
                "label": f"{_day(core, o['next_at'])} at {_clock(core, o['next_at'])}"}
    live = tasks_for(core, p["id"])
    return {"person": {"id": p["id"], "name": p["name"], "first": first_name(p["name"]), "email": p.get("email")},
            "one_on_one": meet, "talk": talk(core, p["id"]),
            "discuss": [_item_view(core, it, p["id"]) for it in ordered(core, p["id"])],
            "owe": [_task_view(core, t, "owe") for t in live if t["state"] != "waiting"],
            "waiting": [_task_view(core, t, "wait") for t in live if t["state"] == "waiting"],
            "history": history(core, p["id"])}


def people_with_things(core):
    """Your 1:1s: everyone with something open, next 1:1 first, people with no 1:1 last."""
    ids = {r["person_id"] for r in core.all("SELECT DISTINCT person_id FROM agenda_items WHERE user_id=? AND state='open'", (core.user_id,))}
    ids |= {r["person_id"] for r in core.all("SELECT DISTINCT person_id FROM tasks WHERE user_id=? AND person_id IS NOT NULL", (core.user_id,))
            if tasks_for(core, r["person_id"])}
    ids |= {int(k) for k in one_on_ones(core)}
    out = []
    for pid in ids:
        try:
            pg = page(core, pid)
        except FuzzError:
            continue
        if not (pg["discuss"] or pg["owe"] or pg["waiting"] or pg["one_on_one"]):
            continue
        n = len(pg["discuss"]), len(pg["owe"]), len(pg["waiting"])
        counts = [f"{n[0]} to discuss" if n[0] else None, f"you owe {n[1]}" if n[1] else None, f"waiting on {n[2]}" if n[2] else None]
        out.append({"person": pg["person"], "one_on_one": pg["one_on_one"], "talk": pg["talk"],
                    "top": pg["discuss"][:3], "counts": " · ".join(c for c in counts if c) or "Nothing open"})
    out.sort(key=lambda r: (r["one_on_one"] is None, (r["one_on_one"] or {}).get("next_at") or "", r["person"]["name"].lower()))
    return out


# ---------------------------------------------------------------- writing

def _get(core, aid):
    it = core.one("SELECT * FROM agenda_items WHERE id=? AND user_id=?", (int(aid), core.user_id))
    if not it or it["state"] == "undone":
        raise FuzzError(f"No thing to discuss {aid}", "item_id", 404)
    return it


def _place(core, pid, urgent):
    """Where Fuzz puts a new thing, and why in a few words: an urgent one at the top, the rest at the end."""
    rows = ordered(core, pid)
    if urgent and rows:
        return rows[0]["rank"] - STEP, "Moved up: due before your next one"
    return (max((r["rank"] for r in rows), default=0.0) + STEP), None


def _clean_title(text):
    t = " ".join((text or "").split())
    if not t:
        raise FuzzError("Say what it is, in a few words", "title")
    return t[:TITLE_MAX]


def add(core, who, title, note=None, link=None, link_title=None, source_ref=None, task_id=None, series_id=None,
        due=None, actor="human", ch=None, log=None):
    """A thing to discuss with someone. Fuzz places it and says why. Returns (item id, person id)."""
    pid = resolve(core, who)
    title = _clean_title(title)
    p = person(core, pid)
    probe = {"due": due, "task_id": task_id, "urgent": None, "person_id": pid}
    urgent = is_urgent(core, probe, pid)
    rank, why = _place(core, pid, urgent)
    with core.tx(actor):
        aid = core.new_id("agenda_items")
        own = ch is None
        ch = ch or events.Changes()
        ch.agenda(aid, person_id=pid, title=title, note=(note or "").strip()[:NOTE_MAX] or None, rank=rank, urgent=None,
                  why=why, state="open", task_id=task_id, series_id=series_id, source_ref=source_ref, link=link,
                  link_title=link_title, due=due, created_at=core.now_iso())
        if own:
            events.emit(core, "agenda.added", task_id=task_id, changes=ch,
                        data={"item_id": aid, "person_id": pid, "person": p["name"]},
                        log=log or ("status", f"Saved for {first_name(p['name'])}: {title}"))
    write_file(core, pid)
    return aid, pid


def link_task(core, task_id, who, actor="human", quiet=False):
    """The task is for this person: You owe them, or Waiting on them. It shows on their page."""
    t = tasks.require(core, task_id)
    pid = resolve(core, who)
    p = person(core, pid)
    with core.tx(actor):
        ch = events.Changes()
        ch.task(t["id"], person_id=pid)
        events.emit(core, "task.person_linked", task_id=t["id"], changes=ch, data={"person_id": pid, "quiet": quiet},
                    log=("status", f"For {p['name']}."))
    write_file(core, pid)
    return pid


def unlink_task(core, task_id):
    t = tasks.require(core, task_id)
    if not t.get("person_id"):
        raise FuzzError("This task isn't for anyone", "task_id", 409)
    pid = t["person_id"]
    with core.tx("human"):
        ch = events.Changes()
        ch.task(t["id"], person_id=None)
        events.emit(core, "task.person_unlinked", task_id=t["id"], changes=ch, data={"person_id": pid},
                    log=("status", "You took this off their page."))
    write_file(core, pid)


def save_task(core, task_id, who, card=None):
    """Save for Dana, from a Triage card: the task closes as "Saved for Dana" and a thing to discuss takes its
    place, linked to it. Undo reopens the task and takes the thing away. Returns {item_id, person_id, said}."""
    t = tasks.require(core, task_id)
    if t["state"] not in states.LIVE:
        raise FuzzError("This task is already closed", "task_id", 409)
    pid = resolve(core, who)
    p = person(core, pid)
    first = first_name(p["name"])
    src = core.one("SELECT link, title FROM sources WHERE task_id=? AND user_id=? AND withdrawn=0 AND link IS NOT NULL "
                   "AND role IN ('origin','link') ORDER BY role='origin' DESC, id LIMIT 1", (t["id"], core.user_id))
    with core.tx("human"):
        ch = events.Changes()
        tasks.move(core, ch, t, "letgo", card=card, add_tags=("saved_for",), reason=f"Saved for {first}", question=None,
                   person_id=pid)
        if card:
            cards.mark_answered(core, ch, card, "save_for", pid)
        aid, _ = add(core, pid, t["title"], link=(src or {}).get("link"), link_title=(src or {}).get("title"),
                     task_id=t["id"], series_id=t.get("series_id"), ch=ch)
        events.emit(core, "agenda.added", task_id=t["id"], changes=ch,
                    data={"item_id": aid, "person_id": pid, "person": p["name"], "from_task": True},
                    log=("status", f"Saved for {first}, for {talk(core, pid)}."))
        cards.sync(core, t["id"])
    write_file(core, pid)
    return {"item_id": aid, "person_id": pid, "said": said_saved(core, pid)}


def said_saved(core, pid):
    """Fuzz's line after a save: "Saved for Dana, for Thursday’s 1:1. I’ll bring it up that morning." """
    first = first_name(person(core, pid)["name"])
    o = one_on_one(core, pid)
    if o and o.get("next_at"):
        return f"Saved for {first}, for {talk(core, pid)}. I’ll bring it up that morning."
    return f"Saved for {first}, for next time you talk. It’s on {first}’s page."


def _change(core, it, typ, log=None, data=None, **fields):
    with core.tx("human"):
        ch = events.Changes()
        ch.agenda(it["id"], **fields)
        events.emit(core, typ, task_id=it.get("task_id"), changes=ch, log=log,
                    data=dict({"item_id": it["id"], "person_id": it["person_id"]}, **(data or {})))
    write_file(core, it["person_id"])


def edit(core, aid, title=None, note=None):
    it = _get(core, aid)
    f = {}
    if title is not None:
        f["title"] = _clean_title(title)
    if note is not None:
        f["note"] = note.strip()[:NOTE_MAX] or None
    if not f:
        raise FuzzError("Change the title or the note", "title")
    _change(core, it, "agenda.edited", log=("status", f"Changed: {f.get('title', it['title'])}"), data={"from": it["title"]}, **f)


def tick(core, aid):
    """Ticked: covered, in the meeting or anywhere else. Undo unticks it."""
    it = _get(core, aid)
    if it["state"] != "open":
        raise FuzzError("This one's already closed", "item_id", 409)
    _change(core, it, "agenda.covered", log=("status", f"Covered: {it['title']}"), closed_at=core.now_iso(), closed_note="You ticked it.", state="covered")


def let_go(core, aid):
    it = _get(core, aid)
    if it["state"] != "open":
        raise FuzzError("This one's already closed", "item_id", 409)
    _change(core, it, "agenda.let_go", log=("status", f"Let go: {it['title']}"), closed_at=core.now_iso(), closed_note="You let it go.", state="let_go")


def to_task(core, aid, kind="owe"):
    """It turns into a task you owe them, or one you're waiting on them for. The two stay linked."""
    it = _get(core, aid)
    if it["state"] != "open":
        raise FuzzError("This one's already closed", "item_id", 409)
    if kind not in ("owe", "wait"):
        raise FuzzError("kind is owe or wait", "kind")
    p = person(core, it["person_id"])
    with core.tx("human"):
        tid = tasks.capture(core, it["title"])
        ch = events.Changes()
        ch.task(tid, person_id=p["id"])
        ch.agenda(it["id"], state="tasked", task_id=tid, closed_at=core.now_iso(),
                  closed_note=("You owe " if kind == "owe" else "Waiting on ") + first_name(p["name"]))
        events.emit(core, "agenda.tasked", task_id=tid, changes=ch, data={"item_id": it["id"], "person_id": p["id"], "kind": kind},
                    log=("status", f"From a thing to discuss with {p['name']}."))
        if kind == "wait":
            tasks.wait(core, tid, on=p["name"])
    write_file(core, p["id"])
    return tid


def set_urgent(core, aid, on):
    """Add or take off the label. On, it moves above the unlabelled ones; off, it stays where it is."""
    it = _get(core, aid)
    pid = it["person_id"]
    rows = ordered(core, pid)
    f = {"urgent": 1 if on else 0}
    if on:
        f["rank"] = rows[0]["rank"] - STEP if rows and rows[0]["id"] != it["id"] else it["rank"]
        f["why"] = None
    else:   # it sits at the top of the unlabelled ones: where it was on screen
        rest = [r for r in rows if not r["is_urgent"] and r["id"] != it["id"]]
        f["rank"] = rest[0]["rank"] - STEP / 4 if rest else it["rank"]
    _change(core, it, "agenda.reprioritized", log=("status", ("Urgent: " if on else "Not urgent: ") + it["title"]),
            data={"urgent": bool(on)}, **f)


def move(core, aid, to):
    """Put it at position `to` (0 is the top) in To discuss. Your order wins: Fuzz doesn't reorder it."""
    it = _get(core, aid)
    rows = [r for r in ordered(core, it["person_id"]) if r["id"] != it["id"]]
    try:
        to = max(0, min(int(to), len(rows)))
    except (TypeError, ValueError):
        raise FuzzError("to is a position in the list, 0 at the top", "to")
    if not rows:
        return
    if to == 0:
        rank = rows[0]["rank"] - STEP
    elif to == len(rows):
        rank = rows[-1]["rank"] + STEP
    else:
        a, b = rows[to - 1]["rank"], rows[to]["rank"]
        rank = (a + b) / 2 if a < b else a + 0.001
    f = {"rank": rank, "why": None}
    # moving it among the urgent ones, or out of them, sets the label to match where you put it
    above, below = rows[to - 1] if to else None, rows[to] if to < len(rows) else None
    if True:   # where you put it says whether it's urgent
        if above is not None and above["is_urgent"] and (below is None or below["is_urgent"]):
            f["urgent"] = 1
        elif below is not None and not below["is_urgent"] and (above is None or not above["is_urgent"]):
            f["urgent"] = 0 if is_urgent(core, it) else it.get("urgent")
    _change(core, it, "agenda.reprioritized", log=("status", f"Moved: {it['title']}"), data={"to": to}, **f)


# ---------------------------------------------------------------- the morning of a 1:1

def _today(core):
    return core.now().astimezone(timeres.local_tz(core)).date()


def _before_cards(core, pid=None, status=None):
    rows = core.all("SELECT * FROM cards WHERE user_id=? AND kind='one_on_one'" + (" AND status=?" if status else "") + " ORDER BY id",
                    (core.user_id,) + ((status,) if status else ()))
    return [c for c in rows if pid is None or (c.get("payload") or {}).get("person_id") == pid]


def raise_before_cards(core):
    """On the day of a 1:1, before it starts: one card, "Your 1:1 with Dana is at 2. Here’s what’s between
    you." Only when something is open with her, and only once for that 1:1. A card whose 1:1 has started is
    put away: the meeting view takes over then. Returns the new card ids."""
    now, today, made = core.now(), _today(core), []
    for c in _before_cards(core, status="open"):   # its 1:1 has started
        at = parse_iso((c.get("payload") or {}).get("next_at") or "")
        if at and at <= now:
            with core.tx("system"):
                ch = events.Changes()
                ch.card(c["id"], status="expired", answer={"option": None, "value": None})
                events.emit(core, "card.expired", changes=ch, data={"kind": "one_on_one", "card_id": c["id"]})
    for key, o in one_on_ones(core).items():
        nxt = o.get("next_at")
        if not nxt:
            continue
        at = parse_iso(nxt)
        if at <= now or _local(core, nxt).date() != today:
            continue
        pid = int(key)
        if any((c.get("payload") or {}).get("next_at") == nxt for c in _before_cards(core, pid)):
            continue
        try:
            p = person(core, pid)
        except FuzzError:
            continue
        if not (items(core, pid) or tasks_for(core, pid) or _found_open(core, pid, nxt)):
            continue   # nothing open, and nothing Fuzz found: no card
        first = first_name(p["name"])
        with core.tx("system"):
            made.append(cards.create(core, "one_on_one", None,
                                     prompt=f"Your 1:1 with {first} is at {_clock(core, nxt)}. Here’s what’s between you.",
                                     reason=f"1:1 · {p['name']} · today at {_clock(core, nxt)}" + (f" · {o['title']}" if o.get("title") else ""),
                                     payload={"person_id": pid, "next_at": nxt, "first": first}, where="front"))
    return made


# What Fuzz found for the 1:1 (docs/one-on-ones.md, 5): before a 1:1, the executor looks for things that aren't
# saved yet (a question the person asked that has no answer, what moved in a series you share) and reports up to
# three. They show on the morning card apart from what you saved, each with Keep (it's saved to discuss) or Skip.
# user_state["one_on_one_found"] = {person id: {next_at, items: [{key, title, sub, link, link_title, state}]}}, state
# open | kept | skipped. A person's entry is for one 1:1: the next one starts afresh.

PREP_AHEAD = timedelta(hours=18)   # how long before a 1:1 Fuzz asks the executor to look
FOUND_MAX = 3


def found(core):
    return _json_state(core, "one_on_one_found", {})


def to_prep(core):
    """whoami's one_on_one_prep: each 1:1 starting within PREP_AHEAD that Fuzz hasn't looked for yet, with what's
    already open, so nothing saved comes back as a suggestion."""
    now, have, out = core.now(), found(core), []
    for key, o in one_on_ones(core).items():
        at = parse_iso(o.get("next_at") or "")
        if not at or at <= now or at - now > PREP_AHEAD or (have.get(key) or {}).get("next_at") == o["next_at"]:
            continue
        try:
            p = person(core, int(key))
        except FuzzError:
            continue
        out.append({"person_id": p["id"], "person": {"name": p["name"], "email": p.get("email")}, "next_at": o["next_at"],
                    "open": [x["title"] for x in _open_things(core, p["id"])]})
    return out


def report_prep(core, person_id, next_at, items=None, actor="fuzz:executor"):
    """What the executor found for a 1:1 ({title, sub, link?, link_title?}), or none. Call it once per 1:1."""
    pid = person(core, person_id)["id"]
    o = one_on_one(core, pid)
    if not o or o.get("next_at") != next_at:
        raise FuzzError("next_at is the 1:1's start, as whoami's one_on_one_prep gave it", "next_at")
    rows = []
    for i, f in enumerate(items or []):
        if not isinstance(f, dict) or not (f.get("title") or "").strip():
            raise FuzzError(f"items[{i}] is {{title, sub, link?, link_title?}}", f"items[{i}].title")
        rows.append({"key": hashlib.sha1(f"{next_at}|{f['title']}".encode()).hexdigest()[:10],
                     "title": _clean_title(f["title"]), "sub": (f.get("sub") or "").strip()[:80] or None,
                     "link": f.get("link") or None, "link_title": (f.get("link_title") or "").strip()[:60] or None,
                     "state": "open"})
    if len(rows) > FOUND_MAX:
        raise FuzzError(f"At most {FOUND_MAX}: the ones most worth raising", "items")
    have = found(core)
    have[str(pid)] = {"next_at": next_at, "items": rows}
    with core.tx(actor):
        ch = events.Changes()
        ch.state("one_on_one_found", json.dumps(have))
        events.emit(core, "people.prepped", changes=ch, data={"person_id": pid, "next_at": next_at, "found": len(rows)})
    return {"found": len(rows)}


def _found_open(core, pid, next_at):
    f = found(core).get(str(pid)) or {}
    return [x for x in f.get("items") or [] if x["state"] == "open"] if f.get("next_at") == next_at else []


def answer_found(core, pid, key, keep):
    """Keep: it's saved to discuss, with its link. Skip: it goes. Either way, one Undo."""
    have = found(core)
    f = have.get(str(pid)) or {}
    x = next((i for i in f.get("items") or [] if i["key"] == key), None)
    if not x or x["state"] != "open":
        raise FuzzError("That one's already kept or skipped", "key", 409)
    x["state"] = "kept" if keep else "skipped"
    first = first_name(person(core, pid)["name"])
    with core.tx("human"):
        ch = events.Changes()
        ch.state("one_on_one_found", json.dumps(have))
        aid = None
        if keep:
            aid, _ = add(core, pid, x["title"], link=x.get("link"), link_title=x.get("link_title"), ch=ch)
            events.emit(core, "agenda.added", changes=ch, data={"item_id": aid, "person_id": pid, "found": key},
                        log=("status", f"Kept for {first}: {x['title']}"))
        else:
            events.emit(core, "people.found_skipped", changes=ch, data={"person_id": pid, "key": key},
                        log=("status", f"Skipped: {x['title']}"))
    write_file(core, pid)
    return {"item_id": aid}


def card_view(core, v):
    """GET /cards: a 1:1 card carries what's between you as of now, so it's never stale; a task card that's a
    thing to say to someone carries Fuzz's suggestion to save it for them (save_for)."""
    if v.get("kind") == "task":
        sug = suggestion(core, v)
        return dict(v, payload=dict(v.get("payload") or {}, save_for=sug)) if sug else v
    if v.get("kind") != "one_on_one":
        return v
    pid = (v.get("payload") or {}).get("person_id")
    try:
        pg = page(core, pid)
    except FuzzError:
        return v
    th = {k: pg[k] for k in ("person", "discuss", "owe", "waiting")}
    th["found"] = _found_open(core, pid, (v.get("payload") or {}).get("next_at")) if v.get("status") == "open" else []
    return dict(v, payload=dict(v.get("payload") or {}, things=th))


def answer_before(core, card, option):
    """Looks good, or Open it for the meeting: the card goes, and nothing about the meeting is sent or changed.
    Not now: it goes to the end of the list, and comes back before the 1:1."""
    pay = card.get("payload") or {}
    first = pay.get("first") or "them"
    with core.tx("human"):
        ch = events.Changes()
        if option == "not_now":
            ch.card(card["id"], order_key=cards.next_order(core, "back"), postponed=(card.get("postponed") or 0) + 1)
            log = f"Your 1:1 with {first}: later."
        else:
            cards.mark_answered(core, ch, card, option)
            log = f"Ready for your 1:1 with {first}. Nothing was sent."
        events.emit(core, "card.answered", changes=ch, log=("status", log),
                    data={"kind": "one_on_one", "option": option, "person_id": pay.get("person_id")})
    return {"person_id": pay.get("person_id")}


# ---------------------------------------------------------------- after the 1:1 (docs/one-on-ones.md, 6)
#
# Once a 1:1 starts it's kept in user_state["one_on_ones_held"]: [{key, person_id, start, end, title, state}].
#   pending  it hasn't ended yet
#   asking   Fuzz asked whether he can read 1:1 transcripts (one_on_one_ask)
#   reading  the executor reads the Meet transcript (whoami's one_on_one_transcripts, report_one_on_one)
#   done     the follow-up card is up (one_on_one_followup), or there was nothing to follow up
# The core never reads a transcript itself: the executor does, with its own connector, and hands in one line
# and a link per thing, never the transcript.

TRANSCRIPTS = "meet_transcripts:one_on_ones"   # the source grant: Yes, for my 1:1s
READ_WITHIN = timedelta(days=1)                # a transcript not ready by then: the follow-up comes anyway
ASK_AGAIN = timedelta(days=30)                 # after Not now, Fuzz asks about transcripts again this much later
TICKED_WITHIN = timedelta(hours=3)             # a tick this long after the end still counts as in the meeting
STALE_AFTER = 3                                # Next time this many times: "Still worth raising?"
KEEP_HELD = timedelta(days=60)
PICKS = {"discuss": ("covered", "next", "owe", "wait", "let_go"), "owe": ("done", "next", "let_go"),
         "wait": ("done", "next", "let_go")}
OUTCOMES = {"discuss": ("covered", "next", "owe", "wait"), "owe": ("done", "next"), "wait": ("done", "next")}


def held(core):
    v = (core.one("SELECT value FROM user_state WHERE user_id=? AND key='one_on_ones_held'", (core.user_id,)) or {}).get("value")
    try:
        return json.loads(v) if v else []
    except (TypeError, ValueError):
        return []


def _put_held(core, ch, rows):
    cut = iso(core.now() - KEEP_HELD)
    ch.state("one_on_ones_held", json.dumps([h for h in rows if h["state"] != "done" or h["end"] >= cut]))


def _note_held(core, ch, known):
    """Each 1:1 that has started goes on the held list once, so it gets a follow-up after it ends."""
    rows, now = held(core), core.now()
    keys = {h["key"] for h in rows}
    new = []
    for key, o in (known or {}).items():
        at = parse_iso(o.get("next_at") or "")
        if not at or at > now or f"{key}@{o['next_at']}" in keys:
            continue
        end = o.get("ends_at") or iso(at + DEFAULT_LENGTH)
        new.append({"key": f"{key}@{o['next_at']}", "person_id": int(key), "start": o["next_at"], "end": end,
                    "title": o.get("title"), "state": "pending"})
    if new:
        _put_held(core, ch, rows + new)
    return new


def _granted(core):
    return bool(core.one("SELECT 1 FROM grants WHERE user_id=? AND scope='source' AND resource=? AND kind='always'",
                         (core.user_id, TRANSCRIPTS)))


def settings(core):
    return {"read_transcripts": _granted(core)}


def set_transcripts(core, on):
    """Settings › What I can do: on is the same grant as Yes, for my 1:1s; off revokes it. One already being read is
    still read; the next isn't."""
    if on == _granted(core):
        return settings(core)
    with core.tx("human"):
        ch = events.Changes()
        if on:
            ch.grant(core.new_id("grants"), scope="source", resource=TRANSCRIPTS, kind="always", task_id=None)
        else:
            for g in core.all("SELECT id FROM grants WHERE user_id=? AND scope='source' AND resource=? AND kind='always'",
                              (core.user_id, TRANSCRIPTS)):
                ch.grant(g["id"], kind="revoked")
            ch.state("transcripts_asked_at", core.now_iso())   # you said no: Fuzz doesn't ask again for a while
        events.emit(core, "permission.granted" if on else "permission.denied", changes=ch,
                    data={"resource": TRANSCRIPTS, "on": on},
                    log=("status", "I’ll read your 1:1 transcripts." if on else "I won’t read your 1:1 transcripts."))
    return settings(core)


def _state(core, key):
    return (core.one("SELECT value FROM user_state WHERE user_id=? AND key=?", (core.user_id, key)) or {}).get("value")


def _open_cards(core, kind):
    return core.all("SELECT * FROM cards WHERE user_id=? AND kind=? AND status='open' ORDER BY id", (core.user_id, kind))


def _span(core, h):
    """"today 2–2:30", "Thursday 2–2:30" """
    return f"{_day(core, h['start'])} {_clock(core, h['start'])}–{_clock(core, h['end'])}"


def raise_after_cards(core):
    """From the scheduler's tick. A 1:1 that ended: Fuzz reads its transcript if you said yes, asks once if
    you haven't, and otherwise puts up the follow-up from what you ticked. One not read within a day gets its
    follow-up anyway. Returns the new card ids."""
    now, made = core.now(), []
    with core.tx("system"):
        ch = events.Changes()
        if _note_held(core, ch, one_on_ones(core)):
            events.emit(core, "people.one_on_one_held", changes=ch, data={})
    rows = held(core)
    asking = bool(_open_cards(core, "one_on_one_ask"))
    asked = parse_iso(_state(core, "transcripts_asked_at") or "")
    for h in rows:
        if h["state"] not in ("pending", "reading") or parse_iso(h["end"]) > now:
            continue
        try:
            p = person(core, h["person_id"])
        except FuzzError:
            h["state"] = "done"
            continue
        first = first_name(p["name"])
        if h["state"] == "reading":
            if parse_iso(h["end"]) + READ_WITHIN <= now:
                with core.tx("system"):
                    made.append(_followup(core, h, p, why="The transcript wasn’t ready within a day, so I only know what you ticked."))
                    h["state"] = "done"
                    ch = events.Changes()
                    _put_held(core, ch, rows)
                    events.emit(core, "people.one_on_one_followed", changes=ch, data={"person_id": p["id"], "read": False})
            continue
        if _granted(core):
            h["state"] = "reading"
            with core.tx("system"):
                ch = events.Changes()
                _put_held(core, ch, rows)
                events.emit(core, "people.one_on_one_reading", changes=ch, data={"person_id": p["id"]})
            continue
        if asking:
            continue   # the answer to the open one decides this one too
        with core.tx("system"):
            if asked and asked + ASK_AGAIN > now:   # you said Not now lately: from your ticks only
                made.append(_followup(core, h, p, why="Without the transcript I only know what you ticked."))
                h["state"] = "done"
            else:
                made.append(cards.create(core, "one_on_one_ask", None, prompt="Can I read the transcripts of your 1:1s?",
                                         reason=f"1:1 · {p['name']} · ended {_clock(core, h['end'])}",
                                         payload={"key": h["key"], "person_id": p["id"], "first": first}, where="front"))
                h["state"] = "asking"
                asking = True
            ch = events.Changes()
            _put_held(core, ch, rows)
            events.emit(core, "people.one_on_one_followed", changes=ch, data={"person_id": p["id"], "asked": h["state"] == "asking"})
    return made


def answer_ask(core, card, option):
    """Yes, for my 1:1s (a grant, from now on), Just this one, or Not now: the follow-up comes from your ticks,
    and Fuzz asks again in a month."""
    pay = card.get("payload") or {}
    rows = held(core)
    mine = [h for h in rows if h["state"] == "asking"]
    first = pay.get("first") or "them"
    with core.tx("human"):
        ch = events.Changes()
        cards.mark_answered(core, ch, card, option)
        if option == "yes_all":
            ch.grant(core.new_id("grants"), scope="source", resource=TRANSCRIPTS, kind="always", task_id=None)
        if option == "not_now":
            ch.state("transcripts_asked_at", core.now_iso())
        new = []
        for h in mine:
            if option == "not_now":
                try:
                    p = person(core, h["person_id"])
                except FuzzError:
                    h["state"] = "done"
                    continue
                new.append(_followup(core, h, p, why="Without the transcript I only know what you ticked."))
                h["state"] = "done"
            elif option == "yes_all" or h["key"] == pay.get("key"):
                h["state"] = "reading"
            else:
                h["state"] = "pending"   # Just this one: the next one that ended is asked about on its own
        _put_held(core, ch, rows)
        log = {"yes_all": f"Reading the transcript against what’s between you and {first}. The follow-up comes up when it’s ready.",
               "just_this": f"Reading this one’s transcript against what’s between you and {first}. The follow-up comes up when it’s ready.",
               "not_now": "Okay. Without the transcript I only know what you ticked."}[option]
        events.emit(core, "card.answered", changes=ch, log=("status", log),
                    data={"kind": "one_on_one_ask", "option": option, "person_id": pay.get("person_id")})
    return {"person_id": pay.get("person_id"), "followups": new, "said": log}


def to_read(core):
    """whoami's one_on_one_transcripts: the 1:1s whose Meet transcript Fuzz wants read, each with what's
    between you to read it against."""
    out = []
    for h in held(core):
        if h["state"] != "reading":
            continue
        try:
            p = person(core, h["person_id"])
        except FuzzError:
            continue
        rows = _rows(core, h, p)
        out.append({"person_id": p["id"], "person": {"name": p["name"], "email": p.get("email")}, "start": h["start"],
                    "end": h["end"], "title": h.get("title"),
                    "things": [{"ref": r["ref"], "kind": r["kind"], "title": r["title"], "ticked": r["ticked"]} for r in rows]})
    return out


def report_transcript(core, person_id, start, found=None, transcript_link=None, recording_link=None, no_transcript=None,
                      actor="fuzz:executor"):
    """The executor read a 1:1's transcript (or found none). found: [{ref, outcome, line, at?, link?, unsure?}]
    for the things that came up; a thing left out didn't. Puts up the follow-up card."""
    rows = held(core)
    try:
        pid = int(person_id)
    except (TypeError, ValueError):
        raise FuzzError("person_id is one of whoami's one_on_one_transcripts", "person_id")
    want = parse_iso(start or "")
    h = next((x for x in rows if x["state"] == "reading" and x["person_id"] == pid
              and (want is None or abs((parse_iso(x["start"]) - want).total_seconds()) < 120)), None)
    if h is None:
        raise FuzzError("That 1:1 isn't waiting for its transcript: check whoami's one_on_one_transcripts", "start", 409)
    if found is not None and not isinstance(found, list):
        raise FuzzError("found is a list of {ref, outcome, line, at?, link?, unsure?}", "found")
    p = person(core, pid)
    heard = {}
    for i, f in enumerate(found or []):
        if not isinstance(f, dict) or not f.get("ref"):
            raise FuzzError(f"found[{i}] needs a ref from the things you were given", f"found[{i}]")
        heard[str(f["ref"])] = f
    with core.tx(actor):
        why = None
        if no_transcript or found is None:
            why = ((no_transcript or "There’s no transcript for this one").strip().rstrip(".")[:160]
                   + ", so I only know what you ticked.")
        cid = _followup(core, h, p, heard=None if why else heard, why=why,
                        links={"transcript": transcript_link, "recording": recording_link})
        h["state"] = "done"
        ch = events.Changes()
        _put_held(core, ch, rows)
        events.emit(core, "people.one_on_one_followed", changes=ch, data={"person_id": pid, "read": not why})
    return {"card_id": cid}


def _rows(core, h, p, heard=None, blank=False):
    """The follow-up's lines: what's between you, and what you ticked in the meeting, each with Fuzz's pick."""
    start, end = h["start"], iso(parse_iso(h["end"]) + TICKED_WITHIN)
    out = []
    covered = core.all("SELECT * FROM agenda_items WHERE user_id=? AND person_id=? AND state='covered' AND closed_at>=? "
                       "AND closed_at<=? AND closed_note='You ticked it.' ORDER BY rank, id", (core.user_id, p["id"], start, end))
    for it in covered + ordered(core, p["id"]):
        out.append({"ref": f"a{it['id']}", "kind": "discuss", "title": it["title"], "urgent": bool(it.get("is_urgent")),
                    "ticked": it["state"] == "covered"})
    for t in core.all("SELECT * FROM tasks WHERE user_id=? AND person_id=? AND state!='merged' ORDER BY order_key, id",
                      (core.user_id, p["id"])):
        kind = "wait" if t["state"] == "waiting" else "owe"
        ticked = t["state"] == "done" and start <= (t.get("state_changed_at") or "") <= end
        if t["state"] in states.LIVE or ticked:
            out.append({"ref": f"t{t['id']}", "kind": kind, "title": t["title"], "urgent": False, "ticked": ticked,
                        "due": t.get("due")})
    for r in out:
        f = (heard or {}).get(r["ref"])
        r.update(pick=None, line="", at=None, link=None, unsure=False)
        if r["ticked"]:
            r["pick"] = "covered" if r["kind"] == "discuss" else "done"
            r["line"] = "You ticked it." + (f" I heard: {_line(f)}" if f and _line(f) else "")
        elif f:
            out_ = f.get("outcome")
            r["unsure"] = bool(f.get("unsure"))
            r["pick"] = out_ if out_ in OUTCOMES[r["kind"]] and not r["unsure"] else "next"
            r["line"] = _line(f) or ("I think this came up, but nothing was settled." if r["pick"] == "next" else "")
        elif heard is not None:
            r["pick"] = "next"
            r["line"] = "It didn’t come up." if r["kind"] == "discuss" else \
                "Not mentioned." + (f" Still due {_day(core, r['due'])}." if r.get("due") else "")
        elif not blank:
            r["pick"] = "next"
        if f:
            r["at"] = (str(f.get("at") or "").strip()[:12]) or None
            r["link"] = f.get("link") if str(f.get("link") or "").startswith(("http://", "https://")) else None
        r.pop("due", None)
    return out


def _line(f):
    return " ".join(str((f or {}).get("line") or "").split())[:200]


def _followup(core, h, p, heard=None, why=None, links=None):
    """The follow-up card, inside the caller's transaction. Without a transcript (why says so) only what you
    ticked is filled in, and you pick the rest."""
    rows = _rows(core, h, p, heard=heard, blank=bool(why))
    first = first_name(p["name"])
    links = {k: v for k, v in (links or {}).items() if str(v or "").startswith(("http://", "https://"))}
    if not rows:
        return None
    return cards.create(core, "one_on_one_followup", None, prompt=f"How it went with {first}",
                        reason=f"1:1 · {p['name']} · {_span(core, h)}" + ("" if why else " · from the Meet transcript and your ticks"),
                        payload={"key": h["key"], "person_id": p["id"], "first": first, "start": h["start"], "end": h["end"],
                                 "rows": rows, "blank": bool(why), "why": why, "links": links,
                                 "next": talk(core, p["id"])}, where="front")


def answer_followup(core, card, option, value=None):
    """Looks right (or Save): each line as picked. Covered closes it with Fuzz's line and link; Next time leaves
    it where it is; You owe / Waiting on make it a task; Let it go. Not now: nothing changes. One Undo."""
    pay = card.get("payload") or {}
    pid, first = pay.get("person_id"), pay.get("first") or "them"
    picks = {r["ref"]: r.get("pick") for r in pay.get("rows") or []}
    changed = (value or {}).get("picks") if isinstance(value, dict) else None
    for ref, pick in (changed or {}).items():
        row = next((r for r in pay.get("rows") or [] if r["ref"] == ref), None)
        if row is None or pick not in PICKS[row["kind"]]:
            raise FuzzError(f"{ref} can't be {pick}", "picks")
        picks[ref] = pick
    counts = {"owe": 0, "wait": 0, "covered": 0, "next": 0, "let_go": 0}
    stale = []
    with core.tx("human"):
        ch = events.Changes()
        cards.mark_answered(core, ch, card, option, {"picks": picks} if option == "looks_right" else None)
        if option == "not_now":
            events.emit(core, "card.answered", changes=ch, log=("status", f"Kept as it was, for {talk(core, pid)}."),
                        data={"kind": "one_on_one_followup", "option": option, "person_id": pid})
            return {"person_id": pid, "counts": counts}
        events.emit(core, "card.answered", changes=ch, log=("status", f"Saved to {first}’s page."),
                    data={"kind": "one_on_one_followup", "option": option, "person_id": pid})
        for r in pay.get("rows") or []:
            pick = picks.get(r["ref"]) or "next"
            if r["kind"] == "discuss":
                it = core.one("SELECT * FROM agenda_items WHERE id=? AND user_id=?", (int(r["ref"][1:]), core.user_id))
                if not it:
                    continue
                if it["state"] == "covered" and r["ticked"]:
                    if pick == "covered":   # your tick, now with what Fuzz heard
                        c = events.Changes()
                        c.agenda(it["id"], closed_note=r.get("line") or it.get("closed_note"), closed_link=r.get("link"))
                        events.emit(core, "agenda.edited", changes=c, data={"item_id": it["id"], "person_id": pid})
                        counts["covered"] += 1
                        continue
                    c = events.Changes()   # you ticked it, then said it wasn't covered: open again
                    c.agenda(it["id"], state="open", closed_at=None, closed_note=None)
                    events.emit(core, "agenda.carried", changes=c, data={"item_id": it["id"], "person_id": pid, "reopened": True})
                    it = dict(it, state="open")
                if it["state"] != "open":
                    continue
                c = events.Changes()
                if pick == "covered":
                    c.agenda(it["id"], state="covered", closed_at=core.now_iso(), closed_link=r.get("link"),
                             closed_note=r.get("line") or f"Covered in your 1:1.")
                    events.emit(core, "agenda.covered", changes=c, data={"item_id": it["id"], "person_id": pid},
                                log=("status", f"Covered: {it['title']}"))
                elif pick == "let_go":
                    c.agenda(it["id"], state="let_go", closed_at=core.now_iso(), closed_note="You let it go.")
                    events.emit(core, "agenda.let_go", changes=c, data={"item_id": it["id"], "person_id": pid},
                                log=("status", f"Let go: {it['title']}"))
                elif pick in ("owe", "wait"):
                    to_task(core, it["id"], pick)
                else:
                    n = (it.get("carried") or 0) + 1
                    f = {"carried": n}
                    if r.get("line") and r["line"] != "It didn’t come up.":
                        f["why"] = r["line"][:120]
                    c.agenda(it["id"], **f)
                    events.emit(core, "agenda.carried", changes=c, data={"item_id": it["id"], "person_id": pid, "times": n})
                    if n >= STALE_AFTER:
                        stale.append(it)
                counts[pick if pick in counts else "next"] += 1
            else:
                t = tasks.get(core, int(r["ref"][1:]))
                if not t or t["state"] not in states.LIVE:
                    continue
                if pick == "done":
                    tasks.done(core, t["id"])
                elif pick == "let_go":
                    tasks.let_go(core, t["id"])
                counts["covered" if pick == "done" else pick] += 1
        for it in stale:
            _raise_stale(core, it, first)
    write_file(core, pid)
    return {"person_id": pid, "counts": counts}


# ---------------------------------------------------------------- "Still worth raising?"

def _raise_stale(core, it, first):
    if any((c.get("payload") or {}).get("item_id") == it["id"] for c in _open_cards(core, "thing_stale")):
        return None
    since = _local(core, it["created_at"]) if it.get("created_at") else None
    return cards.create(core, "thing_stale", None, prompt=it["title"],
                        reason=f"For {first} · to discuss since {since.day} {since.strftime('%B')}" if since else f"For {first}",
                        payload={"item_id": it["id"], "person_id": it["person_id"], "first": first})


def answer_stale(core, card, option):
    """Keep raising it (it stays where it is, and Fuzz counts afresh), Let it go, or Not sure yet (asked again
    later)."""
    pay = card.get("payload") or {}
    it = core.one("SELECT * FROM agenda_items WHERE id=? AND user_id=?", (pay.get("item_id"), core.user_id))
    first = pay.get("first") or "them"
    with core.tx("human"):
        ch = events.Changes()
        if option == "not_sure":
            ch.card(card["id"], order_key=cards.next_order(core, "back"), postponed=(card.get("postponed") or 0) + 1)
            events.emit(core, "card.answered", changes=ch, log=("status", "I’ll ask again later."),
                        data={"kind": "thing_stale", "option": option})
            return {"person_id": pay.get("person_id")}
        cards.mark_answered(core, ch, card, option)
        if it and it["state"] == "open":
            if option == "let_go":
                ch.agenda(it["id"], state="let_go", closed_at=core.now_iso(), closed_note="You let it go.")
            else:
                ch.agenda(it["id"], carried=0)
        log = f"Let go: {it['title']}" if option == "let_go" and it else f"It stays on {first}’s page, where it is."
        events.emit(core, "agenda.let_go" if option == "let_go" else "card.answered", changes=ch, log=("status", log),
                    data={"kind": "thing_stale", "option": option, "item_id": pay.get("item_id"), "person_id": pay.get("person_id")})
    if it:
        write_file(core, it["person_id"])
    return {"person_id": pay.get("person_id")}


# ---------------------------------------------------------------- watching for done (docs/one-on-ones.md, 7)
#
# The executor watches the sources you've allowed for a thing for someone being done: whoami's things_to_watch,
# each person at most once a day, and report_things_done. Fuzz never closes one on his own: one card per person,
# "Looks done with Dana", each line with where he saw it. Not now (or Not yet on a line) and he won't bring the
# same evidence back for two weeks.

WATCH_EVERY = timedelta(days=1)
DECLINED_FOR = timedelta(days=14)
WHERE = {"slack": "Slack", "email": "email", "meeting": "a meeting", "doc": "a doc"}
DONE_PICKS = ("done", "not_yet", "let_go")
OFFER_PILE = 3                        # this many to discuss, with no 1:1: Fuzz offers once to draft a message
OFFER_WAITED = timedelta(days=21)     # or one has waited this long


def _json_state(core, key, default):
    try:
        v = json.loads(_state(core, key) or "null")
    except (TypeError, ValueError):
        v = None
    return default if v is None else v


def _open_things(core, pid):
    out = [{"ref": f"a{it['id']}", "kind": "discuss", "title": it["title"], "since": it.get("created_at")}
           for it in ordered(core, pid)]
    for t in tasks_for(core, pid):
        out.append({"ref": f"t{t['id']}", "kind": "wait" if t["state"] == "waiting" else "owe", "title": t["title"],
                    "since": t.get("created_at")})
    return out


def to_watch(core):
    """whoami's things_to_watch: each person with something open, unless Fuzz looked in the last day, a
    "Looks done" card for them is waiting, or a 1:1 of theirs is being followed up."""
    checked = _json_state(core, "things_watch_checked", {})
    now = core.now()
    busy = {(c.get("payload") or {}).get("person_id") for c in _open_cards(core, "things_done")}
    busy |= {h["person_id"] for h in held(core) if h["state"] in ("pending", "asking", "reading")}
    out = []
    for r in people_with_things(core):
        pid = r["person"]["id"]
        last = parse_iso(checked.get(str(pid)) or "")
        if pid in busy or (last and last + WATCH_EVERY > now):
            continue
        things = _open_things(core, pid)
        if things:
            p = person(core, pid)
            out.append({"person_id": pid, "person": {"name": p["name"], "email": p.get("email")}, "things": things})
    return out


def report_done(core, person_id, found=None, actor="fuzz:executor"):
    """The executor looked for one of things_to_watch's people. found: [{ref, seen, where?, link?, link_title?}]
    for each thing it saw done; empty when none. Puts up "Looks done with Dana" for you to check."""
    try:
        p = person(core, int(person_id))
    except (TypeError, ValueError):
        raise FuzzError("person_id is one of whoami's things_to_watch", "person_id")
    if found is not None and not isinstance(found, list):
        raise FuzzError("found is a list of {ref, seen, where?, link?, link_title?}", "found")
    open_ = {x["ref"]: x for x in _open_things(core, p["id"])}
    declined = _json_state(core, "things_watch_declined", {})
    cut = iso(core.now() - DECLINED_FOR)
    rows = []
    for i, f in enumerate(found or []):
        if not isinstance(f, dict) or not f.get("ref"):
            raise FuzzError(f"found[{i}] needs a ref from the things you were given", f"found[{i}]")
        x = open_.get(str(f["ref"]))
        if x is None or not str(f.get("seen") or "").strip():
            continue
        link = f.get("link") if str(f.get("link") or "").startswith(("http://", "https://")) else None
        d = declined.get(x["ref"])
        if d and d.get("at", "") >= cut and d.get("link") == link:
            continue   # you said not yet to this, lately
        rows.append({"ref": x["ref"], "kind": x["kind"], "title": x["title"], "pick": "done",
                     "seen": " ".join(str(f["seen"]).split())[:200], "where": f.get("where") if f.get("where") in WHERE else None,
                     "link": link, "link_title": (str(f.get("link_title") or "").strip()[:40] or ("Link" if link else None))})
    checked = _json_state(core, "things_watch_checked", {})
    checked[str(p["id"])] = core.now_iso()
    first = first_name(p["name"])
    with core.tx(actor):
        ch = events.Changes()
        ch.state("things_watch_checked", json.dumps(checked))
        cid = None
        if rows:
            wheres = []
            for r in rows:
                if r["where"] and WHERE[r["where"]] not in wheres:
                    wheres.append(WHERE[r["where"]])
            seen_in = " and ".join([", ".join(wheres[:-1]), wheres[-1]] if len(wheres) > 1 else wheres)
            cid = cards.create(core, "things_done", None, prompt=f"Looks done with {first}",
                               reason=f"For {first}" + (f" · seen in {seen_in}" if seen_in else ""),
                               payload={"person_id": p["id"], "first": first, "rows": rows})
        events.emit(core, "people.watched", changes=ch, data={"person_id": p["id"], "found": len(rows)})
    return {"card_id": cid, "found": len(rows)}


def answer_done(core, card, option, value=None):
    """Looks right: each line as picked (Done closes it, with where Fuzz saw it; Not yet leaves it; Let it go).
    Not now: they all stay open. One Undo."""
    pay = card.get("payload") or {}
    pid, first = pay.get("person_id"), pay.get("first") or "them"
    rows = pay.get("rows") or []
    picks = {r["ref"]: r.get("pick") or "done" for r in rows}
    for ref, pick in (((value or {}).get("picks") if isinstance(value, dict) else None) or {}).items():
        if ref not in picks or pick not in DONE_PICKS:
            raise FuzzError(f"{ref} can't be {pick}", "picks")
        picks[ref] = pick
    if option == "not_now":
        picks = {k: "not_yet" for k in picks}
    declined = _json_state(core, "things_watch_declined", {})
    closed = 0
    with core.tx("human"):
        ch = events.Changes()
        cards.mark_answered(core, ch, card, option, {"picks": picks} if option == "looks_right" else None)
        for r in rows:
            pick = picks[r["ref"]]
            if pick == "not_yet":
                declined[r["ref"]] = {"at": core.now_iso(), "link": r.get("link")}
                continue
            if r["kind"] == "discuss":
                it = core.one("SELECT * FROM agenda_items WHERE id=? AND user_id=?", (int(r["ref"][1:]), core.user_id))
                if not it or it["state"] != "open":
                    continue
                c = events.Changes()
                if pick == "done":
                    c.agenda(it["id"], state="covered", closed_at=core.now_iso(), closed_note=r["seen"], closed_link=r.get("link"))
                    events.emit(core, "agenda.covered", changes=c, data={"item_id": it["id"], "person_id": pid, "seen": True},
                                log=("status", f"Covered: {it['title']}"))
                else:
                    c.agenda(it["id"], state="let_go", closed_at=core.now_iso(), closed_note="You let it go.")
                    events.emit(core, "agenda.let_go", changes=c, data={"item_id": it["id"], "person_id": pid},
                                log=("status", f"Let go: {it['title']}"))
            else:
                t = tasks.get(core, int(r["ref"][1:]))
                if not t or t["state"] not in states.LIVE:
                    continue
                if pick == "done":
                    tasks.done(core, t["id"])
                else:
                    tasks.let_go(core, t["id"])
            closed += 1
        ch.state("things_watch_declined", json.dumps({k: v for k, v in declined.items()
                                                       if v.get("at", "") >= iso(core.now() - DECLINED_FOR)}))
        log = ("Nothing closed. They stay open." if not closed else "Closed it, with a link to where I saw it." if closed == 1
               else "Closed both, with links to where I saw them." if closed == 2 else f"Closed all {closed}, with links to where I saw them.")
        events.emit(core, "card.answered", changes=ch, log=("status", log),
                    data={"kind": "things_done", "option": option, "person_id": pid, "closed": closed})
    write_file(core, pid)
    return {"person_id": pid, "closed": closed, "said": log}


# ---------------------------------------------------------------- no 1:1: offer once to send them

def _since(core, s):
    d = _local(core, s) if s else None
    return f"{d.day} {d.strftime('%B')}" if d else None


def raise_send_offers(core):
    """From the tick. Someone you have no 1:1 with: once a few things to discuss have piled up, or one has waited
    a few weeks, Fuzz offers once to draft a message to them with them in it. Returns the new card ids."""
    offered = _json_state(core, "things_offered", [])
    made, cut = [], iso(core.now() - OFFER_WAITED)
    for pid in {r["person_id"] for r in core.all("SELECT DISTINCT person_id FROM agenda_items WHERE user_id=? AND state='open'",
                                                 (core.user_id,))}:
        if pid in offered or one_on_one(core, pid):
            continue
        rows = ordered(core, pid)
        if len(rows) < OFFER_PILE and not any((r.get("created_at") or "9") <= cut for r in rows):
            continue
        try:
            p = person(core, pid)
        except FuzzError:
            continue
        first = first_name(p["name"])
        n = len(rows)
        said = (f"You have {NUMBERS.get(n, n)} things for {first}, and no 1:1 to raise them in." if n > 1
                else f"This has waited a few weeks for {first}, and there’s no 1:1 to raise it in.")
        offered.append(pid)
        with core.tx("system"):
            ch = events.Changes()
            ch.state("things_offered", json.dumps(offered))
            events.emit(core, "people.offered", changes=ch, data={"person_id": pid})
            made.append(cards.create(core, "things_send", None, prompt=f"Send {first} what’s been waiting?",
                                     reason=f"For {p['name']} · no 1:1 on your calendar",
                                     payload={"person_id": pid, "first": first, "said": said,
                                              "items": [{"id": r["id"], "title": r["title"],
                                                         "sub": f"You said it on {_since(core, r.get('created_at'))}" if r.get("created_at") else None}
                                                        for r in rows[:8]]}))
    return made


NUMBERS = {2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine"}


def answer_send(core, card, option):
    """Draft a message: a task for Fuzz to draft it, which waits for your OK like any draft. Not now: they stay
    on the page, and Fuzz doesn't ask again."""
    pay = card.get("payload") or {}
    pid, first = pay.get("person_id"), pay.get("first") or "them"
    tid = None
    with core.tx("human"):
        ch = events.Changes()
        cards.mark_answered(core, ch, card, option)
        if option == "draft":
            p = person(core, pid)
            rows = ordered(core, pid)
            lines = "\n".join(f"- {it['title']}" + (f" ({it['note']})" if it.get("note") else "") for it in rows)
            tid = tasks.capture(core, f"Send {p['name']} what’s been waiting")
            tasks.assign(core, tid, instructions=f"Draft a short message to {p['name']}"
                         + (f" ({p['email']})" if p.get("email") else "")
                         + f" with these things I’ve been saving for them, in my voice. It waits for my OK.\n{lines}")
            log = f"I’ll draft it. It waits for your OK, like any draft. The things stay on {first}’s page until you send it."
        else:
            log = f"Okay. They stay on {first}’s page, for next time you talk."
        events.emit(core, "card.answered", changes=ch, log=("status", log),
                    data={"kind": "things_send", "option": option, "person_id": pid, "task_id": tid})
    return {"person_id": pid, "task_id": tid, "said": log}


# ---------------------------------------------------------------- Fuzz suggests it (docs/one-on-ones.md, 2)
#
# When the extractor reads an ask that's a thing to say to one person rather than do, it marks the ask's candidate
# with say_to: {person, kind: question | tell | feedback}. A task card from that ask then leads with Save for Dana,
# with one line on why, when nothing on it is due before the next talk. Worked out as the card is read, so a 1:1
# that moves, or a date added, changes it. You still decide: the rest of the card is as it was.

SAY = {"question": "It’s a question to ask, not something to do", "tell": "It’s something to tell, not to do",
       "feedback": "It’s feedback to give, not something to do"}


def _say_to(core, task_id):
    for r in core.all("SELECT c.payload FROM sources so JOIN candidates c ON c.id=so.candidate_id AND c.user_id=so.user_id "
                      "WHERE so.user_id=? AND so.task_id=? AND so.role='origin' AND so.withdrawn=0 ORDER BY so.id", (core.user_id, task_id)):
        pay = r["payload"]
        try:
            pay = json.loads(pay) if isinstance(pay, str) else pay
        except ValueError:
            continue
        say = (pay or {}).get("say_to")
        who = (say or {}).get("person") or {}
        if who.get("name") or who.get("email"):
            return say
    return None


def _known(core, who):
    """The person entity for a name or email, without making one: None when Fuzz doesn't know them yet."""
    from .matching import entities
    p = {k: who.get(k) for k in ("name", "email", "slack_id") if who.get(k)}
    if entities._is_me(p, core.config.get("me", {})):
        return False
    eid = entities.lookup_person(core, p)
    return entities._follow(core, eid) if eid else None


def _talk_with(core, pid, first):
    """ "Thursday’s 1:1 with Dana", "your 1:1 with Dana on 4 January", or None with no 1:1 to come."""
    nxt = _next_talk(core, pid) if pid else None
    if not nxt:
        return None
    d = _day(core, iso(nxt))
    return f"your 1:1 with {first} on {d}" if " " in d else f"{d}’s 1:1 with {first}"


def suggestion(core, v):
    """Save for Dana as the lead on an ordinary task card in Triage, or None: {name, first, person_id, talk, line}."""
    t = v.get("task") or {}
    if v.get("status") != "open" or t.get("state") != "triage" or v.get("suggested") not in ("assign", "quick"):
        return None
    say = _say_to(core, t["id"])
    if not say:
        return None
    who = say["person"]
    pid = _known(core, who)
    if pid is False:
        return None
    name = person(core, pid)["name"] if pid else who.get("name") or who["email"]
    first = name if "@" in name else first_name(name)
    nxt = _next_talk(core, pid) if pid else None
    if t.get("due") and (nxt is None or parse_iso(t["due"]) < nxt):
        return None   # due before you'd talk: waiting is too late
    talk_ = _talk_with(core, pid, first)
    why = SAY.get(say.get("kind"), "It’s something to say, not do")
    line = (f"This can wait for {talk_}. {why}, and it isn’t due before then." if talk_
            else f"This can wait till you next talk with {first}. {why}.")
    return {"name": name, "first": first, "person_id": pid, "talk": talk_, "line": line, "kind": say.get("kind")}


# ---------------------------------------------------------------- due before the next talk (docs/one-on-ones.md, 4)
#
# A thing to discuss whose date (its own, or its task's, deliverable's or series') falls before the next 1:1, or
# with no 1:1 at all: waiting is too late. Fuzz raises one card ahead of the date, "This is due Wednesday, and
# your 1:1 with Dana is Thursday." Message Dana about it (a draft, sent only with your yes), It's a task now, or
# Thursday is fine. Fuzz asks once per date: user_state["things_due_asked"] = {item id: the date he asked about}.
# If the date moves, the card goes, and comes back for the new date if that's still before the talk.

DUE_AHEAD = timedelta(days=2)   # how far ahead of the date the card comes


def _next_talk(core, pid):
    """The next 1:1's start, when there's one still to come."""
    o = one_on_one(core, pid)
    at = parse_iso(o["next_at"]) if o and o.get("next_at") else None
    return at if at and at > core.now() else None


def _due_cards(core):
    return core.all("SELECT * FROM cards WHERE user_id=? AND kind='thing_due' AND status='open' ORDER BY id", (core.user_id,))


def _when(core, iso_s):
    d = _day(core, iso_s)
    return f"on {d}" if " " in d else d


def _due_why(core, it):
    """What it is that's due: the task or deliverable it links to, or the thing itself."""
    if it.get("task_id") and not it.get("due"):
        t = tasks.get(core, it["task_id"])
        if t and not t.get("due") and t.get("deliverable_id"):
            d = core.one("SELECT title FROM deliverables WHERE id=? AND user_id=?", (t["deliverable_id"], core.user_id))
            if d and d.get("title"):
                return d["title"]
        if t and t.get("title") and t["title"] != it["title"]:
            return t["title"]
    return None


def _still_due(core, it, due):
    """Due, not yet past, and before the next talk (or there's none)."""
    if not due:
        return False
    at = parse_iso(due)
    if not at or at <= core.now():
        return False
    nxt = _next_talk(core, it["person_id"])
    return nxt is None or at < nxt


def raise_due_cards(core):
    """From the tick. Puts away a card whose thing closed or whose date moved, and raises one for each thing due
    before the next talk, within DUE_AHEAD of its date, once per date. Returns the new card ids."""
    asked = _json_state(core, "things_due_asked", {})
    up = {}
    for c in _due_cards(core):
        pay = c.get("payload") or {}
        it = core.one("SELECT * FROM agenda_items WHERE id=? AND user_id=?", (pay.get("item_id"), core.user_id))
        due = _due(core, it) if it and it["state"] == "open" else None
        if due and due == pay.get("due") and _still_due(core, it, due):
            up[it["id"]] = c["id"]
            continue
        with core.tx("system"):
            ch = events.Changes()
            ch.card(c["id"], status="expired", answer={"option": None, "value": None})
            events.emit(core, "card.expired", changes=ch, data={"kind": "thing_due", "card_id": c["id"]})
    made, now = [], core.now()
    for it in core.all("SELECT * FROM agenda_items WHERE user_id=? AND state='open' ORDER BY rank, id", (core.user_id,)):
        if it["id"] in up:
            continue
        due = _due(core, it)
        if not _still_due(core, it, due) or parse_iso(due) - now > DUE_AHEAD or asked.get(str(it["id"])) == due:
            continue
        try:
            p = person(core, it["person_id"])
        except FuzzError:
            continue
        first, nxt = first_name(p["name"]), _next_talk(core, it["person_id"])
        when = _when(core, due)
        talk_day = _when(core, iso(nxt)) if nxt else None
        said = (f"This is due {when}, and your 1:1 with {first} is {talk_day}." if nxt
                else f"This is due {when}, and you don’t have a 1:1 with {first} before then.")
        what = _due_why(core, it)
        body = ((f"{what} is due {when}." if what else f"It’s due {when}.")
                + (f" Waiting for {talk_day} would be too late." if nxt else " Waiting for next time you talk would be too late."))
        src = it.get("link_title")
        with core.tx("system"):
            made.append(cards.create(core, "thing_due", None, prompt=it["title"],
                                     reason=f"For {first} · to discuss" + (f" · from {src}" if src else ""),
                                     payload={"person_id": p["id"], "item_id": it["id"], "first": first, "due": due,
                                              "talk_at": iso(nxt) if nxt else None, "talk": talk_day, "said": said,
                                              "body": body, "title": it["title"]}, where="front"))
    return made


def answer_due(core, card, option):
    """Message them about it: a task for Fuzz to draft one, which waits for your yes; the thing stays to discuss.
    It's a task now: you owe them it, with the date. Thursday is fine: it stays at the top, and Fuzz doesn't ask
    about this date again. Each answer is one Undo."""
    pay = card.get("payload") or {}
    pid, aid, first, due = pay.get("person_id"), pay.get("item_id"), pay.get("first") or "them", pay.get("due")
    talk_ = pay.get("talk")
    it = _get(core, aid)
    asked = _json_state(core, "things_due_asked", {})
    asked[str(aid)] = due
    tid = None
    with core.tx("human"):
        ch = events.Changes()
        cards.mark_answered(core, ch, card, option)
        ch.state("things_due_asked", json.dumps(asked))
        if option == "message":
            p = person(core, pid)
            tid = tasks.capture(core, f"Message {first} about {it['title']}")
            tasks.assign(core, tid, instructions=f"Draft a short heads-up to {p['name']}"
                         + (f" ({p['email']})" if p.get("email") else "")
                         + f" before {_when(core, due)}, in my voice, about: {it['title']}."
                         + (f" {it['note']}" if it.get("note") else "")
                         + (f" ({pay.get('body')})" if pay.get("body") else "")
                         + " It waits for my OK. Nothing is sent without it.")
            log = (f"I’ll draft it. Nothing goes to {first} until you say yes. It stays on {first}’s page"
                   + (f" for {talk_}." if talk_ else " for next time you talk."))
        elif option == "task":
            if it["state"] != "open":
                raise FuzzError("This one's already closed", "item_id", 409)
            t = tasks.get(core, it["task_id"]) if it.get("task_id") else None
            if t and t["state"] in states.LIVE:   # it came from a task: that one carries it
                tid = t["id"]
                ch.task(tid, person_id=pid)
                ch.agenda(aid, state="tasked", closed_at=core.now_iso(), closed_note=f"You owe {first}")
                events.emit(core, "agenda.tasked", task_id=tid, changes=ch, data={"item_id": aid, "person_id": pid, "kind": "owe"})
                ch = events.Changes()
            else:
                tid = to_task(core, aid, "owe")
            if due and not (tasks.get(core, tid) or {}).get("due"):   # the task carries the date
                ch.task(tid, due=due)
            log = f"It’s a task now, due {_when(core, due)}. It’s under You owe {first}."
        elif option == "fine":
            log = (f"Okay, it stays at the top for {talk_}. I won’t ask about it again." if talk_
                   else "Okay, it stays at the top for next time you talk. I won’t ask about it again.")
        else:
            raise FuzzError("Answer message, task or fine", "option")
        events.emit(core, "card.answered", changes=ch, log=("status", log),
                    data={"kind": "thing_due", "option": option, "person_id": pid, "item_id": aid, "task_id": tid})
    write_file(core, pid)
    return {"person_id": pid, "task_id": tid, "said": log}


# ---------------------------------------------------------------- New task: "for Dana: …"

def parse(text):
    """("discuss" | "owe" | "wait", name, rest) for a New task line that starts with a person, else None."""
    m = PREFIX.match(text or "")
    if not m:
        return None
    name, rest = m.group(2).strip(), m.group(3).strip()
    if not rest or len(name.split()) > 4:
        return None
    return KIND_OF[m.group(1).lower()], name, rest


def capture(core, text):
    """New task's "for Dana: …", "I owe Dana: …" and "waiting on Dana: …". Returns {kind, person, item_id |
    task_id, said}, or None when the line doesn't start with a person."""
    got = parse(text)
    if not got:
        return None
    kind, name, rest = got
    pid = resolve(core, name)
    p = person(core, pid)
    first = first_name(p["name"])
    if kind == "discuss":
        aid, _ = add(core, pid, rest)
        return {"kind": kind, "person": {"id": pid, "name": p["name"]}, "item_id": aid,
                "said": f"That’s to discuss with {first}, so it’s on {first}’s page for "
                        f"{talk(core, pid).replace('’s 1:1', '')}, not in your queue."
                        if one_on_one(core, pid) else
                        f"That’s to discuss with {first}, so it’s on {first}’s page for next time you talk, not in your queue."}
    with core.tx("human"):
        tid = tasks.capture(core, rest)
        ch = events.Changes()
        ch.task(tid, person_id=pid)
        events.emit(core, "task.person_linked", task_id=tid, changes=ch, data={"person_id": pid},
                    log=("status", f"For {p['name']}."))
        if kind == "wait":
            tasks.wait(core, tid, on=p["name"])
    write_file(core, pid)
    return {"kind": kind, "person": {"id": pid, "name": p["name"]}, "task_id": tid,
            "said": f"Added: you owe {first}. It’s in your queue and on {first}’s page." if kind == "owe"
            else f"Added: you’re waiting on {first}. I’ll check back, and it’s on {first}’s page."}


# ---------------------------------------------------------------- the file

def _safe(name):
    return re.sub(r'[\x00-\x1f/\\:*?"<>|]', " ", name or "").strip(" .")[:80] or "Someone"


def file_path(core, name):
    from . import outputs
    root = outputs.folder(core) or core.home
    return os.path.join(root, "people", _safe(name) + ".md")


def markdown(core, pid):
    pg = page(core, pid)
    first = pg["person"]["first"]
    out = [f"# Things for {pg['person']['name']}", "",
           "*Fuzz writes this file from what's on the person's page. Changes here aren't read back.*", ""]
    if pg["one_on_one"]:
        out += [f"Next 1:1: {pg['one_on_one']['label']}" + (f" ({pg['one_on_one']['every']})" if pg["one_on_one"].get("every") else ""), ""]
    def sec(h, rows, ranked):
        out.extend([f"## {h}", ""])
        if not rows:
            out.append("Nothing open.")
        for i, r in enumerate(rows, 1):
            lead = f"{i}." if ranked else "-"
            urg = "**Urgent** " if r.get("urgent") else ""
            link = r.get("link") or {}
            tail = f" ([{link['title']}]({link['href']}))" if link.get("href") else ""
            out.append(f"{lead} [ ] {urg}{r['title']}{tail}")
            if r.get("sub"):
                out.append(f"   {r['sub']}")
            if r.get("note"):
                out.append(f"   > {r['note']}")
        out.append("")
    sec("To discuss", pg["discuss"], True)
    sec(f"You owe {first}", pg["owe"], False)
    sec(f"Waiting on {first}", pg["waiting"], False)
    if pg["history"]:
        out += ["## History", ""]
        for g in pg["history"]:
            out.append(f"### {g['label']}")
            for r in g["items"]:
                out.append(f"- [x] {r['title']}" + (f": {r['line']}" if r.get("line") else ""))
            out.append("")
    return "\n".join(out).rstrip() + "\n"


def write_file(core, pid):
    """<output folder>/people/<Name>.md, rewritten only when it changes. Kept in memory_files, so it shows under
    Artifacts. A failure to write never stops the change that asked for it."""
    try:
        p = person(core, pid)
        body = markdown(core, p["id"])
        path = file_path(core, p["name"])
        digest = hashlib.sha256(body.encode()).hexdigest()
        row = core.one("SELECT * FROM memory_files WHERE user_id=? AND path=?", (core.user_id, path))
        if row and row["digest"] == digest and os.path.isfile(path):
            return row["id"]
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + ".tmp", "w") as f:
            f.write(body)
        os.replace(path + ".tmp", path)
        if row:
            core.q("UPDATE memory_files SET digest=?, updated_at=? WHERE id=?", (digest, core.now_iso(), row["id"]))
            return row["id"]
        return core.q("INSERT INTO memory_files (user_id, kind, title, path, digest, updated_at) VALUES (?,?,?,?,?,?)",
                      (core.user_id, "things", f"Things for {p['name']}", path, digest, core.now_iso())).lastrowid
    except (OSError, FuzzError):
        return None


def write_files(core):
    """From the scheduler's tick: rewrite the people files every few minutes, so an Undo shows up there too."""
    last = getattr(core, "_things_written", None)
    if last is None or (core.now() - last).total_seconds() >= 300:
        for r in people_with_things(core):
            write_file(core, r["person"]["id"])
        core._things_written = core.now()
    return {}
