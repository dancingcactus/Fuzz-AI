"""Who you are, learned from your own connectors.

Fuzz tells your messages from everyone else's by the names, email addresses and Slack IDs in config's `me`.
A Slack message carries its sender's member ID, and once a message has an ID, the ID decides
(entities.sent_by_me): with no Slack ID in `me`, none of your Slack replies counts as yours, so a reply that
answers an ask never closes its task. You'd have to know to type the ID in.

So while `me` has no Slack ID or no email address, whoami asks the extractor for them (`me_wanted`, at most
once a day). It reads the profile its Slack or email connector is signed in to and passes it to submit_me.
Fuzz adds what the profile carries when the profile is plainly you: its email is one of yours, or its name
is one of your names. A shared or bot account signed in to the connector isn't added.

Once Fuzz knows an ID it didn't before, recheck() looks again at the open tasks: one whose newest message is
your reply that answers it, or says it's sorted, closes, as it would have when the reply came in. A task you
touched since that reply stays as you left it.
"""

import json
from datetime import timedelta

from . import cards, config, events, tasks
from .db import FuzzError, parse_iso

ASK_EVERY = timedelta(days=1)
WANTED = (("slack_id", "slack_ids"), ("email", "emails"))   # what a profile gives, and where it goes in `me`
SOURCES = ("slack", "email")


def wanted(core):
    """What whoami asks the extractor to read from its connectors' own profile: a list of "slack_id" and
    "email", the ones `me` lacks. None when nothing's missing, or Fuzz asked within the last day."""
    me = core.config.get("me") or {}
    want = [k for k, field in WANTED if not me.get(field)]
    if not want:
        return None
    row = core.one("SELECT value FROM user_state WHERE user_id=? AND key='me_asked'", (core.user_id,))
    if row and row["value"] and core.now() - parse_iso(row["value"]) < ASK_EVERY:
        return None
    with core.tx():
        ch = events.Changes()
        ch.state("me_asked", core.now_iso())
        events.emit(core, "me.asked", changes=ch, data={"wanted": want})
    return want


def _check(profiles):
    if not isinstance(profiles, list):
        raise FuzzError("profiles is a list of {source, name, slack_id?, email?}", "profiles")
    for i, p in enumerate(profiles):
        f = f"profiles[{i}]"
        if not isinstance(p, dict):
            raise FuzzError("Each profile is {source, name, slack_id?, email?}", f)
        if p.get("source") not in SOURCES:
            raise FuzzError(f"source is one of {', '.join(SOURCES)}", f"{f}.source")
        for k in ("name", "slack_id", "email"):
            if p.get(k) is not None and not isinstance(p[k], str):
                raise FuzzError(f"{k} is a string", f"{f}.{k}")
        if not (p.get("slack_id") or p.get("email")):
            raise FuzzError("A profile needs the slack_id or email it's signed in as", f)


def _is_you(me, p):
    """Whether a connector's profile is the person: its email is one of theirs, or its name is one of their
    names (the full name, or its first name when `me` has only that). With nothing in `me` yet, there's
    nothing to tell it apart from, and the connector is theirs."""
    from .matching import entities
    if not (me.get("names") or me.get("emails")):
        return True
    if (p.get("email") or "").strip().lower() in [e.lower() for e in me.get("emails", [])]:
        return True
    return bool((p.get("name") or "").strip()) and entities.sent_by_me({"name": p["name"]}, me)


def submit(core, profiles=None, cant_read=None, actor="fuzz:extractor"):
    """The profiles the extractor's connectors are signed in as. Adds each one's Slack ID, email and full
    name to `me` when the profile is plainly the person, then rechecks open tasks. cant_read: the connector
    gave no profile; Fuzz asks again tomorrow."""
    if cant_read and not profiles:
        with core.tx(actor):
            events.emit(core, "me.learned", data={"cant_read": str(cant_read)[:300]})
        return {"added": {}, "closed": []}
    _check(profiles or [])
    me = core.config.get("me") or {}
    add = {"names": [], "emails": [], "slack_ids": []}
    skipped = []
    for p in profiles or []:
        if not _is_you(me, p):
            skipped.append(p.get("name") or p.get("email") or p.get("slack_id"))
            continue
        for key, field in WANTED:
            v = (p.get(key) or "").strip()
            have = [x.lower() for x in me.get(field, [])] + [x.lower() for x in add[field]]
            if v and v.lower() not in have:
                add[field].append(v)
        name = (p.get("name") or "").strip()
        if name and name.lower() not in [n.lower() for n in me.get("names", []) + add["names"]]:
            add["names"].append(name)
    add = {k: v for k, v in add.items() if v}
    if add:
        core.update_config(lambda cfg: config.update_me(cfg, add=add))
    out = {"added": add}
    if skipped:
        out["not_added"] = (f"Not you, so not added: {', '.join(skipped)}. Fuzz adds a profile whose name or "
                            "email is already one of the person's.")
    with core.tx(actor):
        events.emit(core, "me.learned", data={"added": add, **({"skipped": skipped} if skipped else {})})
    out["closed"] = recheck(core, actor) if add.get("slack_ids") or add.get("emails") else []
    return out


def recheck(core, actor=None):
    """Open tasks whose newest message is your own reply that answers them, or says it's sorted, close: the
    replies Fuzz couldn't tell were yours before it knew this Slack ID or address. A task you've touched
    since that reply came in stays as you left it. Returns the ids it closed."""
    from .matching import entities, matcher
    me = core.config.get("me") or {}
    marks = ",".join("?" * len(matcher.RESOLVED_CLOSES))
    open_ = core.all(f"SELECT id FROM tasks WHERE user_id=? AND state IN ({marks}) ORDER BY id",
                     (core.user_id, *matcher.RESOLVED_CLOSES))
    closed = []
    for row in open_:
        tid = row["id"]
        last = core.one(
            "SELECT so.candidate_id, so.role, g.payload, g.source FROM sources so "
            "JOIN signals g ON g.user_id=so.user_id AND g.key=so.signal_key "
            "WHERE so.user_id=? AND so.task_id=? AND so.withdrawn=0 AND so.role IN ('origin','update') "
            "ORDER BY g.ts DESC, so.id DESC LIMIT 1", (core.user_id, tid))
        if not last or last["role"] != "update":
            continue
        s = last["payload"] if isinstance(last["payload"], dict) else json.loads(last["payload"])
        if not entities.sent_by_me(s.get("from") or {}, me):
            continue
        t = tasks.live(core, tid)
        answered = s.get("answers") and t["state"] in matcher.ANSWERED_CLOSES
        resolved = s.get("resolved") and t["state"] in matcher.RESOLVED_CLOSES
        if not (answered or resolved) or _touched_since(core, tid, last["candidate_id"]):
            continue
        where = matcher.SOURCE_LABEL.get(last["source"], last["source"])
        quote = (s.get("quote") or "").strip()[:160]
        with core.tx(actor):
            ch = events.Changes()
            tasks.move(core, ch, t, "done", question=None)
            events.emit(core, "task.done", task_id=tid, changes=ch,
                        log=("status", f"You answered in {where}" + (f": “{quote}”" if quote else "")
                             + ". Fuzz now knows that account is yours, so it marked this done."),
                        data={"candidate_id": last["candidate_id"], "by": "reply", "recheck": True})
            cards.sync(core, tid)
        closed.append(tid)
    return closed


def _touched_since(core, task_id, candidate_id):
    """Whether you did anything to the task after Fuzz logged this reply on it (or Fuzz never logged it)."""
    rows = core.conn.execute("SELECT id, payload FROM events WHERE user_id=? AND task_id=? ORDER BY id",
                             (core.user_id, task_id)).fetchall()
    at = next((r["id"] for r in rows
               if (json.loads(r["payload"]).get("data") or {}).get("candidate_id") == candidate_id), None)
    if at is None:
        return True
    return core.one("SELECT 1 x FROM events WHERE user_id=? AND task_id=? AND id>? AND actor='human' LIMIT 1",
                    (core.user_id, task_id, at)) is not None
