"""Operator-started optical zoom repeatability check. No autonomous preset recall."""

import math
import secrets

from .adapters import Unavailable
from .control import Coordinator, Jog
from .zoom_stop import zoom_marks

PAGE_LEASE = 0.8
LEG_LIMIT = 5.0
RUN_LIMIT = 32.0
TOLERANCE = 6


def plan(c):
    if not c.presets or not hasattr(c.raven, "profiles") or not c.raven.ready:
        return None
    profile = c.raven.profiles.status()
    marks = zoom_marks(c.presets, profile)
    a, b = marks.get("1"), marks.get("2")
    if a is None or b is None or not 64 <= abs(b - a) <= 600:
        return None
    if (b - a) * (profile["tele"] - profile["wide"]) <= 0:
        return None
    # Exclude marks on the end stops. Never expand the operator's limits.
    lo, hi = sorted((profile["wide"], profile["tele"]))
    if min(a, b) - lo < 16 or hi - max(a, b) < 16:
        return None
    raw = c.raven.link.zoom_raw
    if type(raw) is not int or not min(a, b) - TOLERANCE <= raw <= max(a, b) + TOLERANCE:
        return None
    return {"wide": a, "tele": b, "session": c.raven.link.sid, "revision": profile["confirmed_at"]}


class ZoomRun:
    kind = "zoom"
    log_prefix = "auto_zoom"
    leg_limit = LEG_LIMIT
    initial_step = 12
    settle_seconds = 2.0

    def __init__(self, c, settings, *, single_target=None):
        self.plan = settings
        self.key = secrets.token_hex(24)
        self.start = c.clock()
        self.until = self.start + PAGE_LEASE
        self.confirmed = False
        self.running = True
        self.state = "starting"
        self.results = []
        self.reason = None
        self.early = None
        self.origin = c.raven.link.zoom_raw
        a, b = settings["wide"], settings["tele"]
        self.route = ([a, b] if abs(self.origin - b) <= TOLERANCE else [b, a]) * 2
        if single_target is not None:
            if single_target not in (a, b) or abs(self.origin - single_target) <= TOLERANCE:
                raise Unavailable("Invalid zoom test mark")
            self.route = [single_target]
        elif min(abs(self.origin - a), abs(self.origin - b)) > TOLERANCE:
            raise Unavailable("Start within six motor counts of zoom 1 or 2")
        self.index = 0
        self.goal = self.route[0]
        self.ended = None

    def check(self, c):
        now = c.clock()
        if now >= self.until:
            return "Test page stopped responding"
        if now - self.start >= RUN_LIMIT:
            return "Test time limit"
        if not c.armed or c.held or c.interlock or c.store_wait or c.zoom_stop:
            return "Test interrupted"
        if c.sony_seen is None or now - c.sony_seen > 1.25:
            return "Controller silent"
        if not c.raven.ready or not c.atem.ready or c.raven.link.sid != self.plan["session"]:
            return "Connection changed"
        if self.state == "moving" and self.feedback_delayed(c, now):
            return "Zoom feedback delayed"
        return None

    def feedback_delayed(self, c, now):
        return c.raven.zoom_waiting or now - c.raven.link.last_zoom > 0.25

    def keepalive(self, c, key):
        if not self.running or not secrets.compare_digest(key, self.key):
            raise Unavailable("Test no longer active")
        if problem := self.check(c):
            c.disarm(problem)
            raise Unavailable(problem)
        self.confirmed = True
        self.until = c.clock() + PAGE_LEASE
        if self.state == "moving":
            # A page pulse never extends the fixed deadline for the gesture.
            c.raven.zoom_deadline = min(self.until, c.active["zoom"].deadline)

    def valid_plan(self, c):
        return plan(c) == self.plan

    def begin_leg(self, c):
        r = c.raven
        now = c.clock()
        if (
            c.active
            or not self.valid_plan(c)
            or c.blocked("zoom")
            or abs(r.link.zoom_raw - self.origin) > TOLERANCE
        ):
            c.disarm("Start reading or lens range changed")
            return
        goal = self.goal
        speed = math.copysign(self.initial_step / 32, 1 if goal == self.plan["tele"] else -1)
        deadline = now + self.leg_limit
        c.owner = "zoom-test"
        c.active["zoom"] = Jog(deadline, (speed,))
        self.state = "moving"
        self.early = None
        r.next_zoom_mark = goal
        try:
            r.send("zoom", (speed,), deadline=min(deadline, self.until))
            r.zoom_deadline = min(self.until, deadline)
            r.link.log(
                self.log_prefix + "_leg", leg=self.index + 1, origin=self.origin, target=goal
            )
        except Exception:
            c.disarm("Zoom test delivery failed")
            raise
        finally:
            r.next_zoom_mark = None

    def advance(self, c):
        # Called only by the service watchdog, after a fresh link cycle.
        if problem := self.check(c):
            c.disarm(problem)
            return
        now = c.clock()
        link = c.raven.link
        if self.state == "starting":
            if self.confirmed and now - self.start >= 0.5 and self.until - now > 0.45:
                self.begin_leg(c)
            return
        if self.state == "moving":
            if c.raven.zoom_direction is not None:
                return
            if c.raven.zoom_pause != "Preset zoom target sent" or c.raven.zoom_target != self.goal:
                c.disarm(c.raven.zoom_pause or "Target train interrupted")
                return
            self.ended = c.last_motion = now
            self.state = "settling"
            Coordinator.stop(c, "zoom", "Checking settled motor reading")
            return
        elapsed = now - self.ended
        if elapsed > 4:
            c.disarm("Motor did not settle in time")
            return
        if elapsed < 0.6 or not link.stationary_zoom(self.ended):
            return
        if self.early is None:
            self.early = link.zoom_raw
        if elapsed < self.settle_seconds or self.until - now < 0.45:
            return
        recent = [(t, v) for t, v in link.zoom_history if t > self.ended and 0 <= now - t < 0.8]
        if len(recent) < 5 or recent[-1][0] - recent[0][0] < 0.45:
            return
        values = [v for _, v in recent]
        if max(values) - min(values) > 2:
            return
        measured = values[-1]
        result = {
            "leg": self.index + 1,
            "target": self.goal,
            "early": self.early,
            "measured": measured,
            "error": measured - self.goal,
            "settle_ms": round(1000 * elapsed),
        }
        self.results.append(result)
        link.log(self.log_prefix + "_result", **result)
        self.index += 1
        self.on_result(c, result)

    def on_result(self, c, result):
        if abs(result["error"]) > TOLERANCE:
            self.state = "outside tolerance"
            c.disarm("Zoom missed the test tolerance")
        elif self.index == len(self.route):
            self.state = "complete"
            c.disarm("Zoom check complete")
        else:
            self.goal = self.route[self.index]
            self.origin = result["measured"]
            self.begin_leg(c)

    def finish(self, reason):
        self.running = False
        self.key = None
        if self.state not in ("complete", "outside tolerance"):
            self.state = "stopped"
        self.reason = reason

    def status(self):
        repeat = [
            abs(self.results[i]["measured"] - self.results[i - 2]["measured"])
            for i in range(2, len(self.results))
        ]
        return {
            "running": self.running,
            "state": self.state,
            "reason": self.reason,
            "target": self.goal,
            "leg": min(self.index + 1, len(self.route)),
            "legs": len(self.route),
            "results": list(self.results),
            "tolerance": TOLERANCE,
            "repeat_spread": max(repeat, default=None),
            "passed": (self.state == "complete" and max(repeat, default=0) <= TOLERANCE)
            if self.state in ("complete", "outside tolerance")
            else None,
        }
