"""Audit the most recent pan/tilt test in the local journal. No hardware interaction."""

from .axis_run import (
    DIRECTIONS,
    LEVEL,
    MAX_CROSS,
    MAX_SPAN,
    PULSE,
    RETURN,
    ShortAxes,
    displacement,
)


def last_attempt(entries, prefix="axis_test"):
    # Keep the last attempt even when a later session never starts a test.
    # A partial or interrupted test must never inherit an earlier pass.
    run = []
    current = False
    previous = None
    for row in entries:
        kind = row.get("event")
        if kind == prefix + "_motion" and row.get("leg") == 1:
            run = [previous, row]
            current = True
        elif current:
            if kind in ("established", "socket_closed", "link_failed", "receive_timeout"):
                current = False
            elif kind in (
                prefix + "_motion",
                prefix + "_result",
                "jog_submitted",
                "neutral_submitted",
                "zoom_target",
            ):
                run.append(row)
                if len(run) >= 4 * len(DIRECTIONS):
                    current = False
        previous = row
    return run


def vector(raw):
    if not isinstance(raw, list) or len(raw) != 4 or not all(type(n) is int for n in raw):
        raise ValueError("Expected four raw position readings")
    return raw


def axis_checks(entries, *, short=False, diagnostic=False):
    prefix = "short_axis" if short else "axis_test"
    duration = ShortAxes.duration if short else PULSE
    run = last_attempt(entries, prefix)
    if not run:
        raise ValueError("No axis motion recorded yet")
    sid = run[1]["session"]
    results = []
    report = {
        "session": sid,
        "requested_ms": round(duration * 1000),
        "readings_passed": False,
        "automatic_recall": False,
        "neutral_submissions": 0,
        "steps": results,
    }
    # A stationary reading can drift slightly before the first command.
    # Offsets use the original baseline, motion uses each step's origin.
    origin = vector(run[1].get("baseline", run[1]["origin"]))
    # Older journals have no separate starting sample. In offline reports
    # only, check whether all eight offsets agree on one nearby baseline.
    # Hardware callers must use directly recorded evidence.
    if diagnostic and "baseline" not in run[1] and len(run) >= 4:
        first = run[3]
        offset = first.get("offset")
        if (
            first.get("event") == prefix + "_result"
            and isinstance(offset, list)
            and len(offset) == 2
            and all(type(x) is int for x in offset)
        ):
            end = vector(first["to_raw"])
            implied = [end[i] - offset[i] for i in (0, 1)] + origin[2:]
            if origin != implied and max(map(abs, displacement(origin, implied))) <= 3:
                report["baseline_source"] = "Inferred from legacy offsets for offline analysis only"
                report["first_command_origin"] = origin
                origin = implied
    report["baseline"] = origin
    previous = origin
    signed = {}
    for i, (name, axis, sign) in enumerate(DIRECTIONS):
        segment = run[i * 4 : i * 4 + 4]
        problem = f"Missing or inconsistent evidence for move {i + 1} ({name})"
        events = ["jog_submitted", prefix + "_motion", "neutral_submitted", prefix + "_result"]
        if any(
            not row or row.get("session") != sid or row.get("event") != events[j]
            for j, row in enumerate(segment)
        ):
            return {**report, "reason": problem}
        if len(segment) >= 3:
            report["neutral_submissions"] += 1
        if len(segment) < 4:
            return {**report, "reason": problem}
        jog, motion, neutral, result = segment
        before, after = vector(result["from_raw"]), vector(result["to_raw"])
        delta, offset = displacement(before, after), displacement(origin, after)
        expected = [0, 0]
        expected[axis] = LEVEL * sign
        if (
            any(row.get("leg") != i + 1 or row.get("direction") != name for row in (motion, result))
            or jog.get("channel") != "pan_tilt"
            or jog.get("raw_delta") != expected
            or motion["level"] != LEVEL
            or motion["requested_ms"] != round(duration * 1000)
            or motion["origin"] != before
            or motion.get("baseline", origin) != origin
            or max(map(abs, displacement(previous, before))) > 3
            or not jog["t"] <= motion["t"] <= neutral["t"] <= result["t"]
            or result["motion"] != delta[axis]
            or result["cross"] != delta[1 - axis]
            or result["offset"] != list(offset[:2])
        ):
            return {**report, "reason": problem}
        results.append(
            {
                k: result[k]
                for k in ("direction", "motion", "cross", "offset", "pulse_ms", "settle_ms")
            }
        )
        signed.setdefault(name, []).append(delta[axis])
        previous = after
        if (
            not 4 <= sign * delta[axis] <= MAX_SPAN
            or abs(delta[1 - axis]) > MAX_CROSS
            or max(map(abs, offset[:2])) > (RETURN if i % 2 else MAX_SPAN)
            or abs(offset[2]) > MAX_CROSS
            or abs(offset[3]) > 3
            or abs(signed[name][0] - delta[axis]) > 5
            or not 1000 * duration <= result["pulse_ms"] <= 1000 * duration + 55
            or not 1700 <= result["settle_ms"] <= 5800
        ):
            return {**report, "reason": f"Outside test limits on move {i + 1} ({name})"}
    return {
        **report,
        "readings_passed": True,
        "signed_travel_raw": signed,
        "final_offset_raw": results[-1]["offset"],
        "max_cross_raw": max(abs(r["cross"]) for r in results),
        "max_return_error_raw": max(max(map(abs, r["offset"])) for r in results[1::2]),
        "scope": "This audit checks small axis steps only. See recall-report for combined readings.",
    }
