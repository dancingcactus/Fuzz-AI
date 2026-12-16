"""Update routing evals: does a message with no new ask, outside any thread Fuzz knows, reach the judge with the
task it's about, and only then? And once the judge places it, does it do what its kind says? (matcher.cross_channel)

No model: the extractor's label (regarding) is part of the case, and the judge is an oracle that places each message
where the case says (`place`) and nowhere else. What's scored is the matcher's half: who it shortlists, what it
drops, and what a placed message does to the task. The extractor's half, labelling a message, is scored by the
extraction eval's regarding cases (eval_seeds/extract.json).

A case's input, invented, in a store of its own at its "now":
  {"now",
   "tasks": [{"id", "ask", "people"?: [person], "wait_on"?: name}],
   "messages": [{"id", "from": person, "ts", "quote", "regarding"?: {kind, about?}, "links"?: [..],
                 "early"?: true (read before the tasks exist)}],
   "place"?: {message id: task id}}
Checks, all of which must hold:
  {"judged_with": [msg, task]}      the judge saw msg with task on its shortlist
  {"not_judged_with": [msg, task]}  it didn't
  {"dropped": msg}                  msg never reached the judge
  {"source_on": [msg, task]}        msg is one of task's sources
  {"not_source_on": [msg, task]}    it isn't
  {"state": [task, state]}          where task ends up
  {"tag": [task, tag]} / {"no_tag": [task, tag]}
"""

import json
import shutil
import tempfile
import time

from . import config as config_mod, evals, learning
from .db import Core, FuzzError, parse_iso

SURFACE = "updates"
ME = {"names": ["Alex Chen", "Alex"], "emails": ["alex@acme.example"], "slack_ids": ["UALEX01"]}


class _Clock:
    def __init__(self, t):
        self.t = t

    def __call__(self):
        return self.t


def _signal(m):
    s = {"source": "slack", "source_id": f"D7:{m['id']}", "version": m["ts"], "anchor": f"slack:D7:{m['id']}",
         "ts": m["ts"], "from": m["from"], "quote": m["quote"], "candidates": []}
    for k in ("regarding", "links"):
        if m.get(k):
            s[k] = m[k]
    return s


def _ask(t, ts, i):
    return {"source": "meeting", "source_id": f"sync.md#{t['id']}", "anchor": f"meeting:sync.md#{t['id']}", "ts": ts,
            "from": {"name": "Team Sync"}, "people": list(t.get("people") or []), "quote": t["ask"],
            "candidates": [{"ask": t["ask"], "owner": "me"}]}


def replay(case):
    """Run the case through the core's own tools with the oracle judge. Returns what the checks read."""
    from . import answers, cards, tasks, tools
    w = case
    home = tempfile.mkdtemp(prefix="fuzz-updates-eval-")
    cfg = config_mod.load(home)
    cfg.update(me=ME, embedder="hash", tz="UTC",
               evals={"spot_checks_per_week": 0, "run_checks_per_week": 0, "test_lessons": False})
    config_mod.save(home, cfg)
    clock = _Clock(parse_iso(w["now"]))
    core = Core(home, 1, clock=clock)
    judged, keys = {}, {}
    try:
        tid_of = {}

        def submit(msgs):
            if msgs:
                tools.submit_signals(core, [_signal(m) for m in msgs])
                for m in msgs:
                    keys[f"slack:D7:{m['id']}:{m['ts']}"] = m["id"]
            settle()

        def settle(asks_only=False):
            case_of = {v: k for k, v in tid_of.items()}
            for _ in range(3):   # a task the judge makes can send an earlier message back to the judge
                items = [i for i in tools.get_pending_judgments(core)["items"] if not (asks_only and i.get("update"))]
                if not items:
                    return
                verdicts = []
                for i in items:
                    if not i.get("update"):   # a case's tasks are separate asks by design: each is its own task
                        verdicts.append({"candidate_id": i["candidate_id"], "task_id": None, "verdict": "new",
                                         "confidence": 0.9, "reason": "eval oracle"})
                        continue
                    key = core.one("SELECT signal_key FROM candidates WHERE id=?", (i["candidate_id"],))["signal_key"]
                    mid = keys.get(key)
                    short = [case_of.get(s["task_id"]) for s in i["shortlist"]]
                    judged.setdefault(mid, set()).update(x for x in short if x)
                    want = (w.get("place") or {}).get(mid)
                    if want and want in short:
                        verdicts.append({"candidate_id": i["candidate_id"], "task_id": tid_of[want], "verdict": "same",
                                         "confidence": 0.9, "reason": "eval oracle"})
                    else:
                        verdicts.append({"candidate_id": i["candidate_id"], "task_id": None, "verdict": "new",
                                         "confidence": 0.9, "reason": "eval oracle"})
                tools.submit_verdicts(core, verdicts)

        msgs = sorted(w.get("messages") or [], key=lambda m: m["ts"])
        submit([m for m in msgs if m.get("early")])
        for i, t in enumerate(w["tasks"]):
            tools.submit_signals(core, [_ask(t, w["now"], i)])
            settle(asks_only=True)   # an ask that looks like an earlier task's is its own task
            row = core.one("SELECT so.task_id FROM sources so JOIN candidates c ON c.id=so.candidate_id "
                           "WHERE c.signal_key=? AND so.role='origin'", (f"meeting:sync.md#{t['id']}:1",))
            if row is None:
                raise FuzzError(f"task {t['id']} wasn't made: give it an ask unlike the others", "tasks")
            tid_of[t["id"]] = row["task_id"]
            settle()   # an early message from someone on it goes to the judge with it now
            if t.get("wait_on"):
                card = next(c for c in cards.open_cards(core, row["task_id"]) if c["kind"] == "task")
                answers.answer(core, card["id"], "wait", t["wait_on"])
        submit([m for m in msgs if not m.get("early")])
        out = {"judged": {k: sorted(v) for k, v in judged.items()}, "tasks": {}, "sources": {}}
        for cid, tid in tid_of.items():
            t = tasks.get(core, tid)
            out["tasks"][cid] = {"state": t["state"], "tags": list(t.get("variant_tags") or [])}
            mids = [keys.get(r["signal_key"]) for r in core.all(
                "SELECT signal_key FROM sources WHERE task_id=? AND role='update' AND signal_key IS NOT NULL", (tid,))]
            out["sources"][cid] = sorted(m for m in mids if m)
        return out
    finally:
        core.close()
        shutil.rmtree(home, ignore_errors=True)


def check(got, checks):
    """Each check's verdict: [(check, ok)]."""
    out = []
    for c in checks:
        if "judged_with" in c:
            m, t = c["judged_with"]
            ok = t in got["judged"].get(m, [])
        elif "not_judged_with" in c:
            m, t = c["not_judged_with"]
            ok = t not in got["judged"].get(m, [])
        elif "dropped" in c:
            ok = c["dropped"] not in got["judged"]
        elif "source_on" in c:
            m, t = c["source_on"]
            ok = m in got["sources"].get(t, [])
        elif "not_source_on" in c:
            m, t = c["not_source_on"]
            ok = m not in got["sources"].get(t, [])
        elif "state" in c:
            t, s = c["state"]
            ok = got["tasks"].get(t, {}).get("state") == s
        elif "tag" in c:
            t, tag = c["tag"]
            ok = tag in got["tasks"].get(t, {}).get("tags", [])
        elif "no_tag" in c:
            t, tag = c["no_tag"]
            ok = tag not in got["tasks"].get(t, {}).get("tags", [])
        else:
            raise FuzzError(f"unknown check {c}", "checks")
        out.append((c, ok))
    return out


def run(core, sets="all", against=None, path=None):
    """Replay every update routing case and record the run, gated like any other."""
    if sets not in evals.SETS:
        raise FuzzError(f"set is one of {', '.join(evals.SETS)}", "set")
    if sets == "personal":
        raise FuzzError("no personal update routing cases yet: run the global set", "set")
    started = time.monotonic()
    todo = evals.global_cases(SURFACE, path=path)
    if not todo:
        raise FuzzError("no update routing cases: add eval_seeds/updates.json", "cases")
    results = []
    for c in todo:
        got = replay(c["input"])
        verdicts = check(got, c["expected"]["checks"])
        ok = all(v for _, v in verdicts)
        results.append({"key": c["key"], "case_id": None, "origin": c["origin"], "scope": "global", "kind": c["kind"],
                        "fp": c["fp"], "passes": int(ok), "runs": 1, "passed": ok,
                        "replies": [{"passed": ok, "failed": [json.dumps(ch) for ch, v in verdicts if not v],
                                     "judged": got["judged"], "tasks": got["tasks"], "sources": got["sources"]}]})
    base = evals.get_run(core, against) if against else evals.baseline(core, SURFACE)
    rid = evals.record(core, SURFACE, results, base, skill_version="rules", skill_copy="updates", client="rules",
                       model=None, repeats=1, lessons=learning.lessons_for(core, SURFACE), sets="global",
                       seconds=round(time.monotonic() - started, 2), judge=evals.judge_version(check, replay))
    return evals.get_run(core, rid)


def summary(core, run):
    base = evals.summary(core, run)
    out = {k: base[k] for k in ("run", "set", "passing", "against", "gate", "regressions", "seconds",
                                "changed", "fixed", "broke", "attribution") if k in base}
    out["wrong"] = [{"case": r["origin"], "failed": r["replies"][0]["failed"], "judged": r["replies"][0]["judged"],
                     "tasks": r["replies"][0]["tasks"]} for r in run["results"] if not r["passed"]]
    return out
