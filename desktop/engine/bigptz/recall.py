"""Operator-started qualification of one pair of measured PTZ framings."""

import hashlib
import json
from datetime import datetime

from .adapters import Unavailable
from .axis_report import axis_checks
from .axis_run import (
    DIRECTIONS,
    RETURN,
    AxisRun,
    ShortAxes,
    context,
    displacement,
    resting,
)
from .recall_report import compare, next_step, response_table, round_trip
from .session_report import rows, zoom_checks
from .zoom_run import TOLERANCE, ZoomRun
from .zoom_run import plan as zoom_plan

MAX_STEPS = 20
DWELL = 5.0


def fingerprint(book):
    pair = [book.shots.get(k) for k in ("1", "2")]
    return hashlib.sha256(json.dumps(pair, sort_keys=True).encode()).hexdigest()


def qualify(book, profile, axes, zoom):
    summary = compare(book, profile, axes, zoom)
    if not summary["zoom_latest_test_matches_numbers"] or not axes["readings_passed"]:
        return None
    if axes["session"] != zoom["automatic_runs"][-1]["session"]:
        return None
    a, b = book.shots["1"], book.shots["2"]
    delta = (a["pan_raw"] - b["pan_raw"], a["tilt_raw"] - b["tilt_raw"])
    # Only the studied pair and direction of travel. No arbitrary coordinates.
    if not (
        -47 <= delta[0] < 0 and -94 <= delta[1] < 0 and 64 <= b["zoom_raw"] - a["zoom_raw"] <= 554
    ):
        return None
    if not all(type(s.get("roll_raw")) is int and abs(s["roll_raw"]) <= 3 for s in (a, b)):
        return None
    if axes["max_return_error_raw"] > 3 or axes["max_cross_raw"] > 2:
        return None
    if any(not 6 <= abs(s["motion"]) <= 11 for s in axes["steps"]):
        return None
    simulation = round_trip(delta, axes["steps"])
    if not simulation["complete"] or any(
        x["longest_path_steps"] > MAX_STEPS for x in simulation["legs"]
    ):
        return None
    return {
        "pair": fingerprint(book),
        "revision": profile["confirmed_at"],
        "lens": profile["lens"],
        "delta": delta,
        "responses": response_table(axes["steps"]),
        "session": axes["session"],
    }


def interrupted_zoom(events, proof):
    """Only a stopped outbound zoom, before any axis step, can be recognized."""
    start = None
    mark = None
    partial = None
    for row in events:
        event = row["event"]
        if event == "recall_start":
            start = row if row.get("pair") == proof["pair"] else None
            partial = mark = None
        elif event in ("recall_axis_motion", "recall_stop", "axis_test_motion"):
            start = partial = None
        elif event in ("jog_submitted", "zoom_target"):
            partial = None
            if event == "zoom_target":
                mark = row["target_raw"]
            elif row.get("channel") != "zoom":
                start = None
        elif event == "recall_end":
            partial = None
            if (
                start
                and start["session"] == row["session"]
                and row["reason"] == "Zoom feedback delayed"
                and not row["passed"]
                and row["steps"] == 0
                and row["stops"] == 0
                and type(mark) is int
                and len(start["base"]) == 4
                and all(type(v) is int for v in start["base"])
            ):
                partial = (*start["base"][:3], mark)
            start = None
    return partial


def interrupted_at_wide(events, proof):
    """Offer a new run only at the same stationary pose after a first-step abort."""
    start = wide = mark = None
    neutral = motion = False
    for row in events:
        k = row["event"]
        if k == "recall_start":
            start = (
                row if row.get("source") == "recall" and row.get("pair") == proof["pair"] else None
            )
            wide = mark = None
            neutral = motion = False
        elif k in ("jog_submitted", "zoom_target", "axis_test_motion"):
            mark = None
        elif start and row.get("session") == start["session"]:
            if (
                k in ("recall_zoom_result", "recall_zoom_verified")
                and abs(row["error"]) <= TOLERANCE
            ):
                wide = row["measured"]
            elif k == "recall_axis_motion":
                if motion or row["leg"] != 1 or row["direction"] != "down":
                    start = None
                motion = True
            elif k == "neutral_submitted" and motion:
                neutral = True
            elif k == "recall_end":
                if (
                    neutral
                    and wide is not None
                    and not row["passed"]
                    and row["steps"] == 0
                    and row["stops"] == 0
                    and row["reason"] == "Delayed traffic during test motion"
                    and len(start["base"]) == 4
                    and all(type(x) is int for x in start["base"])
                ):
                    mark = (*start["base"][:3], wide)
                start = None
    return mark


def short_proof(events, proof):
    """A failed long step invalidates that duration. Require a full fresh short test."""
    failures = [
        r
        for r in events
        if r["event"] == "recall_end" and r.get("reason", "").startswith("Step outside")
    ]
    if not failures:
        return proof
    last = failures[-1]
    after = [r for r in events if r["t"] > last["t"]]
    test = axis_checks(after, short=True)
    if (
        not test["readings_passed"]
        or test["max_return_error_raw"] > 3
        or test["max_cross_raw"] > 2
        or any(not 4 <= abs(r["motion"]) <= 8 for r in test["steps"])
    ):
        return None
    if not round_trip(proof["delta"], test["steps"])["complete"]:
        return None
    proof = {
        **proof,
        "short": True,
        "responses": response_table(test["steps"]),
        "session": test["session"],
    }
    # Only a new operator-started test, after the previous measured stop.
    previous = [r for r in events if r["session"] == last["session"] and r["t"] < last["t"]]
    start = next((r for r in reversed(previous) if r["event"] == "recall_start"), None)
    step = next((r for r in reversed(previous) if r["event"] == "recall_axis_result"), None)
    if (
        start
        and step
        and start["pair"] == proof["pair"]
        and last["steps"] == 1
        and last["stops"] == 0
        and start["t"] < step["t"]
        and step["direction"] == "down"
        and step["cross"] == 0
        and -14 <= step["motion"] < 0
        and step["from_raw"] == start["base"]
        and step["to_raw"][1] - step["from_raw"][1] == step["motion"]
        and all(type(v) is int for v in step["to_raw"])
        and not any(
            r["event"] in ("recall_start", "zoom_target", "axis_test_motion") for r in after
        )
    ):
        proof["offset_start"] = step["to_raw"]
        proof["tilt_origin"] = step["from_raw"][1]
    return proof


def offset_start(c, pose):
    proof = c.recall_proof
    if not proof or not pose or not (prior := proof.get("offset_start")):
        return False
    return (
        abs(pose[0] - prior[0]) <= RETURN
        and abs(pose[1] - prior[1]) <= 3
        and abs(pose[2] - prior[2]) <= 3
        and abs(pose[3] - prior[3]) <= TOLERANCE
        and abs(pose[3] - c.presets.shots["1"]["zoom_raw"]) <= TOLERANCE
        and abs(proof["tilt_origin"] - c.presets.shots["2"]["tilt_raw"]) <= RETURN
    )


def journal_proof(book, profile):
    """Load only measured step sizes. No recorded pose is used as a live origin."""
    try:
        since = max(
            datetime.fromisoformat(x).timestamp()
            for x in (profile["confirmed_at"], book.shots["1"]["saved"], book.shots["2"]["saved"])
        )
        path = book.path.parent / "raveneye.jsonl"
        events = [r for r in rows(path) if r.get("event") == "established" or r["t"] >= since]
        axes = axis_checks(events)
        proof = qualify(book, profile, axes, zoom_checks(events))
        if proof:
            proof["partial"] = interrupted_zoom(events, proof) or interrupted_at_wide(events, proof)
        return short_proof(events, proof) if proof else None
    except (ValueError, TypeError, KeyError, IndexError, OSError, OverflowError):
        return None


def available(c):
    proof = c.recall_proof
    if not proof or not context(c) or fingerprint(c.presets) != proof["pair"]:
        return None
    profile = c.raven.profiles.status()
    if profile["confirmed_at"] != proof["revision"] or profile["lens"] != proof["lens"]:
        return None
    settings = zoom_plan(c)
    if not settings:
        return None
    return {**context(c), "pair": proof["pair"]}


def at_second(c, pose):
    b = c.presets.shots["2"]
    return (
        pose is not None
        and abs(pose[0] - b["pan_raw"]) <= 32
        and abs(pose[1] - b["tilt_raw"]) <= RETURN
        and abs(pose[2] - b["roll_raw"]) <= 3
        and abs(pose[3] - b["zoom_raw"]) <= TOLERANCE
    )


def partial_start(c, pose):
    if offset_start(c, pose):
        return True
    if not pose or not c.recall_proof or not (last := c.recall_proof.get("partial")):
        return False
    a, b = c.presets.shots["1"], c.presets.shots["2"]
    return (
        at_second(c, (*pose[:3], b["zoom_raw"]))
        # Compare operator-confirmed frames with the same tolerance as
        # the return check. Require unchanged tilt and roll after a short
        # interrupted downward pulse. Pan can vary at rest across sessions.
        and abs(pose[0] - last[0]) <= (RETURN if abs(last[3] - a["zoom_raw"]) <= TOLERANCE else 3)
        and abs(pose[1] - last[1]) <= 2
        and abs(pose[2] - last[2]) <= 3
        and abs(pose[3] - last[3]) <= TOLERANCE
        and (
            abs(a["zoom_raw"] - pose[3]) <= TOLERANCE
            or a["zoom_raw"] + 16 <= pose[3] < b["zoom_raw"] - TOLERANCE
        )
    )


class LensLeg(ZoomRun):
    """Exactly one existing bounded zoom leg, with a separate journal namespace."""

    log_prefix = "recall_zoom"

    def feedback_delayed(self, c, now):
        from .link import ZOOM_REPORT_TIMEOUT

        return now - c.raven.link.last_zoom >= ZOOM_REPORT_TIMEOUT

    def on_result(self, c, result):
        if abs(result["error"]) > TOLERANCE:
            c.disarm("Zoom missed the preset")
            return
        self.state = "complete"
        self.running = False


class RecallRun(AxisRun):
    kind = "recall"
    log_prefix = "recall_axis"
    maximum = 150.0

    def __init__(self, c, expected):
        if not expected or available(c) != expected:
            raise Unavailable("Shot pair, lens or session changed")
        super().__init__(c, context(c))
        if not at_second(c, self.base) and not partial_start(c, self.base):
            raise Unavailable("Check the picture and start from framing 2")
        self.plan = expected
        self.proof = c.recall_proof
        self.max_steps = MAX_STEPS
        if self.proof.get("short"):
            self.duration = ShortAxes.duration
            self.max_steps = 32
            self.maximum = 260.0 if self.kind == "recall" else 300.0
        a, b = c.presets.shots["1"], c.presets.shots["2"]
        dp, dt = self.proof["delta"]
        p, t, _, _ = self.base
        if offset_start(c, self.base):
            t = self.proof["tilt_origin"]
        self.targets = {1: (p + dp, t + dt, a["zoom_raw"]), 2: (p, t, b["zoom_raw"])}
        if not all(
            -32768 + RETURN <= x <= 32767 - RETURN for v in self.targets.values() for x in v[:2]
        ):
            raise Unavailable("Position near signed boundary")
        self.number = 1
        self.goal = "wide"
        self.leg_steps = 0
        self.zoom = None
        self.zoom_done = False
        self.stops = []
        self.dwell = None
        self.direction = None
        self.last_zoom = self.base[3]

    def window(self, link, pose):
        low, high = self.targets[1], self.targets[2]
        if any(not low[i] - RETURN <= pose[i] <= high[i] + RETURN for i in (0, 1)):
            return "Position outside the two-shot test area"
        if not low[2] - TOLERANCE <= link.zoom_raw <= high[2] + TOLERANCE:
            return "Zoom outside the two tested marks"
        if not self.zoom and abs(link.zoom_raw - self.last_zoom) > 3:
            return "Unexpected zoom movement"
        if self.state in ("moving", "settling"):
            axis = self.direction[1]
            if (
                abs(pose[axis] - self.before[axis]) > 14
                or abs(pose[1 - axis] - self.before[1 - axis]) > 3
            ):
                return "Unexpected change during a preset step"
        if self.zoom and max(abs(pose[i] - self.after[i]) for i in (0, 1)) > 3:
            return "Pan or tilt changed while zooming"
        return None

    def check(self, c):
        if reason := super().check(c):
            return reason
        if self.proof is not c.recall_proof or available(c) != self.plan:
            return "Shot pair or lens changed"
        if self.zoom:
            return self.zoom.check(c)
        return None

    def keepalive(self, c, key):
        super().keepalive(c, key)
        if self.zoom:
            self.zoom.until = self.until
            if self.zoom.state == "moving":
                c.raven.zoom_deadline = min(self.until, c.active["zoom"].deadline)

    def start_zoom(self, c, pose):
        self.zoom = LensLeg(c, zoom_plan(c), single_target=self.targets[self.number][2])
        self.zoom.until = self.until
        if self.zoom.goal != self.targets[self.number][2]:
            c.disarm("Zoom direction did not match the next shot")
            return
        self.goal = "wide" if self.number == 1 else "tele"
        self.state = "zoom"
        self.after = pose
        self.zoom.begin_leg(c)
        if self.running and c.raven.zoom_mark == self.zoom.goal:
            c.raven.zoom_feedback_hold = True

    def advance(self, c):
        if issue := self.check(c):
            c.disarm(issue)
            return
        if self.zoom:
            self.zoom.advance(c)
            if not self.running or self.zoom.state != "complete":
                return
            self.last_zoom = self.zoom.results[0]["measured"]
            self.after = (*self.after[:3], self.last_zoom)
            self.ended = self.zoom.ended
            self.zoom = None
            self.zoom_done = True
            self.state = "ready"
        if self.state == "dwell":
            if c.clock() < self.dwell:
                return
            self.number = 2
            self.zoom_done = False
            self.leg_steps = 0
            self.state = "ready"
            self.ended = c.clock()
        super().advance(c)

    def begin(self, c, pose):
        # Widen before leaving 2 and tighten only after returning to its axes.
        if self.number == 1 and not self.zoom_done:
            c.raven.link.log(
                "recall_start",
                source=self.kind,
                base=self.base,
                targets=self.targets,
                pair=self.plan["pair"],
                evidence_session=self.proof["session"],
            )
            wide = self.targets[1][2]
            if abs(wide - pose[3]) <= TOLERANCE:
                self.zoom_done = True
                self.state = "ready"
                c.raven.link.log(
                    "recall_zoom_verified", target=wide, measured=pose[3], error=pose[3] - wide
                )
            else:
                self.start_zoom(c, pose)
            return
        goal = self.targets[self.number]
        start = self.targets[3 - self.number]
        if max(abs(pose[i] - goal[i]) for i in (0, 1)) <= RETURN:
            if not self.zoom_done:
                self.start_zoom(c, pose)
                return
            self.arrived(c, pose)
            return
        if self.number == 2 and self.zoom_done:
            c.disarm("Position shifted while tightening the shot")
            return
        step = next_step(pose[:2], start[:2], goal[:2], self.proof["responses"])
        if step is None or self.leg_steps >= self.max_steps:
            c.disarm("No measured step fits the remaining distance")
            return
        axis, sign, _ = step
        self.direction = next(d for d in DIRECTIONS[:4] if d[1:] == (axis, sign))
        self.pulse_axis(c, pose, self.direction)

    def evaluate(self, c, pose):
        delta, _, travel = self.measure(c, pose, self.direction)
        self.index += 1
        self.leg_steps += 1
        _, axis, sign = self.direction
        samples = [abs(v[axis]) for v in self.proof["responses"][axis, sign]]
        if not min(samples) - 2 <= travel <= max(samples) + 2 or abs(delta[1 - axis]) > 3:
            c.disarm("Step outside measured response. Check the rig")
            return
        goal = self.targets[self.number]
        if abs(goal[axis] - pose[axis]) >= abs(goal[axis] - self.before[axis]):
            c.disarm("Step did not reduce the remaining distance")
            return
        self.state = "ready"

    def arrived(self, c, pose):
        target = self.targets[self.number]
        error = displacement(target, (pose[0], pose[1], pose[3]))
        if max(map(abs, error[:2])) > RETURN or abs(error[2]) > TOLERANCE:
            c.disarm("Shot outside tolerance")
            return
        stop = {
            "number": self.number,
            "target": target,
            "measured": pose,
            "error": error,
            "steps": self.leg_steps,
            "elapsed_s": round(c.clock() - self.start, 2),
        }
        self.stops.append(stop)
        self.after = pose
        c.raven.link.log("recall_stop", **stop)
        if self.number == 2:
            self.passed = True
            c.disarm("Both stops measured. Compare the picture with your starting shot.")
        else:
            self.state = "dwell"
            self.dwell = c.clock() + DWELL

    def status(self):
        return {
            "running": self.running,
            "sony": self.kind == "sony_recall",
            "passed": self.passed,
            "reason": self.reason,
            "state": self.state,
            "direction": self.goal,
            "number": self.number,
            "origin": self.base,
            "target": self.targets[self.number],
            "steps": self.index,
            "stops": list(self.stops),
            "last_settled": self.after,
            "zoom_state": self.zoom.state if self.zoom and self.running else None,
        }


def sony_ready(c):
    prior = c.reports.get("recall")
    if (
        c.armed
        or c.run is not prior
        or not prior
        or prior.kind != "recall"
        or not prior.passed
        or getattr(prior, "stop_generation", None) != c.generation
        or c.clock() - prior.finished_at > 180
        or available(c) != prior.plan
    ):
        return False
    pose = resting(c)
    if not at_second(c, pose) or max(map(abs, displacement(prior.after, pose))) > 3:
        return False
    goal = prior.targets[2]
    return all(abs(goal[i] - pose[i]) <= RETURN for i in (0, 1))


class SonyRecall(RecallRun):
    """Two supervised Sony RECALL gestures on the visually confirmed route."""

    kind = "sony_recall"
    maximum = 210.0

    def __init__(self, c, expected):
        if not sony_ready(c):
            raise Unavailable("Complete the round trip and check both shots first")
        super().__init__(c, expected)
        self.targets = c.run.targets.copy()
        self.leg_budget = 123 if self.proof.get("short") else 75
        self.state = "waiting"
        self.triggered = None

    def preset(self, c, action, number, selected):
        if selected and self.confirmed and not self.check(c):
            if action == "speed" and number == self.triggered:
                # Seen following RECALL. This is metadata and cannot change speed.
                return
            if (
                action == "recall"
                and self.state == "waiting"
                and self.number == number
                and self.until - c.clock() > 0.45
                and self.maximum - (c.clock() - self.start) >= self.leg_budget
            ):
                current = resting(c)
                if current and max(map(abs, displacement(self.after, current))) <= 3:
                    self.triggered = number
                    self.state = "ready"
                    self.ended = c.clock()
                    c.reason = f"Requested shot {number}"
                    return
        c.disarm("Unexpected preset or expired recall window")
        raise Unavailable(c.reason)

    def advance(self, c):
        if self.state == "waiting":
            if reason := self.check(c):
                c.disarm(reason)
            elif self.maximum - (c.clock() - self.start) < self.leg_budget:
                c.disarm("Sony recall window ended")
            return
        super().advance(c)

    def arrived(self, c, pose):
        super().arrived(c, pose)
        if self.running and self.state == "dwell":
            self.number = 2
            self.zoom_done = False
            self.leg_steps = 0
            self.state = "waiting"
            c.reason = "Shot 1 measured. Waiting for Sony RECALL 2"
