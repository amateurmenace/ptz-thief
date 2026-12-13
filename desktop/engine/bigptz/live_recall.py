"""Single attended move to a saved frame using raw RavenEye feedback."""

from .adapters import Unavailable
from .axis_run import context, resting
from .visual_recall import PositionRun, reachable, pose_for, within
from .zoom_run import TOLERANCE
from .zoom_stop import zoom_marks


class LiveRecall(PositionRun):
    kind = "direct"
    log_prefix = "direct_axis"
    maximum = 160.0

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
        # Use the full short-pulse envelope, never an invented angle or a timed drive.
        self.responses = {
            (i, sign): [tuple(sign * v if k == i else 0 for k in range(2)) for v in (4, 8)]
            for i in (0, 1)
            for sign in (-1, 1)
        }
        if problem := self.check(c):
            raise Unavailable(problem)
        c.raven.link.log("direct_start", number=number, origin=self.base, target=self.target)

    def preset(self, c, action, n, selected):
        if selected and n == self.number and action in ("recall", "speed"):
            return
        c.disarm("Another preset interrupted recall. Select it again when ready")
        raise Unavailable(c.reason)

    def check(self, c):
        return super().check(c) or (self.zoom.check(c) if self.zoom else None)

    def evaluate(self, c, pose):
        delta, _, travel = self.measure(c, pose, self.direction)
        self.index += 1
        self.leg += 1
        name, axis, _ = self.direction
        if not 2 <= travel <= 10 or abs(delta[1 - axis]) > 3:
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
