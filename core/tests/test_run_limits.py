"""A client run that hangs is stopped at its limit, and a run whose process died is closed by the clock."""

import os
import subprocess
import sys
import threading
import time
import unittest
from unittest import mock

from helpers import CoreCase

from fuzz import actions, config, followups, runner, runs, scheduler, tasks


class Watch(unittest.TestCase):
    def _proc(self):
        return subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True)

    def test_a_run_past_its_limit_is_stopped(self):
        p, stopped = self._proc(), threading.Event()
        t0 = time.monotonic()
        runner.watch(p, 0.2, stopped, poll=0.05, grace=2)
        self.assertTrue(stopped.is_set())
        self.assertIsNotNone(p.poll(), "the process is gone")
        self.assertLess(time.monotonic() - t0, 5)

    def test_one_that_ignores_sigterm_gets_sigkill(self):
        p = subprocess.Popen([sys.executable, "-c",
                              "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); print('ready', flush=True); time.sleep(60)"],
                             start_new_session=True, stdout=subprocess.PIPE, text=True)
        self.addCleanup(p.stdout.close)
        p.stdout.readline()   # the handler is in place
        stopped = threading.Event()
        runner.watch(p, 0, stopped, poll=0.05, grace=0.3)
        self.assertEqual(p.wait(timeout=5), -9)

    def test_a_run_inside_its_limit_is_left_alone(self):
        p = subprocess.Popen([sys.executable, "-c", "pass"], start_new_session=True)
        stopped = threading.Event()
        runner.watch(p, 30, stopped, poll=0.05)
        self.assertFalse(stopped.is_set())
        self.assertEqual(p.wait(), 0)

    def test_the_clock_is_time_awake(self):
        """The limit counts the clock it's given (monotonic: a Mac asleep doesn't count), not the wall clock."""
        p, stopped, now = self._proc(), threading.Event(), [0.0]
        try:
            def clock():
                now[0] += 1
                return now[0]
            runner.watch(p, 200, stopped, clock=clock, poll=0.001)   # 200 ticks of a clock that isn't the wall's
            self.assertTrue(stopped.is_set())
        finally:
            p.kill()


class Limits(CoreCase):
    def test_each_role_has_a_limit(self):
        for role in ("executor", "extractor", "sender", "ask"):
            self.assertGreater(config.run_minutes(self.core.config, role), 0)
        self.core.update_config(lambda c: c["budget"]["run_minutes"].update(executor=5))
        self.assertEqual(config.run_minutes(self.core.config, "executor"), 5)

    def test_an_executor_counts_as_running_until_its_limit(self):
        runs.start(self.core, "executor", "scripted")
        self.clock.advance(minutes=config.run_minutes(self.core.config, "executor") - 1)
        self.assertTrue(followups.executor_runs(self.core))
        self.clock.advance(minutes=2)
        self.assertFalse(followups.executor_runs(self.core))


class Reap(CoreCase):
    def test_a_run_records_its_pid(self):
        rid = runs.start(self.core, "executor", "scripted", detail={"task": 3})
        self.assertEqual(runs.get(self.core, rid)["detail"], {"task": 3, "pid": os.getpid()})

    def test_a_run_whose_process_died_is_closed(self):
        rid = runs.start(self.core, "extractor", "copilot")
        self.clock.advance(minutes=runs.REAP_GRACE_MINUTES + 1)
        self.assertEqual(runs.reap(self.core, alive=lambda pid: False), [rid])
        r = runs.get(self.core, rid)
        self.assertEqual(r["outcome"], "abandoned")
        self.assertIsNotNone(r["finished_at"])
        self.assertEqual(r["detail"]["pid"], os.getpid())
        self.assertEqual(runs.reap(self.core, alive=lambda pid: False), [], "closed once")

    def test_a_live_run_is_left_however_long(self):
        rid = runs.start(self.core, "ask", "chat")
        self.clock.advance(days=3)
        self.assertEqual(runs.reap(self.core, alive=lambda pid: True), [])
        self.assertIsNone(runs.get(self.core, rid)["finished_at"])

    def test_a_new_run_is_left_whatever_its_pid(self):
        runs.start(self.core, "executor", "scripted")
        self.assertEqual(runs.reap(self.core, alive=lambda pid: False), [])

    def test_a_run_without_a_pid_is_closed_after_a_day(self):
        rid = runs.start(self.core, "extractor", "copilot")
        with self.core.tx("system"):
            self.core.q("UPDATE runs SET detail='{}' WHERE id=?", (rid,))
        self.clock.advance(hours=runs.ORPHAN_HOURS - 1)
        self.assertEqual(runs.reap(self.core), [])
        self.clock.advance(hours=2)
        self.assertEqual(runs.reap(self.core), [rid])

    def test_the_clock_reaps(self):
        rid = runs.start(self.core, "executor", "scripted")
        with self.core.tx("system"):
            self.core.q("UPDATE runs SET detail=? WHERE id=?", ('{"pid": 999999999}', rid))
        self.clock.advance(minutes=runs.REAP_GRACE_MINUTES + 1)
        self.assertEqual(actions.tick(self.core)["runs_reaped"], [rid])


class Prune(CoreCase):
    def _run(self, client="scripted", usage='{"none": true}'):
        rid = runs.start(self.core, "executor", client)
        runs.finish(self.core, rid, "ok")
        with self.core.tx("system"):
            self.core.q("UPDATE runs SET usage=? WHERE id=?", (usage, rid))
        d = os.path.join(self.core.home, "runs", str(rid))
        os.makedirs(d)
        open(os.path.join(d, "transcript.log"), "w").close()
        return rid, d

    def test_old_folders_go_and_the_rows_stay(self):
        old, old_dir = self._run()
        self.clock.advance(days=runs.KEEP_DAYS + 1)
        new, new_dir = self._run()
        self.assertEqual(runs.prune(self.core, force=True), [old])
        self.assertFalse(os.path.exists(old_dir))
        self.assertTrue(os.path.exists(new_dir))
        self.assertEqual(runs.get(self.core, old)["outcome"], "ok")

    def test_a_transcript_whose_usage_isnt_read_yet_stays(self):
        rid, d = self._run(client="copilot", usage=None)
        self.clock.advance(days=runs.KEEP_DAYS + 1)
        self.assertEqual(runs.prune(self.core, force=True), [])
        self.assertTrue(os.path.exists(d))

    def test_once_a_day(self):
        self._run()
        self.clock.advance(days=runs.KEEP_DAYS + 1)
        self.assertEqual(len(runs.prune(self.core)), 1)
        rid, _ = self._run()
        with self.core.tx("system"):   # finished long ago, but prune looked an instant ago
            self.core.q("UPDATE runs SET finished_at='2020-01-01T00:00:00Z' WHERE id=?", (rid,))
        self.assertEqual(runs.prune(self.core), [], "looked within the day")
        self.clock.advance(days=1)
        self.assertEqual(len(runs.prune(self.core)), 1)


if __name__ == "__main__":
    unittest.main()


class FillSlots(CoreCase):
    """A run works its tasks one after another, so slots fill only when runs overlap: tasks waiting start
    another run while a slot is free (budget.max_working), and none past it."""

    def setUp(self):
        super().setUp()
        self.core.update_config(lambda c: c["engine"].update(client="claude-code"))

    def _queued(self, n, gather=False):
        out = []
        for i in range(n):
            tid = tasks.capture(self.core, f"Task {i}", gather=gather)
            if not gather:
                tasks.assign(self.core, tid)
            out.append(tid)
        return out

    def test_one_run_going_and_tasks_waiting_wants_a_second(self):
        self._queued(3)
        runs.start(self.core, "executor", "scripted")
        self.assertEqual(followups.runs_wanted(self.core), 1, "two slots: the running one, and one more")

    def test_a_run_holding_a_task_leaves_a_slot_for_each_waiting_one(self):
        self._queued(3)
        scheduler.claim_next(self.core)   # held by this process, as a run's claim would be
        self.assertEqual(followups.runs_wanted(self.core), 1)
        self.core.update_config(lambda c: c["budget"].update(max_working=4))
        self.assertEqual(followups.runs_wanted(self.core), 2, "only two tasks still wait")

    def test_full_slots_want_none(self):
        self._queued(3)
        runs.start(self.core, "executor", "scripted")
        runs.start(self.core, "executor", "scripted")
        self.assertEqual(followups.runs_wanted(self.core), 0)
        self.core.update_config(lambda c: c["budget"].update(max_working=1))
        self.assertEqual(followups.runs_wanted(self.core), 0)

    def test_a_run_going_for_the_only_task_wants_none(self):
        self._queued(1)
        runs.start(self.core, "executor", "scripted")
        self.assertEqual(followups.runs_wanted(self.core), 0, "the run going claims it")

    def test_captures_start_a_run_per_free_slot(self):
        self._queued(4, gather=True)
        with mock.patch("fuzz.engine.run_now") as run:
            self.assertTrue(followups.kick_executor(self.core, {}))
        self.assertEqual(run.call_count, 2)

    def test_a_capture_while_a_run_goes_starts_a_second(self):
        self._queued(3, gather=True)
        runs.start(self.core, "executor", "scripted")
        with mock.patch("fuzz.engine.run_now") as run:
            self.assertTrue(followups.kick_executor(self.core, {}))
        self.assertEqual(run.call_count, 1)
