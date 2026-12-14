"""Single attended move to a saved frame using raw RavenEye feedback."""

import math
from .adapters import Unavailable
from .recall_motion import Curve, Phase, Transition, STICK_TICK
from .recall_tracking import Sweep, Feedback
from .raveneye import SONY_AXIS_MAX
from .control import Coordinator, Jog
from .axis_run import context, resting, PULSE, SETTLE, ShortAxes, fresh_window
from .visual_recall import (
    PositionRun, Segment, reachable, pose_for, within,
    MAX_PAN, MAX_TILT, MAX_AXIS_DISTANCE, MAX_LEG_STEPS,
)
from .recall import LensLeg
from .zoom_run import TOLERANCE
from .zoom_stop import zoom_marks


class DirectZoom(Segment):
    """A single continuous, paced move with an exact final motor target."""

    log_prefix = "direct_zoom"
    initial_step = 6
    settle_seconds = 0.70

    def __init__(self, c, pose, goal):
        self.rig = context(c)
        start = pose[3]
        self.leg_limit = min(25, 3.5 + abs(goal - start) / 190)
        plan = dict(**self.rig, wide=min(start, goal), tele=max(start, goal))
        LensLeg.__init__(self, c, plan, single_target=goal)

    def advance(self, c):
        r = c.raven
        if self.state == "moving" and r.zoom_direction is not None:
            remaining = abs(self.goal - r.zoom_target)
            # Ease from and back to low speed. Keep the same verified zoom
            # interval, outstanding distance cap and feedback/time guards.
            elapsed = max(0, c.clock() - r.zoom_started_at)
            x = min(1.0, elapsed / 0.32, remaining / 160)
            step = 6 + round(14 * x * x * (3 - 2 * x))
            r.zoom_direction = step if self.goal > self.origin else -step
            c.active["zoom"].command = (r.zoom_direction / 32,)
        super().advance(c)


def recall_windows(origin, target):
    """Size the direct route independently of the single-leg commissioning test."""
    if not all(len(p) == 4 and all(type(v) is int for v in p) for p in (origin, target)):
        raise Unavailable("Invalid position data. Store this preset again.")
    if any(abs(v) >= 32750 for v in (*origin[:3], *target[:3])):
        raise Unavailable("Position near a telemetry boundary. Check the gimbal reference.")
    pan, tilt, roll = [abs(target[i] - origin[i]) for i in range(3)]
    if roll > 3:
        raise Unavailable(f"Roll differs by {roll} counts. Check the mounting and gimbal reference.")
    windows = max(1, math.ceil(pan / MAX_PAN), math.ceil(tilt / MAX_TILT),
                  math.ceil((pan + tilt) / MAX_AXIS_DISTANCE))
    # Bound the overall uncommissioned route as well as each feedback interval.
    if windows > 4:
        raise Unavailable(f"Long recall exceeds four tracking windows (pan {pan}, tilt {tilt}). Frame closer.")
    return windows


class LiveRecall(PositionRun):
    kind = "direct"
    log_prefix = "direct_axis"
    maximum = 160.0
    zoom_class = DirectZoom

    def __init__(self, c, number):
        if (
            not c.armed
            or c.testing
            or c.active
            or c.held
            or c.interlock
            or c.store_wait
            or c.zoom_stop
        ):
            raise Unavailable("Release the controls and wait for the last operation to finish")
        rig = context(c)
        if not rig or not c.atem.ready or c.sony_seen is None or c.clock() - c.sony_seen > 1.25:
            raise Unavailable("Wait for the Sony controller and live position reports")
        shot = c.presets.shots.get(str(number))
        if not shot:
            raise Unavailable(f"Preset {number} is empty")
        profile = c.raven.profiles.status()
        if str(number) not in zoom_marks(c.presets, profile) or profile["wide"] >= profile["tele"]:
            raise Unavailable(
                "Check the lens and limits. Save this shot again on the current mounting"
            )
        if not shot.get("session") or (
            shot["session"] != rig["session"] and not getattr(c, "prior_ok", False)
        ):
            raise Unavailable(
                "Confirm the same gimbal reference when arming or save the shot again"
            )
        super().__init__(c, rig)
        self.number = number
        self.measure_clock = c.clock
        self.receipt = getattr(c.presets, "last_recall", None)
        self.start_pose = self.base
        try:
            self.target = pose_for(shot)
        except KeyError as exc:
            raise Unavailable("Incomplete preset. Store a new position") from exc
        if self.receipt is not None:
            self.receipt.update(origin=self.base, target=self.target)
        self.windows = recall_windows(self.base, self.target)
        self.checkpoint = self.base
        self.checkpoint_at = c.raven.link.axes.data[-1][0]
        self.step_limit = MAX_LEG_STEPS * self.windows
        self.zoom = None
        self.segments = self.leg = 0
        self.confirmed = False
        self.goal = "checking position"
        # Finer corrections use the short-pulse envelope.
        self.responses = {
            (i, sign): [tuple(sign * v if k == i else 0 for k in range(2)) for v in (4, 8)]
            for i in (0, 1)
            for sign in (-1, 1)
        }
        if problem := self.check(c):
            raise Unavailable(problem)
        c.raven.link.log("direct_start", number=number, origin=self.base, target=self.target, windows=self.windows)

    def finish(self, reason):
        if self.running and self.receipt is not None:
            self.receipt["seconds"] = round(max(0, self.measure_clock() - self.start), 3)
            if not self.passed:
                self.receipt["error"] = str(reason)[:384]
        super().finish(reason)

    def preset(self, c, action, n, selected):
        if selected and (action == "speed" or (n == self.number and action == "recall")):
            return
        if selected and action == "recall":
            # A second shot cancels the current move. It must be requested
            # again once settled. Never queue a change of direction.
            reason = f"Preset {self.number} cancelled. Wait for steady readings and select again."
            self.finish(reason)
            Coordinator.stop(c, reason=reason)
            c.presets.message = reason
            c.last_motion = c.clock()
            raise Unavailable(reason)
        c.disarm("Another preset interrupted recall. Select it again when ready")
        raise Unavailable(c.reason)

    def check(self, c):
        issue = super().check(c) or (self.zoom.check(c) if self.zoom else None)
        if issue or self.windows == 1:
            return issue
        link = c.raven.link
        stamp, axes = link.axes.data[-1]
        if stamp < self.checkpoint_at:
            return "Out-of-order feedback during long recall"
        if stamp > self.checkpoint_at:
            # Each new observation must be within the existing short-move
            # envelope. Never advance from elapsed time or commanded position.
            pose = (*axes, link.zoom_raw)
            if abs(pose[2] - self.base[2]) > 3:
                return "Roll changed during long recall"
            if not reachable(self.checkpoint, pose):
                return "Position jumped between recall readings"
            if any(abs(self.target[i] - pose[i]) > abs(self.target[i] - self.checkpoint[i]) + 6
                   for i in (0, 1)):
                return "Position moved away from the requested preset"
            self.checkpoint, self.checkpoint_at = pose, stamp
        return None

    def pulse_axis(self, c, pose, direction):
        # At level 56 the two observed durations moved 4–7 and 8–14
        # raw counts. Reserve a margin for the longer pulse.
        axis = direction[1]
        far = abs(self.target[axis] - pose[axis]) >= 18
        self.duration = PULSE if far else ShortAxes.duration
        self.axis_span = 16 if far else 12
        super().pulse_axis(c, pose, direction)

    def evaluate(self, c, pose):
        delta, _, travel = self.measure(c, pose, self.direction)
        self.index += 1
        self.leg += 1
        name, axis, _ = self.direction
        if not 2 <= travel <= self.axis_span - 2 or abs(delta[1 - axis]) > 3:
            c.disarm(f"Unexpected {name} response. Check the gimbal")
        elif abs(self.target[axis] - pose[axis]) >= abs(self.target[axis] - self.before[axis]):
            c.disarm(f"{name.title()} did not get closer to the shot")
        else:
            self.state = "ready"

    def advance(self, c):
        if problem := self.check(c):
            c.disarm(problem)
            return
        if self.zoom:
            self.zoom.advance(c)
            if self.running and self.zoom.state == "complete":
                self.after = (*self.after[:3], self.zoom.results[0]["measured"])
                self.zoom = None
                self.state = "ready"
                self.ended = c.clock()
            return
        if self.state == "settling":
            # Use the first fresh post-brake report to check progress in
            # transit. Never infer arrival from pulse count or elapsed time.
            now = c.clock()
            link = c.raven.link
            stamp, axes = link.axes.data[-1]
            if now - self.ended > 5.8:
                c.disarm("No fresh position after stop")
            elif stamp > self.ended + SETTLE and now - stamp <= 0.45 and link.stationary_zoom():
                self.evaluate(c, (*axes, link.zoom_raw))
            return
        if self.state == "ready" and not within(self.after[:2], self.target[:2]):
            # No intermediate 3-report rest between coarse/fine steps.
            # Check the actual path before every new burst.
            now = c.clock()
            link = c.raven.link
            stamp, axes = link.axes.data[-1]
            if now - self.ended > 5.8:
                c.disarm("No fresh position before next step")
            elif not within(axes, self.after[:3]):
                c.disarm("Position changed after braking")
            elif (
                self.confirmed
                and self.until - now >= 0.51
                and now - stamp <= 0.90
                and fresh_window(link, now)
                and link.stationary_zoom()
            ):
                self.begin(c, (*axes, link.zoom_raw))
            return
        if self.state == "picture":
            pose = resting(c)
            if (
                not pose
                or c.active
                or not within(pose[:3], self.target[:3])
                or abs(pose[3] - self.target[3]) > TOLERANCE
            ):
                c.disarm("Final position could not be verified")
                return
            c.raven.link.log("direct_complete", number=self.number, measured=pose)
            if self.receipt is not None:
                self.receipt["measured"] = pose
            self.passed = True
            c.presets.message = c.reason = f"Preset {self.number} reached · position verified"
            self.finish(c.reason)
            c.owner = None
            return
        super().advance(c)


class SmoothRecall(LiveRecall):
    """One coordinated glide, then an independent check of the measured endpoint."""

    # Rounded single-mount response from a settled, recorded diagonal.
    # These gains predict braking only. They never establish arrival.
    gain = (0.483, 0.489)
    lag = (0.642, 0.674)
    peak = 56
    rate = 580  # Leave headroom below 32 raw units per 50 ms.
    trimming = False

    def __init__(self, c, number):
        super().__init__(c, number)
        if c.presets.transitions.error:
            raise Unavailable("Check the saved transition times before smooth recall")
        delta = tuple(self.target[i] - self.base[i] for i in (0, 1, 3))
        self.delta = tuple(d if abs(d) > tol else 0 for d, tol in zip(delta, (3, 3, TOLERANCE)))
        pan, tilt, zoom = self.delta
        travel = max(math.hypot(pan / self.gain[0], tilt / self.gain[1]) / (self.peak - 2),
                     abs(zoom) / self.rate)
        minimum = Curve.fit(travel, 0.56)
        desired = c.presets.transitions.values.get(str(number))
        duration = max(minimum.duration, desired or 0) if travel else 0
        edge = min(1.25, minimum.ramp * duration / minimum.duration) if travel else 0
        self.curve = Curve(duration, edge)
        phase = Phase(0, self.curve)
        self.move = Transition(self.delta, phase, phase, duration, self.peak, desired, minimum.duration)
        self.sweep = Sweep(self.move, self.gain, self.lag, windows=self.windows) if pan or tilt else None
        self.goal = "waiting for fresh readings"
        self.last_sample = None
        self.pulse_at = None
        self.trimmed = set()

    def window(self, link, pose):
        if self.trimming or not hasattr(self, "delta"):
            return super().window(link, pose)
        for i, actual in enumerate((*pose[:2], link.zoom_raw)):
            idx = (0, 1, 3)[i]
            lo, hi = sorted((self.base[idx], self.target[idx]))
            if not lo - 6 <= actual <= hi + 6:
                return "Outside the preset path"
            if not self.delta[i] and abs(actual - self.base[idx]) > (3 if i < 2 else TOLERANCE):
                return "Uncommanded movement during recall"
        return None

    def begin(self, c, pose):
        if self.trimming:
            return super().begin(c, pose)
        if not within(self.base, pose):
            c.disarm("Position changed before smooth recall")
            return
        r, now = c.raven, c.clock()
        self.state = "glide"
        self.sent = now
        self.last_sample = r.link.axes.data[-1][0]
        self.goal = f"moving · {self.curve.duration:.1f} s"
        if self.move.limited:
            self.goal += " · speed limited"
        c.reason = f"Preset {self.number} · {self.goal}"
        r.link.log("glide_begin", number=self.number, delta=self.delta,
                   duration=self.curve.duration, requested=self.move.requested_seconds)
        if not any(self.delta):
            self.state = "picture"
            return
        try:
            c.owner = "direct"
            if self.sweep:
                c.active["pan_tilt"] = Jog(now + self.curve.duration, (0, 0))
                self.drive(c, now)
            if self.delta[2]:
                speed = math.copysign(1, self.delta[2])
                self.segments = 1
                self.zoom_end = now + self.curve.duration + 1.0
                c.active["zoom"] = Jog(self.zoom_end, (speed,))
                r.next_zoom_mark = self.target[3]
                r.zoom_schedule = (now, self.curve)
                r.send("zoom", (speed,), deadline=min(self.until, self.zoom_end))
                r.zoom_feedback_hold = True
                r.zoom_deadline = min(self.until, self.zoom_end)
        except Exception:
            c.disarm("Smooth recall could not start")
            raise
        finally:
            r.next_zoom_mark = None

    def drive(self, c, now):
        r = c.raven
        stamp, axes = r.link.axes.data[-1]
        report = None
        if stamp > self.last_sample and stamp > self.sent:
            self.last_sample = stamp
            report = Feedback(stamp - self.sent, tuple(axes[i] - self.base[i] for i in (0, 1)))
        command = self.sweep.step(now - self.sent, report)
        if self.windows > 1:
            # Bound the planned lead over the latest measured checkpoint, too.
            # A stopped or missing sensor must never credit the next interval.
            fraction = self.curve.fraction(now - self.sent + STICK_TICK)
            next_point = tuple(self.base[i] + round(self.delta[i] * fraction)
                               for i in (0, 1)) + (self.base[2], self.base[3])
            if not reachable(self.checkpoint, next_point):
                c.disarm("Position feedback fell behind the recall path")
                return
        if self.sweep.fault:
            c.disarm(self.sweep.fault)
            return
        if self.sweep.ended:
            Coordinator.stop(c, "pan_tilt", "Smooth move braking")
            return
        self.pulse_at = now
        values = tuple(v / SONY_AXIS_MAX for v in command)
        c.active["pan_tilt"].command = values
        # Send only at the stick cadence. The expiry blocks any later
        # transport pulse until the next supervised tick.
        r.send("pan_tilt", values, deadline=min(self.until, now + 0.066, self.sent + self.curve.duration))

    def brake(self, c, now):
        if self.trimming:
            return super().brake(c, now)
        if self.state != "glide":
            return
        r = c.raven
        if reason := self.check(c):
            c.disarm(reason)
            return
        if now - r.link.last_in > 0.2 or r.link.tx_gap_until is not None:
            c.disarm("Delayed traffic during smooth recall")
            return
        if "pan_tilt" in c.active:
            if now >= self.sent + self.curve.duration:
                Coordinator.stop(c, "pan_tilt", "Checking preset")
                if now - self.sent > self.curve.duration + 0.055:
                    c.disarm("Late neutral during smooth recall")
                    return
            elif now - self.pulse_at >= STICK_TICK:
                self.drive(c, now)
                if not self.running:
                    return
        if "zoom" in c.active:
            if r.zoom_direction is None:
                if r.zoom_target != self.target[3] or r.zoom_pause != "Preset zoom target sent":
                    c.disarm(r.zoom_pause or "Zoom stopped before preset")
                    return
                Coordinator.stop(c, "zoom", "Checking zoom")
            elif now >= self.zoom_end:
                c.disarm("Zoom did not keep up with recall")
                return
            else:
                r.zoom_deadline = min(self.until, self.zoom_end)
                command = self.delta[2] * self.curve.speed(now - self.sent) / 640
                c.active["zoom"].command = (command,)
        if not c.active:
            self.ended = c.last_motion = now
            self.state = "verify"
            self.goal = "checking final readings"
            if self.receipt is not None:
                self.receipt["glide_seconds"] = round(now - self.sent, 3)
            r.link.log("glide_braked", seconds=now - self.sent, number=self.number)

    def pulse_axis(self, c, pose, direction):
        # At most one measured fine correction per axis, only for undershoot.
        axis = direction[1]
        if axis in self.trimmed or abs(self.target[axis] - pose[axis]) > 9:
            c.disarm("Outside fine correction range. Check framing.")
            return
        self.trimmed.add(axis)
        super().pulse_axis(c, pose, direction)

    def advance(self, c):
        if self.trimming or self.state == "picture":
            return super().advance(c)
        if reason := self.check(c):
            c.disarm(reason)
            return
        now = c.clock()
        if self.state == "starting":
            if now - self.start > 4.0:
                c.disarm("No fresh readings for smooth recall")
                return
            if self.confirmed and self.until - now > 0.51 and fresh_window(c.raven.link, now):
                if pose := resting(c):
                    self.begin(c, pose)
        elif self.state == "verify":
            if now - self.ended > 5.8:
                c.disarm("No settled final readings")
                return
            pose = resting(c)
            if not pose or not c.raven.link.axes.sample(now, self.ended + SETTLE):
                return
            if abs(pose[3] - self.target[3]) > TOLERANCE or abs(pose[2] - self.target[2]) > 3:
                c.disarm("Preset verification failed. Check the lens and framing.")
                return
            self.after = pose
            if within(pose[:2], self.target[:2]):
                self.state = "picture"
            else:
                self.trimming = True
                self.state = "ready"
                self.goal = "fine correction"
