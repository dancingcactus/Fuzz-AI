"""Time travel (fuzz serve --debug-clock): a clock that only moves forward, and a route that exists only when it's on."""

import json
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone

from helpers import CoreCase

from fuzz import http_api
from fuzz.debug_clock import DebugClock


def serve(home, clock):
    srv = http_api.make_server(home, port=0, clock=clock, ticker=False)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, http_api.ensure_token(home, 1)


class Clock(unittest.TestCase):
    def test_moves_forward_and_resets(self):
        c = DebugClock()
        before = c()
        c.advance(days=1, hours=2)
        self.assertAlmostEqual((c() - before).total_seconds(), 26 * 3600, delta=5)
        self.assertEqual(c.view()["offset_hours"], 26)
        c.reset()
        self.assertLess(abs((c() - datetime.now(timezone.utc)).total_seconds()), 5)

    def test_never_backwards_and_not_absurd(self):
        c = DebugClock()
        for bad in (-1, 401, "3", True):
            with self.assertRaises(ValueError):
                c.advance(days=bad)
        self.assertEqual(c.view()["offset_hours"], 0)


class Routes(CoreCase):
    def post(self, srv, token, body):
        r = urllib.request.Request(f"http://127.0.0.1:{srv.server_address[1]}/debug/clock", data=json.dumps(body).encode(), method="POST",
                                   headers={"Authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def health(self, srv):
        with urllib.request.urlopen(f"http://127.0.0.1:{srv.server_address[1]}/health", timeout=10) as resp:
            return json.loads(resp.read())

    def test_off_by_default(self):
        srv, tok = serve(self.home, None)
        self.addCleanup(srv.server_close); self.addCleanup(srv.shutdown)
        self.assertNotIn("debug_clock", self.health(srv))
        self.assertEqual(self.post(srv, tok, {"days": 1})[0], 404)

    def test_on_moves_every_core_and_runs_the_clock_once(self):
        clock = DebugClock()
        srv, tok = serve(self.home, clock)
        self.addCleanup(srv.server_close); self.addCleanup(srv.shutdown)
        self.assertEqual(self.health(srv)["debug_clock"]["offset_hours"], 0)
        status, out = self.post(srv, tok, {"days": 3})
        self.assertEqual(status, 200)
        self.assertEqual(out["offset_hours"], 72)
        self.assertIn("rhythm", out["ticked"])
        self.assertGreater((srv.app.core(1).now() - datetime.now(timezone.utc)).total_seconds(), 71 * 3600)
        self.assertEqual(self.health(srv)["debug_clock"]["offset_hours"], 72)
        self.assertEqual(self.post(srv, tok, {"days": -1})[0], 400)
        self.assertEqual(self.post(srv, tok, {"reset": True})[1]["offset_hours"], 0)


if __name__ == "__main__":
    unittest.main()
