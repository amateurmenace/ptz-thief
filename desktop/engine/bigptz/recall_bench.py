"""Deterministic, hardware-free recall experiments. Relative raw counts only."""

import itertools
import math
import random
from copy import copy
from dataclasses import dataclass
from statistics import median

from .presets import Reports
from .recall_motion import STICK_TICK, design
from .recall_tracking import ZERO, Feedback, History, Sweep


@dataclass(frozen=True)
class Scenario:
    response: tuple = (1.0, 1.0)
    phase: float = 0.25
    trace_start: int = 0
    bias: float = 0.0
    deadband: int = 0
    jitter: float = 0.0
    blur: float = 0.0
    stop_at: float | None = None
    lost_at: float | None = None
    stall_at: float | None = None
    synthetic: int | None = None


def schedule(fit, scenario):
    """Time and apparent delay of each synthetic reading.

    Repeat *relative* paired interior lags and intervals, never recorded
    control values. Vary alignment to the start of the sweep.
    """
    if scenario.synthetic is not None:
        rng = random.Random(scenario.synthetic)
        t = scenario.phase
        while True:
            common = rng.uniform(-0.055, 0.055) + scenario.bias
            yield t, tuple(d + common + rng.uniform(-0.02, 0.02) for d in fit["apparent_lag"])
            t += rng.uniform(0.92, 1.08)
    samples = fit["lag_trace"]
    if len(samples) < 3 or any(not 0 <= x < 1.5 for _, p, t in samples for x in (p, t)):
        raise ValueError("Need paired interior lag samples from a measured diagonal")
    t = scenario.phase
    i = scenario.trace_start % len(samples)
    while True:
        current, p, q = samples[i]
        yield t, (p + scenario.bias, q + scenario.bias)
        i = (i + 1) % len(samples)
        interval = samples[i][0] - current if i else fit["report_period"]
        if not 0.5 <= interval <= 1.65:
            raise ValueError("Inconsistent measured report intervals")
        t += interval


def reading_at(plant, t, lag, blur):
    # A distributed delay is an optional stress case. The tracker does not
    # see which response or lag trace the simulated plant is using.
    def component(i):
        seek = t - lag[i]
        value = plant.at(seek)[i]
        if blur:
            value = (plant.at(seek - blur)[i] + 2 * value + plant.at(seek + blur)[i]) / 4
        return round(value)

    return Feedback(t, (component(0), component(1)))


def trial(move, fit, scenario, tracking, *, trace=False):
    sweep = Sweep(move, fit["gain"], fit["apparent_lag"], tracking=tracking)
    plant = History()
    reports = Reports()
    events = schedule(fit, scenario)
    stamp, lag = next(events)
    now = 0.0
    prev = ZERO
    speed_history = []
    tick = 0
    change = peak = variation = 0
    cutoff = None
    measured = None
    while True:
        report = None
        if stamp <= now and (scenario.lost_at is None or stamp < scenario.lost_at):
            report = reading_at(plant, stamp, lag, scenario.blur)
            stamp, lag = next(events)
        stop = scenario.stop_at is not None and now >= scenario.stop_at
        pressure = sweep.step(now, report, interruption="Stop" if stop else None)
        actual = tuple(
            0 if abs(v) <= scenario.deadband else v * g * r
            for v, g, r in zip(pressure, fit["gain"], scenario.response, strict=True)
        )
        plant.hold(now, actual)
        speed = math.hypot(*pressure)
        diff = math.hypot(pressure[0] - prev[0], pressure[1] - prev[1])
        peak = max(peak, speed)
        change = max(change, diff)
        variation += diff
        if trace:
            speed_history.append([round(now, 4), *pressure])
        if speed > move.limit or any(
            p * q < 0 for p, q in zip(pressure, move.delta[:2], strict=True)
        ):
            raise AssertionError("Command exceeded model bounds")
        prev = pressure
        if sweep.ended:
            break
        tick += 1
        # Deterministic scheduler delays with no catch-up bursts.
        dt = STICK_TICK + scenario.jitter * (0.5 + 0.5 * math.sin(2.37 * tick))
        if scenario.stall_at is not None and now < scenario.stall_at <= now + dt:
            dt += 0.11
        now += dt
        if tick > 2000:
            raise AssertionError("Unbounded simulated sweep")
    if sweep.step(now + 0.1) != ZERO:
        raise AssertionError("Sweep restarted after end")
    # The settled position is independent of the estimator's prediction.
    endpoint = tuple(round(x) for x in plant.at(now))
    error = tuple(x - goal for x, goal in zip(endpoint, move.delta[:2], strict=True))
    peak_error = max(abs(x) for x in error)
    overshoot = max(0, *(e if d >= 0 else -e for e, d in zip(error, move.delta[:2], strict=True)))
    fault = sweep.fault
    if not fault:
        # Use the bridge's three-reading stability check and the same 300 ms
        # exclusion period after neutral. No automatic correction or reversal.
        last = sweep.report
        while stamp <= now + 5.8 and (scenario.lost_at is None or stamp < scenario.lost_at):
            if stamp - last > 1.65:
                break
            report = reading_at(plant, stamp, lag, scenario.blur)
            last = stamp
            reports.add(stamp, (*report.position, 0))
            pose = reports.sample(stamp, now + 0.3)
            if pose is not None:
                cutoff = stamp
                measured = tuple(p - g for p, g in zip(pose[:2], move.delta[:2], strict=True))
                if max(map(abs, measured)) > 3:
                    fault = "Final reading outside tolerance"
                break
            stamp, lag = next(events)
        if scenario.stop_at is not None and (cutoff is None or scenario.stop_at <= cutoff):
            fault = "Stop"
        elif cutoff is None:
            fault = "Fresh settled readings missing"
    return {
        "ok": not fault and peak_error <= 3,
        "reason": fault,
        "elapsed": now,
        "settled": cutoff,
        "measured": measured,
        "error": error,
        "worst": peak_error,
        "overshoot": overshoot,
        "peak": peak,
        "jump": change,
        "variation": variation,
        "samples": speed_history,
    }


# Each pair has a matched fixed and feedback-controlled sweep. No physical
# camera control or arming logic imports this module.
CANDIDATES = (
    ("Brisk", 0.12),
    ("Standard", 0.12),
    ("Standard", 0.20),
    ("Standard", 0.28),
    ("Standard", 0.36),
    ("Gentle", 0.12),
)


def cases(stage):
    if stage == "screen":
        # Explicit grid. Count a scenario once, regardless of its duration.
        for ratio in itertools.product((0.90, 0.95, 1, 1.05, 1.10), repeat=2):
            for i in range(6):
                for lag in (-0.10, 0, 0.12):
                    yield Scenario(ratio, 0.07 + 0.17 * i, i, bias=lag)
    elif stage == "challenge":
        # Different alignment, signs and magnitudes. Add unmodeled deadband,
        # scheduling latency and a distributed response. No fitting in this set.
        for ratio in itertools.product((0.92, 0.97, 1.03, 1.08), repeat=2):
            for i in range(7):
                for shift in (-0.075, 0.025, 0.095):
                    yield Scenario(
                        ratio,
                        0.11 + 0.13 * i,
                        9 - 2 * i,
                        bias=shift,
                        deadband=4,
                        jitter=0.009,
                        blur=0.22,
                    )
    elif stage == "holdout":
        # Fresh, reproducible synthetic clock. Neither recorded lag traces
        # nor this batch are used for selecting the candidate.
        rng = random.Random(0x50545A)
        for j in range(500):
            yield Scenario(
                (rng.uniform(0.9, 1.1), rng.uniform(0.9, 1.1)),
                rng.uniform(0.02, 1),
                bias=rng.uniform(-0.10, 0.12),
                deadband=rng.randrange(5),
                jitter=rng.uniform(0, 0.012),
                blur=rng.uniform(0, 0.24),
                synthetic=j,
            )
    elif stage == "boundary":
        for ratio in itertools.product((0.85, 1.15), repeat=2):
            for i in range(7):
                for shift in (-0.21, 0.23):
                    yield Scenario(
                        ratio, 0.035 + 0.15 * i, i, bias=shift, deadband=7, jitter=0.016, blur=0.25
                    )
    else:
        raise ValueError("Unknown test group")


def summarize(results):
    good = sum(x["ok"] for x in results)
    scores = sorted(r["worst"] for r in results)
    return {
        "count": len(results),
        "within": good,
        "miss": len(results) - good,
        "worst": scores[-1],
        "p95": scores[math.ceil(0.95 * len(scores)) - 1],
        "overshoot": max(r["overshoot"] for r in results),
        "jump": round(max(r["jump"] for r in results), 2),
        "variation": round(median(r["variation"] for r in results), 1),
        "aborted": sum(r["settled"] is None for r in results),
    }


def make_move(visit, fit, zoom_rate, profile, reserve, requested=None, overlap=False):
    return design(
        visit["delta"],
        fit["gain"],
        zoom_rate,
        visit["axis_wait"],
        visit["zoom_wait"],
        visit["tail"],
        profile,
        overlap,
        axis_reserve=reserve,
        requested_seconds=requested,
    )


def screen(visits, fit, rate, profiles=CANDIDATES):
    candidates = []
    for profile, reserve in profiles:
        results = []
        times = []
        for visit in visits:
            move = make_move(visit, fit, rate, profile, reserve)
            runs = [trial(move, fit, case, True) for case in cases("screen")]
            results.extend(runs)
            times.append(move.axes.curve.duration)
        candidates.append(
            {
                "profile": profile,
                "reserve": reserve,
                "time": round(max(times), 3),
                **summarize(results),
            }
        )
    # For the smoothest first trial prefer the smallest worst speed
    # change among passing profiles. Break ties by shorter travel.
    choice = min(candidates, key=lambda x: (x["miss"], x["jump"], x["time"]))
    return candidates, choice


def fits_one_step(move, result, samples):
    """Audit a miss without crediting a correction or changing the pass count."""
    error = result["measured"]
    if (
        result["reason"] != "Final reading outside tolerance"
        or not error
        or result["error"] != error
        or not samples
    ):
        return False
    i = max((0, 1), key=lambda k: abs(error[k]))
    if abs(error[i]) <= 3 or error[i] * move.delta[i] >= 0:
        return False
    steps = samples.get((i, -1 if error[i] > 0 else 1))
    return bool(steps) and all(
        max(abs(e + d) for e, d in zip(error, step, strict=True)) <= 3 for step in steps
    )


def audition(move, fit, group, samples=None):
    fixed = []
    tracked = []
    for case in cases(group):
        fixed.append(trial(move, fit, case, False))
        tracked.append(trial(move, fit, case, True))
    return {
        "fixed": summarize(fixed),
        "tracked": summarize(tracked),
        "possible_trim": sum(fits_one_step(move, x, samples) for x in tracked),
    }


def stop_checks(move, fit):
    """Inject interruptions at every sample and exercise stale data during settling."""
    tests = 0
    # Exhaustively branch from each intermediate state without rebuilding it.
    sweep = Sweep(move, fit["gain"], fit["apparent_lag"])
    events = schedule(fit, Scenario())
    stamp, lag = next(events)
    plant = History()
    while not sweep.ended:
        now = tests * STICK_TICK
        reading = None
        if stamp <= now:
            reading = reading_at(plant, stamp, lag, 0)
            stamp, lag = next(events)
        for cause in ("Stop", "Controller deselected", "Reconnected", "Video lost", "Link lost"):
            branch = copy(sweep)
            if (
                branch.step(now, reading, interruption=cause) != ZERO
                or branch.fault != cause
                or branch.step(now + STICK_TICK, reading) != ZERO
            ):
                raise AssertionError("A cancelled sweep must stay stopped")
        p = sweep.step(now, reading)
        plant.hold(now, tuple(a * b for a, b in zip(p, fit["gain"], strict=True)))
        tests += 1
    if sweep.fault:
        raise ValueError("Unexpected interruption on nominal path")
    for interruption, reason in (
        (Scenario(lost_at=0), "Position report overdue"),
        (Scenario(stall_at=0.25), "Invalid or late tick"),
        (Scenario(lost_at=move.axes.curve.duration), "Fresh settled readings missing"),
    ):
        stopped = trial(move, fit, interruption, True)
        if stopped["ok"] or stopped["reason"] != reason:
            raise AssertionError("Fault was not terminal: " + str(stopped["reason"]))
    return tests * 5 + 3


def zoom_intervals(events):
    """Accept only complete zoom legs, including the target before visual_zoom_leg."""
    ticks = []
    leg = release = None
    for row in events:
        event = row["event"]
        if event == "zoom_target" and row.get("interval_ms") is None:
            ticks = [row]
            leg = release = None
            continue
        if not ticks:
            continue
        if row.get("session") != ticks[0]["session"] or event in (
            "socket_closed",
            "established",
            "receive_timeout",
            "visual_end",
            "visual_start",
            "link_failed",
            "zoom_paused",
            "zoom_wait",
        ):
            ticks = []
        elif event == "visual_zoom_leg":
            if leg or release or len(ticks) != 1:
                ticks = []
            else:
                leg = row
        elif event == "zoom_target":
            if not leg or release:
                ticks = []
            else:
                ticks.append(row)
        elif event == "zoom_updates_ended":
            if not leg or release:
                ticks = []
            else:
                release = row
        elif event == "visual_zoom_result":
            if leg and release and len(ticks) >= 2:
                start, end = leg["origin"], leg["target"]
                intervals = [r["interval_ms"] / 1000 for r in ticks[1:]]
                targets = [start] + [r["target_raw"] for r in ticks]
                changes = [b - a for a, b in itertools.pairwise(targets)]
                if (
                    0 < abs(start - end) <= 560
                    and row["target"] == end == targets[-1]
                    and row.get("leg") == leg.get("leg")
                    and ticks[0]["t"] <= leg["t"] <= ticks[1]["t"]
                    and 1.95 <= row["t"] - release["t"] <= 4
                    and release["t"] >= ticks[-1]["t"]
                    and all(r["initial_raw"] == start for r in ticks)
                    and all(a["t"] <= b["t"] for a, b in itertools.pairwise(ticks))
                    and all(x * (end - start) > 0 for x in changes)
                    and all(0.03 <= t <= 0.15 for t in intervals)
                    and abs(row["measured"] - end) <= 6
                ):
                    yield {"dt": intervals, "steps": changes, "error": row["measured"] - end}
            ticks = []


def zoom_profile(move, intervals):
    """Sample an absolute zoom curve on a nonuniform recorded clock.

    Stretch progress after a late tick so no large catch-up step is needed.
    No motor commands or inferred physical responses are produced.
    """
    if not intervals or not all(0.03 <= dt <= 0.15 for dt in intervals):
        raise ValueError("Bad zoom cadence")
    distance = move.delta[2]
    curve = move.zoom.curve
    phase = t = 0
    last = 0
    targets = []
    for dt in itertools.cycle(intervals):
        if phase >= curve.duration:
            break
        phase = min(curve.duration, phase + min(0.05, dt))
        t += dt
        target = round(distance * curve.fraction(phase))
        step = target - last
        if abs(step) > 12 or step * distance < 0 or abs(target) > abs(distance):
            raise AssertionError("Unsafe zoom interpolation")
        if step:
            targets.append((t, target, step))
        last = target
    if last != distance:
        raise AssertionError("Incomplete zoom path")
    return targets, t


def zoom_trials(move, sweeps):
    if not sweeps:
        raise ValueError("No audited zoom intervals")
    tests = []
    for x in sweeps:
        for i in range(len(x["dt"])):
            targets, t = zoom_profile(move, x["dt"][i:] + x["dt"][:i])
            if not targets:
                raise ValueError("Need a nonzero zoom leg")
            tests.append(
                (max(abs(k[2]) for k in targets), abs(targets[0][2]), abs(targets[-1][2]), t)
            )
    return {
        "count": len(tests),
        "max_step": max(x[0] for x in tests),
        "first": max(x[1] for x in tests),
        "last": max(x[2] for x in tests),
        "median": round(median(x[3] for x in tests), 3),
        "slowest": round(max(x[3] for x in tests), 3),
    }


def forecast(move, visit, fit, sweeps, overlap):
    zoom = zoom_trials(move, sweeps)
    axis = trial(move, fit, Scenario(), True, trace=True)
    if axis["settled"] is None:
        raise ValueError("No settled nominal axis result")
    # Reuse the measured median settling cost instead of favoring a particular
    # tick phase. A simultaneous move must wait for both mechanisms.
    axis_end = axis["elapsed"] + visit["axis_wait"]
    zoom_end = zoom["median"] + visit["zoom_wait"]
    end = max(axis_end, zoom_end) if overlap else axis_end + zoom_end
    before = 0 if overlap or move.delta[2] > 0 else zoom_end
    zstart = 0 if overlap or move.delta[2] < 0 else axis_end
    return {
        "seconds": round(end + visit["tail"], 2),
        "axes": round(axis["elapsed"], 3),
        "axis_start": round(before, 3),
        "zoom_start": round(zstart, 3),
        "zoom_curve": [
            round(move.zoom.curve.speed(i * move.zoom.curve.duration / 120), 6) for i in range(121)
        ],
        "zoom": zoom,
        "schedule": axis["samples"],
        "ok": axis["ok"],
        "requested": move.requested_seconds,
        "minimum": round(move.minimum_seconds, 3),
        "limited": move.limited,
    }
