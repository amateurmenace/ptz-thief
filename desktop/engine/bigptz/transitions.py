"""Per-camera destination times, stored separately from the position book."""

import json
import math
import os
import tempfile

from .adapters import Unavailable

MIN_SECONDS = 0.1
MAX_SECONDS = 120.0


def seconds(value):
    """Null selects Automatic. A duration is a positive number in tenths."""
    if value is None:
        return None
    if (
        type(value) not in (int, float)
        or not MIN_SECONDS <= value <= MAX_SECONDS
        or not math.isfinite(value)
        or round(value, 1) != value
    ):
        raise ValueError("Use 0.1 to 120 seconds in tenths, or Auto")
    return float(value)


class TransitionTimes:
    def __init__(self, path, camera):
        self.path, self.camera = path, camera
        self.values = {}
        self.error = None
        self.reload()

    def reload(self):
        try:
            values = self._read()
        except (OSError, ValueError, KeyError, TypeError):
            self.error = "Check preset-transitions.json. No times were changed."
            return
        self.values = values
        self.error = None

    def _read(self):
        try:
            obj = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        if (
            not isinstance(obj, dict)
            or set(obj) != {"schema", "camera", "seconds"}
            or type(obj["schema"]) is not int
            or obj["schema"] != 1
            or obj["camera"] != self.camera
            or not isinstance(obj["seconds"], dict)
        ):
            raise ValueError("Unexpected timing profile")
        values = {}
        for key, value in obj["seconds"].items():
            if (
                not key.isdecimal()
                or not 1 <= int(key) <= 100
                or str(int(key)) != key
                or value is None
            ):
                raise ValueError("Unexpected destination or time")
            values[key] = seconds(value)
        return values

    def status(self, shots):
        return {
            "transition_seconds": {k: self.values.get(k) for k in shots} if not self.error else {},
            "transition_error": self.error,
            "timed_recall_available": False,
        }

    def set(self, number, value, shots):
        if type(number) is not int or not 1 <= number <= 100 or str(number) not in shots:
            raise Unavailable("Choose a saved preset from 1 through 100")
        duration = seconds(value)
        self.reload()
        if self.error:
            raise Unavailable(self.error)
        updated = self.values.copy()
        if duration is None:
            updated.pop(str(number), None)
        else:
            updated[str(number)] = duration
        if updated == self.values:
            return
        obj = {"schema": 1, "camera": self.camera, "seconds": updated}
        try:
            fd, name = tempfile.mkstemp(prefix=".transition-", dir=self.path.parent)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(obj, f, indent=2, allow_nan=False)
                    f.write("\n")
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(name, self.path)
            finally:
                if os.path.exists(name):
                    os.unlink(name)
        except OSError as exc:
            raise Unavailable("Could not save the transition time") from exc
        self.values = updated
