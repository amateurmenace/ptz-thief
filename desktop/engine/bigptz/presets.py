"""Sony memory addresses and durable framing references. No actuator writes."""

import json
import os
import struct
import tempfile
from collections import deque
from datetime import UTC, datetime

from .adapters import Unavailable
from .transitions import TransitionTimes
from .zoom_stop import zoom_marks


def memory_command(body):
    """RM-IP500 displays 1..100, while the observed VISCA index starts at 0."""
    if (
        len(body) == 7
        and body[:4] == bytes.fromhex("8101043f")
        and body[6] == 255
        and body[4] in (0, 1, 2)
        and body[5] < 100
    ):
        return ("reset", "store", "recall")[body[4]], body[5] + 1, None
    if (
        len(body) == 8
        and body[:5] == bytes.fromhex("81017e010b")
        and body[7] == 255
        and body[5] < 100
        and 1 <= body[6] <= 24
    ):
        return "speed", body[5] + 1, body[6]
    return None


def raw_axes(body):
    """Only the observed 04/66 tag layout. No physical units inferred."""
    if len(body) != 31 or body[0] != 1:
        return None
    if any(
        body[1 + i * 3 : 3 + i * 3] != bytes((tag, 1))
        for i, tag in enumerate((6, 7, 8, 10, 11, 12))
    ):
        return None
    values = []
    for off, tag in ((19, 34), (23, 35), (27, 36)):
        if body[off : off + 2] != bytes((tag, 2)):
            return None
        values.append(struct.unpack_from("<h", body, off + 2)[0])
    return values[2], values[0], values[1]


class Reports:
    def __init__(self):
        self.data = deque(maxlen=3)

    def add(self, now, axes):
        if self.data and now - self.data[-1][0] > 1.65:
            self.data.clear()
        self.data.append((now, axes))

    def sample(self, now, after):
        if len(self.data) < 3:
            return None
        times, samples = zip(*self.data, strict=True)
        if (
            times[0] <= after
            or not 0 <= now - times[-1] <= 1.6
            or not 1.4 <= times[-1] - times[0] <= 3.3
        ):
            return None
        if any(max(axis) - min(axis) > 3 for axis in zip(*samples, strict=True)):
            return None
        return samples[-1]


class Presets:
    def __init__(self, path, camera):
        self.path = path
        self.camera = camera
        self.transitions = TransitionTimes(path.with_name("preset-transitions.json"), camera)
        self.speeds = {}
        self.message = self.guide_number = None
        self.last_recall = None
        self.requests = 0
        self.shots = {}
        self.error = None
        if path.exists():
            try:
                obj = json.loads(path.read_text())
                if (
                    obj["schema"] != 1
                    or obj["camera"] != camera
                    or not isinstance(obj["shots"], dict)
                    or any(
                        not k.isdecimal() or not 1 <= int(k) <= 100 or not isinstance(v, dict)
                        for k, v in obj["shots"].items()
                    )
                ):
                    raise ValueError("Wrong preset format")
                self.shots = obj["shots"]
            except (ValueError, KeyError, TypeError, OSError):
                self.error = "Check the saved preset file. Existing data left intact."

    def save(self, number, shot):
        if self.error:
            raise Unavailable(self.error)
        if type(number) is not int or not 1 <= number <= 100:
            raise Unavailable("Use preset 1 through 100")
        updated = {**self.shots, str(number): shot}
        fd, name = tempfile.mkstemp(prefix=".preset-", dir=self.path.parent)
        try:
            with os.fdopen(fd, "w") as f:
                json.dump({"schema": 1, "camera": self.camera, "shots": updated}, f, indent=2)
                f.write("\n")
                f.flush()
                os.fsync(f.fileno())
            os.replace(name, self.path)
        finally:
            if os.path.exists(name):
                os.unlink(name)
        self.shots = updated

    def capture(self, c):
        if self.error:
            return None, self.error
        if c.active or c.held or c.interlock or getattr(c.atem, "pending", None) is not None:
            return None, "Release all controls and let the rig settle"
        if not c.raven.ready:
            return None, "No fresh gimbal feedback"
        if not hasattr(c.raven, "snapshot"):
            return None, "No position source for this connection"
        return c.raven.snapshot(c.clock(), c.last_motion)

    def guide(self, number):
        if str(number) not in self.shots:
            raise Unavailable(f"Preset {number} is empty")
        self.guide_number = number
        self.message = f"Guide to preset {number} · move manually"

    def comparison(self, current):
        if not self.guide_number:
            return None
        target = self.shots[str(self.guide_number)]
        result = {"number": self.guide_number, "target": target, "delta": None}
        if not current:
            return {**result, "reason": "Release controls and wait for steady readings"}
        if any(
            current.get(k) is None or current[k] != target.get(k)
            for k in ("source", "lens", "revision", "session")
        ):
            return {
                **result,
                "reason": "Different session, lens or limits. Recheck the framing visually.",
            }
        keys = ("pan_raw", "tilt_raw", "zoom_raw")
        if not all(type(target.get(k)) is int and type(current.get(k)) is int for k in keys):
            return {**result, "reason": "Missing readings"}
        delta = {k: target[k] - current[k] for k in keys}
        return {
            **result,
            "delta": delta,
            "within_tolerance": all(abs(v) <= 3 for v in delta.values()),
        }

    def event(self, c, action, number, speed, selected):
        c.tick()
        try:
            if c.testing and getattr(c.run, "kind", None) in ("sony_recall", "visual", "direct"):
                c.run.preset(c, action, number, selected)
                return
            if c.testing:
                c.disarm("Preset input during automated test")
                raise Unavailable(c.reason)
            if not selected or not c.armed:
                raise Unavailable("Select the configured camera and arm")
            if action == "speed":
                self.speeds[number] = speed
                return
            if action == "store" and c.zoom_stop:
                raise Unavailable("Finish the zoom check with Stop before saving")
            if action == "reset":
                raise Unavailable("Preset deletion is disabled")
            if action == "recall":
                if getattr(c, "live_recall", False):
                    from .live_recall import LiveRecall, SmoothRecall

                    run = SmoothRecall if getattr(c, "smooth_recall", False) else LiveRecall
                    self.requests += 1
                    self.last_recall = {"id": self.requests, "number": number}
                    try:
                        c.run = run(c, number)
                    except Unavailable as exc:
                        self.last_recall["error"] = str(exc)[:384]
                        c.raven.link.log("direct_refused", **self.last_recall)
                        raise
                    self.guide_number = None
                    self.message = c.reason = f"Recalling preset {number}"
                    return
                self.guide(number)
                raise Unavailable(self.message)
            if action != "store" or not 1 <= number <= 100:
                raise Unavailable("Unknown preset request")
            shot, problem = self.capture(c)
            if problem:
                raise Unavailable(problem)
            shot = {**shot, "saved": datetime.now(UTC).isoformat(timespec="seconds")}
            try:
                self.save(number, shot)
            except OSError as exc:
                raise Unavailable("Could not write preset file") from exc
            self.guide_number = None
            self.message = f"Saved preset {number} · position saved"
            if getattr(c, "pictures", None):
                c.pictures.stored(c, number, shot)
                if c.pictures.pending:
                    self.message = f"Saved preset {number} · checking picture"
        except Unavailable as exc:
            if action != "speed":
                self.message = str(exc)
            raise

    def timing_status(self, c=None):
        return {
            **self.transitions.status(self.shots),
            "timed_recall_available": bool(getattr(c, "smooth_recall", False)),
            "transition_error": self.error or self.transitions.error,
            "transition_editable": not (
                self.error
                or self.transitions.error
                or (
                    c is not None
                    and (
                        c.armed
                        or c.active
                        or c.testing
                        or c.held
                        or c.interlock
                        or c.store_wait
                        or c.zoom_stop
                        or getattr(c.atem, "pending", None) is not None
                        or (c.pictures and c.pictures.pending)
                    )
                )
            ),
        }

    def set_transition(self, number, seconds, c=None):
        timing = self.timing_status(c)
        if not timing["transition_editable"]:
            raise Unavailable(
                timing["transition_error"] or "Stop and release all controls before editing times"
            )
        self.transitions.set(number, seconds, self.shots)

    def status(self, c):
        sample, problem = self.capture(c)
        return {
            "direct_supported": getattr(c, "live_recall", False),
            "moving_to": c.run.number if c.testing and c.run.kind == "direct" else None,
            "phase": c.run.goal if c.testing and c.run.kind == "direct" else None,
            "store_ready": bool(
                sample and c.armed and not c.store_wait and not c.zoom_stop and not c.testing
            ),
            "zoom_marks": zoom_marks(self, c.raven.profiles.status())
            if hasattr(c.raven, "profiles")
            else {},
            "zoom_stop": c.zoom_stop.status() if c.zoom_stop else None,
            "guide": self.comparison(sample),
            "position": sample,
            "reason": problem,
            "recall_available": bool(
                c.testing
                and getattr(c.run, "kind", None) == "visual"
                and not c.run.train
                and c.run.state == "waiting"
            ),
            "last_event": self.message,
            "last_recall": self.last_recall,
            "saved": sorted(int(n) for n in self.shots),
            "speed_codes": self.speeds,
            **self.timing_status(c),
        }
