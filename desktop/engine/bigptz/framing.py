"""In-memory Thunderbolt references. No camera commands or frame files."""

import math
import queue
import threading
import time
from concurrent.futures import Future

from .frame_check import opened


class Feed:
    """Only the video thread can block on the SDK or image comparison."""

    def __init__(self, opener=opened):
        self.preview = self.last = None
        self.images = {}
        self.problem = None
        self.done = threading.Event()
        self.requests = queue.Queue(maxsize=1)
        self.thread = threading.Thread(target=self.loop, args=(opener,), daemon=True)
        self.thread.start()

    def close(self):
        self.done.set()
        self.preview = None
        self.images.clear()

    @property
    def ready(self):
        return (
            self.last is not None and time.monotonic() - self.last < 0.45 and not self.done.is_set()
        )

    def request(self, code, n):
        if not self.ready:
            raise ValueError("Thunderbolt feed unavailable")
        reply = Future()
        self.requests.put_nowait(((code, n), reply))
        return reply

    def stream(self, sample):
        stamp = None
        while not self.done.is_set():
            try:
                cmd, reply = self.requests.get(timeout=0.092)
            except queue.Empty:
                arrival, data = sample("J")
                if not 0 <= time.time() - arrival < 0.35 or self.done.is_set():
                    raise ValueError("No fresh Thunderbolt preview")
                if stamp is None or arrival > stamp:
                    self.preview = (arrival, data)
                    self.last = time.monotonic()
                    stamp = arrival
                continue
            text = sample(cmd)
            if cmd[0] == "S" and text.startswith("SAVED "):
                t, image = sample(("B", cmd[1]))
                if t != float(text.split()[1]):
                    raise ValueError("Reference image timestamp changed")
                self.images[cmd[1]] = image
            if self.done.is_set():
                break
            self.last = time.monotonic()
            reply.set_result(text)

    def loop(self, opener):
        try:
            for attempt in range(2):
                try:
                    with opener() as sample:
                        self.stream(sample)
                        return
                except RuntimeError:
                    if self.last is not None or attempt or self.done.wait(0.8):
                        raise
        except Exception as exc:  # noqa: BLE001 - terminate monitoring on any video helper error
            self.problem = str(exc)
        finally:
            self.close()


def parse(text, operation):
    fields = text.split()
    if operation == "S" and len(fields) == 3 and fields[0] == "SAVED":
        stamp, contrast = map(float, fields[1:])
        if not 8 < contrast <= 128:
            raise ValueError("Insufficient detail in reference")
        return stamp, None
    if operation == "M" and len(fields) == 9 and fields[0] == "FRAME" and fields[2] == "MATCH":
        stamp = float(fields[1])
        x, y = int(fields[3]), int(fields[4])
        score, center, gap = map(float, fields[5:8])
        if not all(map(math.isfinite, (score, center, gap))):
            raise ValueError("Invalid video score")
        return stamp, {
            "dx": x,
            "dy": y,
            "score": score,
            "center": center,
            "gap": gap,
            "confident": fields[8] == "1",
        }
    raise ValueError("Missing, stale or changed Thunderbolt reference")


class Comparison:
    """Run only after the last measured stop, without blocking the control loop."""

    def __init__(self, feed, number, learn, *, different_from=None, clock=time.time):
        self.feed, self.number, self.clock = feed, number, clock
        self.learn = learn
        self.other = different_from
        self.start = clock()
        self.last = self.start
        self.saved = not learn
        self.pending = None
        self.samples = []

    def advance(self):
        now = self.clock()
        if not self.feed.ready or now - self.start > 2.5:
            raise ValueError("Thunderbolt picture check timed out")
        op = "M" if self.other or self.saved else "S"
        if self.pending is None:
            if now - self.last < 0.10:
                return
            self.pending = self.feed.request(op, self.other or self.number)
        if not self.pending.done():
            return
        stamp, match = parse(self.pending.result(), op)
        self.pending = None
        if not self.last < stamp <= now + 0.01 or now - stamp > 0.22:
            raise ValueError("Outdated Thunderbolt frame")
        self.last = stamp
        if self.other:
            if match["center"] > 0.80:
                raise ValueError("The two framings look too similar to distinguish")
            self.other = None
            return
        if not match:
            self.saved = True
            return
        self.samples.append(match)
        if len(self.samples) < 3:
            return
        return {
            "number": self.number,
            "reference": self.learn,
            "matched": matching(self.samples),
            "samples": self.samples.copy(),
        }


def matching(samples):
    """Three unambiguous stable frame comparisons on the 320 x 180 grid."""
    if len(samples) != 3:
        return False
    good = all(
        m["confident"]
        and m["score"] >= 0.90
        and m["center"] >= 0.80
        and m["gap"] > 0.025
        and abs(m["dx"]) <= 3
        and abs(m["dy"]) <= 2
        for m in samples
    )
    stable = all(max(v) - min(v) <= 1 for v in ([m[k] for m in samples] for k in ("dx", "dy")))
    return good and stable
