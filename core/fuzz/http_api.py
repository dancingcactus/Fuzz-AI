"""`fuzz serve`: the HTTP API for UIs, the event stream, and the demo UI's static files.

Listens on 127.0.0.1 only. API calls need `Authorization: Bearer <token>` (or ?token= for
EventSource, which can't set headers); tokens.json in the store folder maps each token to a user.
Static files need no token: they are the UI.
"""

import json
import mimetypes
import os
import re
import secrets
import subprocess
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from . import __version__, actions, cards, config, drafts, dump, engine, events, followups, groups, matching, people, scheduler, sessions, states, tasks, updates
from .db import Core, FuzzError
from .debug_clock import DebugClock

UI_ROOT = Path(__file__).resolve().parents[2]  # the repo root: index.html, js/, css/, assets/
STATIC_DIRS = ("js", "css", "assets")
STATIC_PAGES = ("index.html", "artifact.html")
# A file Fuzz wrote that a browser would run as a page: served sandboxed, so its scripts get no origin
ACTIVE_TYPES = {"text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml"}
SSE_HEARTBEAT = 15
TICK_SECONDS = 60
# Routes that run without the store's lock, on a connection of their own (App.side_core): they wait on a person
# or start other programs (each client's --version, `mcp list`, its MCP servers; an install), which takes seconds
# to minutes, and every other request for the user would wait behind them. What they write still goes through
# core.tx, and SQLite keeps it in step with the shared connection.
UNLOCKED = ("engine_get", "engine_check", "engine_put", "engine_action", "setup_get", "setup_choose_folder", "updates_get",
            "updates_apply")


def git_info(root=UI_ROOT):
    """The commit the repo is on, its branch and whether it has edits; {} when it isn't a git checkout."""
    def git(*args):
        return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=2,
                              check=True).stdout.strip()
    try:
        return {"commit": git("rev-parse", "--short=10", "HEAD"), "branch": git("rev-parse", "--abbrev-ref", "HEAD"),
                "dirty": bool(git("status", "--porcelain", "--untracked-files=no"))}
    except (OSError, subprocess.SubprocessError):
        return {}


def tokens_path(home):
    return os.path.join(home, "tokens.json")


def load_tokens(home):
    p = tokens_path(home)
    if not os.path.exists(p):
        return {}
    with open(p) as f:
        return json.load(f)


def ensure_token(home, user_id=1):
    """The token for a user, creating it the first time. The file is readable only by you."""
    toks = load_tokens(home)
    for t, uid in toks.items():
        if uid == user_id:
            return t
    t = secrets.token_urlsafe(24)
    toks[t] = user_id
    os.makedirs(home, exist_ok=True)
    with open(tokens_path(home), "w") as f:
        json.dump(toks, f, indent=2)
    os.chmod(tokens_path(home), 0o600)
    return t


def _last_event_id(core):
    r = core.one("SELECT MAX(id) m FROM events WHERE user_id=?", (core.user_id,))
    return (r and r["m"]) or 0


def _undo_group_since(core, since):
    """The Undo group (GET /undo's group) of the first change you made after event `since`, or None if none."""
    r = core.one("SELECT id, caused_by FROM events WHERE user_id=? AND id>? AND actor='human' ORDER BY id LIMIT 1",
                 (core.user_id, since))
    return (r["caused_by"] or r["id"]) if r else None


def task_view(core, t, full=False):
    out = cards.task_summary(t)
    out["log_head"] = (events.task_log(core, t["id"], 1) or [None])[0]
    if t.get("deliverable_id"):   # its "For …" line
        d = core.one("SELECT id, title, tier, state FROM deliverables WHERE id=?", (t["deliverable_id"],))
        out["deliverable"] = d
    if t.get("person_id"):   # its "For Dana" line (docs/one-on-ones.md)
        from . import things
        try:
            p = things.person(core, t["person_id"])
            out["for_person"] = {"id": p["id"], "name": p["name"], "talk": things.talk(core, p["id"])}
        except FuzzError:
            pass
    if t.get("series_id"):   # its "Part of …" line
        s = core.one("SELECT id, name, state, kind FROM series WHERE id=? AND user_id=?", (t["series_id"], core.user_id))
        if s and s["kind"] == "series" and s["state"] != "dropped":
            out["series"] = {"id": s["id"], "name": s["name"], "state": s["state"]}
    if t["state"] in ("review", "sending"):   # answered in one reply with another task of its group
        d = drafts.covering(core, t["id"])
        if d:
            out["covered_by"] = d["task_id"]
    if full:
        out["log"] = events.task_log(core, t["id"])
        # newest first, each with its own time: the message's, or else when the run that found it started
        out["sources"] = tasks.one_per_message(core.all(
                                  "SELECT s.id, s.role, s.title, s.withdrawn, COALESCE(s.link, g.link) link, g.quote, "
                                  "COALESCE(g.ts, r.started_at) ts, g.source || ':' || g.source_id msg, s.path IS NOT NULL has_file FROM sources s "
                                  "LEFT JOIN signals g ON g.key=s.signal_key AND g.user_id=s.user_id "
                                  "LEFT JOIN runs r ON r.id=s.added_run AND r.user_id=s.user_id "
                                  "WHERE s.task_id=? AND s.user_id=? AND COALESCE(s.signal_key, '') NOT LIKE 'capture:%' "
                                  "ORDER BY ts IS NULL, ts DESC, s.id DESC", (t["id"], core.user_id)))
        out["people"] = people.for_task(core, t)
        out["cards"] = [cards.view(core, c, t) for c in cards.open_cards(core, t["id"])]
        from . import files
        out["files"] = files.listing(core, t["id"])
        out["drafts"] = core.all("SELECT * FROM drafts WHERE task_id=? AND user_id=? ORDER BY id DESC",
                                 (t["id"], core.user_id))
        from .series import views as series_views
        out["also_touches"] = series_views.task_line(core, t).get("also_touches") or []
        out["steps_used"], out["attempts"] = t["steps_used"], t["attempts"]
        out["merged_into"], out["parent_id"] = t["merged_into"], t["parent_id"]
    return out


class App:
    """Routes, shared by every request thread. One Core (and one lock) per user."""

    def __init__(self, home, clock=None):
        self.home = home
        self.clock = clock
        self.debug_clock = clock if isinstance(clock, DebugClock) else None   # fuzz serve --debug-clock
        self._cores = {}
        self.send_kicked = {}
        self.gather_kicked = {}
        self.discovering = {}   # (user, client) -> {"state": running | error, "error"}
        self.refining = {}      # (user, focus phrase) -> True while its AI pass runs
        self.boot = f"{os.getpid()}-{int(time.time() * 1000)}"
        self.started = time.time()
        self.port = 8765
        self.boot_git = git_info()   # the Python this server runs; the page's JS is read from the tree on each load
        self._mu = threading.Lock()
        self.installing = threading.Lock()   # one engine change at a time (installs, switches): they run unlocked
        self.changed = threading.Condition()

    def core(self, user_id):
        with self._mu:
            if user_id not in self._cores:
                c = Core(self.home, user_id, clock=self.clock)
                c.on_commit(self._notify)
                self._cores[user_id] = c
            return self._cores[user_id]

    def side_core(self, user_id):
        """A Core with its own connection, for an UNLOCKED route: the caller closes it. Its writes tell the
        event stream like the shared Core's do."""
        c = Core(self.home, user_id, clock=self.clock)
        c.on_commit(self._notify)
        return c

    def _notify(self):
        with self.changed:
            self.changed.notify_all()

    def background(self, fn):
        """Slow work (a client run, an AI pass) off the request thread. It takes core.lock itself for what it
        writes; whatever happens, the event stream hears about it after."""
        def work():
            try:
                fn()
            except Exception as e:   # the work says its own expected failures; this is anything else
                print(f"background work failed: {e!r}")
            finally:
                self._notify()
        threading.Thread(target=work, daemon=True).start()

    def follow(self, core, follow):
        """Start what a command asked for (followups.run), slow work in the background."""
        followups.run(core, follow, self.gather_kicked, self.background)

    def user_for(self, token):
        uid = load_tokens(self.home).get(token or "")
        return int(uid) if uid else None

    # ---- routes: (method, regex) -> handler(core, match, body, query)
    def routes(self):
        R = [
            ("GET", r"/tasks", self.list_tasks),
            ("POST", r"/tasks", self.capture),
            ("GET", r"/tasks/search", self.search_tasks),
            ("GET", r"/tasks/full", self.get_tasks),
            ("GET", r"/tasks/(\d+)", self.get_task),
            ("POST", r"/tasks/(\d+)/(" + "|".join(actions.TASK_VERBS) + ")", self.task_action),
            ("GET", r"/lessons", self.list_lessons),
            ("POST", r"/lessons/(\d+)/(use|off)", self.lesson_action),
            ("GET", r"/usage", self.get_usage),
            ("GET", r"/evals", self.list_eval_runs),
            ("GET", r"/evals/(\d+)", self.get_eval_run),
            ("GET", r"/evals/labels", self.eval_labels),
            ("POST", r"/evals/labels", self.eval_label),
            ("POST", r"/evals/labels/(\d+)/remove", self.eval_label_remove),
            ("POST", r"/evals/run", self.start_eval_run),
            ("POST", r"/evals/jobs/(\d+)/stop", self.stop_eval_job),
            ("GET", r"/deliverables", self.list_deliverables),
            ("POST", r"/deliverables", self.create_deliverable),
            ("GET", r"/deliverables/(\d+)", self.get_deliverable),
            ("POST", r"/deliverables/(\d+)/(tier|done|drop|rename)", self.deliverable_action),
            # series (docs/series.md): the page, a sheet, starting one, and what you can do on its sheet
            ("GET", r"/series", self.list_series),
            ("POST", r"/series", self.start_series),
            ("GET", r"/series/(\d+)", self.get_series),
            ("POST", r"/series/(\d+)/(keep|name|role|mute|unmute|drop|wrap|reopen|anchors|preview|facts|add_task|work_on|check|split)",
             self.series_action),
            ("GET", r"/tasks/(\d+)/series", self.series_choices),
            ("POST", r"/tasks/(\d+)/refs", self.task_refs),
            ("GET", r"/people", self.people_search),
            # things for someone (docs/one-on-ones.md): Your 1:1s, a person's page, adding, and each thing's moves
            ("GET", r"/people/things", self.things_list),
            ("GET", r"/people/settings", self.people_settings),
            ("PUT", r"/people/settings", self.people_settings),
            ("GET", r"/people/(\d+)/things", self.things_page),
            ("POST", r"/people/(\d+)/things", self.things_add),
            ("POST", r"/people/(\d+)/found/(\w+)/(keep|skip)", self.things_found),
            ("POST", r"/things", self.things_capture),
            ("POST", r"/things/(\d+)/(tick|edit|move|urgent|let_go|task)", self.things_action),
            ("POST", r"/tasks/(\d+)/series", self.task_series),
            ("GET", r"/tasks/(\d+)/part_of", self.part_of_choices),
            ("GET", r"/tasks/(\d+)/book_options", self.book_options),
            ("POST", r"/tasks/(\d+)/part_of", self.part_of),
            ("GET", r"/tasks/(\d+)/same_as", self.same_as_choices),
            ("POST", r"/tasks/(\d+)/same_as", self.same_as),
            ("POST", r"/tasks/(\d+)/open", self.open_session),
            ("POST", r"/tasks/(\d+)/moments", self.add_moment),
            ("POST", r"/tasks/(\d+)/files", self.upload),
            ("DELETE", r"/tasks/(\d+)/files/(\d+)", self.remove_file),
            ("GET", r"/files/(\d+)", self.download),
            ("GET", r"/artifacts", self.list_artifacts),
            ("GET", r"/artifacts/(\d+)", self.get_artifact),
            ("GET", r"/artifacts/k(\d+)", self.get_memory_artifact),
            ("GET", r"/files/k(\d+)", self.download_memory_file),
            # memory (docs/memory-layers.md): the inspector (read-only), the person and term sheet, the ask box
            ("GET", r"/inspect", self.inspect_overview),
            ("GET", r"/inspect/entities", self.inspect_entities),
            ("GET", r"/inspect/entities/(\d+)", self.inspect_entity),
            ("GET", r"/inspect/facts/(\d+)", self.inspect_fact),
            ("GET", r"/inspect/why_not", self.inspect_why_not),
            ("GET", r"/inspect/knowledge", self.inspect_knowledge),
            ("GET", r"/inspect/decisions", self.inspect_decisions),
            ("GET", r"/inspect/runs", self.inspect_runs),
            ("GET", r"/inspect/runs/(\d+)", self.inspect_run),
            ("GET", r"/inspect/files", self.inspect_files),
            ("GET", r"/entities/(\d+)", self.entity_sheet),
            ("POST", r"/entities/(\d+)/facts", self.entity_edit),
            ("POST", r"/facts/(\d+)/(confirm|reject)", self.fact_action),
            ("POST", r"/ask", self.ask),
            ("POST", r"/dumps", self.dump_start),
            ("GET", r"/dumps/(\d+)", self.dump_get),
            ("POST", r"/dumps/(\d+)/revise", self.dump_revise),
            ("POST", r"/dumps/(\d+)/commit", self.dump_commit),
            ("POST", r"/dumps/(\d+)/one_task", self.dump_one_task),
            ("DELETE", r"/dumps/(\d+)", self.dump_delete),
            ("DELETE", r"/artifacts/(\d+)", self.delete_artifact),
            ("GET", r"/setup", self.setup_get),
            ("POST", r"/setup/discover", self.setup_discover),
            ("PUT", r"/setup/tools", self.setup_tools),
            ("PUT", r"/setup/folder", self.setup_folder),
            ("POST", r"/setup/folder/choose", self.setup_choose_folder),
            ("POST", r"/setup/done", self.setup_done),
            ("GET", r"/onboarding", self.onboarding_get),
            ("PUT", r"/onboarding", self.onboarding_put),
            ("GET", r"/onboarding/reveal", self.onboarding_reveal),
            ("POST", r"/onboarding/setup/([a-z_]+)", self.onboarding_setup),   # answer_setup knows the cards (SETUP_CARDS)
            ("POST", r"/onboarding/kickoff", self.onboarding_kickoff),
            ("POST", r"/onboarding/triage-time", self.onboarding_triage_time),
            ("POST", r"/onboarding/know/(blocker|style)", self.onboarding_know),
            ("GET", r"/hours", self.hours_get),
            ("PUT", r"/hours", self.hours_put),
            ("GET", r"/deepwork", self.deepwork_get),
            ("GET", r"/rhythm", self.rhythm_get),
            ("PUT", r"/rhythm", self.rhythm_put),
            ("POST", r"/rhythm/outcome", self.rhythm_outcome),
            ("POST", r"/rhythm/seen", self.rhythm_seen),
            ("GET", r"/always", self.always_get),
            ("PUT", r"/always", self.always_put),
            ("GET", r"/away", self.away_get),
            ("GET", r"/slots", self.slots_get),
            ("PUT", r"/slots", self.slots_put),
            ("GET", r"/groups", self.list_groups),
            ("POST", r"/groups/(\d+)/(rename|take_out|wrap|finish_later)", self.group_action),
            ("GET", r"/cards", self.list_cards),
            ("POST", r"/cards/(\d+)/answer", self.answer),
            ("POST", r"/card-feedback", self.card_feedback),
            ("GET", r"/undo", self.undo_list),
            ("POST", r"/undo", self.undo),
            ("GET", r"/events", self.events_since),
            ("POST", r"/checkin", self.checkin),
            ("POST", r"/cards/aside", self.aside),
            ("POST", r"/checkin/more", self.checkin_more),
            ("GET", r"/voice", self.voice_get),
            ("PUT", r"/voice", self.voice_put),
            ("POST", r"/voice/forget", self.voice_forget),
            ("GET", r"/vips", self.vips_get),
            ("PUT", r"/vips", self.vips_put),
            ("GET", r"/focus", self.focus_get),
            ("GET", r"/focus/preview", self.focus_preview),
            ("POST", r"/focus", self.focus_set),
            ("POST", r"/screen", self.screen_time),
            ("GET", r"/screen", self.screen_times),
            ("POST", r"/signals/at_desk", self.at_desk),
            ("POST", r"/tick", self.tick),
            ("POST", r"/debug/clock", self.move_clock),
            ("POST", r"/debug/onboarding", self.jump_step),
            ("GET", r"/debug/onboarding/steps", self.jump_steps),
            ("GET", r"/me", self.me_get),
            ("PUT", r"/me", self.me_put),
            ("GET", r"/engine", self.engine_get),
            ("PUT", r"/engine", self.engine_put),
            ("POST", r"/engine/check", self.engine_check),
            ("GET", r"/engine/models", self.models_get),
            ("PUT", r"/engine/models", self.models_put),
            ("POST", r"/engine/run", self.engine_run),
            ("POST", r"/engine/clients/([\w-]+)/(install|update|repair|uninstall)", self.engine_action),
            ("GET", r"/updates", self.updates_get),
            ("POST", r"/updates/apply", self.updates_apply),
        ]
        unlocked = {getattr(self, n) for n in UNLOCKED}
        return [(m, re.compile("^" + p + "$"), h, h not in unlocked) for m, p, h in R]

    def list_tasks(self, core, m, body, q):
        """Done and let-go tasks from the last two weeks only, unless ?all=1. Older ones come from /tasks/search."""
        days = None if q.get("all") == "1" else tasks.FINISHED_WINDOW_DAYS
        return {"tasks": [task_view(core, t) for t in tasks.list_tasks(core, q.get("state"), closed_days=days)],
                "max_working": scheduler.budget(core)["max_working"],
                "finished_window_days": tasks.FINISHED_WINDOW_DAYS,
                "finished_older": 0 if days is None else tasks.finished_older(core),
                "work_in": sessions.label(core)}

    def search_tasks(self, core, m, body, q):
        return {"tasks": [task_view(core, t) for t in tasks.search_finished(core, q.get("q"), q.get("limit") or 50)]}

    def capture(self, core, m, body, q):
        missed = bool(body.get("missed"))   # Fuzz missed this: it looks for the message whatever gathering is set to
        tid, gather, follow = actions.capture(core, body.get("text"), body.get("docs"), due=body.get("due"),
                                              missed=missed, uploading=bool(body.get("uploading")),
                                              deep_work=bool(body.get("deep_work")))   # typed in Deep Work
        self.follow(core, follow)
        return {"task_id": tid, "gathering": gather}, 201

    def get_task(self, core, m, body, q):
        return task_view(core, tasks.require(core, int(m.group(1))), full=True)

    def get_tasks(self, core, m, body, q):
        """?ids=3,14,15: several full tasks in one reading(), so the series index is built once, not once each
        (a reload asks for every task). An id that isn't yours or no longer exists is left out."""
        try:
            ids = [int(x) for x in (q.get("ids") or "").split(",") if x.strip()]
        except ValueError:
            raise FuzzError("ids must be task ids separated by commas", "ids")
        with core.reading():
            return {"tasks": [task_view(core, t, full=True) for t in (tasks.get(core, i) for i in ids) if t]}

    def task_action(self, core, m, body, q):
        out, follow = actions.task_action(core, int(m.group(1)), m.group(2), body)
        self.follow(core, follow)
        return out

    def open_session(self, core, m, body, q):
        """Work in Claude (or Copilot, when that's the engine): a Terminal session started on the task."""
        return sessions.open_session(core, int(m.group(1)))

    def upload(self, core, m, body, q):
        """The raw file is the body: POST /tasks/14/files?name=budget.pdf with its Content-Type."""
        from . import files
        f = files.attach(core, int(m.group(1)), q.get("name"), body["_raw"], body.get("_type"))
        self.follow(core, actions.GATHER)
        return {"source_id": f["id"], "name": f["title"], "mime": f["mime"], "size": f["size"]}, 201

    def remove_file(self, core, m, body, q):
        from . import files
        files.detach(core, int(m.group(1)), int(m.group(2)))
        return {"removed": int(m.group(2))}

    def download(self, core, m, body, q):
        """An attachment or a file Fuzz saved in your output folder: GET /files/<source id>?token=…"""
        s = core.one("SELECT * FROM sources WHERE id=? AND user_id=? AND role IN ('attachment','output') "
                     "AND path IS NOT NULL AND withdrawn=0", (int(m.group(1)), core.user_id))
        if s is None or not os.path.isfile(s["path"]):
            raise FuzzError(f"No file {m.group(1)}", "source_id", 404)
        return {"_file": s["path"], "_name": os.path.basename(s["path"]), "_type": s["mime"]}

    def list_artifacts(self, core, m, body, q):
        """What Fuzz wrote in your output folder, for the Artifacts tab, with the Knowledge/ files (no task; their
        source_id is k<id>). folder is null when there's none."""
        from . import outputs
        from .memory import briefs
        arts = outputs.artifacts(core) + [_memory_view(f) for f in briefs.files(core)]
        return {"folder": outputs.folder(core), "artifacts": sorted(arts, key=lambda a: a["updated_at"], reverse=True)}

    def get_memory_artifact(self, core, m, body, q):
        from .memory import briefs
        f = briefs.get_file(core, int(m.group(1)))
        if f is None:
            raise FuzzError(f"No file k{m.group(1)}", "source_id", 404)
        return _memory_view(f)

    def download_memory_file(self, core, m, body, q):
        from .memory import briefs
        f = briefs.get_file(core, int(m.group(1)))
        if f is None:
            raise FuzzError(f"No file k{m.group(1)}", "source_id", 404)
        return {"_file": f["path"], "_name": os.path.basename(f["path"]), "_type": "text/markdown"}

    # ---- memory: the inspector is read-only (no events, no fact_views, no files)
    def inspect_overview(self, core, m, body, q):
        from .memory import inspect
        return inspect.overview(core)

    def inspect_entities(self, core, m, body, q):
        from .memory import inspect
        return inspect.entities_list(core, q.get("type") or None, q.get("q") or None, q.get("state") or None, q.get("at") or None)

    def inspect_entity(self, core, m, body, q):
        from .memory import inspect
        return inspect.entity_detail(core, int(m.group(1)), q.get("at") or None)

    def inspect_fact(self, core, m, body, q):
        from .memory import inspect
        return inspect.fact_detail(core, int(m.group(1)), q.get("at") or None)

    def inspect_why_not(self, core, m, body, q):
        from .memory import inspect
        try:
            a, b = int(q.get("a")), int(q.get("b"))
        except (TypeError, ValueError):
            raise FuzzError("a and b are entity ids", "a")
        return inspect.why_not(core, a, b)

    def inspect_knowledge(self, core, m, body, q):
        from .memory import inspect
        return inspect.knowledge_list(core)

    def inspect_decisions(self, core, m, body, q):
        from .memory import inspect
        return inspect.decisions_list(core)

    def inspect_runs(self, core, m, body, q):
        from .memory import inspect
        return inspect.runs_list(core)

    def inspect_run(self, core, m, body, q):
        from .memory import inspect
        return inspect.run_detail(core, int(m.group(1)))

    def inspect_files(self, core, m, body, q):
        from .memory import inspect
        return inspect.files_state(core)

    def entity_sheet(self, core, m, body, q):
        """A person or term sheet: what Fuzz knows, with sources and trust. Opening it counts as seeing its facts."""
        from .memory import facts, recall
        e = facts.require_entity(core, int(m.group(1)))
        return recall._entity_answer(core, facts.follow(core, e["id"]), surface="sheet")

    def entity_edit(self, core, m, body, q):
        """Edit on the sheet: you say what it is, a confirmed fact that Undo can take back."""
        from .memory import facts
        since = _last_event_id(core)
        fid = facts.edit(core, facts.follow(core, int(m.group(1))), body.get("attr"), body.get("value"))
        return {"fact_id": fid, "undo_group": _undo_group_since(core, since)}, 201

    def fact_action(self, core, m, body, q):
        from .memory import facts
        fid, since = int(m.group(1)), _last_event_id(core)
        if m.group(2) == "confirm":
            facts.confirm(core, fid)
        else:
            # also: other sources of the same value. All go in one step, so the value goes and one Undo brings it back
            also = body.get("also") or []
            if not isinstance(also, list) or not all(isinstance(x, int) for x in also):
                raise FuzzError("also is a list of fact ids", "also")
            f = facts.get(core, fid)
            same = facts.closure(core, facts.follow(core, f["entity_id"]))
            for x in also:
                g = facts.get(core, x)
                if g["entity_id"] not in same or g["attr"] != f["attr"] or facts.norm(g["value"]) != facts.norm(f["value"]):
                    raise FuzzError(f"Fact {x} doesn't say the same thing as fact {fid}", "also")
            facts.reject(core, fid, extra={x: {"status": "rejected"} for x in also if x != fid})
        return {"fact_id": fid, "done": m.group(2), "undo_group": _undo_group_since(core, since)}

    def ask(self, core, m, body, q):
        """The ask box: a headless run of the read-only ask role answers, as memory.answered on the event stream."""
        from .memory import recall
        question = (body.get("question") or "").strip()
        if not question:
            raise FuzzError("question is what you want to know", "question")
        if len(question) > 500:
            raise FuzzError("question is at most 500 characters", "question")
        if not config.role_engine(core.config, "ask")[0]:
            raise FuzzError("Fuzz needs Claude Code or Copilot to answer. Set one up in Settings › Under the hood.", "engine", 409)
        ask_id = recall.new_ask_id()
        engine.run_now(core, "ask", ask=(ask_id, question))
        return {"ask_id": ask_id}, 202

    # ---- Dump mode (dump.py, docs/dump-mode.md): the split is a short run; nothing is made until you keep it
    def _split_run(self, core, dump_id):
        if not config.role_engine(core.config, "split")[0]:
            raise FuzzError("Fuzz needs Claude Code or Copilot to split a dump. Set one up in Settings › Under the hood.",
                            "engine", 409)
        engine.run_now(core, "split", ask=(str(dump_id), ""))

    def dump_start(self, core, m, body, q):
        """{text, deep_work?, review?}: keep the text and start the split. Poll GET /dumps/<id>. The items are made as
        soon as the split comes back (a best guess, one Undo takes them back), unless review is set: then it waits for you."""
        if not config.role_engine(core.config, "split")[0]:
            raise FuzzError("Fuzz needs Claude Code or Copilot to split a dump. Set one up in Settings › Under the hood.",
                            "engine", 409)
        dump_id = dump.start(core, body.get("text"), deep_work=bool(body.get("deep_work")), review=bool(body.get("review")))
        if body.get("review"):
            from . import onboarding
            onboarding.note_dump(core, dump_id)   # the first sitting's dump: its review step follows this one
        self._split_run(core, dump_id)
        return {"dump_id": dump_id}, 202

    def dump_get(self, core, m, body, q):
        with core.reading():
            out = dump.view(core, int(m.group(1)))
            if out["state"] == "committed" and not out["deep_work"]:
                # The split ran in its own process, so nothing here saw the tasks made: start Fuzz on them now, as a
                # typed capture does (throttled, and a no-op when none waits to be gathered)
                kick_executor(self, core)
        return out

    def dump_revise(self, core, m, body, q):
        dump_id = dump.revise(core, int(m.group(1)), body.get("instruction"))
        self._split_run(core, dump_id)
        return {"dump_id": dump_id}, 202

    def dump_commit(self, core, m, body, q):
        """{accept?: [item ids], changes?: [{id, text?, group?}]}: make what you ticked, as you retitled or regrouped it, in
        one go; one Undo takes it all back (undo_group)."""
        since = _last_event_id(core)
        out = dump.commit(core, int(m.group(1)), body.get("accept"), body.get("changes"))
        if out["gather"]:
            self.follow(core, list(actions.GATHER))
        return dict(out, undo_group=_undo_group_since(core, since))

    def dump_one_task(self, core, m, body, q):
        """The split isn't coming: keep the whole text as one task."""
        out = dump.as_one_task(core, int(m.group(1)))
        if out["gather"]:
            self.follow(core, list(actions.GATHER))
        return out

    def dump_delete(self, core, m, body, q):
        return dump.discard(core, int(m.group(1)))

    def get_artifact(self, core, m, body, q):
        """One file's name, type and task, for the viewer (artifact.html). The bytes come from /files/<id>."""
        from . import outputs
        a = outputs.artifact(core, int(m.group(1)))
        if a is None:
            raise FuzzError(f"No file {m.group(1)}", "source_id", 404)
        return a

    def delete_artifact(self, core, m, body, q):
        """Delete a file Fuzz wrote. It moves to your Trash rather than being erased."""
        from . import outputs
        outputs.delete(core, int(m.group(1)))
        return {"deleted": int(m.group(1))}

    # ---- setup: who you are, the tools Fuzz can use, the output folder
    def setup_get(self, core, m, body, q):
        from . import setup
        out = setup.state(core, check=q.get("check") != "0")
        for t in out["tools"]:
            t["discovery"] = self.discovering.get((core.user_id, t["client"]))
        return out

    def setup_discover(self, core, m, body, q):
        """Starts one run of the client that lists its tools; poll GET /setup for the result."""
        from . import adapters
        client = body.get("client")
        adapters.get(client)
        key = (core.user_id, client)
        if (self.discovering.get(key) or {}).get("state") == "running":
            return {"started": False, "state": "running"}, 202
        self.discovering[key] = {"state": "running", "error": None, "started_at": time.time()}

        def work():
            from . import connectors
            try:
                connectors.discover(core, client, body.get("model"))
                self.discovering.pop(key, None)
            except Exception as e:   # shown on the setup screen
                self.discovering[key] = {"state": "error", "error": str(e)}
        self.background(work)
        return {"started": True, "state": "running"}, 202

    def setup_tools(self, core, m, body, q):
        """{client, read?, send?}: the tools Fuzz may use, as the setup screen lists them (their allow names)."""
        from . import connectors
        return connectors.choose(core, body.get("client"), body.get("read"), body.get("send"))

    def setup_folder(self, core, m, body, q):
        from . import setup
        return setup.set_folder(core, body.get("folder"))

    def setup_choose_folder(self, core, m, body, q):
        """Opens the Mac's folder chooser and waits for you: {start?} -> {path} (null if you cancelled).
        Runs without the store's lock, so the rest of the API keeps answering meanwhile."""
        from . import setup
        return {"path": setup.choose_folder(body.get("start"))}

    def setup_done(self, core, m, body, q):
        from . import setup
        return setup.finish(core, body.get("done", True))

    # ---- the onboarding: where you are in it, your working hours, the setup cards after it
    def onboarding_get(self, core, m, body, q):
        from . import onboarding, triage_time
        return triage_time.decorate(onboarding.view(core), core)

    def onboarding_reveal(self, core, m, body, q):
        """The slow reveal's log, summed up offer by offer, for calibrating js/reveal.js."""
        from . import onboarding
        return onboarding.reveal_summary(core)

    def onboarding_put(self, core, m, body, q):
        from . import onboarding, triage_time
        return triage_time.decorate(onboarding.update(core, body), core)

    def onboarding_setup(self, core, m, body, q):
        """{answer: yes | not_now} on the setup card named in the path."""
        from . import onboarding, triage_time
        return triage_time.decorate(onboarding.answer_setup(core, m.group(1), body.get("answer")), core)

    def onboarding_kickoff(self, core, m, body, q):
        """The end of the onboarding: Fuzz's own task, "Let me find your asks", in Triage. Made once."""
        from . import onboarding, triage_time
        return triage_time.decorate(onboarding.kickoff(core), core), 201

    def onboarding_triage_time(self, core, m, body, q):
        """{text}: step 3, what you handed over from New (the starter is your ask for Triage time; anything else is your own
        task, and Fuzz makes Triage time himself). No body: Fuzz makes his own Triage time task (once). {mode: calendar |
        file}: the answer to 5a, when there was no calendar tool, and the time goes on the calendar or into a file."""
        from . import triage_time
        if "mode" in body:
            return triage_time.finish_triage_time(core, body["mode"])
        if "text" in body:
            v, follow = actions.ask_triage_time(core, body["text"])
            self.follow(core, follow)
            return v, 201
        return triage_time.make(core), 201

    def onboarding_know(self, core, m, body, q):
        """{answer}: what gets in your way (blocker), or how you like Fuzz to write (style)."""
        from . import onboarding, triage_time
        return triage_time.decorate(onboarding.answer_know(core, m.group(1), body.get("answer")), core)

    def hours_get(self, core, m, body, q):
        from . import onboarding
        return onboarding.hours(core)

    def hours_put(self, core, m, body, q):
        """{hours: [from, until] | null, weekends}: when Fuzz reads for new asks. null is no fixed hours."""
        from . import onboarding
        from . import triage_time
        out = onboarding.set_hours(core, body)
        triage_time.retime(core)   # the Triage time card's choices follow your hours while it waits
        return out

    def add_moment(self, core, m, body, q):
        """A described date you know yourself: {label, at, key?, cancelled?}."""
        from . import timeres
        tid = int(m.group(1))
        if not isinstance(body.get("label"), str):
            raise FuzzError("label is required, like “Before the leadership meeting”", "label")
        anchor = {"type": "moment", "label": body["label"], "at": timeres.local_iso(core, body.get("at")),
                  "key": body.get("key") or timeres.moment_key(body["label"]), "cancelled": bool(body.get("cancelled"))}
        label = scheduler.suggest_schedule(core, tid, anchor, body.get("reason"), actor="human")
        return {"task_id": tid, "label": label, "key": anchor["key"]}, 201

    # ---- lessons: what Fuzz learned from your corrections (learning/)
    def list_lessons(self, core, m, body, q):
        from . import learning
        return {"lessons": learning.listing(core)}

    def get_usage(self, core, m, body, q):
        """What the role runs used, per local day (usage.py): Copilot's AI credits, Claude Code's dollars, tokens."""
        from . import usage
        days = q.get("days") or "30"
        return dict(usage.daily(core, int(days) if str(days).isdigit() else 30), runs=usage.recent(core, 50))

    def list_eval_runs(self, core, m, body, q):
        from . import evals
        from . import eval_jobs
        limit = q.get("limit") or "100"
        return dict(evals.run_list(core, limit=int(limit) if str(limit).isdigit() else 100),
                    jobs=eval_jobs.listing(core), models=eval_jobs.models(core))

    def eval_labels(self, core, m, body, q):
        """The messages to label for the personal evals, and the cases already made (labels.py)."""
        from . import labels
        n = q.get("limit") or ""
        return {"queue": labels.queue(core, limit=int(n) if n.isdigit() else labels.QUEUE_MAX,
                                      source=q.get("source") or None, saw=q.get("saw") or None),
                "cases": labels.mine(core)}

    def eval_label(self, core, m, body, q):
        from . import labels
        body = body or {}
        with core.tx("human"):
            return labels.label(core, body.get("signal_key"), body.get("label"), body.get("ask")), 201

    def eval_label_remove(self, core, m, body, q):
        from . import labels
        with core.tx("human"):
            return labels.remove(core, int(m.group(1)))

    def start_eval_run(self, core, m, body, q):
        """Start one eval in the background (the Evals page's Run button). It costs model calls, so only on a POST."""
        from . import eval_jobs
        body = body or {}
        return eval_jobs.start(core, body.get("surface"), body.get("set") or "all", model=body.get("model"))

    def stop_eval_job(self, core, m, body, q):
        from . import eval_jobs
        return eval_jobs.stop(core, int(m.group(1)))

    def get_eval_run(self, core, m, body, q):
        from . import evals
        vs = q.get("vs")
        out = evals.run_detail(core, int(m.group(1)), vs=int(vs) if str(vs or "").isdigit() else None)
        if out is None:
            raise FuzzError(f"No eval run {m.group(1)}", "run_id", 404)
        return out

    def lesson_action(self, core, m, body, q):
        from . import learning
        lid, what = int(m.group(1)), m.group(2)
        (learning.use if what == "use" else learning.turn_off)(core, lid)
        return {"lesson": learning.get(core, lid)}

    # ---- deliverables: named outcomes served by tasks from any channel
    def things_list(self, core, m, body, q):
        from . import things
        return {"people": things.people_with_things(core)}

    def people_settings(self, core, m, body, q):
        """Settings › What I can do: whether Fuzz reads 1:1 transcripts from Google Meet."""
        from . import things
        if body and "read_transcripts" in body:
            things.set_transcripts(core, bool(body["read_transcripts"]))
        return things.settings(core)

    def things_page(self, core, m, body, q):
        from . import things
        pid = int(m.group(1))
        out = things.page(core, pid)
        things.write_file(core, out["person"]["id"])
        return out

    def things_add(self, core, m, body, q):
        """The add field on a person's page: a thing to discuss, or with kind owe / wait, a task for them."""
        from . import things
        pid, kind = int(m.group(1)), body.get("kind") or "discuss"
        if kind == "discuss":
            aid, pid = things.add(core, pid, body.get("title"), note=body.get("note"), link=body.get("link"))
            return dict(things.page(core, pid), added=aid, undo_group=self._newest_group(core)), 201
        if kind not in ("owe", "wait"):
            raise FuzzError("kind is discuss, owe or wait", "kind")
        p = things.person(core, pid)
        r = things.capture(core, f"{'I owe' if kind == 'owe' else 'waiting on'} {p['name']}: {body.get('title') or ''}")
        return dict(things.page(core, p["id"]), added_task=r["task_id"], undo_group=self._newest_group(core)), 201

    def things_found(self, core, m, body, q):
        """The 1:1 card: Keep or Skip one Fuzz found (docs/one-on-ones.md, 5)."""
        from . import things
        pid = int(m.group(1))
        things.answer_found(core, pid, m.group(2), m.group(3) == "keep")
        return dict(things.page(core, pid), undo_group=self._newest_group(core))

    def things_capture(self, core, m, body, q):
        """New task's "for Dana: …", "I owe Dana: …", "waiting on Dana: …". 422 when the line isn't one."""
        from . import things
        r = things.capture(core, body.get("text"))
        if r is None:
            raise FuzzError("Start with “for Dana:”, “I owe Dana:” or “waiting on Dana:”", "text", 422)
        return dict(r, undo_group=self._newest_group(core)), 201

    def things_action(self, core, m, body, q):
        from . import things
        aid, act = int(m.group(1)), m.group(2)
        it = things._get(core, aid)
        if act == "tick":
            things.tick(core, aid)
        elif act == "edit":
            things.edit(core, aid, body.get("title"), body.get("note"))
        elif act == "move":
            things.move(core, aid, body.get("to"))
        elif act == "urgent":
            things.set_urgent(core, aid, bool(body.get("on")))
        elif act == "let_go":
            things.let_go(core, aid)
        else:
            things.to_task(core, aid, body.get("kind") or "owe")
        return dict(things.page(core, it["person_id"]), undo_group=self._newest_group(core))

    def _newest_group(self, core):
        r = core.one("SELECT COALESCE(caused_by, id) g FROM events WHERE user_id=? AND actor='human' ORDER BY id DESC LIMIT 1",
                     (core.user_id,))
        return r and r["g"]

    def list_deliverables(self, core, m, body, q):
        from . import deliverables
        rows = core.all("SELECT * FROM deliverables WHERE user_id=? ORDER BY state='open' DESC, tier='active' DESC, id",
                        (core.user_id,)) if q.get("all") == "1" else deliverables.open_ones(core)
        return {"deliverables": [deliverables.view(core, d) for d in rows],
                "active_max": deliverables._cfg(core)["active_max"]}

    def get_deliverable(self, core, m, body, q):
        from . import deliverables
        return deliverables.view(core, deliverables.require(core, int(m.group(1))))

    def create_deliverable(self, core, m, body, q):
        from . import deliverables
        ids = body.get("task_ids") or []
        if not isinstance(ids, list) or not all(isinstance(i, int) for i in ids):
            raise FuzzError("task_ids is a list of task ids", "task_ids")
        did = deliverables.create(core, body.get("title"), body.get("done_when"), ids, body.get("checked_by") or "fuzz",
                                  body.get("for"), body.get("due"), body.get("tier") or "background")
        return deliverables.view(core, deliverables.get(core, did)), 201

    def deliverable_action(self, core, m, body, q):
        from . import deliverables
        did, act = int(m.group(1)), m.group(2)
        d = deliverables.require(core, did)
        if act == "tier":   # swap an active one from its sheet, any day
            deliverables.set_tier(core, did, body.get("tier"))
        elif act == "done":
            deliverables._close(core, d, "done", (body.get("evidence") or "You said it's done.").strip()[:300], "human")
        elif act == "drop":
            deliverables._close(core, d, "dropped", None, "human")
        else:
            title = (body.get("title") or d["title"]).strip()[:deliverables.TITLE_MAX]
            done_when = deliverables.check_done_when(body.get("done_when") or d["done_when"])
            with core.tx("human"):
                ch = events.Changes()
                ch.deliverable(did, title=title, done_when=done_when, checked_by=body.get("checked_by") or d["checked_by"])
                events.emit(core, "deliverable.renamed", changes=ch, data={"deliverable_id": did, "from": d["title"], "to": title})
        return deliverables.view(core, deliverables.get(core, did))

    def book_options(self, core, m, body, q):
        """The times Book time offers a task that has no card (the wrap-up's "Book time to finish")."""
        from . import booking, tasks
        return {"options": booking.options(core, tasks.require(core, int(m.group(1))))}

    # ---- series
    def list_series(self, core, m, body, q):
        from .series import views
        with core.reading():
            return views.page(core)

    def get_series(self, core, m, body, q):
        from .series import views
        with core.reading():
            return views.sheet(core, int(m.group(1)))

    def start_series(self, core, m, body, q):
        """{note, task_id?, name?}: New task's + → Series → Start a new series from this. It waits for your OK."""
        from .series import ask
        tid = body.get("task_id")
        if tid is not None and not isinstance(tid, int):
            raise FuzzError("task_id is the task you were writing, or left out", "task_id")
        return ask.start(core, body.get("note"), tid, body.get("name")), 201

    def series_action(self, core, m, body, q):
        """What you do on a series' sheet. The answer says which Undo group the change made (undo_group), or null
        when it changed nothing, so the page offers Undo for this change and never for an earlier one."""
        since = _last_event_id(core)
        out = self._series_action(core, m, body, q)
        if isinstance(out, dict):
            out = dict(out, undo_group=_undo_group_since(core, since))
        return out

    def _series_action(self, core, m, body, q):
        from . import tasks as tasks_mod
        from .memory import facts
        from .series import record, views
        sid, what = int(m.group(1)), m.group(2)
        s = record.require(core, sid)
        if what == "preview":   # read-only: what the change would have caught (or kept out)
            return record.preview_anchors(core, sid, body.get("add") or [], body.get("remove") or [], body.get("exclude") or [])
        if what in ("keep", "name"):
            record.name(core, sid, body.get("name") if what == "name" else None)
            if what == "keep":
                from .series import ask
                ask.role_card(core, record.get(core, sid), reason="You kept it. Fuzz will suggest next steps that fit your part.")
        elif what == "role":
            record.set_role(core, sid, body.get("role"))
        elif what in ("mute", "unmute"):
            record.mute(core, sid, what == "mute")
        elif what == "drop":
            record.drop(core, sid, "ongoing" if body.get("why") == "ongoing" else "not_series")
        elif what == "wrap":
            record.wrap(core, sid, (body.get("evidence") or "You said it's wrapped.").strip())
        elif what == "reopen":
            record.reopen(core, sid)
        elif what == "anchors":
            if not all(isinstance(body.get(k) or [], list) for k in ("add", "remove", "restore", "exclude", "unexclude")):
                raise FuzzError("add, remove, restore, exclude and unexclude are lists", "add")
            record.edit_anchors(core, sid, body.get("add") or [], body.get("remove") or [], restore=body.get("restore") or [],
                                exclude=body.get("exclude") or [], unexclude=body.get("unexclude") or [])
        elif what == "facts":
            if body.get("fact_id") and body.get("confirm"):   # "Looks right": Fuzz's guess becomes yours, with Undo
                fid = int(body["fact_id"])
                if facts.get(core, fid)["entity_id"] not in facts.closure(core, s["entity_id"]):
                    raise FuzzError("That fact isn't this series'", "fact_id")
                facts.confirm(core, fid)
            elif body.get("fact_id"):   # "That's wrong" (the ×): rejected, with Undo
                fid = int(body["fact_id"])
                if facts.get(core, fid)["entity_id"] not in facts.closure(core, s["entity_id"]):
                    raise FuzzError("That fact isn't this series'", "fact_id")
                facts.reject(core, fid)
            else:
                attr = body.get("attr")
                values = body.get("values") if body.get("values") is not None else [body.get("value")]
                if not isinstance(values, list) or not values:
                    raise FuzzError("values is a list with at least one", "values")
                one = facts.single("series", attr)
                if one and len(values) > 1:
                    raise FuzzError(f"{attr} takes one value", "values")
                # a list (For, Owner, Blocked on: several people) adds each value; one it already has is left as it
                # is. All of them in one transaction, so one Undo takes the lot back.
                have = set() if one else {facts.norm(f["value"]) for f in facts.for_entity(core, s["entity_id"])
                                          if f["attr"] == attr and f["state"] == "winner"}
                with core.tx("human"):
                    for v in values:
                        if facts.norm(v or "") in have:
                            continue
                        facts.edit(core, s["entity_id"], attr, v)
                        have.add(facts.norm(v or ""))
        elif what == "add_task":   # Add a task to …: it goes to Triage already in the series; or move one you have
            if body.get("task_id"):
                record.link(core, int(body["task_id"]), sid)
            else:   # one transaction, so one Undo takes the new task back too, not just its "Part of"
                with core.tx("human"):
                    tid = tasks_mod.capture(core, body.get("text"))
                    record.link(core, tid, sid)
        elif what == "work_on":   # Work on …: Focus is the series
            from . import focus
            with core.reading():
                ids = views.focus_ids(core, s)
            cur = focus.set_focus(core, s["name"], ids, source="series")
            return {"focus": cur}
        elif what == "split":   # Split it: {parts: [{name, task_ids}]}. The sheet says split_into, and state dropped if none stayed
            made = record.split(core, sid, body.get("parts"))
            with core.reading():
                return dict(views.sheet(core, sid), split_into=made)
        elif what == "check":   # Fuzz checks its done-when on its next run
            with core.tx("human"):
                ch = events.Changes()
                ch.series(sid, check_due=1)
                events.emit(core, "series.reviewed", changes=ch, data={"series_id": sid, "asked": True})
        with core.reading():
            now = record.get(core, sid)
            if now["kind"] != "series":   # It's ongoing: an area now, never shown, so there's no sheet to send back
                return {"id": sid, "state": now["state"], "kind": now["kind"], "gone": True}
            return views.sheet(core, sid)

    def task_refs(self, core, m, body, q):
        """New task's +: {people: [{name, email?, role}], links: [url], artifacts: [source id]}."""
        tid = int(m.group(1))
        for k in ("people", "links", "artifacts"):
            if not isinstance(body.get(k) or [], list):
                raise FuzzError(f"{k} is a list", k)
        n = tasks.add_refs(core, tid, body.get("people") or [], body.get("links") or [], body.get("artifacts") or [])
        actions.link_first_for(core, tid, body.get("people") or [])
        return dict(task_view(core, tasks.require(core, tid), full=True), added=n)

    def people_search(self, core, m, body, q):
        """People Fuzz knows, for New task's + → Person: by name or email, the most seen first."""
        return {"people": people.search(core, q.get("q") or "", int(q.get("limit") or 8))}

    def series_choices(self, core, m, body, q):
        from .series import views
        with core.reading():
            return {"choices": views.choices(core, int(m.group(1)))}

    def task_series(self, core, m, body, q):
        """{series_id}: "Part of…" from task detail (or swapping in an also-touches one); null takes it out."""
        from .series import record
        tid = int(m.group(1))
        since = _last_event_id(core)
        if body.get("series_id") is None:
            record.unlink(core, tid)
        elif isinstance(body["series_id"], int):
            record.link(core, tid, body["series_id"])
        else:
            raise FuzzError("series_id is the series this task is part of, or null", "series_id")
        return dict(task_view(core, tasks.require(core, tid), full=True), undo_group=_undo_group_since(core, since))

    def part_of_choices(self, core, m, body, q):
        from . import deliverables
        return {"choices": deliverables.choices(core, int(m.group(1)))}

    def part_of(self, core, m, body, q):
        """{deliverable_id}: "Part of…" from task detail; null takes it out again."""
        from . import deliverables
        tid = int(m.group(1))
        if body.get("deliverable_id") is None:
            deliverables.unlink(core, tid)
        elif isinstance(body["deliverable_id"], int):
            deliverables.link(core, tid, body["deliverable_id"])
        else:
            raise FuzzError("deliverable_id is the deliverable this task is part of, or null", "deliverable_id")
        return task_view(core, tasks.require(core, tid))

    def same_as_choices(self, core, m, body, q):
        """The open tasks this one is most likely the same as, for "Same as…" in task detail."""
        from .matching import dupes
        return {"choices": dupes.same_as_choices(core, int(m.group(1)))}

    def same_as(self, core, m, body, q):
        """{other_id}: this task is the same as that one, so it merges into it. Undo splits it back out."""
        if not isinstance(body.get("other_id"), int):
            raise FuzzError("other_id is the task this one is the same as", "other_id")
        from .matching import dupes
        tid = int(m.group(1))
        if tasks.require(core, tid)["state"] not in states.LIVE:
            raise FuzzError("Only an open task can be merged", "task_id", 409)
        dup = next((c for c in cards.open_cards(core, tid) if c["kind"] == "duplicate" and c["other_id"] == body["other_id"]),
                   None)
        if dup and len(dupes.card_dupes(core, dup)) > 1:   # it asks about others too: it stays, on the next one
            dup = None
        mid = matching.merge(core, tid, body["other_id"], card=dup)
        return {"task_id": tid, "into": tasks.live(core, tid)["id"], "merge_id": mid}

    def list_groups(self, core, m, body, q):
        return {"groups": groups.list_groups(core, None if q.get("all") == "1" else tasks.finished_cutoff(core))}

    def group_action(self, core, m, body, q):
        gid, act = int(m.group(1)), m.group(2)
        if act == "rename":
            groups.rename(core, gid, body.get("title"))
        elif act == "take_out":
            if not isinstance(body.get("task_id"), int):
                raise FuzzError("task_id is the task to take out", "task_id")
            groups.take_out(core, gid, body["task_id"])
        elif act == "finish_later":   # you stopped partway: Fuzz goes ahead with the answers it has
            line = groups.finish_later(core, gid)
            self.follow(core, [{"kind": "group_run"}])
            return dict(groups.view(core, groups.require(core, gid)), collected=line)
        else:
            groups.wrap(core, gid)
        return groups.view(core, groups.require(core, gid))

    def list_cards(self, core, m, body, q):
        """group_run: the group you're working through, so the UI can show its band (see groups.run)."""
        from . import focus, priority
        front = int(q["front"]) if (q.get("front") or "").isdigit() else None   # the card on screen stays first
        with core.reading():
            cur = groups.run(core)
            from . import things
            return {"cards": [things.card_view(core, cards.view(core, c, t)) for c, t in cards.queue(core, front)],
                    "moment": cards.moment(core), "energy": priority.energy(core),
                    "focus": focus.current(core), "focus_chips": focus.chips(core),
                    "group_run": {"group_id": cur["group_id"], "tasks": cur["tasks"]} if cur else None,
                    "work": core.config.get("work")}

    def answer(self, core, m, body, q):
        if "option" not in body:
            raise FuzzError("option is required", "option")
        out, follow = actions.answer_card(core, int(m.group(1)), body["option"], body.get("value"), body.get("note"))
        self.follow(core, follow)
        return out

    def card_feedback(self, core, m, body, q):
        """What's wrong with the card on screen, kept in the store's folder with its context (card_feedback.py)."""
        from . import card_feedback
        return card_feedback.save(core, body.get("text"), body.get("card_id"), body.get("task_id"), body.get("page"),
                                  task_view)

    def undo_list(self, core, m, body, q):
        return {"recent": events.undo_list(core)}

    def undo(self, core, m, body, q):
        return actions.undo(core, body.get("group"))

    def events_since(self, core, m, body, q):
        return {"events": events.since(core, int(q.get("after") or 0), min(int(q.get("limit") or 200), 1000))}

    def checkin(self, core, m, body, q):
        """The UI asked how you're doing: {answer, follow_up?}. It decides when to ask; the core keeps the answer."""
        from . import checkins
        return checkins.record(core, body.get("answer"), body.get("follow_up")), 201

    def aside(self, core, m, body, q):
        """{about, answered, note}: what you typed on one of Fuzz's own questions (a setup card, the check-in)."""
        from . import answers
        return answers.aside(core, body.get("about"), body.get("answered"), body.get("note")), 201

    def checkin_more(self, core, m, body, q):
        """"Sure, just a few more": one level up, and some of what a check-in held comes back."""
        from . import checkins
        return checkins.more(core), 201

    def voice_get(self, core, m, body, q):
        """Whether drafts get your own messages as examples, how many Fuzz has, and how you write to each audience."""
        from . import voice
        return voice.overview(core)

    def voice_put(self, core, m, body, q):
        """{enabled}: use your own messages as examples for drafts, or not (voice.py)."""
        if not isinstance(body.get("enabled"), bool):
            raise FuzzError("enabled is true or false", "enabled")
        core.update_config(lambda cfg: cfg.setdefault("voice", {}).update(enabled=body["enabled"]))
        return self.voice_get(core, m, body, q)

    def voice_forget(self, core, m, body, q):
        """Delete every message of yours Fuzz kept for examples. Drafts you edited stay with their tasks."""
        from . import voice
        n = voice.forget(core)
        return dict(voice.overview(core), forgot=n)

    def vips_get(self, core, m, body, q):
        """Your manager and a few more people whose asks come first (docs/energy-and-priority.md)."""
        v = core.config.get("vips") or {}
        return {"manager": v.get("manager") or "", "people": list(v.get("people") or [])}

    def vips_put(self, core, m, body, q):
        """{manager?, people?}: a name, email or Slack ID each; what's given replaces what is there."""
        manager, people = body.get("manager"), body.get("people")
        if manager is not None and not isinstance(manager, str):
            raise FuzzError("manager is a name, email or Slack ID", "manager")
        if people is not None and (not isinstance(people, list) or not all(isinstance(p, str) for p in people)):
            raise FuzzError("people is a list of names, emails or Slack IDs", "people")
        if people is not None and len([p for p in people if p.strip()]) > 10:
            raise FuzzError("Keep it to a few people: ten at most", "people")

        def put(cfg):
            v = cfg.setdefault("vips", {})
            if manager is not None:
                v["manager"] = manager.strip()
            if people is not None:
                v["people"] = [p.strip() for p in people if p.strip()]
        core.update_config(put)
        return self.vips_get(core, m, body, q)

    # ---- Focus: what you're working on this session
    def focus_get(self, core, m, body, q):
        """The session's focus, and the chips the session question offers."""
        from . import focus
        return {"focus": focus.current(core), "chips": focus.chips(core)}

    def focus_preview(self, core, m, body, q):
        """What a phrase would match right now (the instant pass), before you confirm. It also starts the AI
        pass in the background, so it's often done by the time you press Enter."""
        from . import focus
        text = (q.get("q") or "").strip()
        out = focus.match(core, text)
        if text and not out["quick"]:
            self.refine_soon(core, text)
        return out

    def focus_set(self, core, m, body, q):
        """{text, task_ids?} or {skip: true}. The queue reorders at once; the AI pass refines it later."""
        from . import focus
        cur = focus.set_focus(core, body.get("text"), body.get("task_ids"), skip=bool(body.get("skip")))
        if cur and cur.get("text") and not cur.get("quick"):
            self.refine_soon(core, cur["text"])
        return {"focus": cur}

    def refine_soon(self, core, text):
        """One AI pass per phrase at a time, off the request thread."""
        from . import focus
        key = (core.user_id, focus.norm(text))
        if self.refining.get(key) or not config.role_engine(core.config, "executor")[0]:
            return False
        self.refining[key] = True

        def work():
            try:
                focus.ai_pass(core, text, lock=core.lock)
            finally:
                self.refining.pop(key, None)
        self.background(work)
        return True

    def screen_time(self, core, m, body, q):
        """The UI says how long a card was on screen and how long you were away meanwhile: {card_id?, task_id?,
        mode: sort|work, shown_at, left_at?, away_s?, how?}. Kept for tuning the stuck thresholds; not an event."""
        if not isinstance(body.get("shown_at"), str):
            raise FuzzError("shown_at is when the card came on screen (ISO time)", "shown_at")
        if body.get("mode") not in (None, "sort", "work"):
            raise FuzzError("mode is sort or work", "mode")
        rid = core.q("INSERT INTO screen_times (user_id, card_id, task_id, mode, shown_at, left_at, away_s, how) "
                     "VALUES (?,?,?,?,?,?,?,?)", (core.user_id, body.get("card_id"), body.get("task_id"), body.get("mode"),
                                                  body["shown_at"], body.get("left_at"), int(body.get("away_s") or 0),
                                                  (body.get("how") or "")[:40] or None)).lastrowid
        return {"id": rid}, 201

    def screen_times(self, core, m, body, q):
        return {"times": core.all("SELECT card_id, task_id, mode, shown_at, left_at, away_s, how FROM screen_times "
                                  "WHERE user_id=? ORDER BY id DESC LIMIT ?", (core.user_id, min(int(q.get("limit") or 200), 2000)))}

    def at_desk(self, core, m, body, q):
        return {"came_back": scheduler.wake(core)}

    def tick(self, core, m, body, q):
        return actions.tick(core)

    def jump_step(self, core, m, body, q):
        """{step}: the first sitting at that step, with what it needs made (core/fuzz/debug_steps.py). Only with --debug-clock."""
        if self.debug_clock is None:
            raise FuzzError("Step jumping is off. Start the server with fuzz serve --debug-clock", "debug", 404)
        from . import debug_steps
        return debug_steps.jump(core, body.get("step"))

    def jump_steps(self, core, m, body, q):
        """The steps a jump can go to, in order, with labels (core/fuzz/sitting.py). Only with --debug-clock."""
        if self.debug_clock is None:
            raise FuzzError("Step jumping is off. Start the server with fuzz serve --debug-clock", "debug", 404)
        from . import debug_steps
        return debug_steps.steps(core)

    def move_clock(self, core, m, body, q):
        """{hours, days} moves the clock on, {reset: true} puts it back. Only on `fuzz serve --debug-clock`. After a move
        the clock runs once, so what time brings (cards, parked tasks coming back) shows up without waiting."""
        dc = self.debug_clock
        if dc is None:
            raise FuzzError("Time travel is off. Start the server with fuzz serve --debug-clock", "debug", 404)
        if body.get("reset"):
            dc.reset()
        else:
            try:
                dc.advance(hours=body.get("hours") or 0, days=body.get("days") or 0)
            except ValueError as e:
                raise FuzzError(str(e), "hours")
        out = dc.view()
        out["ticked"] = actions.tick(core)
        return out

    def deepwork_get(self, core, m, body, q):
        """For starting a Deep Work session: when your free time ends (the next meeting), or null."""
        from . import booking
        return {"free_until": booking.free_until(core)}

    def rhythm_get(self, core, m, body, q):
        """Focus time and Triage time: your answer, the Triage time, what is coming up (Settings reads it)."""
        from . import rhythm
        return rhythm.view(core)

    def rhythm_put(self, core, m, body, q):
        """{best}: morning, afternoon, late or varies. Settings can say it without the card."""
        from . import rhythm
        return rhythm.set_best(core, body.get("best"))

    def rhythm_seen(self, core, m, body, q):
        """The Guide said the line about an automatic top-up."""
        from . import rhythm
        return rhythm.see(core)

    def rhythm_outcome(self, core, m, body, q):
        """{minutes, finished?}: how a Focus time session went, so the block it was in can be judged productive."""
        from . import rhythm
        return rhythm.outcome(core, body.get("minutes"), bool(body.get("finished")))

    def always_get(self, core, m, body, q):
        """What you answered "always" to (Settings, What I can do)."""
        from . import booking
        return booking.always(core)

    def always_put(self, core, m, body, q):
        """{calendar: false}: ask me again. Saying always happens on a card, where you can see what it covers."""
        from . import booking
        if body.get("calendar") is not False:
            raise FuzzError("calendar can only be set to false here; you say always on a card", "calendar")
        return booking.ask_again(core)

    def away_get(self, core, m, body, q):
        """For the Guide: what Fuzz did on its own while you were away (at least the last two hours)."""
        from . import away
        return away.summary(core)

    def slots_get(self, core, m, body, q):
        return {"slots": scheduler.budget(core)["max_working"], "max": scheduler.MAX_SLOTS}

    def slots_put(self, core, m, body, q):
        """{slots}: how many tasks Fuzz may work on at once, 1 to scheduler.MAX_SLOTS."""
        scheduler.set_slots(core, body.get("slots"))
        return self.slots_get(core, m, body, q)

    def me_get(self, core, m, body, q):
        return {k: core.config["me"].get(k, []) for k in config.ME_KEYS}

    def me_put(self, core, m, body, q):
        """{names?, emails?, slack_ids?}: each list given replaces what is there."""
        for k, v in body.items():
            if k not in config.ME_KEYS or not isinstance(v, list):
                raise FuzzError("Send names, emails and slack_ids, each a list", k)
        if not body.get("emails", True):
            raise FuzzError("Keep at least one email address", "emails")
        core.update_config(lambda cfg: config.update_me(cfg, replace=body))
        from . import me
        me.recheck(core, "human")   # replies Fuzz couldn't tell were yours until now
        return self.me_get(core, m, body, q)

    def engine_get(self, core, m, body, q):
        """?start=0 skips starting each client's MCP servers: quick, for the onboarding's app choice."""
        return engine.get(core, check_start=q.get("start") != "0")

    def engine_check(self, core, m, body, q):
        return engine.get(core, refresh=True)

    def engine_put(self, core, m, body, q):
        if not body.get("client"):
            raise FuzzError("client is required", "client")
        with self.installing:
            return {"engine": engine.select(core, body["client"], body.get("model"))}

    # Claude Code's model aliases always name its latest of each; Copilot's list changes, so it gets what runs used
    MODEL_ALIASES = {"claude-code": ["opus", "sonnet", "haiku"]}

    def models_get(self, core, m, body, q):
        """Settings › Under the hood's per-role model: for the app Fuzz works through, each role's model ("" is the
        default: what config.role_default gives, "" being the app's own), and names to suggest."""
        cfg = core.config
        client = (cfg.get("engine") or {}).get("client")
        default = (cfg.get("engine") or {}).get("model") or ""
        roles = []
        for role, label in config.MODEL_ROLES:
            over = (cfg.get("roles") or {}).get(role) or {}
            roles.append({"role": role, "label": label, "model": (over.get("models") or {}).get(client) or "",
                          "shared": over.get("model") or "", "runs_on": config.role_engine(cfg, role)[1] or "",
                          "default": config.role_default(cfg, role, client) or "",
                          "recommended": config.RECOMMENDED_MODELS.get(client, {}).get(role, "")})
        seen = [r["model"] for r in core.all("SELECT model, MAX(id) i FROM runs WHERE user_id=? AND client=? AND "
                                             "model IS NOT NULL GROUP BY model ORDER BY i DESC LIMIT 10",
                                             (core.user_id, client))] if client else []
        suggest = list(dict.fromkeys(self.MODEL_ALIASES.get(client, []) + seen))
        return {"client": client, "default": default, "roles": roles, "suggest": suggest}

    def models_put(self, core, m, body, q):
        """{role, model}: that role's model on the app Fuzz works through now. "" or null: back to the default."""
        from . import doctor, eval_jobs
        role, model = body.get("role"), body.get("model")
        if role not in dict(config.MODEL_ROLES):
            raise FuzzError("role must be one of " + ", ".join(r for r, _ in config.MODEL_ROLES), "role")
        if model is not None and not isinstance(model, str):
            raise FuzzError("model is a model name", "model")
        model = (model or "").strip()
        if model and not eval_jobs.MODEL_NAME.match(model):
            raise FuzzError("That doesn't look like a model name", "model")
        client = (core.config.get("engine") or {}).get("client")
        if not client:
            raise FuzzError("Pick an app for Fuzz to work through first", "client", 409)
        core.update_config(lambda cfg: config.set_role_model(cfg, role, client, model))
        doctor.clear_cache()
        return self.models_get(core, m, body, q)

    def engine_run(self, core, m, body, q):
        role = body.get("role", "executor")
        if role not in ("executor", "extractor", "sender"):
            raise FuzzError("role must be executor, extractor or sender", "role")
        return engine.run_now(core, role, body.get("task_id"), bool(body.get("scripted"))), 202

    def engine_action(self, core, m, body, q):
        with self.installing:
            return engine.action(core, m.group(1), m.group(2), body.get("roles"), bool(body.get("link")))

    def updates_get(self, core, m, body, q):
        """This build, main's latest and what changed. ?refresh=1 asks GitHub now, not from the hour's cache."""
        return updates.check(UI_ROOT, self.home, refresh=q.get("refresh") == "1")

    def updates_apply(self, core, m, body, q):
        """Start moving to {"target": commit, "build": n}. This server restarts when it's done."""
        try:
            return {"last": updates.apply(UI_ROOT, self.home, self.port, body.get("target"), body.get("build"))}
        except ValueError as e:
            raise FuzzError(str(e), "target", 400)
        except (RuntimeError, OSError) as e:
            raise FuzzError(f"I couldn’t start the update: {e}", None, 409)


def _memory_view(f):
    """A Knowledge/ file as the Artifacts tab lists it: no task, so it's under Fuzz's memory."""
    try:
        size = os.path.getsize(f["path"])
    except OSError:
        size = None
    return {"source_id": f"k{f['id']}", "name": os.path.basename(f["path"]), "mime": "text/markdown", "size": size,
            "kind": "markdown", "role": "memory", "updated_at": f["updated_at"], "memory": f["kind"],
            "task": {"id": None, "title": "Fuzz’s memory", "state": None}}


def make_handler(app):
    routes = app.routes()

    class Handler(BaseHTTPRequestHandler):
        server_version = "Fuzz/0.1"

        def log_message(self, fmt, *args):
            if os.environ.get("FUZZ_HTTP_LOG"):
                super().log_message(fmt, *args)

        def _send(self, status, obj, headers=None):
            data = json.dumps(obj, default=str).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _send_file(self, res):
            with open(res["_file"], "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", res.get("_type") or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition", "inline; filename*=UTF-8''" + quote(res["_name"]))
            self.send_header("X-Content-Type-Options", "nosniff")
            if (res.get("_type") or "").split(";")[0].strip() in ACTIVE_TYPES:   # opened on its own, it can't reach your token
                self.send_header("Content-Security-Policy", "sandbox")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _token(self, q):
            h = self.headers.get("Authorization") or ""
            return h[7:].strip() if h.lower().startswith("bearer ") else q.get("token")

        def _dispatch(self, method):
            url = urlparse(self.path)
            q = {k: v[-1] for k, v in parse_qs(url.query).items()}
            path = url.path.rstrip("/") or "/"
            if method == "GET" and path == "/health":
                # boot changes when the server restarts, so a page can tell an install restarted it
                out = {"ok": True, "boot": app.boot}
                if app.debug_clock:
                    out["debug_clock"] = app.debug_clock.view()
                return self._send(200, out)
            if method == "GET" and path == "/version":
                # for the feedback button: the server can lag the tree (Python needs a restart, JS doesn't)
                return self._send(200, {"version": __version__, "boot": app.boot, "started": int(app.started),
                                        "server": app.boot_git, "tree": git_info()})
            if method == "GET" and path == "/events/stream":
                return self._stream(q)
            for m, rx, h, locked in routes:
                mt = rx.match(path)
                if mt and m == method:
                    uid = app.user_for(self._token(q))
                    if uid is None:
                        return self._send(401, {"error": "A valid token is required", "field": "Authorization"})
                    try:
                        core = app.core(uid)
                        body = self._raw_body(core) if h == app.upload else self._body()
                        if locked:
                            with core.lock:
                                res = h(core, mt, body, q)
                        else:   # slow work (UNLOCKED): its own connection, so it never holds up the rest of the API
                            side = app.side_core(uid)
                            try:
                                res = h(side, mt, body, q)
                            finally:
                                side.close()
                        status = 200
                        if isinstance(res, tuple):
                            res, status = res
                        if isinstance(res, dict) and "_file" in res:
                            return self._send_file(res)
                        return self._send(status, res)
                    except FuzzError as e:
                        return self._send(e.status, e.to_dict())
                    except ValueError as e:
                        return self._send(400, {"error": f"Bad request: {e}"})
                    except (KeyError, TypeError) as e:
                        # usually a missing or wrong field in the body, sometimes a bug: say which in the log
                        traceback.print_exc()
                        return self._send(400, {"error": f"Bad request: {e!r}"})
                    except Exception as e:   # noqa: BLE001: anything else is Fuzz's fault, and the page should hear it
                        traceback.print_exc()
                        return self._send(500, {"error": f"Something went wrong in Fuzz ({type(e).__name__}: {e}). "
                                                          "It's in the server's log.", "internal": True})
            if method == "GET":
                return self._static(path)
            if any(rx.match(path) for _, rx, _, _ in routes):
                return self._send(405, {"error": f"{method} isn't allowed on {path}"})
            return self._send(404, {"error": f"No route {path}"})

        def _raw_body(self, core):
            from . import files
            n = int(self.headers.get("Content-Length") or 0)
            limit = files.limits(core)[0]
            if n > limit:
                raise FuzzError(f"The file is over {limit // (1024 * 1024)} MB", "body", 413)
            return {"_raw": self.rfile.read(n) if n else b"", "_type": self.headers.get("Content-Type")}

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            if not n:
                return {}
            raw = self.rfile.read(n)
            try:
                body = json.loads(raw)
            except ValueError:
                raise FuzzError("The body must be JSON", "body")
            if not isinstance(body, dict):
                raise FuzzError("The body must be a JSON object", "body")
            return body

        def _static(self, path):
            rel = "index.html" if path == "/" else path.lstrip("/")
            if rel not in STATIC_PAGES and rel.split("/")[0] not in STATIC_DIRS:
                return self._send(404, {"error": f"No route {path}"})
            p = (UI_ROOT / rel).resolve()
            if UI_ROOT not in p.parents or not p.is_file():
                return self._send(404, {"error": f"No file {path}"})
            data = p.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(str(p))[0] or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")   # the UI changes with the core; never run an old copy
            self.end_headers()
            self.wfile.write(data)

        def _stream(self, q):
            uid = app.user_for(self._token(q))
            if uid is None:
                return self._send(401, {"error": "A valid token is required", "field": "token"})
            last = int(self.headers.get("Last-Event-ID") or q.get("after") or 0)
            reader = Core(app.home, uid, clock=app.clock)   # its own connection, so it never waits on writers
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            beat = time.time()
            try:
                while True:
                    evs = events.since(reader, last, 200)
                    for e in evs:
                        self.wfile.write(f"id: {e['id']}\nevent: {e['type']}\ndata: {json.dumps(e)}\n\n".encode())
                        last = e["id"]
                    if evs:
                        self.wfile.flush()
                        continue
                    if time.time() - beat > SSE_HEARTBEAT:
                        self.wfile.write(b": still here\n\n")
                        self.wfile.flush()
                        beat = time.time()
                    with app.changed:   # woken by writes in this process; polls for other processes (MCP, CLI)
                        app.changed.wait(timeout=1.0)
                    if q.get("once"):
                        return
            except (BrokenPipeError, ConnectionResetError):
                return
            finally:
                reader.close()

        def do_GET(self):
            self._dispatch("GET")

        def do_POST(self):
            self._dispatch("POST")

        def do_PUT(self):
            self._dispatch("PUT")

        def do_DELETE(self):
            self._dispatch("DELETE")

    return Handler


def kick_sender(app, core, now=None):
    """The sender soon after you approve a draft (followups.kick_sender), throttled per app."""
    return followups.kick_sender(core, app.send_kicked, now)


def kick_executor(app, core, now=None, wait=None):
    """The executor as soon as a task waits to be gathered (followups.kick_executor), throttled per app."""
    return followups.kick_executor(core, app.gather_kicked, now, wait)


def _ticker(app, stop):
    while not stop.wait(TICK_SECONDS):
        for uid in set(load_tokens(app.home).values()):
            core = app.core(int(uid))
            try:
                with core.lock:
                    actions.tick(core)
                    kick_sender(app, core)
                    kick_executor(app, core, wait=followups.GATHER_RETRY_SECONDS)
            except Exception as e:   # the clock must keep going
                print(f"tick failed for user {uid}: {e}")


PRESENCE_SECONDS = 30


def presence_check(app, watcher, idle):
    """One look at the idle time. Returns the number of tasks that came back."""
    if not watcher.check(idle):
        return 0
    n = 0
    for uid in set(load_tokens(app.home).values()):
        core = app.core(int(uid))
        with core.lock:
            n += scheduler.wake(core)
    return n


def _presence(app, stop):
    from . import presence
    cfg = app.core(1).config.get("presence") or {}
    if not cfg.get("enabled", True) or presence.idle_seconds() is None:
        return   # not a Mac, or the idle time can't be read: fuzz wake still works
    watcher = presence.Watcher(cfg.get("away_minutes", 15))
    while not stop.wait(PRESENCE_SECONDS):
        try:
            presence_check(app, watcher, presence.idle_seconds())
        except Exception as e:
            print(f"presence check failed: {e}")


def make_server(home, host="127.0.0.1", port=8765, clock=None, ticker=True):
    app = App(home, clock)
    ensure_token(home, 1)
    srv = ThreadingHTTPServer((host, port), make_handler(app))
    srv.daemon_threads = True
    srv.app = app
    app.port = srv.server_address[1]   # an update restarts the server on the same port
    srv.stop_ticker = threading.Event()
    if ticker:
        threading.Thread(target=_ticker, args=(app, srv.stop_ticker), daemon=True).start()
        threading.Thread(target=_presence, args=(app, srv.stop_ticker), daemon=True).start()
    return srv

