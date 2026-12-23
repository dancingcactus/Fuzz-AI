"""Updates: which build of Fuzz this is, whether main has a newer one, and moving to it.

A build number is how many commits main had when it was made (GitHub counts them, so a shallow checkout
doesn't matter). It goes up with every merge and nobody bumps it. The hand-set __version__ stays as it is.

An install (install.sh) writes BUILD.json next to index.html, so it knows its commit and build. A git
checkout reads its own commit. Updating an install runs the installer from the new commit, pinned to it, in
a process of its own (the installer restarts this server); updating a checkout fast-forwards it from
origin/main and restarts.
"""

import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

from . import __version__

REPO = "dancingcactus/Fuzz-AI"
BRANCH = "main"
API = f"https://api.github.com/repos/{REPO}"
RAW = f"https://raw.githubusercontent.com/{REPO}"
BUILD_FILE = "BUILD.json"
CHECK_EVERY = 3600      # GitHub allows 60 unauthenticated calls an hour per IP; a check costs two to four
MAX_CHANGES = 30
SHA = re.compile(r"^[0-9a-f]{40}$")

_cache = {}             # (installed commit, branch) -> (when, answer)
_counts = {}            # commit -> build number: a commit's count never changes
_mu = threading.Lock()


def fetch(url, accept="application/vnd.github+json", head=False):
    """(body text, headers) from GitHub. Tests replace it."""
    req = urllib.request.Request(url, method="HEAD" if head else "GET",
                                 headers={"Accept": accept, "User-Agent": "fuzz-updater"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return ("" if head else r.read().decode()), dict(r.headers)


def limit_reset(e):
    """When GitHub will answer again (epoch seconds), if it refused because of a rate limit; else None."""
    if not isinstance(e, urllib.error.HTTPError) or e.code not in (403, 429) or e.headers is None:
        return None
    try:
        if e.headers.get("Retry-After"):
            return int(time.time()) + int(e.headers["Retry-After"])
        if e.headers.get("X-RateLimit-Remaining") == "0":
            return int(e.headers["X-RateLimit-Reset"])
    except (KeyError, ValueError):
        pass
    return None


def build_of(ref):
    """How many commits `ref` has: its build number. The `last` page of a one-per-page listing says it."""
    if ref in _counts:
        return _counts[ref]
    _, headers = fetch(f"{API}/commits?sha={ref}&per_page=1", head=True)
    link = next((v for k, v in headers.items() if k.lower() == "link"), "")
    m = re.search(r"[?&]page=(\d+)>;\s*rel=\"last\"", link)
    n = int(m.group(1)) if m else 1   # no Link header: one commit, one page
    if SHA.match(ref):
        _counts[ref] = n
    return n


def _git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=10,
                          check=True).stdout.strip()


def installed(root):
    """What's on disk: {version, kind: install | git | unknown, commit, build, ...}. Build is None until known."""
    out = {"version": __version__, "kind": "unknown", "commit": None, "build": None}
    path = os.path.join(root, BUILD_FILE)
    if os.path.exists(path):
        try:
            with open(path) as f:
                b = json.load(f)
            out.update(kind="install", commit=b.get("commit") or None, build=b.get("build"),
                       installed_at=b.get("installed_at"))
            return out
        except (OSError, ValueError):
            pass
    try:
        out.update(kind="git", commit=_git(root, "rev-parse", "HEAD"), branch=_git(root, "rev-parse", "--abbrev-ref", "HEAD"),
                   dirty=bool(_git(root, "status", "--porcelain", "--untracked-files=no")))
    except (OSError, subprocess.SubprocessError):
        pass
    return out


def _title(c):
    """A merge says which pull request; its second line is the PR's title, which reads better."""
    lines = [x.strip() for x in c["commit"]["message"].splitlines() if x.strip()]
    if len(c.get("parents") or []) > 1 and len(lines) > 1 and lines[0].startswith("Merge pull request"):
        return lines[1]
    return lines[0] if lines else ""


def _landed(commits, head):
    """What landed on main, newest first: the first-parent chain back from main's head, within the compare.
    A merged pull request is one change, however many commits its branch had."""
    by = {c["sha"]: c for c in commits}
    out, sha = [], head
    while sha in by:
        c = by[sha]
        pr = re.match(r"Merge pull request #(\d+)", c["commit"]["message"])
        out.append({"title": _title(c), "date": c["commit"]["committer"]["date"], "pr": int(pr.group(1)) if pr else None})
        sha = (c.get("parents") or [{}])[0].get("sha")
    return out


def check(root, home, refresh=False):
    """This build, main's latest, and what changed between them. Asks GitHub at most once an hour."""
    here = installed(root)
    key = (here["commit"], BRANCH)
    with _mu:
        hit = _cache.get(key)
        if hit and not refresh and time.time() - hit[0] < CHECK_EVERY:
            return dict(hit[1], installed=here, last=last_update(home))
    out = {"installed": here, "latest": None, "behind": None, "changes": [], "error": None,
           "can_update": here["kind"] == "install" or (here["kind"] == "git" and here.get("branch") == BRANCH
                                                       and not here.get("dirty")) or here["kind"] == "unknown"}
    if here["kind"] == "git" and not out["can_update"]:
        out["why_not"] = ("you have uncommitted edits" if here.get("dirty") else
                          f"this checkout is on {here.get('branch')}, not {BRANCH}")
    try:
        head, _ = fetch(f"{API}/commits/{BRANCH}", accept="application/vnd.github.sha")
        head = head.strip()
        out["latest"] = {"commit": head, "build": build_of(head)}
        if here["commit"] and SHA.match(here["commit"]):
            if here["build"] is None:
                try:
                    here["build"] = build_of(here["commit"])
                except urllib.error.HTTPError:   # a commit GitHub hasn't seen: made here, not pushed
                    pass
            body, _ = fetch(f"{API}/compare/{here['commit']}...{head}")
            cmp = json.loads(body)
            out["behind"] = cmp.get("ahead_by", 0)
            out["ahead"] = cmp.get("behind_by", 0)
            landed = _landed(cmp.get("commits") or [], head)
            # GitHub lists at most 250 commits; past that, the chain stops short and the commit count is all there is
            out["landed"] = len(landed) if cmp.get("ahead_by", 0) <= len(cmp.get("commits") or []) else None
            out["changes"] = landed[:MAX_CHANGES]
    except (OSError, ValueError, urllib.error.URLError) as e:
        reset = limit_reset(e)
        if reset:   # the page says the time, in its own clock's format
            out["error"], out["retry_at"] = "GitHub’s hourly limit on update checks is used up", reset
        else:
            out["error"] = f"I couldn’t reach GitHub ({getattr(e, 'reason', None) or e})"
        return dict(out, last=last_update(home))
    with _mu:
        _cache[key] = (time.time(), {k: v for k, v in out.items() if k != "installed"})
    return dict(out, last=last_update(home))


# ---------- Updating ----------

def _dir(home):
    d = os.path.join(home, "update")
    os.makedirs(d, exist_ok=True)
    return d


def last_update(home):
    """The last update this server started: {target, build, state: running | done | failed, started, log}."""
    d = os.path.join(home, "update")
    try:
        with open(os.path.join(d, "state.json")) as f:
            st = json.load(f)
    except (OSError, ValueError):
        return None
    try:
        with open(os.path.join(d, "exit")) as f:
            code = f.read().strip()
        st["state"] = "done" if code == "0" else "failed"
    except OSError:
        st["state"] = "running" if time.time() - st.get("started", 0) < 900 else "failed"
    if st["state"] == "failed":
        try:
            with open(os.path.join(d, "update.log")) as f:
                st["log"] = f.read()[-2000:]
        except OSError:
            pass
    return st


def _detach(cmd, env, home):
    """Run cmd in a session of its own, so restarting this server (launchd stops the job's process group)
    doesn't stop it too. Its output and exit code go in <home>/update/."""
    d = _dir(home)
    for f in ("exit",):
        try:
            os.remove(os.path.join(d, f))
        except OSError:
            pass
    script = f'{cmd} >> "{d}/update.log" 2>&1; echo $? > "{d}/exit"'
    subprocess.Popen(["/bin/sh", "-c", script], env=env, cwd=d, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)


def apply(root, home, port, target, build=None):
    """Start moving to `target` (a commit on main). Returns at once; the server restarts when it's done."""
    if not SHA.match(target or ""):
        raise ValueError("target must be a full commit id")
    st = last_update(home)
    if st and st["state"] == "running":
        raise RuntimeError("an update is already running")
    here = installed(root)
    d = _dir(home)
    with open(os.path.join(d, "update.log"), "w") as f:
        f.write(f"Updating to {target} (build {build}) at {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
    with open(os.path.join(d, "state.json"), "w") as f:
        json.dump({"target": target, "build": build, "from": here["commit"], "from_build": here["build"],
                   "started": time.time()}, f)
    env = dict(os.environ, FUZZ_HOME=home)
    if here["kind"] == "git":
        if here.get("branch") != BRANCH or here.get("dirty"):
            raise RuntimeError("this checkout has edits or isn't on main; update it with git")
        py = sys.executable
        cmd = (f'git -C "{root}" fetch origin {BRANCH} && git -C "{root}" merge --ff-only {target} && '
               f'"{py}" -m fuzz start --restart --no-open --port {int(port)}')
    else:
        # The installer from the new commit, pinned to it: a newer installer knows what the newer code needs
        text, _ = fetch(f"{RAW}/{target}/install.sh", accept="text/plain")
        if "FUZZ_REF" not in text:
            raise RuntimeError("the download doesn’t look like Fuzz’s installer")
        with open(os.path.join(d, "install.sh"), "w") as f:
            f.write(text)
        env.update(FUZZ_REF=target, FUZZ_NO_OPEN="1", FUZZ_APP=os.path.dirname(os.path.abspath(root)),
                   FUZZ_PORT=str(int(port)))
        cmd = f'/bin/sh "{d}/install.sh"'
    _detach(cmd, env, home)
    with _mu:
        _cache.clear()
    return last_update(home)
