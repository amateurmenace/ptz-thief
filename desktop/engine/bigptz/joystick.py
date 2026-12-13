"""Supervised RM-IP500 joystick run, explicitly isolated from one-jog tests."""

import math
import time

from .adapters import Unavailable
from .control import Coordinator

# First observed left hold sent updates every 125–151 ms. Give it some jitter
# allowance. Leave a margin inside one second for the service tick and dispatch.
LEASE_MS = 250
MAX_GESTURE = 0.93
WINDOW = 60
SILENCE = 2.0


def bounded_stick(x, y):
    """Preserve direction. Limit the vector to the previously tested low-speed range."""
    if not all(math.isfinite(v) and abs(v) <= 1 for v in (x, y)):
        raise Unavailable("Invalid joystick input")
    length = math.hypot(x, y)
    if not length:
        raise Unavailable("Center is a release")
    # The transport multiplies each component by 32 and rounds to an integer.
    # The small floor helps with stick dead band. Cap diagonals inside the
    # same envelope after rounding and the transport's one-unit minimum.
    cap = 0.96 if x and y else 1.0
    scale = min(cap, 0.4 + length * 1.8) / length
    return x * scale, y * scale


class JoystickCoordinator(Coordinator):
    supervised = True

    def __init__(self, cfg, clock=time.monotonic):
        super().__init__(cfg, "hardware", clock)
        self.expires = self.limit = self.arm_ms = None
        self.gestures = 0
        self.last_end = None
        self.updates = 0

    def blocked(self, key):
        if key != "pan_tilt":
            return "Joystick test only"
        return super().blocked(key)

    def arm(self):
        raise Unavailable("Start a timed joystick test on the local page")

    def start_window(self, rx):
        self.tick()
        now = self.clock()
        if self.armed or self.active or self.interlock:
            raise Unavailable("Release the joystick and wait for idle")
        if rx.tally is not True or self.sony_seen is None or now - self.sony_seen > SILENCE:
            raise Unavailable("Waiting for camera tally and fresh controller traffic")
        if rx.last_control and (
            not rx.last_control["release"] or time.time() - rx.last_control["time"] < 1
        ):
            raise Unavailable("Center the joystick for one quiet second")
        if not self.tilt_available() or self.blocked("pan_tilt"):
            raise Unavailable("Pan and tilt are not ready")
        super().arm()
        self.arm_ms = time.time_ns() // 1_000_000
        self.expires = now + WINDOW
        self.gestures = self.updates = 0
        self.last_end = None
        self.reason = "Joystick ready"

    def tick(self):
        now = self.clock()
        if self.armed:
            if self.expires is None or now >= self.expires:
                self.disarm("60-second test ended")
            elif self.sony_seen is None or now - self.sony_seen > SILENCE:
                self.disarm("Controller silent")
        super().tick()

    def stop(self, channel=None, reason="Operator stop", sony_release=False):
        if channel is None:
            self.armed = False
            self.expires = self.arm_ms = None
        elif channel != "pan_tilt":
            return
        if "pan_tilt" in self.active:
            if reason == "Jog expired":
                reason = "Time limit" if self.clock() >= self.limit else "Joystick updates stopped"
            self.last_end = reason
        elif channel is not None and not self.armed and channel not in self.interlock:
            return
        self.limit = None
        super().stop(channel, reason, sony_release)

    def move(self, source, channel, *values, ms=None, generation=None, step=False):
        self.tick()
        if source != "sony" or channel != "pan_tilt" or not self.armed or step or len(values) != 2:
            raise Unavailable("Only the Sony joystick is enabled during the timed test")
        if self.interlock:
            raise Unavailable("Center the joystick to continue")
        now = self.clock()
        if self.expires - now < 0.025:
            self.disarm("60-second test ended")
            raise Unavailable(self.reason)
        start = "pan_tilt" not in self.active
        limit = min(self.expires, now + MAX_GESTURE) if start else self.limit
        if now >= limit:
            self.stop("pan_tilt", "Time limit")
            raise Unavailable("Release required")
        stick = bounded_stick(*values)
        super().move("sony", "pan_tilt", *stick, ms=LEASE_MS, generation=generation)
        # Only a successfully submitted, fresh motion command renews this
        # deadline. Inquiries, tally and acknowledgments cannot extend it.
        self.limit = limit
        self.active["pan_tilt"].deadline = min(now + LEASE_MS / 1000, limit)
        if start:
            self.gestures += 1
        self.updates += 1
        self.reason = "Joystick moving"
        self.tick()

    def status(self):
        state = super().status()
        state["joystick_test"] = {
            "seconds_left": max(0, math.ceil(self.expires - self.clock())) if self.armed else 0,
            "gestures": self.gestures,
            "updates": self.updates,
            "last_stop": self.last_end,
            "maximum_ms": round(MAX_GESTURE * 1000),
            "update_timeout_ms": LEASE_MS,
        }
        return state
