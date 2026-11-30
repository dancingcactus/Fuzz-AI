"""Dump mode (docs/dump-mode.md): the user's own words in one box, split into candidate items before anything is made.

split() commits nothing. It returns the candidates, grouped as real tasks, things to keep as a note, things for later,
and things already done. commit() makes what the user kept: tasks go through capture (so Fuzz looks into them before
Triage), notes and later items are parked, and what's done is left out. The raw dump is never stored: only the
candidates wait, in the onboarding state, until they're committed or discarded.

The grouping is a heuristic on the wording, not Fuzz's judgment. It is deliberately cautious: an unclear item is a task,
because a task the user unticks costs one tap and a lost one costs more.
"""

import re

from . import onboarding
from .db import FuzzError

MAX_ITEMS = 40
MAX_CHARS = 20000
KINDS = ("task", "note", "later", "done")

_BULLET = re.compile(r"^\s*(?:[-*•–—]+|\d+[.)]|\[[ xX]?\])\s+")
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")
_DONE = re.compile(r"^(?:done|finished|sent|already|did|booked|paid|fixed)\b|\balready (?:done|sent|did|booked|paid|fixed)\b|^\[[xX]\]", re.I)
_NOTE = re.compile(r"^(?:note|fyi|idea|remember that|keep in mind|reminder to self)\b[:,]?", re.I)
_LATER = re.compile(r"\b(?:someday|some day|eventually|one day|at some point|when i have time|when things calm down|"
                    r"next quarter|next year|maybe|might)\b", re.I)


def _clean(s):
    s = _BULLET.sub("", s.strip())
    s = re.sub(r"\s+", " ", s).strip(" \t-–—")
    return s[:-1] if s.endswith(".") and not s.endswith("..") else s


def _kind(s):
    if _DONE.search(s):
        return "done"
    if _NOTE.search(s):
        return "note"
    if _LATER.search(s):
        return "later"
    return "task"


def split(text):
    """{items: [{id, text, kind, keep}]}. Nothing is made. Done items start unticked."""
    if not isinstance(text, str) or not text.strip():
        raise FuzzError("Write or say what's on your mind, then I'll sort it", "text")
    text = text.strip()[:MAX_CHARS]
    parts = []
    for line in re.split(r"[\r\n]+|;\s+", text):
        line = line.strip()
        if not line:
            continue
        bullet = bool(_BULLET.match(line))
        parts += [line] if bullet or len(line) < 120 else _SENTENCE.split(line)
    items, seen = [], set()
    for p in parts:
        t = _clean(p)
        if len(t) < 3 or t.lower() in seen:
            continue
        seen.add(t.lower())
        k = _kind(t)
        if k == "note":
            t = _NOTE.sub("", t).strip() or t
        items.append({"id": len(items) + 1, "text": t, "kind": k, "keep": k != "done"})
        if len(items) >= MAX_ITEMS:
            break
    return {"items": items}


def pending(core):
    return onboarding.load(core).get("dump")


def start(core, text):
    """Split, and (during the onboarding) keep the candidates so closing the page comes back to the same list."""
    out = split(text)
    st = onboarding.load(core)
    if not st["done"]:
        st["dump"] = out   # the review step is pending while this waits (core/fuzz/sitting.py)
        onboarding.save(core, st)
    return out


def discard(core):
    st = onboarding.load(core)
    st["dump"] = None
    onboarding.save(core, st)
    return {"ok": True}


def kept(items):
    """The items to make: [{text, kind}] for what was left ticked, as the user retitled or regrouped it. Done items are
    never made."""
    if not isinstance(items, list):
        raise FuzzError("items is the list you reviewed", "items")
    out = []
    for it in items:
        it = it if isinstance(it, dict) else {}
        kind = it.get("kind")
        if kind not in KINDS:
            raise FuzzError(f"kind must be one of {', '.join(KINDS)}", "kind")
        text = _clean(str(it.get("text") or ""))
        if text and it.get("keep") and kind != "done":
            out.append({"text": text, "kind": kind})
    return out


def committed(core, items, made):
    """The dump is made (actions.dump_commit made it): forget the candidates, and keep what was made, which moves the
    first sitting on (core/fuzz/sitting.py). made: the ids of the tasks. {tasks: [ids], notes, later, left}. Nothing to
    act on goes straight to the Guide tour."""
    keep = kept(items)
    notes, later = sum(1 for k in keep if k["kind"] == "note"), sum(1 for k in keep if k["kind"] == "later")
    st = onboarding.load(core)
    st["dump"] = None
    if not st["done"]:
        st["dump_tasks"] = len(made)
        st["task_ids"] = made
        st["dumped"] = True   # with nothing to act on, Fuzz says so and goes on to the tour; Undo of the tasks rewinds it
    onboarding.save(core, st)
    return {"tasks": made, "notes": notes, "later": later, "left": len(items) - len(keep)}
