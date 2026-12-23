"""Settings → Updates: the build number, what changed on main, and starting an update. GitHub is stubbed."""

import json
import os
import tempfile
import time
import unittest
import urllib.error
from email.message import Message

from helpers import CoreCase

from fuzz import updates
from test_http import Server

OLD, NEW, MID, SIDE = "a" * 40, "c" * 40, "b" * 40, "d" * 40


def commit(sha, message, parents, date="2026-12-15T10:00:00Z"):
    return {"sha": sha, "parents": [{"sha": p} for p in parents],
            "commit": {"message": message, "committer": {"date": date}}}


class FakeGitHub:
    """main is OLD → MID → NEW; NEW merges PR #90, whose branch had SIDE."""

    def __init__(self):
        self.calls = []
        self.counts = {OLD: 480, NEW: 483, "main": 483}

    def __call__(self, url, accept="", head=False):
        self.calls.append(url)
        if url.endswith("/commits/main"):
            return NEW + "\n", {}
        if "/commits?sha=" in url:
            ref = url.split("sha=")[1].split("&")[0]
            n = self.counts.get(ref, 470)
            return "", {"Link": f'<https://x/commits?sha={ref}&per_page=1&page=2>; rel="next", '
                                f'<https://x/commits?sha={ref}&per_page=1&page={n}>; rel="last"'}
        if "/compare/" in url:
            return json.dumps({"ahead_by": 3, "behind_by": 0, "commits": [
                commit(MID, "Say when Fuzz updated\n\nbody", [OLD]),
                commit(SIDE, "A change on the PR's branch", [MID]),
                commit(NEW, "Merge pull request #90 from someone/branch\n\nShow updates in Settings", [MID, SIDE]),
            ]}), {}
        if url.endswith("/install.sh"):
            return "#!/bin/sh\nREF=\"${FUZZ_REF:-main}\"\n", {}
        raise AssertionError(url)


class Base(CoreCase):
    def setUp(self):
        super().setUp()
        self.gh = FakeGitHub()
        real = updates.fetch
        updates.fetch = self.gh
        self.addCleanup(setattr, updates, "fetch", real)
        updates._cache.clear()
        updates._counts.clear()
        self.root = tempfile.mkdtemp()

    def build_file(self, **kw):
        with open(os.path.join(self.root, "BUILD.json"), "w") as f:
            json.dump(dict({"commit": OLD, "build": 480, "ref": "main", "installed_at": "2026-12-10T09:00:00Z"}, **kw), f)


class Check(Base):
    def test_an_install_knows_its_build_and_whats_new(self):
        self.build_file()
        out = updates.check(self.root, self.home)
        self.assertEqual(out["installed"]["kind"], "install")
        self.assertEqual(out["installed"]["build"], 480)
        self.assertEqual(out["latest"], {"commit": NEW, "build": 483})
        self.assertEqual((out["behind"], out["landed"]), (3, 2))   # 3 commits; the PR is one change
        self.assertTrue(out["can_update"])
        # What landed on main: the merge reads as its PR's title, and the PR branch's own commit isn't listed
        self.assertEqual([(c["title"], c["pr"]) for c in out["changes"]],
                         [("Show updates in Settings", 90), ("Say when Fuzz updated", None)])

    def test_asks_github_once_an_hour(self):
        self.build_file()
        updates.check(self.root, self.home)
        n = len(self.gh.calls)
        updates.check(self.root, self.home)
        self.assertEqual(len(self.gh.calls), n)
        updates.check(self.root, self.home, refresh=True)
        self.assertGreater(len(self.gh.calls), n)

    def test_up_to_date(self):
        self.build_file(commit=NEW, build=483)
        self.gh.counts[NEW] = 483
        real = self.gh.__call__

        def same(url, accept="", head=False):
            if "/compare/" in url:
                return json.dumps({"ahead_by": 0, "behind_by": 0, "commits": []}), {}
            return real(url, accept, head)
        updates.fetch = same
        out = updates.check(self.root, self.home)
        self.assertEqual((out["behind"], out["changes"]), (0, []))

    def test_an_install_from_before_builds_can_still_update(self):
        out = updates.check(self.root, self.home)   # no BUILD.json and not a git checkout
        self.assertEqual(out["installed"]["kind"], "unknown")
        self.assertEqual(out["latest"]["build"], 483)
        self.assertIsNone(out["behind"])
        self.assertTrue(out["can_update"])

    def test_github_unreachable_says_so(self):
        self.build_file()

        def down(*a, **k):
            raise OSError("no network")
        updates.fetch = down
        out = updates.check(self.root, self.home)
        self.assertIn("couldn’t reach GitHub", out["error"])
        self.assertEqual(out["installed"]["build"], 480)

    def refused(self, code, **headers):
        h = Message()
        for k, v in headers.items():
            h[k.replace("_", "-")] = v

        def fetch(url, accept="", head=False):
            raise urllib.error.HTTPError(url, code, "rate limit exceeded", h, None)
        updates.fetch = fetch
        return updates.check(self.root, self.home, refresh=True)

    def test_a_used_up_limit_says_when_it_resets(self):
        self.build_file()
        out = self.refused(403, X_RateLimit_Remaining="0", X_RateLimit_Reset="1797985521")
        self.assertIn("limit", out["error"])
        self.assertEqual(out["retry_at"], 1797985521)

    def test_a_retry_after_is_honoured(self):
        self.build_file()
        before = int(time.time())
        out = self.refused(429, Retry_After="60")
        self.assertTrue(before + 60 <= out["retry_at"] <= int(time.time()) + 60)

    def test_another_refusal_is_not_called_a_limit(self):
        self.build_file()
        out = self.refused(403, X_RateLimit_Remaining="12")
        self.assertIn("couldn’t reach GitHub", out["error"])
        self.assertNotIn("retry_at", out)

    def test_a_build_with_no_link_header_is_build_one(self):
        updates.fetch = lambda url, accept="", head=False: ("", {})
        self.assertEqual(updates.build_of(NEW), 1)


class Apply(Base):
    def setUp(self):
        super().setUp()
        self.started = []
        real = updates._detach
        updates._detach = lambda cmd, env, home: self.started.append((cmd, env))
        self.addCleanup(setattr, updates, "_detach", real)

    def test_an_install_runs_the_new_installer_pinned_to_it(self):
        self.build_file()
        last = updates.apply(self.root, self.home, 8800, NEW, 483)
        self.assertEqual((last["target"], last["build"], last["state"]), (NEW, 483, "running"))
        cmd, env = self.started[0]
        self.assertIn(os.path.join(self.home, "update", "install.sh"), cmd)
        self.assertEqual((env["FUZZ_REF"], env["FUZZ_NO_OPEN"], env["FUZZ_PORT"], env["FUZZ_HOME"]), (NEW, "1", "8800", self.home))
        self.assertEqual(env["FUZZ_APP"], os.path.dirname(os.path.abspath(self.root)))

    def test_one_update_at_a_time(self):
        self.build_file()
        updates.apply(self.root, self.home, 8800, NEW, 483)
        with self.assertRaises(RuntimeError):
            updates.apply(self.root, self.home, 8800, NEW, 483)

    def test_only_a_full_commit(self):
        with self.assertRaises(ValueError):
            updates.apply(self.root, self.home, 8800, "main")

    def test_a_failed_update_says_what_happened(self):
        self.build_file()
        updates.apply(self.root, self.home, 8800, NEW, 483)
        d = os.path.join(self.home, "update")
        with open(os.path.join(d, "update.log"), "a") as f:
            f.write("Fuzz couldn’t finish: couldn’t download Fuzz.\n")
        with open(os.path.join(d, "exit"), "w") as f:
            f.write("1\n")
        last = updates.last_update(self.home)
        self.assertEqual(last["state"], "failed")
        self.assertIn("couldn’t download", last["log"])

    def test_detach_runs_and_records_its_exit(self):
        updates._detach = Apply.real_detach
        Apply.real_detach("true", dict(os.environ), self.home)
        path = os.path.join(self.home, "update", "exit")
        for _ in range(50):
            if os.path.exists(path):
                break
            time.sleep(0.1)
        with open(path) as f:
            self.assertEqual(f.read().strip(), "0")


Apply.real_detach = staticmethod(updates._detach)


class Routes(Server):
    def setUp(self):
        super().setUp()
        self.gh = FakeGitHub()
        real = updates.fetch
        updates.fetch = self.gh
        self.addCleanup(setattr, updates, "fetch", real)
        updates._cache.clear()

    def test_updates_needs_a_token(self):
        self.assertEqual(self.req("GET", "/updates", token=False)[0], 401)
        self.assertEqual(self.req("POST", "/updates/apply", {"target": NEW}, token=False)[0], 401)

    def test_get_updates(self):
        status, out = self.req("GET", "/updates")
        self.assertEqual(status, 200)
        self.assertEqual(out["latest"]["build"], 483)
        self.assertIn(out["installed"]["kind"], ("git", "install", "unknown"))

    def test_apply_refuses_a_branch_name(self):
        status, out = self.req("POST", "/updates/apply", {"target": "main"})
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
