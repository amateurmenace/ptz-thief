"""Offline corroboration from measured, picture-matched returns on one mounting."""

from collections import Counter

from .axis_report import vector
from .axis_run import DIRECTIONS, LEVEL, ShortAxes, displacement
from .framing import matching
from .zoom_run import TOLERANCE

AXES = {name: (axis, sign) for name, axis, sign in DIRECTIONS}
GROUP = ["jog_submitted", "visual_axis_motion", "neutral_submitted", "visual_axis_result"]


def audited_travel(group, target):
    """Accept one measured signed delta, never an estimate from sent commands."""
    if [r["event"] for r in group] != GROUP:
        return None
    jog, move, neutral, result = group
    direction = move["direction"]
    axis, sign = AXES[direction]
    raw = [0, 0]
    raw[axis] = sign * LEVEL
    before, after = vector(result["from_raw"]), vector(result["to_raw"])
    delta = displacement(before, after)
    if (
        jog["raw_delta"] != raw
        or move["level"] != LEVEL
        or move["requested_ms"] != round(1000 * ShortAxes.duration)
        or move["leg"] != result["leg"]
        or direction != result["direction"]
        or move["origin"] != before
        or not jog["t"] <= move["t"] <= neutral["t"] <= result["t"]
        or not 185 <= result["pulse_ms"] <= 240
        or not 1700 <= result["settle_ms"] <= 5800
        or result["motion"] != delta[axis]
        or result["cross"] != delta[1 - axis]
        or not 4 <= sign * delta[axis] <= 8
        or abs(delta[1 - axis]) > 2
        or abs(delta[2]) > 2
        or abs(delta[3]) > 3
        or abs(target[axis] - after[axis]) >= abs(target[axis] - before[axis])
    ):
        return None
    return direction, delta[axis]


def return_steps(events, since, targets):
    """Require two identical observations within a single verified return.

    No reference, movement or position is carried forward. Only a repeated
    signed step size can corroborate a response after the next fresh check.
    """
    if not targets:
        return set()
    expected = {str(n): list(pose) for n, pose in targets.items()}
    session, leg = None, None
    accepted = {}
    for row in events:
        if row["t"] < since:
            continue
        event = row["event"]
        if event == "visual_start":
            eligible = row.get("training") is True and row.get("targets") == expected
            session = row["session"] if eligible else None
            references = {}
            leg = None
        elif row.get("session") != session or event in (
            "established",
            "receive_timeout",
            "link_failed",
            "socket_closed",
            "visual_end",
        ):
            session = None
        elif session is None:
            continue
        elif event == "visual_leg":
            leg = row
            records = []
        elif leg and event in GROUP:
            if event != "jog_submitted" or row.get("channel") == "pan_tilt":
                records.append(row)
        elif leg and event == "visual_stop":
            n = str(leg["number"])
            target = vector(leg["target"])
            leg = None
            pose = vector(row["pose"])
            error = displacement(target, pose)
            if (
                str(row["number"]) != n
                or n not in expected
                or row.get("matched") is not True
                or not matching(row["samples"])
                or list(error) != row["error"]
                or max(map(abs, error[:3])) > 3
                or abs(error[3]) > TOLERANCE
            ):
                session = None
                continue
            if row["reference"] is True and target == expected[n] and n not in references:
                references[n] = pose
                continue
            if (
                row["reference"] is not False
                or target != references.get(n)
                or len(records) != 4 * row["steps"]
                or not 1 <= row["steps"] <= 38
            ):
                session = None
                continue
            moves = [r["leg"] for r in records if r["event"] == "visual_axis_motion"]
            if not moves or moves != list(range(moves[0], moves[0] + row["steps"])):
                continue
            travel = Counter(
                audited_travel(records[i : i + 4], target) for i in range(0, len(records), 4)
            )
            if None not in travel:
                accepted[n] = {k for k, v in travel.items() if v >= 2}
    return set().union(*accepted.values())
