"""Supervised, stop-and-measure pan/tilt characterization in RavenEye raw units."""

import secrets

from .adapters import Unavailable
from .control import Coordinator, Jog
from .raveneye import SONY_AXIS_MAX
from .zoom_run import PAGE_LEASE

PULSE = 0.315
LEVEL = 56
SETTLE = 0.30
MAX_SPAN = 32
MAX_CROSS = 5
RETURN = 6
DIRECTIONS = (("left", 0, -1), ("right", 0, 1), ("down", 1, -1), ("up", 1, 1)) * 2


def context(c):
    if not c.presets or not getattr(c.raven, "combined", False) or not c.raven.ready:
        return None
    profile = c.raven.profiles.status()
    if not getattr(c.raven.link, "sid", None) or not hasattr(c.raven.link, "axes"):
        return None
    if not profile.get("confirmed_at") or not c.tilt_available() or not c.zoom_confirmed:
        return None
    return {"session": c.raven.link.sid, "revision": profile["confirmed_at"]}


def resting(c):
    snapshot, _ = c.presets.capture(c)
    if not snapshot:
        return None
    return (snapshot["pan_raw"], snapshot["tilt_raw"], snapshot["roll_raw"], snapshot["zoom_raw"])


def displacement(p, q):
    return tuple(b - a for a, b in zip(p, q, strict=True))


def fresh_window(link, now):
    """Start close to a received report. Avoid the tail of a packet burst."""
    if not (0 <= now - link.last_in <= 0.020 and 0 <= now - link.last_zoom <= 0.030):
        return False
    burst = getattr(link, "last_burst", None)
    return burst is None or now - burst >= 1.15 or 0 <= now - burst <= 0.025


class AxisRun:
    kind = "axes"
    duration = PULSE
    log_prefix = "axis_test"
    maximum = 60.0

    def __init__(self, c, params):
        self.rig = self.plan = params
        self.base = resting(c)
        if self.base is None or c.raven.link.axes.data[-1][0] < c.clock() - 1.3:
            raise Unavailable("Wait for steady pan, tilt and zoom readings")
        self.start = c.clock()
        self.until = self.start + PAGE_LEASE
        self.key = secrets.token_hex(24)
        self.running = True
        self.confirmed = False
        self.state = "starting"
        self.results = []
        self.reason = None
        self.passed = None
        self.before = self.base
        self.after = self.base
        self.index = 0
        self.sent = self.ended = None
        self.goal = DIRECTIONS[0][0]

    def check(self, c):
        now = c.clock()
        if now >= self.until:
            return "Test page stopped responding"
        if now - self.start >= self.maximum:
            return "Axis test time limit"
        if not c.armed or c.held or c.interlock or c.store_wait or c.zoom_stop:
            return "Test interrupted"
        if c.sony_seen is None or now - c.sony_seen > 2:
            return "Controller silent"
        if context(c) != self.rig or not c.atem.ready:
            return "Rig or connection changed"
        link = c.raven.link
        if not link.axes.data or not 0 <= now - link.axes.data[-1][0] <= 1.7:
            return "Position report overdue"
        if not 0 <= now - link.last_zoom <= 0.4 or type(link.zoom_raw) is not int:
            return "Zoom feedback expired"
        pose = link.axes.data[-1][1]
        if abs(pose[2] - self.base[2]) > MAX_CROSS:
            return "Unexpected third axis reading"

        if self.state == "moving" and now - link.last_in > 0.20:
            return "Delayed traffic during test motion"
        return self.window(link, pose)

    def window(self, link, pose):
        if abs(link.zoom_raw - self.base[3]) > 3:
            return "Zoom moved during the axis test"
        if any(abs(pose[i] - self.base[i]) > MAX_SPAN for i in (0, 1)):
            return "Position outside the test window"
        return None

    def keepalive(self, c, key):
        if not self.running or not secrets.compare_digest(key, self.key):
            raise Unavailable("No active axis check")
        if problem := self.check(c):
            c.disarm(problem)
            raise Unavailable(problem)
        self.confirmed = True
        self.until = c.clock() + PAGE_LEASE

    def begin(self, c, pose):
        self.pulse_axis(c, pose, DIRECTIONS[self.index])

    def pulse_axis(self, c, pose, direction):
        name, axis, sign = direction
        self.goal = name
        self.before = pose
        values = [0.0, 0.0]
        values[axis] = sign * LEVEL / SONY_AXIS_MAX
        self.sent = c.clock()
        c.active["pan_tilt"] = Jog(self.sent + self.duration, tuple(values))
        c.owner = self.log_prefix
        self.state = "moving"
        c.reason = f"Checking {name}"
        try:
            c.raven.send("pan_tilt", tuple(values), deadline=self.sent + self.duration)
            c.raven.link.log(
                self.log_prefix + "_motion",
                leg=self.index + 1,
                direction=name,
                origin=pose,
                baseline=self.base,
                level=LEVEL,
                requested_ms=round(self.duration * 1000),
                rx_age_ms=round(1000 * (self.sent - c.raven.link.last_in), 1),
                zoom_age_ms=round(1000 * (self.sent - c.raven.link.last_zoom), 1),
            )
        except Exception:
            c.disarm("Axis command delivery failed")
            raise

    def brake(self, c, now):
        # Called before any scheduled transport update, including on a late
        # event loop tick. Only a neutral command is permitted at expiry.
        if self.state != "moving" or now < self.sent + self.duration:
            return
        try:
            Coordinator.stop(c, "pan_tilt", "Measuring after neutral")
        except Exception:
            c.disarm("Neutral delivery unconfirmed")
            raise
        self.ended = c.last_motion = c.clock()
        self.state = "settling"
        if self.ended - self.sent > self.duration + 0.055:
            c.disarm("Late neutral. Check the rig")

    def measure(self, c, pose, direction):
        name, axis, sign = direction
        delta = displacement(self.before, pose)
        offset = displacement(self.base, pose)
        travel = sign * delta[axis]
        result = {
            "leg": self.index + 1,
            "direction": name,
            "from_raw": self.before,
            "to_raw": pose,
            "motion": delta[axis],
            "cross": delta[1 - axis],
            "offset": offset[:2],
            "pulse_ms": round(1000 * (self.ended - self.sent), 1),
            "settle_ms": round(1000 * (c.clock() - self.ended)),
        }
        self.after = pose
        self.results.append(result)
        c.raven.link.log(self.log_prefix + "_result", **result)
        return delta, offset, travel

    def evaluate(self, c, pose):
        name, axis, _ = DIRECTIONS[self.index]
        delta, offset, travel = self.measure(c, pose, DIRECTIONS[self.index])
        issue = None
        if travel < 0:
            issue = f"{name.title()} reading changed in the wrong direction"
        elif travel < 4:
            issue = f"{name.title()} response too small to verify"
        elif travel > MAX_SPAN or abs(delta[1 - axis]) > MAX_CROSS:
            issue = f"Unexpected {name} response"
        elif self.index % 2 and max(map(abs, offset[:2])) > RETURN:
            issue = f"{name.title()} return missed the starting mark"
        elif self.index >= 4 and abs(self.results[self.index - 4]["motion"] - delta[axis]) > 5:
            issue = f"{name.title()} response varied between passes"
        if issue:
            self.passed = False
            c.disarm(issue)
            return
        self.index += 1
        if self.index == len(DIRECTIONS):
            self.complete_axes(c)
        else:
            self.state = "ready"
            self.goal = DIRECTIONS[self.index][0]

    def complete_axes(self, c):
        self.passed = True
        c.disarm("Pan and tilt check complete")

    def advance(self, c):
        # Only the watchdog, with the link cycle already serviced, calls this.
        if problem := self.check(c):
            c.disarm(problem)
            return
        now = c.clock()
        link = c.raven.link
        if self.state == "moving":
            return
        if self.state == "settling":
            if now - self.ended > 5.8:
                c.disarm("No steady position after stop")
                return
            if link.axes.sample(now, self.ended + SETTLE) is None:
                return
            pose = resting(c)
            if pose:
                self.evaluate(c, pose)
            return
        if now - (self.ended or self.start) > 6:
            c.disarm("No fresh stationary reading before move")
            return
        if not self.confirmed or now - self.start < 0.6 or self.until - now < 0.51:
            return
        if not fresh_window(link, now) or now - link.axes.data[-1][0] > 0.90:
            return
        pose = resting(c)
        if pose is None:
            return
        if max(map(abs, displacement(self.after, pose))) > 3:
            c.disarm("Position changed before the next move")
            return
        self.begin(c, pose)

    def finish(self, reason):
        self.running = False
        self.key = None
        self.state = "complete" if self.passed else "stopped"
        self.reason = reason

    def status(self):
        return {
            "running": self.running,
            "state": self.state,
            "reason": self.reason,
            "leg": min(self.index + 1, len(DIRECTIONS)),
            "legs": len(DIRECTIONS),
            "direction": self.goal,
            "results": list(self.results),
            "origin": self.base,
            "last_settled": self.after,
            "passed": self.passed,
            "tolerance": RETURN,
        }


class ShortAxes(AxisRun):
    # Shorter than the repeated pauses seen on this Wi-Fi path.
    duration = 0.185
    log_prefix = "short_axis"
