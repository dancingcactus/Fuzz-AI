"""`fuzz`: the command line. Admin and debugging for you; the AI uses MCP, never this."""

import argparse
import json
import os
import shutil
import sys

from . import actions, cards, doctor, events, followups, installer, matching, scheduler, tasks
from .config import ME_KEYS, get as cfg_get, set_ as cfg_set, update_me
from .db import Core, FuzzError, default_home


def _core(a):
    return Core(a.home, a.user)


def _print(obj):
    print(json.dumps(obj, indent=2, default=str, ensure_ascii=False))


def _value(v):
    if v is None:
        return None
    try:
        return json.loads(v)
    except ValueError:
        return v


def cmd_init(a):
    from .http_api import ensure_token
    core = _core(a)
    def init(cfg):
        me = update_me(cfg, add={"names": a.me_name, "emails": a.me_email, "slack_ids": a.me_slack})
        if a.embedder:
            cfg["embedder"] = a.embedder
        if a.tz:
            cfg["tz"] = a.tz
        return me
    me = core.update_config(init)
    tok = ensure_token(core.home, core.user_id)
    _print({"home": core.home, "user": core.user_id, "token": tok, "me": me})
    if len(me["emails"]) < 2:
        print("Have a work and a personal address? Add the other too, so Fuzz knows both are yours:\n"
              "  fuzz me add --email you@work.example --slack W123", file=sys.stderr)


def cmd_me(a):
    """Every name, email and Slack ID that is yours. The executor uses a connector signed in to any of them
    without asking which account you meant."""
    core = _core(a)
    if a.op != "show":
        vals = {"names": a.name, "emails": a.email, "slack_ids": a.slack}
        if not any(vals.values()):
            raise FuzzError("Pass --email, --name or --slack", "email")
        core.update_config(lambda cfg: update_me(cfg, **{a.op: vals}))
    cfg = core.config
    out = {k: cfg["me"].get(k, []) for k in ME_KEYS}
    if a.op != "show":
        from . import me
        closed = me.recheck(core, "human")   # replies Fuzz couldn't tell were yours until now
        if closed:
            out["closed"] = closed
    _print(out)


def cmd_user_add(a):
    from .http_api import ensure_token
    core = _core(a)
    uid = (core.one("SELECT COALESCE(MAX(id), 0) m FROM users")["m"]) + 1
    core.q("INSERT INTO users (id, name, created_at) VALUES (?,?,?)", (uid, a.name, core.now_iso()))
    _print({"user": uid, "token": ensure_token(core.home, uid)})


def cmd_serve(a):
    from .http_api import ensure_token, make_server
    clock = None
    if a.debug_clock:
        from .debug_clock import DebugClock
        clock = DebugClock()
        print("Time travel is on: the page shows a clock you can move forward. Nothing is sent differently, so don't use it on real data.")
    srv = make_server(a.home or default_home(), "127.0.0.1", a.port, clock=clock)
    tok = ensure_token(a.home or default_home(), 1)
    print(f"Fuzz core on http://127.0.0.1:{a.port}/ (token in {os.path.join(a.home or default_home(), 'tokens.json')})")
    print(f"Open your queue: http://127.0.0.1:{a.port}/?token={tok}  (once per browser; it remembers)", flush=True)
    if a.show_token:
        print(f"token: {tok}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


def _healthy(port, timeout=1.0):
    import urllib.request
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=timeout) as r:
            return json.loads(r.read() or b"{}").get("ok") is True
    except (OSError, ValueError):
        return False


def cmd_start(a):
    """The one-paste bootstrap's last step: make sure `fuzz serve` is running (a launchd job on a Mac, a
    background process elsewhere), then open the browser already signed in. Safe to run again."""
    import subprocess
    import time
    import webbrowser
    from .http_api import ensure_token
    home = a.home or default_home()
    core = Core(home, a.user)
    tok = ensure_token(home, core.user_id)
    try:
        _start(a, home, core, tok)
    finally:
        core.close()


def _start(a, home, core, tok):
    import subprocess
    import time
    import webbrowser
    pidfile = os.path.join(home, "serve.pid")
    if a.restart and _healthy(a.port):   # new code on disk: the running server stops, then starts on it
        if not installer.restart_service(core) and os.path.exists(pidfile):
            try:
                os.kill(int(open(pidfile).read().strip()), 15)
            except (OSError, ValueError):
                pass
        for _ in range(20):
            if not _healthy(a.port, 0.3):
                break
            time.sleep(0.25)
    up = _healthy(a.port)
    if not up and not installer.start_service(core):
        log = open(os.path.join(home, "serve.log"), "a")
        env = dict(os.environ, FUZZ_HOME=home, PYTHONPATH=os.pathsep.join(
            [os.path.dirname(os.path.dirname(os.path.abspath(__file__))), os.environ.get("PYTHONPATH", "")]))
        p = subprocess.Popen([sys.executable, "-m", "fuzz", "serve", "--port", str(a.port)], env=env, stdout=log,
                             stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
        with open(pidfile, "w") as f:
            f.write(str(p.pid))
    deadline = time.time() + a.wait
    while not up and time.time() < deadline:
        time.sleep(0.5)
        up = _healthy(a.port)
    url = f"http://127.0.0.1:{a.port}/?token={tok}"
    if not up:
        raise FuzzError(f"Fuzz didn't start within {a.wait} seconds. What it said is in {home}", "serve", 503)
    print(f"Fuzz is running at {url}" if a.no_open else f"Fuzz is running. Opening {url}", flush=True)
    if not a.no_open:
        webbrowser.open(url)


def cmd_mcp(a):
    from .mcp_server import serve
    serve(a.role, a.run, a.home, a.user, a.task)


def cmd_session_closed(a):
    from . import sessions
    _print(sessions.closed(_core(a), a.task, a.launch))


def cmd_run(a):
    from .runner import run_role
    core = _core(a)
    sigs = []
    for path in a.signals or []:
        with open(path) as f:
            data = json.load(f)
        if isinstance(data, dict):   # memory's fixtures: {"signals", "facts", "knowledge", "meetings"}
            sigs = data if not sigs else dict(data, signals=(sigs if isinstance(sigs, list) else sigs.get("signals", []))
                                              + data.get("signals", []))
        else:
            sigs = sigs + data if isinstance(sigs, list) else dict(sigs, signals=sigs.get("signals", []) + data)
    ask = (a.ask_id, a.question) if a.role in ("ask", "split") else None
    res = run_role(core, a.role, a.client, a.model, a.task, a.scripted, a.verbose, a.trigger, sigs, ask=ask)
    _print(res)


def _attach(core, tid, path):
    from . import files
    with open(path, "rb") as f:
        data = f.read()
    r = files.attach(core, tid, os.path.basename(path), data)
    return {"source_id": r["id"], "name": r["title"], "mime": r["mime"], "size": r["size"], "path": r["path"]}


def cmd_capture(a):
    core = _core(a)
    for p in a.file or []:
        if not os.path.isfile(p):
            raise FuzzError(f"No file {p}", "file")
    tid, gather, follow = actions.capture(core, " ".join(a.text), a.doc, due=a.due, missed=a.missed)
    _print({"task_id": tid, "files": [_attach(core, tid, p) for p in a.file or []]})
    followups.run(core, follow)


def cmd_attach(a):
    if not os.path.isfile(a.path):
        raise FuzzError(f"No file {a.path}", "path")
    core = _core(a)
    _print(_attach(core, a.id, a.path))
    followups.run(core, actions.GATHER)


def cmd_tasks(a):
    core = _core(a)
    for t in tasks.list_tasks(core, a.state):
        print(f"#{t['id']:<4} {t['state']:<9} {t['title']}")


def cmd_show(a):
    from .http_api import task_view
    core = _core(a)
    t = tasks.live(core, a.id)
    if t is None:
        raise FuzzError(f"No task {a.id}", "id", 404)
    _print(task_view(core, t, full=True))


def cmd_cards(a):
    core = _core(a)
    with core.reading():
        views = [(cards.view(core, c, t), t) for c, t in cards.queue(core)]
    for v, t in views:
        print(f"card {v['id']:<4} {v['kind']:<13} {('#' + str(t['id'])) if t else '':<5} {v['prompt']}"
              f"  [{', '.join(v['options'])}]")


def cmd_answer(a):
    """Answer a card the way the UI does, and start what it starts (an executor run, the kickoff's discovery)."""
    core = _core(a)
    out, follow = actions.answer_card(core, a.card, a.option, _value(a.value))
    _print(out)   # before the follow-ups: the kickoff's discovery is one whole client run
    sys.stdout.flush()
    followups.run(core, follow)


# what --value means for each action, when it isn't a JSON object of the request body itself
TASK_VALUE = {"assign": "instructions", "wait": "on", "theirs": "on", "schedule": "anchor", "book": "anchor",
              "reopen": "where", "deep_work": "left_off", "note": "text"}


def cmd_task_action(a):
    """The same verbs as POST /tasks/{id}/<verb> (actions.TASK_VERBS)."""
    core = _core(a)
    v, key = _value(a.value), TASK_VALUE.get(a.action)
    if isinstance(v, dict) and not (a.action == "schedule" and "anchor" not in v):
        body = v   # the request body itself, such as {"anchor": …, "instructions": …}
    elif a.value is None or not key:
        body = {}
    else:   # text stays text ("2026" is an instruction, not a number); only an anchor is JSON
        body = {key: v if a.action == "schedule" else a.value}
    out, follow = actions.task_action(core, a.id, a.action, body)
    _print(out)
    sys.stdout.flush()
    followups.run(core, follow)


def cmd_moment(a):
    from .timeres import local_iso, moment_key
    core = _core(a)
    anchor = {"type": "moment", "label": a.label, "at": local_iso(core, a.when, "when"),
              "key": a.key or moment_key(a.label), "cancelled": a.cancelled}
    _print({"task_id": a.id, "label": scheduler.suggest_schedule(core, a.id, anchor, None, actor="human"),
            "key": anchor["key"]})


def cmd_merge(a):
    _print({"merge_id": matching.merge(_core(a), a.a, a.b)})


def cmd_keep(a):
    matching.keep_separate(_core(a), a.a, a.b)
    _print({"kept_separate": [a.a, a.b]})


def cmd_split(a):
    matching.split(_core(a), a.merge_id)
    _print({"split": a.merge_id})


def cmd_undo(a):
    core = _core(a)
    _print(events.undo_list(core) if a.list else actions.undo(core, a.group))


def cmd_tick(a):
    _print(actions.tick(_core(a)))


def cmd_wake(a):
    _print({"came_back": scheduler.wake(_core(a))})


def cmd_checkin(a):
    from . import checkins
    _print(checkins.record(_core(a), a.answer, a.follow_up))


def cmd_feedback(a):
    """What you said is wrong with a card, from the feedback button (card_feedback.py). Private: it holds your
    messages and names, so nothing from it belongs in the repo or an issue."""
    from . import card_feedback
    core = _core(a)
    if a.what == "list":
        return _print(card_feedback.listing(core, a.all))
    if a.id is None:
        raise FuzzError(f"fuzz feedback {a.what} <id>", "id")
    _print(card_feedback.get(core, a.id) if a.what == "show" else card_feedback.done(core, a.id, a.note))


def cmd_inspect(a):
    """The inspector's JSON (read-only), the same as GET /inspect/... ."""
    from .memory import inspect, recall
    core = _core(a)
    if a.what == "overview":
        return _print(inspect.overview(core))
    if a.what == "entities":
        return _print(inspect.entities_list(core, a.type, a.q, a.state, a.at))
    if a.what == "entity":
        ref = a.args[0] if a.args else None
        if ref is None:
            raise SystemExit("fuzz inspect entity <id|name>")
        if not ref.isdigit():
            hits = recall.find(core, ref, ("person", "org", "tool", "term", "document", "ticket"))
            if not hits:
                raise SystemExit(f"No entity matches {ref!r}")
            ref = hits[0]
        return _print(inspect.entity_detail(core, int(ref), a.at))
    if a.what == "fact":
        return _print(inspect.fact_detail(core, int(a.args[0]), a.at))
    if a.what == "why-not":
        return _print(inspect.why_not(core, int(a.args[0]), int(a.args[1])))
    if a.what == "run":
        return _print(inspect.run_detail(core, int(a.args[0])) if a.args else inspect.runs_list(core))
    if a.what == "knowledge":
        return _print(inspect.knowledge_list(core))
    if a.what == "decisions":
        return _print(inspect.decisions_list(core))
    if a.what == "files":
        return _print(inspect.files_state(core))


def cmd_memory(a):
    """Write the Knowledge/ files now or raise memory's cards."""
    from .memory import briefs, mcards
    core = _core(a)
    if a.op == "write":
        return _print(briefs.write_all(core))
    if a.op == "cards":
        return _print({"raised": mcards.raise_cards(core), "held": mcards.held(core)})
    if a.op == "people":
        from .matching import entities, who
        full = entities.settle_full_names(core, apply=a.apply)   # first, so a first name's holder sees who's left
        return _print({"applied": a.apply, "plan": who.settle(core, apply=a.apply), "full_names": full})


def cmd_eval(a):
    """A run the Evals page started (--job) records its own start and end, so the page can say what's running and
    open the run when it's done."""
    if not getattr(a, "job", None):
        return _cmd_eval(a)
    from . import eval_jobs
    core = _core(a)
    eval_jobs.began(core, a.job)
    error = None
    try:
        return _cmd_eval(a)
    except SystemExit:   # a run whose gate failed still recorded its run
        raise
    except Exception as e:
        error = f"{type(e).__name__}: {e}"
        raise
    finally:
        eval_jobs.finished(core, a.job, error)


def _cmd_eval(a):
    """The golden set: load the seed cases, list cases, or score them (docs/self-improving.md)."""
    from . import evals
    core = _core(a)
    if a.op == "seed":
        return _print({"global_cases": evals.seed(core, a.surface),
                       "note": "Global cases are read from the repo on every run; nothing was copied."})
    if a.op == "cases":
        rows = (evals.all_cases(core, a.surface, a.set) if a.status == "active"
                else evals.cases(core, a.surface, a.status))
        return _print([{"id": c["id"], "set": c.get("scope", "personal"), "kind": c["kind"], "origin": c["origin"],
                        "status": c["status"], "fingerprint": c.get("fp"), "note": c["note"]} for c in rows])
    if a.op == "show":
        run = evals.get_run(core, a.run) if a.run else None
        if not run:
            raise FuzzError("no such eval run", "run")
        return _print(run)
    if a.op == "executor":   # invented tasks in invented worlds: does it gather, ask and hand back as it should?
        from . import executor_evals
        run = executor_evals.run(core, repeats=a.repeats or 2, client=a.client, model=a.model, against=a.against,
                                 ref=a.base_ref)
        _print(evals.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op in ("send", "recall", "dump"):   # the sender, recall and the dump splitter, played through their own tools: invented cases, a model
        from . import dump_evals, recall_evals, send_evals
        mod = {"send": send_evals, "recall": recall_evals, "dump": dump_evals}[a.op]
        run = mod.run(core, repeats=a.repeats or 2, client=a.client, model=a.model, against=a.against, ref=a.base_ref)
        _print(evals.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op == "drafts":   # how close drafts are to what you sent
        from . import draft_evals
        if a.history:   # the drafts Fuzz already wrote; the model only judges
            return _print(draft_evals.score_history(core, client=a.client, model=a.model))
        draft_evals.collect(core)
        if a.voice:   # each case drafted with and without your own messages as examples
            from . import voice_evals
            return _print(voice_evals.voice_compare(core, client=a.client, model=a.model, ref=a.base_ref))

        def lessons_file(path):
            if not path:
                return None
            with open(path) as f:
                return json.load(f)
        run = draft_evals.run(core, sets=a.set, lessons=lessons_file(a.lessons), repeats=a.repeats or 1,
                              client=a.client, model=a.model, against=a.against, ref=a.base_ref, trying=a.trying)
        _print(evals.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op == "dupes":   # the duplicate matcher's replay: no model, labelled pairs, a threshold sweep
        from .matching import replay
        run = replay.run(core, sets=a.set, against=a.against)
        _print(replay.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op == "senders":   # who a sender is (person, bot, list, brand): no model, labelled senders
        from . import senders
        run = senders.run(core, sets=a.set, against=a.against)
        _print(senders.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op == "series":   # next steps in a series: your answers through the lessons, and invented series; no model
        from . import series_evals
        run = series_evals.run(core, sets=a.set, against=a.against, trying=a.trying)
        _print(series_evals.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op == "updates":   # a message outside its thread: dropped, or to the judge with its task; no model
        from . import updates_evals
        run = updates_evals.run(core, sets=a.set, against=a.against)
        _print(updates_evals.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op == "priority":   # what a check-in's answer does to the queue: no model, invented days
        from . import priority_evals
        run = priority_evals.run(core, sets=a.set, against=a.against)
        _print(priority_evals.summary(core, run))
        if not run["gate_ok"]:
            sys.exit(1)
        return
    if a.op in ("copy", "copies", "approve", "reject"):   # a real case's invented copy, on its way to the repo
        from . import copies
        if a.op == "copies":
            return _print(copies.proposed(core))
        if not a.id:
            raise FuzzError(f"which case? pass its id: fuzz eval {a.op} <id>", "id")
        if a.op == "copy":
            return _print(copies.invent(core, a.id, repeats=a.repeats or 3, client=a.client, model=a.model))
        if a.op == "approve":
            return _print(copies.approve(core, a.id, force_trap=a.force))
        return _print(copies.reject(core, a.id))
    if a.op == "spots":   # what you said on "How did Fuzz do on this?": labels for invented executor cases
        from . import spotcheck
        return _print(spotcheck.run_labels(core))

    def lessons_from(path):   # None: the active lessons, as a real run reads them
        if not path:
            return None
        with open(path) as f:
            return json.load(f)
    if a.op == "rebaseline":   # the cases changed: the baseline's app on today's cases, so the move is theirs
        run, att, notes = evals.rebaseline(core, a.surface, sets=a.set if a.set != "all" else None,
                                           repeats=a.repeats, client=a.client, model=a.model, against=a.against)
        _print(dict(evals.summary(core, run), rebaseline_of=run["against"],
                    cases_effect=evals.attribution_line(att), notes=notes))
    elif a.op == "compare":
        base = {"ref": a.base_ref, "installed": a.base_installed, "lessons": lessons_from(a.base_lessons),
                "model": a.base_model}
        new = {"lessons": lessons_from(a.lessons), "installed": a.installed}
        if not (a.base_ref or a.base_installed or a.base_lessons or a.base_model):
            base["ref"] = "HEAD"   # the committed skill against the working tree's
        old, run = evals.head_to_head(core, a.surface, base, new, repeats=a.repeats or 3, client=a.client,
                                      model=a.model, sets=a.set)
        _print(dict(evals.summary(core, run), base_run=old["id"]))
    else:
        run = evals.run(core, a.surface, lessons=lessons_from(a.lessons), repeats=a.repeats or 3, installed=a.installed,
                        client=a.client, model=a.model, against=a.against, trying=a.trying, sets=a.set)
        _print(evals.summary(core, run))
    if not run["gate_ok"]:
        sys.exit(1)


def cmd_learn(a):
    """Bring lessons up to date with your corrections, or list them."""
    from . import learning
    core = _core(a)
    if a.op == "list":
        return _print(learning.listing(core))
    if a.op in ("use", "off"):
        if not a.id:
            raise FuzzError("which lesson? pass its id", "id")
        (learning.use if a.op == "use" else learning.turn_off)(core, a.id)
        return _print(learning.get(core, a.id))
    _print(learning.run(core))


def cmd_rebuild(a):
    core = _core(a)
    if a.check:
        diff = events.check_replay(core)
        _print({"replay_matches": not diff, "differs": diff})
        if diff:
            sys.exit(1)
    else:
        _print({"replayed": events.rebuild(core)})


def cmd_config(a):
    core = _core(a)
    cfg = core.config
    if a.op == "get":
        _print(cfg_get(cfg, a.key) if a.key else cfg)
        return
    if a.key in ("engine.client", "engine.model"):
        val = _value(a.value)
        _print({"engine": installer.set_engine(core, **{a.key.split(".")[1]: val})})
        return
    core.update_config(lambda cfg: cfg_set(cfg, a.key, _value(a.value)))
    cfg = core.config
    _print({a.key: cfg_get(cfg, a.key)})


def cmd_install(a):
    roles = a.roles.split(",") if a.roles else installer.ROLES
    _print(installer.install(_core(a), a.client, roles, a.link, False if a.no_launchd else None))


def cmd_uninstall(a):
    _print(installer.uninstall(_core(a), a.client))


def cmd_doctor(a):
    st = doctor.status(_core(a), refresh=True, check_start=not a.no_start_check)
    if a.json:
        _print(st)
        return
    eng = st["engine"]
    print(f"Engine: {eng['client'] or 'not set'}" + (f" ({eng['model']})" if eng.get("model") else ""))
    for c in st["clients"]:
        word = {"ready": "Ready", "needs_attention": "Needs attention", "not_installed": "Not installed"}[c["summary"]]
        print(f"\n{c['label']}: {word}" + (f" — {c['first_fix']}" if c["first_fix"] else ""))
        print(f"  client   {'found ' + (c['version'] or '') if c['found'] else 'not found'}")
        for s in c["skills"]:
            print(f"  skill    {s['name']}: {s['status']}" + (f" (via {s['via']})" if s.get("via") else ""))
        for m in c["mcp"]:
            starts = "" if m["starts"] is None else (f", starts with {m['tools']} tools" if m["starts"] else ", doesn't start")
            print(f"  mcp      {m['name']}: {'registered' if m['registered'] else 'not registered'}{starts}")
        if c["last_run"]:
            r = c["last_run"]
            print(f"  last run {r['role']} {r['outcome'] or 'running'} at {r['started_at']}")
        if c["installed"]:
            print(f"  connect  {c['connectors']['note']}")


def _ask(prompt, default=""):
    try:
        got = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip()
    except EOFError:
        got = ""
    return got or default


def _pick(tools, chosen):
    """Numbered list; type numbers to switch them, Enter to keep what is shown."""
    on = {t["allow"] for t in tools if chosen(t)}
    while True:
        for i, t in enumerate(tools, 1):
            box = "[x]" if t["allow"] in on else "[ ]"
            print(f"  {box} {i:>3}. {t['allow']}" + (f": {t['does']}" if t["does"] else ""))
        got = _ask("Numbers to switch (like 2 5 7), or Enter to keep these")
        if not got:
            return sorted(on)
        for n in got.replace(",", " ").split():
            if n.isdigit() and 1 <= int(n) <= len(tools):
                on ^= {tools[int(n) - 1]["allow"]}


def setup_tools(core, client, discover=None):
    from . import adapters, connectors
    v = connectors.view(core, client)
    label = adapters.get(client).label
    if discover is None:
        when = f"last listed {v['discovered_at']}" if v["discovered_at"] else "not listed yet"
        discover = _ask(f"List {label}'s tools now? It starts one {label} run ({when}) [y/N]").lower().startswith("y")
    if discover:
        print(f"Asking {label} which tools it has…")
        v = connectors.discover(core, client)
    if not v["tools"]:
        print(f"No tools listed for {label} yet; skipping.")
        return v
    look = [t for t in v["tools"] if t["kind"] == "lookup"]
    send = [t for t in v["tools"] if t["kind"] == "send"]
    other = [t for t in v["tools"] if t["kind"] == "change"]
    print(f"\n{label}: look things up. Fuzz runs these without asking, so only tools that read are suggested.")
    read = _pick(look, lambda t: t["read"] or (not v["read"] and t["suggested"])) if look else []
    print(f"\n{label}: send. The sender uses these for drafts you approved. None is picked for you.")
    sent = _pick(send, lambda t: t["send"]) if send else []
    if other:
        print(f"\n{len(other)} more tools create, change or delete things; Fuzz never gets those.")
    keep = [p for p in v["read"] if not any(connectors.covers(p, t["allow"]) for t in v["tools"])]
    v = connectors.choose(core, client, read=sorted(set(read) | set(keep)), send=sent)
    print(f"Saved. {v['cost']['note']}.")
    return v


def cmd_setup(a):
    """Who you are, which tools Fuzz can use, a folder it may write to, and a check. Each step can be
    skipped (Enter) and run again on its own with --step."""
    from . import setup
    core = _core(a)
    steps = [a.step] if a.step else ["me", "tools", "folder", "check"]
    if "me" in steps:
        cfg = core.config
        me = cfg["me"]
        print("Who you are. Fuzz uses a connector signed in to any of these without asking which account you meant.")
        print(f"  emails    {', '.join(me.get('emails') or []) or '(none)'}")
        print(f"  names     {', '.join(me.get('names') or []) or '(none)'}")
        print(f"  slack ids {', '.join(me.get('slack_ids') or []) or '(none)'}")
        add = {"emails": _ask("Add an email address too (work or personal)").split(","),
               "names": _ask("Add a name").split(","),
               "slack_ids": _ask("Add a Slack member ID (like WEXAMPLE1)").split(",")}
        core.update_config(lambda cfg: update_me(cfg, add=add))   # after the questions: the lock isn't held while you type
    if "tools" in steps:
        for client in ([a.client] if a.client else setup.clients(core)):
            setup_tools(core, client, discover=True if a.discover else None)
    if "folder" in steps:
        cur = setup.state(core, check=False)["folder"]
        print("\nA folder Fuzz may write to without asking, one subfolder per task. Nothing in it is sent anywhere.")
        got = a.folder or _ask("Folder (- for none)", cur["path"] or cur["suggested"])
        print(f"Fuzz writes to {setup.set_folder(core, None if got == '-' else got)['path'] or 'nothing'}.")
    if "check" in steps:
        print()
        a.json, a.no_start_check = False, True
        cmd_doctor(a)
    if not a.step:
        setup.finish(core)


def cmd_reset(a):
    if not a.yes:
        raise FuzzError("This deletes the whole store. Pass --yes to confirm.", "yes")
    home = a.home or default_home()
    for name in ("fuzz.db", "fuzz.db-wal", "fuzz.db-shm"):
        p = os.path.join(home, name)
        if os.path.exists(p):
            os.remove(p)
    shutil.rmtree(os.path.join(home, "runs"), ignore_errors=True)
    _print({"reset": home})


def parser():
    p = argparse.ArgumentParser(prog="fuzz", description="The Fuzz core: store, rules, HTTP API and MCP server.")
    p.add_argument("--home", default=None, help="store folder (default: $FUZZ_HOME or the platform data folder)")
    p.add_argument("--user", type=int, default=None, help="user id (default 1)")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init", help="set up the store, who you are, and the API token")
    s.add_argument("--me-name", action="append")
    s.add_argument("--me-email", action="append")
    s.add_argument("--me-slack", action="append")
    s.add_argument("--embedder", choices=["ollama", "hash", "off"])
    s.add_argument("--tz")
    s.set_defaults(fn=cmd_init)

    s = sub.add_parser("me", help="who you are: add your other email addresses, names and Slack IDs")
    s.add_argument("op", nargs="?", default="show", choices=["show", "add", "remove"])
    s.add_argument("--email", action="append")
    s.add_argument("--name", action="append")
    s.add_argument("--slack", action="append")
    s.set_defaults(fn=cmd_me)

    s = sub.add_parser("user", help="add a user (each has their own queue)")
    s.add_argument("op", choices=["add"])
    s.add_argument("name")
    s.set_defaults(fn=cmd_user_add)

    s = sub.add_parser("serve", help="run the HTTP API, event stream and UI on 127.0.0.1")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--show-token", action="store_true")
    s.add_argument("--debug-clock", action="store_true", help="a clock you can move forward from the page, to try what only shows after time passes")
    s.set_defaults(fn=cmd_serve)

    s = sub.add_parser("start", help="keep fuzz serve running and open the browser, signed in")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--wait", type=int, default=30, help="seconds to wait for it to answer")
    s.add_argument("--no-open", action="store_true", help="print the link instead of opening it")
    s.add_argument("--restart", action="store_true", help="restart a running server, after an update")
    s.set_defaults(fn=cmd_start)

    s = sub.add_parser("mcp", help="run the MCP server over stdio (started by an AI client)")
    s.add_argument("--role", required=True, choices=["executor", "extractor", "sender", "session", "recall", "ask", "split"])
    s.add_argument("--run", type=int)
    s.add_argument("--task", type=int, help="the session role's one task")
    s.set_defaults(fn=cmd_mcp)

    s = sub.add_parser("session-closed", help="a working session's window closed (its launch script calls this)")
    s.add_argument("--task", type=int, required=True)
    s.add_argument("--launch", required=True)
    s.set_defaults(fn=cmd_session_closed)

    s = sub.add_parser("run", help="run a role headless, the same way launchd does")
    s.add_argument("role", choices=["executor", "extractor", "sender", "ask", "split"])
    s.add_argument("--client", choices=["claude-code", "copilot"])
    s.add_argument("--ask-id", help="ask: the id the answer goes back under")
    s.add_argument("--question", help="ask: the person's question")
    s.add_argument("--model")
    s.add_argument("--task", type=int)
    s.add_argument("--scripted", action="store_true", help="canned output: checks the core without calling a model")
    s.add_argument("--verbose", action="store_true")
    s.add_argument("--trigger", default="manual", choices=["manual", "launchd", "ui"])
    s.add_argument("--signals", action="append", help="scripted extractor: a signals JSON file to submit")
    s.set_defaults(fn=cmd_run)

    s = sub.add_parser("capture", help="capture a task")
    s.add_argument("text", nargs="+")
    s.add_argument("--doc", action="append", help="a document's name only (the demo's behaviour)")
    s.add_argument("--file", action="append", help="attach a file (Fuzz keeps a copy for the executor)")
    s.add_argument("--due")
    s.add_argument("--missed", action="store_true", help="Fuzz missed this ask: it finds the message and asks if it's the one")
    s.set_defaults(fn=cmd_capture)

    s = sub.add_parser("attach", help="attach a file to a task")
    s.add_argument("id", type=int)
    s.add_argument("path")
    s.set_defaults(fn=cmd_attach)

    s = sub.add_parser("tasks", help="list tasks")
    s.add_argument("--state")
    s.set_defaults(fn=cmd_tasks)

    s = sub.add_parser("show", help="one task with its log, sources and cards")
    s.add_argument("id", type=int)
    s.set_defaults(fn=cmd_show)

    sub.add_parser("cards", help="the triage queue").set_defaults(fn=cmd_cards)

    s = sub.add_parser("answer", help="answer a card")
    s.add_argument("card", type=int)
    s.add_argument("option")
    s.add_argument("--value", help="text, or JSON such as '{\"anchor\": {\"type\": \"at_desk\"}}'")
    s.set_defaults(fn=cmd_answer)

    s = sub.add_parser("task", help="act on a task directly (debugging)")
    s.add_argument("id", type=int)
    s.add_argument("action", choices=list(actions.TASK_VERBS))
    s.add_argument("--value", help="instructions, who you're waiting on, an anchor (JSON), a question, front|back; "
                                   "or a JSON object of the request body")
    s.set_defaults(fn=cmd_task_action)

    s = sub.add_parser("moment", help="add a described date to a task's Schedule options (at most two)")
    s.add_argument("id", type=int)
    s.add_argument("label", help="e.g. \"Before the leadership meeting\"")
    s.add_argument("when", help="when it should come back, e.g. 2026-10-30T09:00 (your time zone)")
    s.add_argument("--key", help="name it, to move or cancel it later (default: from the label)")
    s.add_argument("--cancelled", action="store_true", help="the meeting was cancelled")
    s.set_defaults(fn=cmd_moment)

    for name, fn in (("merge", cmd_merge), ("keep", cmd_keep)):
        s = sub.add_parser(name, help=f"{name} two tasks (a into b for merge)")
        s.add_argument("a", type=int)
        s.add_argument("b", type=int)
        s.set_defaults(fn=fn)
    s = sub.add_parser("split", help="undo a merge by its id")
    s.add_argument("merge_id", type=int)
    s.set_defaults(fn=cmd_split)

    s = sub.add_parser("undo", help="undo your last decision")
    s.add_argument("--list", action="store_true")
    s.add_argument("--group", type=int)
    s.set_defaults(fn=cmd_undo)

    sub.add_parser("tick", help="run the clock once: due tasks come back, deadlines, stale").set_defaults(fn=cmd_tick)
    sub.add_parser("wake", help="you're back at your desk").set_defaults(fn=cmd_wake)
    s = sub.add_parser("checkin", help="record how you're doing (the UI decides when to ask)")
    s.add_argument("answer", choices=["good", "okay", "tired", "overloaded"])
    s.add_argument("--follow-up", choices=["take_5", "hold_rest", "quick_first"])
    s.set_defaults(fn=cmd_checkin)

    s = sub.add_parser("feedback", help="what you said is wrong with a card, with its context (JSON; stays on this machine)")
    s.add_argument("what", nargs="?", default="list", choices=["list", "show", "done"])
    s.add_argument("id", nargs="?", type=int)
    s.add_argument("--all", action="store_true", help="list the done ones too")
    s.add_argument("--note", help="with done: what was changed")
    s.set_defaults(fn=cmd_feedback)

    s = sub.add_parser("inspect", help="memory's inspector, read-only: entities, facts, runs, files (JSON)")
    s.add_argument("what", choices=["overview", "entities", "entity", "fact", "why-not", "run", "knowledge", "decisions",
                                    "files"])
    s.add_argument("args", nargs="*")
    s.add_argument("--at", help="work trust out at this date (nothing is saved)")
    s.add_argument("--type")
    s.add_argument("--q")
    s.add_argument("--state")
    s.set_defaults(fn=cmd_inspect)

    s = sub.add_parser("memory", help="memory: write the Knowledge files, raise its cards, settle name-only people")
    s.add_argument("op", choices=["write", "cards", "people"])
    s.add_argument("--apply", action="store_true", help="people: carry out the plan (without it, only show it)")
    s.set_defaults(fn=cmd_memory)

    s = sub.add_parser("learn", help="lessons: bring them up to date with your corrections, list them, use or turn one off")
    s.add_argument("op", nargs="?", default="run", choices=["run", "list", "use", "off"])
    s.add_argument("id", nargs="?", type=int)
    s.set_defaults(fn=cmd_learn)

    s = sub.add_parser("eval", help="evals: list cases, score them, compare two versions head to head, rebaseline after "
                                    "changing the cases, or show a run")
    s.add_argument("op", choices=["seed", "cases", "run", "compare", "rebaseline", "show", "spots", "dupes", "senders", "drafts", "executor",
                                  "send", "recall", "dump", "series", "priority", "updates", "copy", "copies", "approve", "reject"])
    s.add_argument("--history", action="store_true",
                   help="drafts: score the drafts Fuzz already wrote against what you sent, instead of writing new ones")
    s.add_argument("--voice", action="store_true",
                   help="drafts: write each draft with and without your own messages as examples, and compare")
    s.add_argument("id", nargs="?", type=int, help="copy: the personal case; approve, reject: the proposed copy")
    s.add_argument("--force", action="store_true", help="approve: add it though its trap check failed")
    s.add_argument("--job", type=int, help=argparse.SUPPRESS)   # started from the Evals page (eval_jobs.py)
    s.add_argument("--surface", default="extract", choices=["extract"])
    s.add_argument("--set", default="all", choices=["all", "global", "personal"],
                   help="global: the invented cases in the repo; personal: yours, from your corrections")
    s.add_argument("--base-ref", help="compare: score the skill as it was at this git ref as the base (default HEAD)")
    s.add_argument("--base-installed", action="store_true", help="compare: the installed skill is the base")
    s.add_argument("--base-lessons", help="compare: a JSON file of lessons for the base (default: the active ones)")
    s.add_argument("--base-model", help="compare: a different model for the base")
    s.add_argument("--status", default="active", choices=["active", "pending", "retired"], help="cases: which ones")
    s.add_argument("--repeats", type=int, default=None, help="run: how many times each case runs (3; drafts 1)")
    s.add_argument("--lessons", help="run: a JSON file of lessons to score with (default: the active ones)")
    s.add_argument("--try", dest="trying", type=int, help="run, drafts, series: score the active lessons plus this one; "
                                                           "only it takes the result (the lesson gate starts these)")
    s.add_argument("--installed", action="store_true", help="run: score the installed skill, not the repo's")
    s.add_argument("--client", choices=["claude-code", "copilot"])
    s.add_argument("--model")
    s.add_argument("--against", type=int, help="run: gate against this run (default: the last run that passed); "
                   "rebaseline: the run whose app to score on today's cases (default: the same)")
    s.add_argument("--run", type=int, help="show: the run id")
    s.set_defaults(fn=cmd_eval)

    s = sub.add_parser("rebuild", help="replay the event log into the tasks and cards tables")
    s.add_argument("--check", action="store_true", help="only report whether replay matches")
    s.set_defaults(fn=cmd_rebuild)

    s = sub.add_parser("config", help="get or set config (engine.client switches the engine)")
    s.add_argument("op", choices=["get", "set"])
    s.add_argument("key", nargs="?")
    s.add_argument("value", nargs="?")
    s.set_defaults(fn=cmd_config)

    s = sub.add_parser("install", help="install the skills and MCP server for a client")
    s.add_argument("--client", required=True, choices=["claude-code", "copilot"])
    s.add_argument("--roles", help="executor,extractor,sender (default all three)")
    s.add_argument("--link", action="store_true", help="symlink the skills, for development")
    s.add_argument("--no-launchd", action="store_true")
    s.set_defaults(fn=cmd_install)

    s = sub.add_parser("uninstall", help="remove exactly what install added")
    s.add_argument("--client", required=True, choices=["claude-code", "copilot"])
    s.set_defaults(fn=cmd_uninstall)

    s = sub.add_parser("doctor", help="check each client is ready")
    s.add_argument("--json", action="store_true")
    s.add_argument("--no-start-check", action="store_true", help="don't start the MCP server to check it")
    s.set_defaults(fn=cmd_doctor)

    s = sub.add_parser("setup", help="guided setup: who you are, the tools Fuzz can use, a folder it may write to")
    s.add_argument("--step", choices=["me", "tools", "folder", "check"], help="run one step again")
    s.add_argument("--client", choices=["claude-code", "copilot"], help="the client for the tools step")
    s.add_argument("--discover", action="store_true", help="list the client's tools again (one run)")
    s.add_argument("--folder", help="the output folder, or - for none")
    s.set_defaults(fn=cmd_setup)

    s = sub.add_parser("reset", help="delete the store's database")
    s.add_argument("--yes", action="store_true")
    s.set_defaults(fn=cmd_reset)
    return p


def _trust_system_certs():
    """Check HTTPS certificates against the OS's trust store (the macOS Keychain, Windows' store), not only
    Python's. Behind a company proxy that re-signs traffic, its root is trusted there and nowhere else, and
    without this every call to GitHub fails with CERTIFICATE_VERIFY_FAILED."""
    try:
        import truststore
    except ImportError:
        return
    truststore.inject_into_ssl()


def main(argv=None):
    _trust_system_certs()
    a = parser().parse_args(argv)
    try:
        a.fn(a)
    except FuzzError as e:
        print(f"fuzz: {e}" + (f" (field: {e.field})" if e.field else ""), file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
