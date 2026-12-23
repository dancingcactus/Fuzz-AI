"""config.json in the store folder: who you are, the engine, budgets and the matcher's settings."""

import copy
import fcntl
import json
import os
import threading
from contextlib import contextmanager

DEFAULTS = {
    "me": {"names": [], "emails": [], "slack_ids": [], "folders": {}},
    # Whose asks come first after anything urgent: your manager and a few more (docs/energy-and-priority.md)
    "vips": {"manager": "", "people": []},
    "engine": {"client": None, "model": None},
    "roles": {},
    "budget": {"max_working": 2, "max_steps": 20, "max_attempts": 3, "lease_minutes": 10,
               # how long one client run may take before it's stopped, in minutes the Mac is awake (sleep doesn't
               # count). The longest healthy runs seen: executor 8, extractor 52 (2026-11)
               "run_minutes": {"executor": 30, "extractor": 90, "sender": 10, "ask": 15, "split": 5}},
    "tz": "local",
    "stale_days": 7,
    # The parked review: a few parked tasks a day come back to ask "Still want this?", how many by your
    # last check-in that day (none without one), at most `weekly` in any 7 days. A task is asked about
    # once it has sat `rest_days`, then again `again_days` after you keep it. After `let_go_after` keeps,
    # the card suggests letting it go.
    "review": {"enabled": True, "weekly": 7, "per_day": {"good": 3, "okay": 1}, "rest_days": 7,
               "again_days": 28, "let_go_after": 3},
    # A task you capture goes to Fuzz first, to look it up with the read tools below, then to triage.
    # minutes: how long it may wait for a run before it comes to you without. finish_results: when
    # looking it up is the whole task (a summary, an agenda), Fuzz does it then and it arrives done.
    "gather": {"enabled": True, "minutes": 10, "finish_results": True},
    # A task you keep giving a new time usually isn't important, or isn't clear what to do. Once you've
    # scheduled it `ask_after` times from triage, it comes back asking what's in the way instead of the
    # usual card: Fuzz can work out the first step, or you can park it, let it go or give it a time again
    # (which starts the count over). 0 turns the check off.
    "reschedule": {"ask_after": 3},
    # The one folder the executor may create and change files in, one subfolder per task. None: it can't
    # write files. Set it in `fuzz setup`; the suggestion is ~/Documents/Fuzz.
    "output": {"folder": None},
    "setup": {"done": False},
    "presence": {"enabled": True, "away_minutes": 15},   # back-at-desk detection, on a Mac
    "files": {"max_mb": 25, "max_per_task": 10},
    # Slack messages from one person, each within this many minutes of the one before (and nothing from
    # you in between), are one origin, so their asks form a group.
    # collect_minutes: working through a group and nothing answered for this long, Fuzz goes ahead with
    # the answers it has (as if you'd said Finish later).
    "grouping": {"slack_burst_minutes": 10, "collect_minutes": 30},
    # Working sessions: a task is big at big_minutes or big_steps, and leads with Do it now, Book time,
    # After the others and Just the first step. stuck_minutes: a card in front this long while you're at
    # the desk asks "What's in the way?" once (sorting; in work mode with no sign of progress).
    "work": {"big_minutes": 45, "big_steps": 5, "stuck_minutes": {"sort": 3, "work": 25}},
    # Booking time: your "Focus time" events (slot_titles) are where Book time looks first. The executor
    # reads the calendar when what it last reported is refresh_hours old. prep_minutes before a block,
    # Fuzz turns what it found into a checklist; Keep going extends the hold by extend_minutes.
    # ui_url: where a hold's link to the task points.
    # Deliverables: the Monday review comes on review_day after your first check-in; active_max of them
    # are this week's; per_day is how many background ones get a weekday card, by check-in. new_min tasks
    # sharing a ticket or a document make Fuzz suggest a deliverable.
    "deliverables": {"review_day": "monday", "active_max": 3, "per_day": {"good": 3, "okay": 1}, "new_min": 3},
    # Focus time and Triage time (docs/book-then-work.md): weeks_ahead of them stay on your calendar, focus_per_week blocks
    # of focus_minutes a week (at most 120), and a triage_minutes slot at the same time on working days.
    "rhythm": {"weeks_ahead": 2, "focus_per_week": 3, "focus_minutes": 90, "triage_minutes": 30},
    "booking": {"slot_titles": ["Focus time"], "refresh_hours": 12, "prep_minutes": 30, "extend_minutes": 30,
                "ui_url": "http://127.0.0.1:8765/"},
    # The connector tools the sender may call to send an approved draft, per client, as that client
    # names them (e.g. "mcp__claude_ai_Slack__slack_send_message"). Empty: the sender can't send and
    # hands each draft back.
    "send": {"tools": {"claude-code": [], "copilot": []}},
    # Connector tools the executor may call to look things up (a search, a calendar read), per client, as
    # that client names them (e.g. "Glean" for every tool of that Copilot server). List only tools that
    # read: whatever is listed runs without asking. Empty: the executor has only Fuzz's own tools.
    # web: the executor may also search the web and read pages with the client's own tools (Claude Code's
    # WebSearch and WebFetch, Copilot's web_search and web_fetch), without asking. false turns that off.
    "read": {"web": True, "tools": {"claude-code": [], "copilot": []}},
    # When launchd may start the extractor, local time: [from, until) hours (18.5 is 6:30 p.m.), and
    # whether at weekends. hours null: around the clock. Run now from the UI or the CLI always runs.
    "extract": {"hours": [8, 18.5], "weekends": False},
    "embedder": "ollama",
    "ollama_model": "nomic-embed-text",
    "ollama_url": "http://localhost:11434",
}


def _merge(base, over):
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load(home):
    path = os.path.join(home, "config.json")
    if not os.path.exists(path):
        return copy.deepcopy(DEFAULTS)
    with open(path) as f:
        return _merge(DEFAULTS, json.load(f))


@contextmanager
def _locked(home):
    """One writer at a time across processes (fuzz serve, the CLI, launchd's role runs) and threads."""
    os.makedirs(home, exist_ok=True)
    with open(os.path.join(home, "config.lock"), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def _write(home, cfg):
    tmp = os.path.join(home, f"config.json.{os.getpid()}.{threading.get_ident()}.tmp")   # never shared
    with open(tmp, "w") as f:
        json.dump(cfg, f, indent=2)
    os.replace(tmp, os.path.join(home, "config.json"))


def save(home, cfg):
    """Replace the whole config. To change part of it, use update(), which can't drop another writer's change."""
    with _locked(home):
        _write(home, cfg)


def update(home, fn):
    """Change the config in place: fn(cfg) edits the latest config, read under the lock, and it's saved before
    anyone else can write. Returns what fn returns. Keep fn quick: other writers wait for it."""
    with _locked(home):
        cfg = load(home)
        out = fn(cfg)
        _write(home, cfg)
    return out


def get(cfg, key):
    cur = cfg
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            raise KeyError(key)
        cur = cur[part]
    return cur


def set_(cfg, key, value):
    parts = key.split(".")
    cur = cfg
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    cur[parts[-1]] = value
    return cfg


ME_KEYS = {"names": "name", "emails": "email", "slack_ids": "slack"}


def update_me(cfg, add=None, remove=None, replace=None):
    """Who you are: every name, email address and Slack ID that is yours (work and personal alike), so the
    executor knows a connector signed in to any of them is yours. Each of add/remove/replace maps names,
    emails and slack_ids to lists. Emails are kept lowercase."""
    me = cfg.setdefault("me", {})
    for key in ME_KEYS:
        def clean(vals):
            vals = [v.strip() for v in (vals or []) if isinstance(v, str) and v.strip()]
            return [v.lower() for v in vals] if key == "emails" else vals
        if replace is not None and key in replace:
            cur = clean(replace[key])
        else:
            cur = list(me.get(key, []))
        cur += clean((add or {}).get(key))
        gone = set(clean((remove or {}).get(key)))
        me[key] = sorted({v for v in cur if v not in gone})
    return me


def gathers(cfg):
    """Whether a capture goes to Fuzz first: only when it's on and an executor can run."""
    return bool((cfg.get("gather") or {}).get("enabled") and role_engine(cfg, "executor")[0])


def run_minutes(cfg, role):
    """How long one client run of this role may take (budget.run_minutes), in minutes."""
    lim = (cfg.get("budget") or {}).get("run_minutes") or {}
    return lim.get(role) or DEFAULTS["budget"]["run_minutes"].get(role) or 30


# The roles that run on a model, in the order Settings › Under the hood lists them, with what each does in plain words.
MODEL_ROLES = (("executor", "Working on tasks"), ("extractor", "Reading your sources for new asks"),
               ("sender", "Sending what you approved"), ("ask", "Answering your questions"),
               ("split", "Sorting what you dump"))


# Each role's model when nothing else names one, per app: the strongest where a task needs judgment over many
# steps, a mid one for long reads and replies, a small one for short, simple sorting. Copilot's models depend on
# the plan, so it has none and runs on its own default.
RECOMMENDED_MODELS = {"claude-code": {"executor": "opus", "extractor": "sonnet", "sender": "sonnet", "ask": "sonnet",
                                      "split": "haiku"}}


def role_engine(cfg, role, client=None, model=None):
    """The client and model a role runs on: --client/--model, then the role's override, then the engine, then the
    role's recommended model on that client. The override's model can be one for every client (roles.<role>.model,
    set from the CLI) or one per client (roles.<role>.models.<client>, set from Settings), so switching apps never
    hands one app another's model."""
    over = (cfg.get("roles") or {}).get(role) or {}
    client = client or over.get("client") or (cfg.get("engine") or {}).get("client")
    per_client = (over.get("models") or {}).get(client) if client else None
    return client, model or per_client or role_default(cfg, role, client)


def role_default(cfg, role, client):
    """What a role runs on when Settings names no model for it: roles.<role>.model, engine.model, then the
    recommended model. None: the app's own default."""
    over = (cfg.get("roles") or {}).get(role) or {}
    return (over.get("model") or (cfg.get("engine") or {}).get("model")
            or RECOMMENDED_MODELS.get(client, {}).get(role))


def set_role_model(cfg, role, client, model):
    """Settings' per-role model: this role's model on this client. None or "" goes back to the default."""
    over = cfg.setdefault("roles", {}).setdefault(role, {})
    models = over.setdefault("models", {})
    if model:
        models[client] = model
    else:
        models.pop(client, None)
        if not models:
            over.pop("models")
        if not over:
            cfg["roles"].pop(role)
    return cfg


def eval_engine(cfg, role, client=None, model=None):
    """The client and model an eval runs on: --client/--model, then evals.client/evals.model (so evals can be
    pinned to one model whatever the roles run on), then the role's engine. A model left None is the client's
    own default, which a run records as not pinned."""
    ev = cfg.get("evals") or {}
    c, m = role_engine(cfg, role)
    return client or ev.get("client") or c, model or ev.get("model") or m
