"""The first-run onboarding (docs/onboarding.md): where you are in it, your working hours, and the setup
cards that come after it.

Where you are isn't stored: core/fuzz/sitting.py works the step out from what has happened (tasks, hours, the dump)
and the acks the page sends for the steps where Fuzz only talks. So closing the page at any step, or opening it in
another browser, comes back to the same step, and Undo rewinds it. What is kept (acks, answers, tips) lives in
onboarding-u<user>.json in the store folder; nothing in it is a decision Undo should reverse.

Setup cards are like check-ins: the UI decides when one fits (after real work, one at a time), and
the core keeps the answers and the order (lookup source, output folder, colour theme).
"""

import json
import os
import re
from datetime import datetime, timedelta

from . import cards, events, outputs, setup, sitting, tasks
from .db import FuzzError

STEPS = sitting.NAMES   # the first sitting, in order: core/fuzz/sitting.py
LEGACY = sitting.RENAMED   # steps an earlier build saved: carry on from the nearest
# "How do you like me to write?" (style) is held back until drafts use it: answer_know still takes it, and putting it back
# in these two lists brings the card back. "What usually gets in your way?" is a task of its own in Triage (BLOCKER_TAG),
# made when the app is set up. Working hours skipped in the sitting come back once, first, as a setup card.
SETUP_CARDS = ("hours", "lookup", "folder", "theme")
KNOW_CARDS = ("theme",)    # step 7: the cards that help Fuzz get to know you while he looks into the dump, in this order
LATER_AGAIN_DAYS = 1        # a card you said Not now to can come back once, a day later at the soonest
BLOCKERS = ("starting", "remembering", "too_many", "interrupted")
STYLES = ("short_plain", "short_warm", "fuller_plain", "fuller_warm")


def _path(core):
    return os.path.join(core.home, f"onboarding-u{core.user_id}.json")


# The slow reveal's record (docs/slow-reveal.md, js/reveal.js): what Fuzz has offered or said once (said: offer_* and the
# later tips), what you've used on your own so he never offers it (used: book, later, start, letgo, claude, park), the day
# the last idea was offered (day, the page's own date string: one idea a day) and the hours of the day you've opened
# Triage at (hours, for the fixed-time line), and a log of each offer made or tip told with what came of it (log: for
# calibrating js/reveal.js; reveal_summary sums it up). Kept here, not in the browser, so it holds across browsers.
LATER_TIPS = ("dictate", "park", "undo", "checkin", "stale", "schedule", "handover", "keys", "draft")
REVEAL_HOURS = 12
REVEAL_LOG = 200        # the last this many entries
_WHAT = re.compile(r"^(took|passed|told|then:[a-z_]{1,20})$")


def _blank_reveal():
    return {"said": [], "used": [], "day": None, "hours": [], "log": []}


def _key(x):
    return isinstance(x, str) and 0 < len(x) <= 40 and x.replace("_", "").isalnum() and x.islower()


def _merge_reveal(rec, patch):
    """{said?, used?, hours?: [keys], log?: [entries]} are added to; {day?} replaces. A log entry is
    {at, offer, card, what}: what is took, passed, told or then:<the state the card went to>."""
    if not isinstance(patch, dict):
        raise FuzzError("reveal is {said, used, day, hours}", "reveal")
    rec = dict(_blank_reveal(), **rec)
    for k in ("said", "used"):
        if k in patch:
            if not isinstance(patch[k], list) or not all(_key(x) for x in patch[k]):
                raise FuzzError(f"reveal.{k} is a list of short lowercase keys", "reveal")
            rec[k] = sorted(set(rec[k]) | set(patch[k]))
    if "hours" in patch:
        hs = patch["hours"]
        if not isinstance(hs, list) or not all(isinstance(h, int) and not isinstance(h, bool) and 0 <= h < 24 for h in hs):
            raise FuzzError("reveal.hours is a list of hours of the day, 0 to 23", "reveal")
        rec["hours"] = (rec["hours"] + [h for h in hs if h not in rec["hours"]])[-REVEAL_HOURS:]
    if "log" in patch:
        es = patch["log"]
        ok = isinstance(es, list) and all(
            isinstance(e, dict) and _key(e.get("offer")) and isinstance(e.get("what"), str) and _WHAT.match(e["what"])
            and isinstance(e.get("at"), str) and 0 < len(e["at"]) <= 40
            and (e.get("card") is None or (isinstance(e["card"], str) and 0 < len(e["card"]) <= 40)) for e in es)
        if not ok:
            raise FuzzError("reveal.log is a list of {at, offer, card, what}", "reveal")
        rec["log"] = (rec["log"] + [{k: e.get(k) for k in ("at", "offer", "card", "what")} for e in es])[-REVEAL_LOG:]
    if "day" in patch:
        if patch["day"] is not None and not (isinstance(patch["day"], str) and 0 < len(patch["day"]) <= 40):
            raise FuzzError("reveal.day is the day the last idea was offered", "reveal")
        rec["day"] = patch["day"]
    return rec


def _blank():
    return {"acks": {}, "dumped": False, "done": False, "skipped": False, "started_at": None, "finished_at": None,
            "task_id": None, "name": None, "app": None, "hours_set": False, "first_read": None,
            "tips": [], "reveal": _blank_reveal(), "setup": {}, "kickoff_task": None,
            "triage_task": None, "triage_via": None, "blocker_task": None, "dump_id": None, "task_ids": [], "answers": {}}


def load(core):
    p = _path(core)
    st, raw = _blank(), {"reveal": None}
    if os.path.exists(p):
        try:
            with open(p) as f:
                raw = json.load(f)
            st.update(raw)
        except ValueError:
            pass   # a damaged file starts over rather than locking you out
    if "reveal" not in raw:   # an earlier build kept the reveal in tips: its keys move to their own record, once
        said = [t for t in st["tips"] if t.startswith("offer_") or t in LATER_TIPS]
        used = [t[len("used_"):] for t in st["tips"] if t.startswith("used_")]
        st["reveal"] = dict(_blank_reveal(), said=sorted(said), used=sorted(used))
        st["tips"] = [t for t in st["tips"] if t not in said and not t.startswith("used_")]
    st["reveal"] = dict(_blank_reveal(), **(st["reveal"] or {}))
    if any(k in LEGACY for k in st["acks"]):   # acks an earlier build saved under a step's old name
        st["acks"] = {LEGACY.get(k, k): v for k, v in st["acks"].items() if LEGACY.get(k, k) in sitting.ACKABLE}
    if "step" in st:   # an earlier build kept a cursor: what it had passed becomes acks, once
        old = st.pop("step")
        old = LEGACY.get(old, old)
        old = old if old in STEPS else "intro"
        if not st["acks"]:
            st["acks"] = sitting.acks_before(old)
        if sitting.index(old) > sitting.index("review") and not st["task_ids"] and st.get("task_id"):
            st["task_ids"] = [st["task_id"]]
        if sitting.index(old) > sitting.index("review") and not st["task_ids"]:
            st["dumped"] = True
    return st


def _dump(core):
    """The sitting's dump: {state, task_ids}, or None once it's deleted. Read from its table here, not through dump.py,
    which would join the import cycle this module is in (test_layers). The state is all the sitting needs: a split that's
    late is still on its way to it, so dump.view's "failed" for a stale one doesn't matter here."""
    def get(dump_id):
        r = core.one("SELECT state FROM dumps WHERE id=? AND user_id=?", (dump_id, core.user_id))
        if not r:
            return None
        ids = [x["task_id"] for x in core.all("SELECT task_id FROM dump_items WHERE dump_id=? AND task_id IS NOT NULL ORDER BY id",
                                               (dump_id,))]
        return {"state": r["state"], "task_ids": ids}
    return get


def step(core, st=None):
    """The step you're at (core/fuzz/sitting.py)."""
    st = st or load(core)
    return sitting.current(st, lambda tid: tasks.get(core, tid), _dump(core))


def note_dump(core, dump_id):
    """A dump started with review during the sitting is the sitting's: its review step follows it (sitting.py)."""
    st = load(core)
    if st["done"]:
        return
    st["dump_id"] = dump_id
    save(core, st)


def save(core, st):
    os.makedirs(core.home, exist_ok=True)
    tmp = _path(core) + ".tmp"
    with open(tmp, "w") as f:
        json.dump(st, f, indent=2)
    os.replace(tmp, _path(core))
    return st


def set_up_before(core):
    """Someone who set Fuzz up before the onboarding existed never sees it: the old guided setup was
    finished, or there is already work in the store."""
    if (core.config.get("setup") or {}).get("done"):
        return True
    return bool(core.one("SELECT COUNT(*) n FROM tasks WHERE user_id=?", (core.user_id,))["n"])


def view(core):
    st = load(core)
    out = dict(st)
    out["step"] = step(core, st)
    out["task_ids"] = sitting.made(st, lambda tid: tasks.get(core, tid), _dump(core))
    out["at"] = sitting.at(out["step"])
    out["needed"] = not st["done"] and not (st["started_at"] is None and set_up_before(core))
    out["hours"] = hours(core)
    out["setup_card"] = next_setup_card(core, st)
    out["know_card"] = know_card(core, st, out["step"])
    return out


def update(core, body):
    """Saves what the page knows. {ack?, task_id?, task_ids?, name?, app?, tips?, reveal?, done?, skipped?, again?}

    ack is a step (or a list of them) the page has seen through: a step where Fuzz only talks, a skipped hours
    question, a capture on its way to the core, the first card decided. The step itself is never sent: it's worked out
    (core/fuzz/sitting.py)."""
    st = load(core)
    if "step" in body:
        raise FuzzError("The step is worked out from what you've done: send ack with the step you've seen through", "step")
    if body.get("again"):   # Settings > Show me around again: the intro and the tips, from the start
        # the slow reveal's record stays: what Fuzz has already offered you isn't offered again
        keep = {k: st.get(k) for k in ("setup", "first_read", "name", "app", "hours_set", "kickoff_task", "triage_task", "blocker_task",
                                       "triage_at", "triage_via", "answers", "reveal")}
        booked = st["acks"].get("booked")
        st = _blank()
        st.update(keep)
        if booked:   # Triage time is made once: seeing the tour again, it isn't booked again
            st["acks"]["booked"] = True
    if "ack" in body:
        acks = body["ack"] if isinstance(body["ack"], list) else [body["ack"]]
        bad = [a for a in acks if a not in sitting.ACKABLE]
        if bad:
            raise FuzzError(f"ack is one of {', '.join(sitting.ACKABLE)}", "ack")
        st["acks"] = dict(st["acks"], **{a: True for a in acks})
    if "task_id" in body:
        if body["task_id"] is not None and not isinstance(body["task_id"], int):
            raise FuzzError("task_id is the task you captured", "task_id")
        st["task_id"] = body["task_id"]
        if body["task_id"] is not None:   # a plain capture is a dump of one
            st["task_ids"] = [body["task_id"]]
    if "task_ids" in body:
        ids = body["task_ids"]
        if not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
            raise FuzzError("task_ids is the tasks made from your dump", "task_ids")
        st["task_ids"] = ids
    for k in ("name", "app"):
        if k in body:
            st[k] = body[k] if isinstance(body[k], str) and body[k].strip() else None
    if "reveal" in body:
        st["reveal"] = _merge_reveal(st["reveal"], body["reveal"])
    if "tips" in body:
        if not isinstance(body["tips"], list) or not all(isinstance(t, str) for t in body["tips"]):
            raise FuzzError("tips is a list of the tips already said", "tips")
        st["tips"] = sorted(set(st["tips"]) | set(body["tips"]))
    if st["started_at"] is None:
        st["started_at"] = core.now_iso()
    if body.get("skipped"):
        st["skipped"] = True
        body = dict(body, done=True)
    if body.get("done") and not st["done"]:
        st["done"], st["finished_at"] = True, core.now_iso()
        core.update_config(lambda cfg: cfg.update(setup={"done": True}))   # the old guided setup no longer opens by itself
    if body.get("first_read"):
        st["first_read"] = core.now_iso()
    save(core, st)
    if st.get("app") and not st["done"]:
        make_blocker(core)   # the app is set up: Fuzz's first question waits in Triage
    return view(core)


# ---------------------------------------------------------------- "What usually gets in your way?", a task in Triage

BLOCKER_TAG = "gets_in_the_way"
BLOCKER_LABELS = {"starting": "Starting", "remembering": "Remembering", "too_many": "Too many things at once",
                  "interrupted": "Being interrupted"}


def blocker_task_id(core):
    tid = load(core).get("blocker_task")
    return tid if tid and tasks.get(core, tid) else None


def is_blocker(core, task_id):
    t = tasks.get(core, task_id) if task_id else None
    return bool(t and BLOCKER_TAG in (t.get("variant_tags") or []))


def make_blocker(core):
    """Fuzz's question, as a task in Triage with the answers as its choices. Made once, when the app is set up; an answer
    (or Done) clears it like any card. It can't be read from a source, and it picks what the slow reveal offers first."""
    st = load(core)
    if st.get("blocker_task") or (st.get("answers") or {}).get("blocker"):
        return None
    tid = tasks.capture(core, "Tell Fuzz what gets in your way", actor="fuzz:onboarding")
    with core.tx("fuzz:onboarding"):
        ch = events.Changes()
        ch.task(tid, variant_tags=[BLOCKER_TAG], effort_mins=1,
                question="What usually gets in your way?",
                reason="I can’t read this from anywhere, and it helps me pick what to offer you first.",
                summary="Pick the closest. It only changes which ideas I offer you first, and in what order.",
                quick_answers=list(BLOCKER_LABELS.values()))
        events.emit(core, "task.brief_updated", task_id=tid, changes=ch,
                    data={"fields": ["question", "reason", "summary", "quick_answers"]})
    st = load(core)
    st["blocker_task"] = tid
    save(core, st)
    return tid


def answer_blocker(core, task_id, text):
    """One of the task's answers, as the card sends it (its label, maybe with a note after it): kept, and the task is done."""
    first = (text or "").strip().split("\n")[0].rstrip(".").strip().lower()
    key = next((k for k, lab in BLOCKER_LABELS.items() if lab.lower() == first), None)
    if not key:
        raise FuzzError(f"Pick one of the answers: {', '.join(BLOCKER_LABELS.values())}", "instructions")
    answer_know(core, "blocker", key)
    tasks.done(core, task_id)
    return {"task_id": task_id, "state": tasks.get(core, task_id)["state"], "answer": key}


def reveal_summary(core):
    """What the slow reveal's log says, offer by offer, for calibrating its rules: how often each was made, how often you
    used what it pointed at, and where the cards it was about went next. {offers: {key: {made, took, passed, told,
    then: {state: n}}}, log}"""
    rec = load(core)["reveal"]
    out = {}
    for e in rec["log"]:
        o = out.setdefault(e["offer"], {"made": 0, "took": 0, "passed": 0, "told": 0, "then": {}})
        if e["what"].startswith("then:"):
            s = e["what"][len("then:"):]
            o["then"][s] = o["then"].get(s, 0) + 1
        else:
            o[e["what"]] += 1
            o["made"] += 1
    return {"offers": out, "log": rec["log"]}


# ---------------------------------------------------------------- working hours

def hours(core):
    """{hours: [from, until] | None, weekends}. None: no fixed hours, so Fuzz reads around the clock."""
    ex = core.config.get("extract") or {}
    return {"hours": ex.get("hours"), "weekends": bool(ex.get("weekends"))}


def set_hours(core, body):
    h = body.get("hours")
    if h is not None:
        if (not isinstance(h, list) or len(h) != 2 or not all(isinstance(x, (int, float)) and not isinstance(x, bool)
                                                               for x in h)):
            raise FuzzError("hours is [from, until] in hours of the day, like [9, 17.5], or null", "hours")
        if not (0 <= h[0] < h[1] <= 24):
            raise FuzzError("Working hours start before they end, within one day", "hours")
    weekends = body.get("weekends", False)
    if not isinstance(weekends, bool):
        raise FuzzError("weekends is true or false", "weekends")
    core.update_config(lambda cfg: cfg.update(
        extract=dict(cfg.get("extract") or {}, hours=h, weekends=True if h is None else weekends)))
    st = load(core)
    st["hours_set"] = True
    save(core, st)
    return hours(core)


# ---------------------------------------------------------------- setup cards

def _lookup_set(core):
    client = (core.config.get("engine") or {}).get("client")
    return bool(client and (((core.config.get("read") or {}).get("tools") or {}).get(client)))


def _ago(core, iso_, days):
    if not iso_:
        return True
    return core.now() - datetime.fromisoformat(iso_) >= timedelta(days=days)


def next_setup_card(core, st=None):
    """The one setup card that may show now, or None. Only after the onboarding, in order, each at most
    twice (Not now once, then it stays away). What's already set never asks. The get-to-know-you cards the first sitting
    didn't get answered come back here, in the same order."""
    st = st or load(core)
    if not st["done"]:
        return None
    for name in SETUP_CARDS:
        rec = st["setup"].get(name) or {}
        if rec.get("status") in ("answered", "declined"):
            continue
        if name == "lookup" and (_lookup_set(core) or st.get("kickoff_task")):
            continue
        if name == "hours" and st.get("hours_set"):
            continue
        if name == "folder" and outputs.folder(core):
            continue
        if rec.get("status") == "later" and not _ago(core, rec.get("at"), LATER_AGAIN_DAYS):
            return None   # one at a time: a card you put off holds its place
        return {"name": name, "again": rec.get("status") == "later",
                "folder": os.path.expanduser(setup.SUGGESTED_FOLDER) if name == "folder" else None,
                "engine": (core.config.get("engine") or {}).get("client")}
    return None


def answer_setup(core, name, answer):
    """yes: done (the folder card makes ~/Documents/Fuzz). not_now: away quietly; a second Not now and it
    stays away for good. no: never again. Settings still has everything."""
    if name not in SETUP_CARDS + ("actions",):
        raise FuzzError(f"No setup card {name!r}", "name", 404)
    if name == "actions":   # an earlier build's card that only said something (now a bubble on the first card): kept for its pages
        answer = "yes"
    if answer not in ("yes", "no", "not_now"):
        raise FuzzError("answer is yes, no or not_now", "answer")
    st = load(core)
    rec = dict(st["setup"].get(name) or {})
    if answer == "yes":
        if name == "folder":
            setup.set_folder(core, setup.SUGGESTED_FOLDER)
        rec["status"] = "answered"
    elif answer == "no":
        rec["status"] = "declined"
    else:
        rec["later"] = rec.get("later", 0) + 1
        rec["status"] = "declined" if rec["later"] >= 2 else "later"
    rec["at"] = core.now_iso()
    st["setup"][name] = rec
    save(core, st)
    return view(core)



# ---------------------------------------------------------------- step 7: Fuzz gets to know you

def know_card(core, st=None, at=None):
    """What the wait in Triage shows next while Fuzz works on the dump: a few one-tap questions. A card skipped (Not now)
    is not asked again here: it waits and comes back as a setup card. What you can do with a task isn't a card: it's a
    bubble on the first dump card (js/onboarding.js CARD_TOUR). {name} or None."""
    st = st or load(core)
    at = at or step(core, st)
    if st["done"] or at != "wait":
        return None
    for name in KNOW_CARDS:
        if not (st["setup"].get(name) or {}).get("status"):
            return {"name": name}
    return None


def answer_know(core, name, answer):
    """The two cards that need an answer of their own (the colour theme goes through answer_setup).
    blocker: what usually gets in your way. style: how you like Fuzz to write: a starting guess for drafts."""
    options = {"blocker": BLOCKERS, "style": STYLES}[name]
    if answer not in options:
        raise FuzzError(f"answer is one of {', '.join(options)}", "answer")
    st = load(core)
    st["answers"][name] = answer
    st["setup"][name] = {"status": "answered", "at": core.now_iso()}
    save(core, st)
    key = "gets_in_the_way" if name == "blocker" else "writing"
    core.update_config(lambda cfg: cfg.update(me=dict(cfg.get("me") or {}, **{key: answer})))
    return view(core)


# ---------------------------------------------------------------- the kickoff task

KICKOFF_TAG = "kickoff"
KICKOFF_TITLE = "Let me find your asks"


def _engine(core):
    from . import adapters
    client = (core.config.get("engine") or {}).get("client")
    return client, (adapters.get(client).label if client else "your app")


def kickoff_id(core):
    tid = load(core).get("kickoff_task")
    t = tasks.get(core, tid) if tid else None
    return t["id"] if t else None


def is_kickoff(core, task_id):
    t = tasks.get(core, task_id) if task_id else None
    return bool(t and KICKOFF_TAG in (t.get("variant_tags") or []))


def kickoff(core):
    """The end of the onboarding: a task in Triage that is Fuzz's own. Assigning it starts him reading:
    he asks the app what it can reach, asks you about each source with a permission card (reading only),
    then starts the first read. Made once."""
    if kickoff_id(core):
        return view(core)
    _, app = _engine(core)
    tid = tasks.capture(core, KICKOFF_TITLE, actor="fuzz:onboarding")
    with core.tx("fuzz:onboarding"):
        ch = events.Changes()
        ch.task(tid, variant_tags=[KICKOFF_TAG], question="Want me to find your asks myself?",
                reason="Right now I only know what you type. With your email, Slack or calendar, I can find new asks "
                       "on my own.",
                summary=f"I’ll check what {app} can reach and ask you about each one. I only read with them, and "
                        f"nothing goes out without your yes.")
        events.emit(core, "task.brief_updated", task_id=tid, changes=ch, data={"fields": ["question", "reason", "summary"]})
    st = load(core)
    st["kickoff_task"] = tid
    save(core, st)
    return view(core)


def _log(core, tid, kind, text):
    with core.tx("fuzz:onboarding"):
        events.emit(core, "task.step", task_id=tid, log=(kind, text))


def start_kickoff(core, task_id, card=None):
    """You assigned the kickoff task. The kickoff tag keeps the executor off it; this flow does the work.
    Returns the client to ask, or None when there's no engine (it comes straight back to you)."""
    client, app = _engine(core)
    tasks.assign(core, task_id, card=card)
    if not client:
        _hand_back(core, task_id, "I need an app to work through first. Pick one in Settings, then hand this "
                                  "back to me.")
        return None
    _log(core, task_id, "research", f"Asking {app} what it can reach. That’s one run; nothing is read yet.")
    return client


def _hand_back(core, task_id, question):
    from . import scheduler
    scheduler.hand_back(core, task_id, question, actor="fuzz:onboarding")


def after_discovery(core, task_id, error=None):
    """The app answered (or didn't). One permission card per source with ways to read; none: it comes back."""
    from . import connectors
    t = tasks.get(core, task_id)
    if not t or t["state"] != "queued":
        return []
    client, app = _engine(core)
    if error:
        _hand_back(core, task_id, f"I couldn’t ask {app} what it can reach: {error}. Hand this back to me to try "
                                  f"again.")
        return []
    v = connectors.view(core, client)
    servers = {}
    for x in v["tools"]:
        if x["kind"] == "lookup" and x.get("suggested") and x.get("server") and not x["read"]:
            servers.setdefault(x["server"], []).append(x.get("does") or x["allow"])
    if not servers:
        if any(x["read"] for x in v["tools"]):
            return _complete(core, task_id)
        _hand_back(core, task_id, f"I couldn’t find your email, Slack or calendar in {app} yet. Connect one there "
                                  f"(on claude.ai, Settings, then Connectors), then hand this back to me.")
        return []
    names = list(servers)
    _log(core, task_id, "research", f"{app} can reach {_list([_plain(n) for n in names])}. Asking you about each one.")
    made = []
    with core.tx("fuzz:onboarding"):
        ch = events.Changes()
        tasks.move(core, ch, t, "queued", add_tags=("needs_permission",))
        events.emit(core, "permission.asked", task_id=task_id, changes=ch,
                    data={"scope": "connector", "resources": names, "kickoff": True})
        for name in names:
            does = servers[name]
            why = "To find your asks, I’d " + "; ".join(d[:1].lower() + d[1:].rstrip(".") for d in does[:2]) + \
                  (f", and {len(does) - 2} more ways to look things up." if len(does) > 2 else ".")
            made.append(cards.create(core, "permission", task_id, reason=why,
                                     prompt=f"Can I read {_plain(name)}?",
                                     payload={"scope": "connector", "resource": name, "kickoff": True}))
    return made


def after_answer(core, task_id):
    """A kickoff permission card was answered. When none is left open, the task is done and reading starts."""
    t = tasks.get(core, task_id)
    if not t or not is_kickoff(core, task_id) or t["state"] != "queued":
        return False
    waiting = [c for c in cards.open_cards(core, task_id) if c["kind"] == "permission"]
    if waiting:
        if all((c.get("payload") or {}).get("hold_until") for c in waiting):
            _first_read(core)   # the rest you'll decide another day: reading starts with what you allowed
        return False   # still asking (the kickoff tag keeps the executor off it meanwhile)
    _complete(core, task_id)
    return True


def _first_read(core):
    """Start reading with what's allowed so far, once."""
    from . import engine
    client, _ = _engine(core)
    st = load(core)
    if st.get("first_read") or not (((core.config.get("read") or {}).get("tools") or {}).get(client)):
        return
    engine.run_now(core, "extractor")   # Run now: scheduled reading stops outside working hours
    st["first_read"] = core.now_iso()
    save(core, st)


def _complete(core, task_id):
    client, app = _engine(core)
    read = ((core.config.get("read") or {}).get("tools") or {}).get(client) or []
    t = tasks.require(core, task_id)
    if read:
        line = "Done. I’m reading for new asks now, and then during your working hours."
    else:
        line = "Done. You didn’t allow any yet, so I’ll keep to what you type. Settings has them."
    tasks._one(core, "fuzz:onboarding", "task.done", t, "done", ("action", line), question=None)
    if read:
        _first_read(core)
    return []


def _plain(server):
    """A connector as people say it: "claude.ai Gmail" is Gmail."""
    return server[len("claude.ai "):] if server.lower().startswith("claude.ai ") else server


def _list(names):
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
