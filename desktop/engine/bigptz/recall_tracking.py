"""Causal pan/tilt tracking in relative raw units. No device interface.

A feedback report is compared to the integral of the *held* earlier inputs.
This anticipates travel after the reading. No future samples, fixture gains,
zoom targets, video offsets or final poses enter the estimator.
"""

import math
from bisect import bisect_right
from dataclasses import dataclass

from .recall_motion import STICK_TICK

ZERO = (0, 0)


class History:
    """Piecewise constant input, integrated exactly at arbitrary sample times."""

    def __init__(self):
        self.times = []
        self.total = []
        self.speeds = []

    def at(self, when):
        i = bisect_right(self.times, when) - 1
        if i < 0:
            return ZERO
        t = when - self.times[i]
        x, y = self.total[i]
        a, b = self.speeds[i]
        return x + a * t, y + b * t

    def hold(self, when, speed):
        if self.times and when <= self.times[-1]:
            raise ValueError("Non-increasing sample time")
        self.total.append(self.at(when))
        self.times.append(when)
        self.speeds.append(speed)


@dataclass(frozen=True)
class Feedback:
    time: float
    position: tuple


def estimate(samples):
    # A small prior on each coefficient regularizes nearly collinear data.
    xx, yy, xy, bx, by = 100.0, 64.0, 0, 0, 0
    for x, y, e in samples:
        xx += x * x
        yy += y * y
        xy += x * y
        bx += x * e
        by += y * e
    k = (bx * yy - by * xy) / (xx * yy - xy * xy)
    return max(0.88, min(1.12, 1 + k))


class Sweep:
    """A single bounded numeric sweep. End and abort are both terminal.

    The caller supplies ticks relative to the first pan/tilt sample. The
    return value is an integer pair for the caller, never a packet.
    """

    def __init__(self, move, gain, lag, *, tracking=True, windows=1):
        if (
            type(windows) is not int or not 1 <= windows <= 4
            or
            len(gain) != 2
            or len(lag) != 2
            or not all(math.isfinite(g) and g > 0 for g in gain)
            or not all(0 <= d <= 1.5 for d in lag)
            or any(abs(x) > cap * windows for x, cap in zip(move.delta[:2], (96, 100), strict=True))
            or sum(map(abs, move.delta[:2])) > 154 * windows
        ):
            raise ValueError("Outside the two-shot model")
        self.curve = move.axes.curve
        self.goal = move.delta[:2]
        self.gain = gain
        self.lag = lag
        self.limit = move.limit
        self.tracking = tracking
        length = math.hypot(*(d / g for d, g in zip(self.goal, gain, strict=True)))
        self.slew = [
            max(
                1,
                math.ceil(1.5 * self.limit * abs(d / g) * STICK_TICK / (self.curve.ramp * length)),
            )
            if length
            else 1
            for d, g in zip(self.goal, gain, strict=True)
        ]
        self.history = History()
        self.samples = [[], []]
        self.ratio = [1.0, 1.0]
        self.previous = ZERO
        self.report = 0.0
        self.ended = False
        self.fault = None
        self.last = None

    def end(self, why=None):
        if not self.ended:
            self.ended = True
            self.fault = why
            self.previous = ZERO
        return ZERO

    def observe(self, now, reading):
        t = reading.time
        if not (self.report < t <= now and t - self.report <= 1.65 and now - t <= 1.65):
            return "Invalid or late feedback"
        if len(reading.position) != 2 or any(type(v) is not int for v in reading.position):
            return "Invalid position"
        self.report = t
        for i, (seen, d) in enumerate(zip(reading.position, self.goal, strict=True)):
            if not min(0, d) - 6 <= seen <= max(0, d) + 6:
                return "Outside the preset path"
            predicted = self.history.at(t - self.lag[i])[i] * self.gain[i]
            if abs(seen - predicted) > 6 + 0.15 * abs(predicted):
                return "Unexpected response"
            if not self.tracking or self.curve.duration - now < 0.55:
                continue
            # Jointly estimate response scale and timing offset. A report
            # shifted in time resembles a position shift proportional to
            # local speed. Fitting only position ratios confuses the two.
            seek = t - self.lag[i]
            speed = (
                (self.history.at(seek + 0.10)[i] - self.history.at(seek - 0.10)[i])
                * 5
                * self.gain[i]
            )
            samples = self.samples[i]
            if abs(predicted) >= 1:
                samples.append((predicted, -speed, seen - predicted))
            if len(samples) >= 2 and abs(predicted) >= 12:
                self.ratio[i] = estimate(samples)
        return None

    def step(self, now, reading=None, *, interruption=None):
        if self.ended:
            return ZERO
        if interruption:
            return self.end(interruption)
        if (
            not math.isfinite(now)
            or (self.last is None and now != 0)
            or (self.last is not None and not 0 < now - self.last <= STICK_TICK + 0.055)
        ):
            return self.end("Invalid or late tick")
        self.last = now
        if reading is not None and (why := self.observe(now, reading)):
            return self.end(why)
        if now - self.report > 1.65:
            return self.end("Position report overdue")
        if now >= self.curve.duration:
            return self.end()
        done = self.history.at(now)
        progress = self.curve.fraction(now)
        step = self.curve.fraction(now + STICK_TICK) - progress
        remaining = max(1e-12, 1 - progress)
        candidate = []
        for i, d in enumerate(self.goal):
            sign = 1 if d >= 0 else -1
            target = abs(d) / (self.gain[i] * self.ratio[i])
            left = max(0.0, target - abs(done[i]))
            if self.tracking:
                # Redistribute the remaining area over the rest of the same
                # smooth curve. Limit rate changes and never reaccelerate
                # during braking, even after a slower-than-expected report.
                speed = left * step / (remaining * STICK_TICK)
                prior = abs(self.previous[i])
                maximum = self.slew[i]
                v = prior if abs(speed - prior) < 0.63 else round(speed)
                # Leave enough area to decelerate in discrete ticks. With a
                # slew of m the stopping area is approximately v(v+m)/(2m).
                budget = (math.sqrt(maximum**2 + 8 * maximum * left / STICK_TICK) - maximum) / 2
                ticks = math.ceil((self.curve.duration - now) / STICK_TICK)
                v = min(v, round(budget), ticks * maximum)
                if now >= self.curve.duration - self.curve.ramp:
                    v = min(prior, v)
                v = max(prior - maximum, min(prior + maximum, v))
            else:
                # Matched control: same curve, cadence and pressure budget,
                # cumulative rounding and no position-based rate correction.
                v = max(0, round((target * (progress + step) - abs(done[i])) / STICK_TICK))
            candidate.append(sign * v)
        peak = math.hypot(*candidate)
        if peak > self.limit:
            candidate = [math.trunc(v * self.limit / peak) for v in candidate]
            if self.tracking:
                for i, v in enumerate(candidate):
                    if abs(v) < abs(self.previous[i]) - self.slew[i]:
                        candidate[i] = int(
                            math.copysign(
                                abs(self.previous[i]) - self.slew[i], v or self.previous[i]
                            )
                        )
                if math.hypot(*candidate) > self.limit:
                    candidate = list(self.previous)
        self.previous = tuple(candidate)
        self.history.hold(now, self.previous)
        return self.previous
