"""Offline motion design in raw units. No hardware I/O or packet generation."""

import math
from dataclasses import dataclass

from .transitions import seconds

# Model the observed stick cadence and a 50 ms optical zoom target interval.
STICK_TICK = 1 / 15
ZOOM_TICK = 0.050
PROFILES = {"Gentle": (32, 1.5), "Standard": (44, 1.2), "Brisk": (56, 1.0)}


@dataclass(frozen=True)
class Curve:
    """Unit displacement with cubic velocity ramps, a plateau and zero end speed."""

    duration: float
    ramp: float

    @classmethod
    def fit(cls, cruise_seconds, ramp):
        if not (
            math.isfinite(cruise_seconds)
            and cruise_seconds >= 0
            and math.isfinite(ramp)
            and ramp > 0
        ):
            raise ValueError("Invalid curve timing")
        if cruise_seconds == 0:
            return cls(0, 0)
        # On small moves reduce peak speed as well as ramp time.
        edge = min(ramp, math.sqrt(ramp * cruise_seconds))
        return cls(max(cruise_seconds, edge) + edge, edge)

    def fraction(self, elapsed):
        if elapsed <= 0:
            return 0.0
        if elapsed >= self.duration:
            return 1.0
        left = min(elapsed, self.duration - elapsed)
        if left < self.ramp:
            u = left / self.ramp
            area = self.ramp * u**3 * (1 - u / 2)
        else:
            area = left - self.ramp / 2
        part = area / (self.duration - self.ramp)
        return part if elapsed <= self.duration / 2 else 1 - part

    def speed(self, elapsed):
        if not 0 < elapsed < self.duration:
            return 0.0
        u = min(1.0, elapsed / self.ramp, (self.duration - elapsed) / self.ramp)
        return u * u * (3 - 2 * u) / (self.duration - self.ramp)


@dataclass(frozen=True)
class Phase:
    offset: float
    curve: Curve

    @property
    def end(self):
        return self.offset + self.curve.duration

    def fraction(self, t):
        return self.curve.fraction(t - self.offset)

    def speed(self, t):
        return self.curve.speed(t - self.offset)


@dataclass(frozen=True)
class Transition:
    delta: tuple
    axes: Phase
    zoom: Phase
    finished: float
    limit: int
    requested_seconds: float | None
    minimum_seconds: float

    @property
    def arrival(self):
        return max(self.axes.end, self.zoom.end)

    @property
    def limited(self):
        return self.requested_seconds is not None and self.requested_seconds < self.minimum_seconds

    def travel(self, t):
        f = self.axes.fraction(t)
        return self.delta[0] * f, self.delta[1] * f, self.delta[2] * self.zoom.fraction(t)

    def sample(self, t):
        return [
            round(v, 5)
            for v in (
                t,
                self.axes.fraction(t),
                self.zoom.fraction(t),
                self.axes.speed(t),
                self.zoom.speed(t),
            )
        ]

    def preview(self):
        # Include the exact start, brake and stop knots even at low render rates.
        times = {0.0, self.finished}
        for phase in (self.axes, self.zoom):
            times.update(
                (
                    phase.offset,
                    phase.offset + phase.curve.ramp,
                    phase.end - phase.curve.ramp,
                    phase.end,
                )
            )
        times.update(self.finished * i / 240 for i in range(241))
        return [self.sample(t) for t in sorted(times)]


def design(
    delta,
    gain,
    zoom_rate,
    axis_wait,
    zoom_wait,
    picture_wait,
    profile,
    together,
    *,
    requested_seconds=None,
    axis_reserve=0.0,
):
    """Plan synchronized axes. Optionally include zoom on the same clock.

    gain is a modeled raw travel per unit of stick pressure per second.
    Timing includes one final settlement per mechanism and a picture check.
    """
    if (
        len(delta) != 3
        or any(type(d) is not int for d in delta)
        or len(gain) != 2
        or not all(math.isfinite(g) and g > 0 for g in (*gain, zoom_rate))
        or not all(math.isfinite(w) and w >= 0 for w in (axis_wait, zoom_wait, picture_wait))
        or profile not in PROFILES
        or type(together) is not bool
        or not 0 <= axis_reserve <= 0.5
    ):
        raise ValueError("Invalid shot model")
    pan, tilt, zoom = delta
    level, ramp = PROFILES[profile]
    # Bound the diagonal as a vector. Reserve quantization headroom.
    pan_time = math.hypot(pan / gain[0], tilt / gain[1]) / ((level - 1.5) * (1 - axis_reserve))
    zoom_time = abs(zoom) / min(zoom_rate, 12 / ZOOM_TICK)
    a, z = Curve.fit(pan_time, ramp), Curve.fit(zoom_time, ramp)
    if not pan_time:
        axis_wait = 0.0
    if not zoom_time:
        zoom_wait = 0.0
    desired = seconds(requested_seconds)
    # Duration runs from first movement to final target, with the intermediate
    # wait preserved on staged moves. Verification happens after arrival.
    hold = 0.0
    if together and pan_time and zoom_time:
        a = z = Curve.fit(max(pan_time, zoom_time), ramp)
    elif pan_time and zoom_time:
        hold = zoom_wait if zoom < 0 else axis_wait
    moving = max(a.duration, z.duration) if together else a.duration + z.duration
    minimum = moving + hold
    if desired is not None and desired > minimum and moving:
        # Uniform dilation preserves the curve and can only reduce peak rates.
        factor = (desired - hold) / moving
        a = Curve(a.duration * factor, a.ramp * factor)
        z = Curve(z.duration * factor, z.ramp * factor)
    start_a = z.duration + hold if not together and zoom < 0 and pan_time else 0.0
    start_z = a.duration + hold if not together and zoom > 0 and pan_time else 0.0
    axes = Phase(start_a, a)
    lens = Phase(start_z, z)
    end = max(axes.end + axis_wait, lens.end + zoom_wait)
    return Transition(tuple(delta), axes, lens, end + picture_wait, level, desired, minimum)


def sampled_check(move, gain):
    """Quantize areas at the modeled send intervals. No transport or control output."""
    axes = move.axes
    area = [0, 0]
    peak = 0.0
    # Each interval uses average speed, keeping accumulated rounding error
    # below half a stick count times one interval. No reverse corrections.
    for i in range(math.ceil(axes.curve.duration / STICK_TICK)):
        f = axes.curve.fraction((i + 1) * STICK_TICK)
        wanted = [
            round(f * d / (g * STICK_TICK)) for d, g in zip(move.delta[:2], gain, strict=True)
        ]
        changes = [n - old for n, old in zip(wanted, area, strict=True)]
        peak = max(peak, math.hypot(*changes))
        if peak > move.limit or any(
            d * step < 0 for d, step in zip(move.delta[:2], changes, strict=True)
        ):
            raise ValueError("Invalid sampled axis trajectory")
        area = wanted
    last = largest = 0
    for i in range(math.ceil(move.zoom.curve.duration / ZOOM_TICK)):
        current = round(move.delta[2] * move.zoom.curve.fraction((i + 1) * ZOOM_TICK))
        step = current - last
        if step * move.delta[2] < 0 or abs(step) > 12:
            raise ValueError("Invalid sampled zoom trajectory")
        largest = max(largest, abs(step))
        last = current
    observed = [a * g * STICK_TICK for a, g in zip(area, gain, strict=True)]
    return {
        "peak_vector": round(peak, 3),
        "max_zoom_step": largest,
        "rounding_error": [
            round(v - d, 4) for v, d in zip([*observed, last], move.delta, strict=True)
        ],
        "five_percent_axis_error": [
            round(abs(v * 1.05 - d), 2) for v, d in zip(observed, move.delta[:2], strict=True)
        ],
    }


def landing_margin(delta):
    """Leave enough room for a 5% faster axis, capped by nominal position tolerance."""
    return tuple(max(0, min(3, math.ceil((abs(d) * 0.05 - 3) / 1.05))) for d in delta[:2])


def projected_move(delta, margin):
    return tuple(d - (m if d > 0 else -m) for d, m in zip(delta[:2], margin, strict=True)) + (
        delta[2],
    )


def landing_cases(delta, margin, samples, spread):
    """Nine gain combinations, using at most one measured trim and no reversal.

    A trim counts only if EVERY observed signed response for that direction
    lands inside tolerance, including cross-axis error. Zoom and video are
    excluded. This cannot qualify a hardware move.
    """
    desired = projected_move(delta, margin)
    cases = []
    for x in (1 - spread, 1, 1 + spread):
        for y in (1 - spread, 1, 1 + spread):
            remaining = [
                d - round(p * g) for d, p, g in zip(delta[:2], desired[:2], (x, y), strict=True)
            ]
            i = max(range(2), key=lambda k: abs(remaining[k]))
            error = remaining[i]
            options = samples.get((i, 1 if error > 0 else -1))
            if abs(error) <= 3:
                cases.append("direct")
            elif (
                options
                and error * delta[i] > 0
                and all(max(abs(remaining[k] - step[k]) for k in (0, 1)) <= 3 for step in options)
            ):
                cases.append("trim")
            else:
                cases.append("miss")
    return {key: cases.count(key) for key in ("direct", "trim", "miss")}
