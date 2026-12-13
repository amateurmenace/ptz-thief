"""Single attended move to a saved frame using raw RavenEye feedback."""

from .adapters import Unavailable
from .control import Coordinator
from .axis_run import context, resting, PULSE, SETTLE, ShortAxes, fresh_window
from .visual_recall import PositionRun, Segment, reachable, pose_for, within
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
        self.start_pose = self.base
        try:
            self.target = pose_for(shot)
        except KeyError as exc:
            raise Unavailable("Incomplete preset. Store a new position") from exc
        if not reachable(self.base, self.target):
            raise Unavailable("Outside measured pan, tilt or roll range. Frame closer and retry")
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
        c.raven.link.log("direct_start", number=number, origin=self.base, target=self.target)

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
        return super().check(c) or (self.zoom.check(c) if self.zoom else None)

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
            self.passed = True
            c.presets.message = c.reason = f"Preset {self.number} reached · position verified"
            self.finish(c.reason)
            c.owner = None
            return
        super().advance(c)
