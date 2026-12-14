"""Supervised Camera 6 recall. Numeric feedback drives the rig. Video only accepts or vetoes."""

import queue
from collections import deque
from datetime import datetime

from .adapters import Unavailable
from .axis_report import axis_checks
from .axis_run import DIRECTIONS, ShortAxes, context, displacement, resting
from .framing import Comparison, Feed
from .recall import LensLeg, fingerprint
from .recall_report import response_table
from .return_evidence import return_steps
from .session_report import rows, zoom_checks
from .snapshots import path_for
from .snapshots import save as save_snapshot
from .zoom_run import TOLERANCE
from .zoom_stop import zoom_marks

# Raw telemetry only. No angular interpretation or wrapping at signed boundaries.
AXIS_ERROR = 3
MAX_PAN = 96
MAX_TILT = 100
MAX_AXIS_DISTANCE = 154
MAX_LEG_STEPS = 38
MAX_ZOOM_SEGMENT = 560


def within(a, b, limit=3):
    return max(map(abs, displacement(a, b))) <= limit


def pose_for(shot):
    return tuple(shot[k] for k in ("pan_raw", "tilt_raw", "roll_raw", "zoom_raw"))


def reachable(origin, goal):
    if not origin or not goal or len(goal) != 4 or not all(type(v) is int for v in goal):
        return False
    p, t, r, _ = map(abs, displacement(origin, goal))
    return (
        p <= MAX_PAN
        and t <= MAX_TILT
        and p + t <= MAX_AXIS_DISTANCE
        and r <= 3
        and all(abs(v) < 32750 for v in (*origin[:3], *goal[:3]))
    )


def measured_zoom(c):
    """Require earlier four-stop evidence for the current mounting before training."""
    try:
        profile = c.raven.profiles.status()
        since = datetime.fromisoformat(profile["confirmed_at"]).timestamp()
        attempts = zoom_checks(
            r
            for r in rows(c.presets.path.parent / "raveneye.jsonl")
            if r["t"] >= since or r["event"] == "established"
        )["automatic_runs"]
        last = attempts[-1]
        if last["pass"]:
            return sorted({r["target"] for r in last["results"]})
    except (KeyError, IndexError, ValueError, TypeError, OSError, OverflowError):
        pass
    return []


def qualified(steps):
    return len(steps) == 8 and all(
        4 <= abs(s["motion"]) <= 8
        and abs(s["cross"]) <= 2
        and 185 <= s["pulse_ms"] <= 240
        and (i % 2 == 0 or max(map(abs, s["offset"][:2])) <= 3)
        for i, s in enumerate(steps)
    )


def previous_steps(events, since):
    """Keep exact responses from the last two audited short checks on this mounting.

    Never use history to arm, predict travel or increase a tolerance. Only a
    complete jog/neutral/settle audit can corroborate a measured step.
    """
    attempts = deque(maxlen=4)
    previous = None
    for row in events:
        if row["t"] < since:
            continue
        if row["event"] == "short_axis_motion" and row.get("leg") == 1:
            attempts.append([previous, row])
        elif attempts and len(attempts[-1]) < 128:
            attempts[-1].append(row)
        previous = row
    confirmed = set()
    accepted = 0
    for attempt in reversed(attempts):
        report = axis_checks(attempt, short=True)
        steps = report["steps"]
        if report["readings_passed"] and qualified(steps):
            confirmed.update((s["direction"], s["motion"]) for s in steps)
            accepted += 1
            if accepted == 2:
                break
    return confirmed


class Pictures:
    def __init__(self, c, feed=None):
        self.rig = context(c)
        self.zoom_marks = measured_zoom(c)
        self.previous = set()
        self.repeated = set()
        self.history_pair = None
        try:
            since = datetime.fromisoformat(self.rig["revision"]).timestamp()
            events = list(rows(c.presets.path.parent / "raveneye.jsonl"))
            self.previous = previous_steps(events, since)
            self.history_pair = fingerprint(c.presets)
            self.repeated = return_steps(events, since, self.pair(c))
        except (KeyError, ValueError, TypeError, OSError, OverflowError, IndexError):
            pass  # Missing or incomplete evidence cannot extend the live check.
        self.feed = feed or Feed()
        self.shots = {}
        self.pending = None
        self.message = "Waiting for Thunderbolt Out · Camera 6"
        self.invalid = False

    def ready(self, c):
        return self.feed.ready and self.rig == context(c) and self.rig is not None

    def close(self):
        self.feed.close()
        self.shots.clear()
        self.pending = None

    def measured_axes(self, c):
        r = c.reports.get("axes")
        if (
            not r
            or type(r) not in (ShortAxes, PairCheck)
            or not r.passed
            or r.rig != self.rig
            or self.invalid
            or not qualified(r.results)
        ):
            return None
        return response_table(r.results)

    def valid(self, c):
        marks = zoom_marks(c.presets, c.raven.profiles.status())
        return {
            n: p
            for n, (shot, p) in self.shots.items()
            if c.presets.shots.get(str(n)) == shot
            and str(n) in marks
            and abs(p[3] - marks[str(n)]) <= TOLERANCE
        }

    def pair(self, c):
        marks = zoom_marks(c.presets, c.raven.profiles.status())
        if not all(str(n) in marks for n in (1, 2)) or self.zoom_marks != [marks["1"], marks["2"]]:
            return None
        a, b = (c.presets.shots[str(n)] for n in (1, 2))
        if not a.get("session") or a["session"] != b.get("session"):
            return None
        try:
            x, y = pose_for(a), pose_for(b)
        except KeyError:
            return None
        if not reachable(x, y) or not (
            0 < y[0] - x[0] <= 47 and 0 < y[1] - x[1] <= 94 and 64 <= y[3] - x[3] <= 554
        ):
            return None
        return {1: x, 2: y}

    def stored(self, c, n, shot):
        self.shots.pop(n, None)
        self.pending = None
        if self.ready(c):
            self.pending = (Comparison(self.feed, n, True), shot, c.last_motion)
            self.message = f"Checking still picture for preset {n}"

    def thumbnail(self, c, n):
        if data := getattr(self.feed, "images", {}).get(n):
            try:
                save_snapshot(c.presets, n, data)
            except (ValueError, OSError):
                self.message = f"Could not save thumbnail for preset {n}"
                return False
        return True

    def update(self, c):
        if not self.pending:
            return
        check, shot, motion = self.pending
        try:
            if (
                not c.armed
                or c.testing
                or not self.ready(c)
                or motion != c.last_motion
                or not ((current := resting(c)) and within(current, pose_for(shot)))
            ):
                raise ValueError("Camera changed while saving the picture")
            result = check.advance()
            if not result:
                return
            if not result["matched"]:
                raise ValueError("Unstable or ambiguous picture")
            self.shots[check.number] = (shot.copy(), pose_for(shot))
            self.message = f"Preset {check.number} · picture ready in this session"
            self.thumbnail(c, check.number)
        except (ValueError, queue.Full) as e:
            self.message = f"Position only · {e}"
        self.pending = None
        c.presets.message = self.message

    def status(self, c):
        ready = self.ready(c)
        measured = bool(ready and self.measured_axes(c))
        pose = resting(c) if ready and not c.armed else None
        pair = self.pair(c) if ready else None
        plan = {**self.rig, "pair": fingerprint(c.presets)} if measured else None
        path = bool(pair and not self.pending and reachable(pose, pair[1]))
        prepare = (
            {**self.rig, "pair": fingerprint(c.presets), "origin": list(pose)} if path else None
        )
        saved = sorted(self.valid(c)) if ready else []
        return {
            "ready": ready,
            "closed": self.feed.done.is_set(),
            "reason": self.feed.problem
            or (
                "Camera 6 connected"
                if ready and self.message.startswith("Waiting for Thunderbolt")
                else self.message
            ),
            "measured": measured,
            "plan": plan,
            "train": path and measured,
            "prepare": prepare,
            "slots": saved,
            "pending": bool(self.pending),
            "destinations": pair,
            "source": pose,
        }


class PairCheck(ShortAxes):
    """One supervised sequence. No background restart or new lease at the handoff."""

    def __init__(self, c, expected):
        self.pic = c.pictures
        plan = self.pic.status(c)["prepare"] if self.pic else None
        if (
            not plan
            or not expected
            or not isinstance(expected.get("origin"), list)
            or len(expected["origin"]) != 4
            or not all(type(v) is int for v in expected["origin"])
            or not within(expected["origin"], plan["origin"])
            or {**expected, "origin": plan["origin"]} != plan
        ):
            raise Unavailable("Wait for a steady position and a clear route to both presets")
        super().__init__(c, context(c))
        self.expected = {k: v for k, v in plan.items() if k != "origin"}

    def check(self, c):
        if c.pictures is not self.pic or not self.pic.ready(c):
            return "Thunderbolt Out lost during short steps"
        if self.expected["pair"] != fingerprint(c.presets):
            return "Preset pair changed"
        return super().check(c)

    def status(self):
        return {**super().status(), "checking_pair": True}

    def complete_axes(self, c):
        if fault := self.check(c):
            c.disarm(fault)
            return
        if c.active or not qualified(self.results) or not self.confirmed or c.run is not self:
            self.passed = False
            c.disarm("Short steps outside preset limits")
            return
        self.passed = True
        self.pic.invalid = False
        try:
            test = VisualRun(c, self.expected, True)
        except (ValueError, Unavailable) as exc:
            self.passed = False
            c.disarm(str(exc))
            return
        # Preserve the original page's authority and absolute eight-minute limit.
        # A new heartbeat must arrive before any preset movement can start.
        test.key, test.until = self.key, self.until
        test.maximum = min(test.maximum, self.start + 480 - test.start)
        self.finish("Short steps passed")
        c.run = c.reports["visual"] = test
        c.expires = test.start + test.maximum
        c.reason = "Short steps passed. Checking presets 1 and 2"


class Segment(LensLeg):
    log_prefix = "visual_zoom"

    def __init__(self, c, pose, goal):
        count = (abs(goal - pose[3]) + MAX_ZOOM_SEGMENT - 1) // MAX_ZOOM_SEGMENT
        mark = pose[3] + round((goal - pose[3]) / count)
        self.rig = context(c)
        plan = dict(**self.rig, wide=min(mark, pose[3]), tele=max(mark, pose[3]))
        super().__init__(c, plan, single_target=mark)

    def valid_plan(self, c):
        p = c.raven.profiles.status()
        return (
            context(c) == self.rig
            and p["wide"] <= self.plan["wide"] < self.plan["tele"] <= p["tele"]
        )


class PositionRun(ShortAxes):
    """Bounded position legs shared by numeric recall and picture verification."""

    axis_span = 12
    step_limit = MAX_LEG_STEPS
    zoom_class = Segment

    def window(self, link, pose):
        if self.state == "waiting":
            return (
                None if within((*pose, link.zoom_raw), self.after) else "Camera moved while waiting"
            )
        for i in (0, 1):
            lo, hi = sorted([self.start_pose[i], self.target[i]])
            if not lo - 6 <= pose[i] <= hi + 6:
                return "Outside the preset path"
        if not self.zoom and abs(link.zoom_raw - self.after[3]) > 3:
            return "Unexpected zoom motion"
        if self.zoom:
            if not within(pose, self.after[:3]):
                return "Position changed while zooming"
            if not self.zoom.plan["wide"] - 6 <= link.zoom_raw <= self.zoom.plan["tele"] + 6:
                return "Zoom outside the active segment"
        if self.state in ("moving", "settling"):
            axis = self.direction[1]
            if (
                abs(pose[axis] - self.before[axis]) > self.axis_span
                or abs(pose[1 - axis] - self.before[1 - axis]) > 3
            ):
                return "Unexpected axis movement"
        return None

    def keepalive(self, c, key):
        super().keepalive(c, key)
        if self.zoom:
            self.zoom.until = self.until
            if self.zoom.state == "moving":
                c.raven.zoom_deadline = min(self.until, c.active["zoom"].deadline)

    def begin(self, c, pose):
        # Widen first, tighten last. Every segment has its own feedback check.
        delta = displacement(pose, self.target)
        axis = max((0, 1), key=lambda i: abs(delta[i]))
        axes_done = abs(delta[axis]) <= AXIS_ERROR
        if delta[3] < -TOLERANCE or (axes_done and delta[3] > TOLERANCE):
            if self.segments >= 8:
                c.disarm("Zoom segment limit")
                return
            self.segments += 1
            self.zoom = self.zoom_class(c, pose, self.target[3])
            self.zoom.until = self.until
            self.state = "zoom"
            self.goal = "wide" if delta[3] < 0 else "tele"
            self.after = pose
            self.zoom.begin_leg(c)
            if self.running and c.raven.zoom_mark == self.zoom.goal:
                c.raven.zoom_feedback_hold = True
            return
        if axes_done:
            self.state = "picture"
            self.after = pose
            self.ended = c.clock()
            self.goal = "picture"
            return
        sign = 1 if delta[axis] > 0 else -1
        predicted = [abs(delta[axis] - v[axis]) for v in self.responses[axis, sign]]
        if (
            self.leg >= self.step_limit
            or sign * (self.target[axis] - self.start_pose[axis]) <= 0
            or max(predicted) > abs(delta[axis])
        ):
            c.disarm("No measured short step fits the remaining distance")
            return
        self.direction = next(d for d in DIRECTIONS[:4] if d[1:] == (axis, sign))
        self.pulse_axis(c, pose, self.direction)


class VisualRun(PositionRun):
    kind = "visual"
    log_prefix = "visual_axis"

    def __init__(self, c, expected, train):
        pic = c.pictures
        if not pic or not pic.ready(c) or pic.pending:
            raise Unavailable("Connect Thunderbolt Out to Camera 6 first")
        state = pic.status(c)
        targets = pic.pair(c) if train else pic.valid(c)
        if (
            not expected
            or expected != state["plan"]
            or not targets
            or (train and not reachable(resting(c), targets[1]))
        ):
            raise Unavailable("Check short steps, shot references and lens")
        super().__init__(c, context(c))
        self.maximum = 455 if train else 300
        self.pic = pic
        self.book = c.presets.shots.copy()
        self.train = train
        self.targets = targets
        self.route = [1, 2, 1, 2] if train else []
        self.responses = pic.measured_axes(c)
        self.corroborated = pic.previous.copy()
        if train and expected["pair"] == pic.history_pair:
            self.corroborated.update(pic.repeated)
        self.state = "waiting"
        self.number = None
        self.direction = self.zoom = self.comparison = None
        self.stops = []
        self.refs = {}
        self.leg = self.segments = 0
        self.goal = "idle"
        self.begin_logged = False
        self.outcome = None
        if train:
            # Previously learned references cannot survive an attempted replacement.
            for n in (1, 2):
                pic.shots.pop(n, None)

    def start_leg(self, c, number, pose):
        if number not in self.targets or not reachable(pose, self.targets[number]):
            raise Unavailable("Preset is missing or outside the supervised range")
        self.number = number
        self.start_pose = pose
        self.target = self.targets[number]
        self.leg = self.segments = 0
        self.state = "ready"
        self.ended = c.clock()
        self.goal = "position"
        c.reason = f"Recalling preset {number}"
        c.raven.link.log("visual_leg", number=number, origin=pose, target=self.target)

    def preset(self, c, action, n, selected):
        if not self.train and selected and self.confirmed and not self.check(c):
            if action == "speed" and n == self.number:
                return
            pose = resting(c)
            if (
                action == "recall"
                and self.state == "waiting"
                and pose
                and within(self.after, pose)
                and self.until - c.clock() > 0.40
                and self.start + self.maximum - c.clock() > 155
            ):
                try:
                    self.start_leg(c, n, pose)
                    return
                except Unavailable as e:
                    c.disarm(str(e))
                    raise
        c.disarm("Unexpected Sony input or expired recall window")
        raise Unavailable(c.reason)

    def check(self, c):
        if not self.pic.ready(c) or self.pic is not c.pictures:
            return "Thunderbolt Out lost or session changed"
        if self.book != c.presets.shots:
            return "Preset book changed"
        return super().check(c) or (self.zoom.check(c) if self.zoom else None)

    def evaluate(self, c, pose):
        delta, _, travel = self.measure(c, pose, self.direction)
        self.index += 1
        self.leg += 1
        name, axis, sign = self.direction
        samples = [abs(v[axis]) for v in self.responses[axis, sign]]
        current = max(2, min(samples) - 2) <= travel <= min(10, max(samples) + 2)
        previous = (name, delta[axis]) in self.corroborated and abs(delta[1 - axis]) <= 2
        if abs(self.target[axis] - pose[axis]) >= abs(self.target[axis] - self.before[axis]):
            problem = f"{name.title()} step did not get closer to preset {self.number}"
        elif abs(delta[1 - axis]) > 3 or not (current or (4 <= travel <= 8 and previous)):
            problem = f"{name.title()} step outside verified response ({travel} raw counts)"
        else:
            self.state = "ready"
            return
        self.pic.invalid = True
        c.disarm(problem)

    def inspect(self, c):
        if c.clock() - self.ended > 5:
            raise ValueError("Picture did not settle")
        pose = resting(c)
        if not pose or not within(pose, self.after):
            raise ValueError("Position changed during picture verification")
        if c.clock() - self.ended < 0.55:
            return
        error = displacement(self.target, pose)
        if max(map(abs, error[:3])) > AXIS_ERROR or abs(error[3]) > TOLERANCE:
            raise ValueError("Position outside verification tolerance")
        n = self.number
        learn = self.train and n not in self.refs
        if not self.comparison:
            self.comparison = Comparison(
                self.pic.feed, n, learn, different_from=1 if learn and n == 2 else None
            )
        result = self.comparison.advance()
        if not result:
            return
        self.comparison = None
        stop = {
            **result,
            "pose": pose,
            "error": error,
            "steps": self.leg,
            "elapsed_s": round(c.clock() - self.start, 2),
        }
        self.stops.append(stop)
        c.raven.link.log("visual_stop", **stop)
        if not result["matched"]:
            raise ValueError(f"Preset {n} picture mismatch or ambiguous frame")
        self.after = pose
        if learn:
            self.refs[n] = (self.book[str(n)].copy(), pose)
            self.targets[n] = pose
        elif self.train and not path_for(c.presets, n).exists():
            # Persist this independently matched thumbnail even if the next
            # return fails. Enabling motion still requires both returns.
            self.pic.thumbnail(c, n)
        if self.train and not self.route:
            self.pic.shots.update(self.refs)
            self.passed = True
            c.disarm("Both returns matched Camera 6 · Sony recall ready")
        else:
            self.state = "waiting"
            self.goal = "idle"
            c.reason = f"Preset {n} picture matched" if not learn else f"Captured reference {n}"

    def advance(self, c):
        try:
            if problem := self.check(c):
                c.disarm(problem)
                return
            if self.state == "waiting":
                if (
                    not self.confirmed
                    or self.until - c.clock() < 0.52
                    or c.clock() - self.start < 0.6
                ):
                    return
                if not self.begin_logged:
                    c.raven.link.log(
                        "visual_start",
                        origin=self.base,
                        training=self.train,
                        targets=self.targets.copy(),
                    )
                    self.begin_logged = True
                if self.train:
                    pose = resting(c)
                    if pose and within(pose, self.after):
                        self.start_leg(c, self.route.pop(0), pose)
                elif self.start + self.maximum - c.clock() < 155:
                    self.passed = bool(self.stops)
                    c.disarm("Sony recall window ended")
                return
            if self.state == "picture":
                self.inspect(c)
                return
            if self.zoom:
                self.zoom.advance(c)
                if not self.running or self.zoom.state != "complete":
                    return
                self.after = (*self.after[:3], self.zoom.results[0]["measured"])
                self.zoom = None
                self.state = "ready"
                self.ended = c.clock()
                return
            super().advance(c)
        except (ValueError, queue.Full, Unavailable) as exc:
            c.disarm(str(exc) or "Unable to verify Camera 6")

    def status(self):
        return {
            "running": self.running,
            "passed": self.passed,
            "reason": self.reason,
            "state": self.state,
            "number": self.number,
            "train": self.train,
            "steps": self.index,
            "direction": self.goal,
            "stops": self.stops.copy(),
            "measured": self.after,
            "remaining": self.route.copy(),
        }
