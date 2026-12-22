"""What you say is wrong with a card, kept on this machine with everything behind that card.

The header's feedback button sends your words and what the page was showing (POST /card-feedback). This adds the
store's side as it is right then: the card, its task, the messages it came from, the matcher's decisions, the
runs that touched it and the queue around it. A card moves on once it's answered, so it's a copy, not a pointer.

One JSON file each, in <store>/feedback/u<user>/, readable only by you. Nothing here is sent anywhere, and it
stays out of the event log, so a rebuild never depends on it. `fuzz feedback` lists, shows and closes them.
(The `feedback` table is something else: the corrections that cards record, for the learners.)
"""

import json
import os
import re
from datetime import timedelta

from .db import FuzzError, parse_iso

KEEP_DAYS = 90          # a closed one is deleted after this, as an eval case's text is
LOG_TAIL = 20_000       # the end of each run's transcript
MAX_RUNS = 5            # the newest runs that keep a transcript
MAX_EVENTS = 200


def folder(core):
    return os.path.join(core.home, "feedback", f"u{core.user_id}")


def _path(core, fid):
    return os.path.join(folder(core), f"{int(fid):04d}.json")


def _ids(core):
    try:
        names = os.listdir(folder(core))
    except FileNotFoundError:
        return []
    return sorted(int(m.group(1)) for m in (re.fullmatch(r"(\d+)\.json", n) for n in names) if m)


def _write(path, rec):
    """Whole or not at all, and only you can read it."""
    tmp = path + ".tmp"
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
        json.dump(rec, f, indent=2, default=str, ensure_ascii=False)
    os.replace(tmp, path)


def save(core, text, card_id=None, task_id=None, page=None, task_view=None):
    """Keep one. card_id and task_id say what was on screen; page is whatever the UI knows (its own copy of the
    card, the words shown, version, errors). task_view(core, task, full) is the API's task, given by the API.
    An id that's gone still saves: your words matter more."""
    if not isinstance(text, str) or not text.strip():
        raise FuzzError("Say what's wrong first", "text")
    for name, v in (("card_id", card_id), ("task_id", task_id)):
        if v is not None and (isinstance(v, bool) or not isinstance(v, int)):
            raise FuzzError(f"{name} is a number", name)
    if page is not None and not isinstance(page, dict):
        raise FuzzError("page is an object", "page")
    with core.lock:
        os.makedirs(folder(core), mode=0o700, exist_ok=True)
        os.chmod(os.path.dirname(folder(core)), 0o700)
        _sweep(core)
        fid = max(_ids(core), default=0) + 1
        rec = {"id": fid, "status": "open", "created_at": core.now_iso(), "text": text.strip(),
               "card_id": card_id, "task_id": task_id, "page": page or {},
               "context": context(core, card_id, task_id, task_view)}
        _write(_path(core, fid), rec)
    return summary(core, rec)


def context(core, card_id=None, task_id=None, task_view=None):
    """The store's side of the card, read-only. A part that can't be read says so and never loses the rest."""
    out = {}

    def part(name, fn):
        try:
            v = fn()
        except Exception as e:   # noqa: BLE001: a broken card is just what gets reported
            v = {"error": f"{type(e).__name__}: {e}"}
        if v:
            out[name] = v

    card = core.one("SELECT * FROM cards WHERE id=? AND user_id=?", (card_id, core.user_id)) if card_id else None
    payload = (card or {}).get("payload") or {}
    wanted = [(card or {}).get("task_id"), task_id, (card or {}).get("other_id")]
    tids = list(dict.fromkeys(t for t in wanted if t))
    if card:
        part("card", lambda: card)
        part("card_as_sent", lambda: _card_view(core, card))
        part("entities", lambda: _entities(core, card))
        for key, table in (("series_id", "series"), ("deliverable_id", "deliverables")):
            if payload.get(key):
                part(table, lambda key=key, table=table: core.one(
                    f"SELECT * FROM {table} WHERE id=? AND user_id=?", (payload[key], core.user_id)))
    part("tasks", lambda: [t for t in (_task(core, tid, task_view) for tid in tids) if t])
    part("runs", lambda: _runs(core, card, tids))
    part("queue", lambda: _queue(core))
    return out


def _card_view(core, card):
    from . import cards, things
    return things.card_view(core, cards.view(core, card))


def _entities(core, card):
    from .memory import inspect
    return [inspect.entity_detail(core, e) for e in inspect._card_entities(card)]


def _task(core, tid, task_view):
    from . import tasks
    row = core.one("SELECT * FROM tasks WHERE id=? AND user_id=?", (tid, core.user_id))
    if row is None:
        return None
    a = (core.user_id, tid)
    keys = "SELECT signal_key FROM sources WHERE user_id=? AND task_id=?"
    return {"row": row, "as_sent": task_view(core, tasks.get(core, tid), full=True) if task_view else None,
            "sources": core.all("SELECT * FROM sources WHERE user_id=? AND task_id=? ORDER BY id", a),
            "signals": core.all(f"SELECT * FROM signals WHERE user_id=? AND key IN ({keys})", (core.user_id, *a)),
            "candidates": core.all(f"SELECT * FROM candidates WHERE user_id=? AND signal_key IN ({keys})",
                                   (core.user_id, *a)),
            "decisions": core.all("SELECT * FROM decisions WHERE user_id=? AND (task_id=? OR other_task_id=?) "
                                  "ORDER BY id", (core.user_id, tid, tid)),
            "cards": core.all("SELECT * FROM cards WHERE user_id=? AND task_id=? ORDER BY id", a),
            "events": core.all("SELECT * FROM events WHERE user_id=? AND task_id=? ORDER BY id DESC LIMIT ?",
                               (*a, MAX_EVENTS))[::-1]}


def _runs(core, card, tids):
    """The runs that found, changed or worked on it, newest first, with the end of what they printed."""
    ids = set()
    for t in tids:
        ids |= {r["r"] for r in core.all(
            "SELECT run_id r FROM events WHERE user_id=? AND task_id=? UNION SELECT added_run FROM sources "
            "WHERE user_id=? AND task_id=? UNION SELECT run_id FROM decisions WHERE user_id=? AND task_id=?",
            (core.user_id, t) * 3)}
    if card and card.get("created_event_id"):
        ids |= {r["r"] for r in core.all("SELECT run_id r FROM events WHERE user_id=? AND id=?",
                                         (core.user_id, card["created_event_id"]))}
    out = []
    for rid in sorted(ids - {None}, reverse=True):
        r = core.one("SELECT * FROM runs WHERE id=? AND user_id=?", (rid, core.user_id))
        if r:
            if len(out) < MAX_RUNS:
                r["transcript_end"] = _tail(os.path.join(core.home, "runs", str(rid), "transcript.log"))
            out.append(r)
    return out


def _tail(path):
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - LOG_TAIL))
            return f.read().decode("utf-8", "replace")
    except OSError:
        return None


def _queue(core):
    """The order around the card, and what decides it: "why is this first?" is a complaint too."""
    from . import cards, focus, priority
    return {"energy": priority.energy(core), "focus": focus.current(core), "moment": cards.moment(core),
            "cards": [{"id": c["id"], "kind": c["kind"], "task_id": c["task_id"], "title": (t or {}).get("title"),
                       "categories": c.get("categories")} for c, t in cards.queue(core)]}


# ---- reading and closing them

def get(core, fid):
    try:
        with open(_path(core, fid), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise FuzzError(f"No feedback {fid}", "id", 404)


def summary(core, rec):
    card = (rec.get("context") or {}).get("card") or {}
    return {"id": rec["id"], "status": rec["status"], "created_at": rec["created_at"], "text": rec["text"],
            "card_id": rec.get("card_id"), "card_kind": card.get("kind"), "task_id": rec.get("task_id"),
            "note": rec.get("note"), "path": _path(core, rec["id"])}


def listing(core, all=False):
    """Open ones, oldest first; all adds the closed ones."""
    recs = [get(core, i) for i in _ids(core)]
    return [summary(core, r) for r in recs if all or r["status"] == "open"]


def done(core, fid, note=None):
    rec = get(core, fid)
    rec.update(status="done", done_at=core.now_iso(), note=note or rec.get("note"))
    _write(_path(core, fid), rec)
    return summary(core, rec)


def _sweep(core):
    cutoff = core.now() - timedelta(days=KEEP_DAYS)
    for i in _ids(core)[:-1]:   # the newest stays, so its number is never used again
        rec = get(core, i)
        if rec["status"] == "done" and parse_iso(rec["done_at"]) <= cutoff:
            os.remove(_path(core, i))
