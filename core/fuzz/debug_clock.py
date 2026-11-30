"""A clock you can move forward, for trying what Fuzz does only after time has passed (the slow reveal's one idea a day,
a check-in, a look-back, a parked task coming back). Off unless `fuzz serve --debug-clock` is given: a normal server has
no such route and /health says nothing about it. It only ever moves forward, and only in memory, so a restart is
back to real time. It does not touch the store: what was written stays written with the time it was written at."""

import threading
from datetime import datetime, timedelta, timezone


class DebugClock:
    def __init__(self):
        self.offset = timedelta()
        self._mu = threading.Lock()

    def __call__(self):
        return datetime.now(timezone.utc) + self.offset

    def advance(self, hours=0, days=0):
        with self._mu:
            for n in (hours, days):
                if not isinstance(n, (int, float)) or isinstance(n, bool) or n < 0 or n > 400:
                    raise ValueError("hours and days are numbers from 0 up, and no more than 400")
            self.offset += timedelta(hours=hours, days=days)

    def reset(self):
        with self._mu:
            self.offset = timedelta()

    def view(self):
        return {"now": self().isoformat(), "offset_hours": round(self.offset.total_seconds() / 3600, 2),
                "offset_ms": int(self.offset.total_seconds() * 1000)}
