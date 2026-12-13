"""Relative shot comparison and bounded decisions using measured response sizes."""

from .axis_report import axis_checks
from .axis_run import DIRECTIONS, RETURN
from .framing import matching
from .lenses import Profiles
from .presets import Presets
from .session_report import rows, zoom_checks
from .zoom_stop import zoom_marks


def response_table(steps):
    responses = {}
    for name, axis, sign in DIRECTIONS[:4]:
        pair = [s for s in steps if s["direction"] == name]
        if len(pair) != 2 or any(sign * s["motion"] < 4 for s in pair):
            raise ValueError("Two measured responses are required per direction")
        responses[axis, sign] = {
            (s["motion"], s["cross"]) if axis == 0 else (s["cross"], s["motion"]) for s in pair
        }
    return responses


def next_step(pose, start, goal, responses):
    """Consider both measured outcomes before selecting a single axis."""
    residual = tuple(goal[i] - pose[i] for i in (0, 1))
    excess = sum(max(0, abs(x) - RETURN) for x in residual)
    for axis in sorted((0, 1), key=lambda i: -abs(residual[i])):
        if abs(residual[axis]) <= RETURN or residual[axis] * (goal[axis] - start[axis]) <= 0:
            continue
        sign = 1 if residual[axis] > 0 else -1
        next_poses = {(pose[0] + x, pose[1] + y) for x, y in responses[axis, sign]}
        if any(
            sum(max(0, abs(goal[i] - q[i]) - RETURN) for i in (0, 1)) >= excess
            or any(
                q[i] < min(start[i], goal[i]) - RETURN or q[i] > max(start[i], goal[i]) + RETURN
                for i in (0, 1)
            )
            for q in next_poses
        ):
            continue
        return axis, sign, next_poses
    return None


def round_trip(distance, steps):
    """Offline only. Branch at every step over both measured responses.

    Model a fresh settled reading before choosing each next axis. A choice
    is accepted only when both observed outcomes reduce excess error, stay
    in the shot corridor, and avoid reversing on the way to a mark.
    """
    responses = response_table(steps)
    origin = (0, 0)
    poses = {origin}
    outcomes = []
    for goal, start in ((distance, origin), (origin, distance)):
        hits = set()
        visited = set()
        slowest = 0
        for n in range(33):
            pending = set()
            for pose in sorted(poses):
                residual = tuple(goal[i] - pose[i] for i in (0, 1))
                excess = sum(max(0, abs(x) - RETURN) for x in residual)
                if not excess:
                    hits.add(pose)
                    slowest = max(slowest, n)
                    continue
                if n == 32 or len(visited) >= 4096:
                    return {
                        "complete": False,
                        "reason": "Simulation budget reached",
                        "legs": outcomes,
                    }
                visited.add(pose)
                choice = next_step(pose, start, goal, responses)
                if choice:
                    pending.update(choice[2])
                else:
                    return {
                        "complete": False,
                        "reason": "No measured step fits this remaining error",
                        "remaining_raw": residual,
                        "legs": outcomes,
                    }
            if not pending:
                break
            poses = pending
        outcomes.append(
            {
                "goal_raw": goal,
                "longest_path_steps": slowest,
                "distinct_endpoints": len(hits),
                "largest_residual_raw": [max(abs(goal[i] - h[i]) for h in hits) for i in (0, 1)],
            }
        )
        poses = hits
    return {"complete": True, "legs": outcomes}


def compare(book, profile, axes, zoom):
    marks = zoom_marks(book, profile)
    if book.error or not all(k in marks for k in ("1", "2")):
        raise ValueError("Shots 1 and 2 require the same current lens mounting and range")
    a, b = book.shots["1"], book.shots["2"]
    if not a.get("session") or a["session"] != b.get("session"):
        raise ValueError("No shared position reference between saved shots")
    fields = ("pan_raw", "tilt_raw", "zoom_raw")
    if not all(type(shot.get(field)) is int for field in fields for shot in (a, b)):
        raise ValueError("Incomplete raw positions")
    delta = {field: b[field] - a[field] for field in fields}
    runs = zoom["automatic_runs"]
    last = runs[-1] if runs else {}
    zoom_match = bool(
        last.get("pass")
        and sorted(x["target"] for x in last["results"]) == sorted([marks["1"], marks["2"]] * 2)
    )
    passed = axes.get("readings_passed", False)
    result = {
        "mode": "offline",
        "automatic_recall": False,
        "shot_1_to_2_raw": delta,
        "zoom_latest_test_matches_numbers": zoom_match,
        "axis_check": "passed" if passed else axes.get("reason", "No axis test recorded"),
        "scope": "Relative differences only. No live origin, lens alignment or image match is established.",
    }
    if not passed:
        return result
    result["simulated_pan_tilt"] = round_trip((delta["pan_raw"], delta["tilt_raw"]), axes["steps"])
    result["assumptions"] = (
        "At each simulated stop, either measured response could repeat, including its cross-axis change. "
        "The model assumes a common origin and excludes new drift, backlash and unmeasured responses. "
        "A complete simulation does not qualify a move."
    )
    return result


def last_trip(events):
    """Summarize the last combined run. Never infer a stopped camera from a sent command."""
    run = None
    active = False
    for row in events:
        event = row["event"]
        if event == "recall_start":
            run = {
                "source": row.get("source", "recall"),
                "session": row["session"],
                "state": "incomplete",
                "steps": 0,
                "neutral_submissions": 0,
                "settled_steps": 0,
                "zoom_results": [],
                "stops": [],
                "image_verified": False,
            }
            active = True
            targets = row["targets"]
            start = row["t"]
            valid = True
            continue
        if not active:
            if event == "recall_end" and not row.get("passed"):
                run = {
                    "state": "stopped",
                    "reason": row["reason"],
                    "session": row["session"],
                    "stops": [],
                }
            continue
        if event in ("established", "socket_closed") or row.get("session") != run["session"]:
            active = False
            continue
        if event == "recall_axis_motion":
            run["steps"] += 1
            valid &= row["leg"] == run["steps"] == run["settled_steps"] + 1
        elif event == "neutral_submitted":
            run["neutral_submissions"] += 1
            valid &= run["steps"] == run["neutral_submissions"]
        elif event == "recall_axis_result":
            run["settled_steps"] += 1
            valid &= row["leg"] == run["settled_steps"] == run["neutral_submissions"]
        elif event in ("recall_zoom_result", "recall_zoom_verified"):
            run["zoom_results"].append([row["target"], row["measured"]])
            valid &= abs(row["target"] - row["measured"]) <= 6
        elif event == "recall_stop":
            n = row["number"]
            pan, tilt, _, zoom = row["measured"]
            target = targets[str(n)]
            error = [v - g for v, g in zip((pan, tilt, zoom), target, strict=True)]
            valid &= (
                row["target"] == target
                and n == len(run["stops"]) + 1
                and row["error"] == error
                and max(map(abs, error)) <= 6
                and run["steps"] == run["settled_steps"]
                and sum(s["steps"] for s in run["stops"]) + row["steps"] == run["steps"]
            )
            run["stops"].append(
                {k: row[k] for k in ("number", "steps", "elapsed_s", "measured", "error")}
            )
        elif event == "recall_end":
            active = False
            run["reason"] = row["reason"]
            run["elapsed_s"] = round(row["t"] - start, 2)
            if not row["passed"]:
                run["state"] = "stopped"
            elif (
                valid
                and row["steps"]
                == run["steps"]
                == run["settled_steps"]
                == run["neutral_submissions"]
                and row["stops"] == len(run["stops"]) == 2
                and [z[0] for z in run["zoom_results"]] == [targets[k][2] for k in ("1", "2")]
            ):
                run["state"] = "readings passed"
    return run


def review(directory, cfg):
    book = Presets(directory / "sony-presets.json", cfg["camera_id"])
    profile = Profiles(directory / "lenses.json", cfg["hardware"]["lens"]).status()
    log = directory / "raveneye.jsonl"
    events = list(rows(log))
    short = next(
        (
            r["event"] == "short_axis_motion"
            for r in reversed(events)
            if r.get("event") in ("short_axis_motion", "axis_test_motion")
        ),
        False,
    )
    try:
        axes = axis_checks(events, short=short, diagnostic=True)
    except ValueError as exc:
        axes = {"reason": str(exc)}
    result = compare(book, profile, axes, zoom_checks(events))
    result["axis_step_ms"] = axes.get("requested_ms")
    if "baseline_source" in axes:
        result["axis_baseline_source"] = axes["baseline_source"]
    result["last_combined_run"] = last_trip(events)
    attempts = visual_runs(events)
    result["last_picture_check"] = attempts[-1] if attempts else None
    # Historical matches are separate from the current attempt. Never combine
    # visits across two sessions or imply that they authorize a new movement.
    result["picture_check_history"] = [
        {
            "session": a["session"],
            "state": a["state"],
            "reason": a.get("reason"),
            "matched_returns": [s for s in a["stops"] if s["matched"] and not s["reference"]],
            "both_returns_verified": a["both_returns_verified"],
        }
        for a in attempts[-5:-1]
    ]
    # An interrupted attempt always remains the latest. Keep earlier readings
    # visible separately. They are historical evidence only.
    previous = None
    attempt = []
    for row in events:
        if row["event"] == "recall_start":
            attempt = [row]
        elif attempt:
            attempt.append(row)
            if row["event"] == "recall_end":
                run = last_trip(attempt)
                if run["state"] == "readings passed":
                    previous = run
                attempt = []
    result["last_completed_readings"] = previous
    return result


def last_visual(events):
    attempts = visual_runs(events)
    return attempts[-1] if attempts else None


def visual_runs(events):
    """Distinguish learned frames from a subsequent measured return, even on an interrupted run."""
    attempts = []
    result = None
    for row in events:
        event = row.get("event")
        if event == "visual_start":
            if result and result["state"] == "incomplete":
                result["state"] = "interrupted"
            pending = None
            valid_steps = True
            result = {
                "session": row["session"],
                "training": row["training"],
                "state": "incomplete",
                "axis_commands": 0,
                "axis_neutrals": 0,
                "settled_steps": 0,
                "stops": [],
                "both_returns_verified": False,
            }
            attempts.append(result)
        if not result or result["state"] != "incomplete":
            continue
        if row.get("session") != result["session"] or event in (
            "socket_closed",
            "receive_timeout",
            "link_failed",
        ):
            result["state"] = "interrupted"
        elif event == "visual_leg":
            result["last_destination"] = row["number"]
        elif event == "visual_axis_motion":
            result["axis_commands"] += 1
            valid_steps &= pending is None and row.get("leg") == result["axis_commands"]
            pending = result["last_step"] = {
                "number": row.get("leg"),
                "direction": row.get("direction"),
                "neutral_submitted": False,
                "settled_reading": False,
            }
        elif event == "neutral_submitted" and pending:
            valid_steps &= not pending["neutral_submitted"]
            pending["neutral_submitted"] = True
            result["axis_neutrals"] += 1
        elif event == "visual_axis_result":
            if (
                not pending
                or pending["number"] != row.get("leg")
                or not pending["neutral_submitted"]
            ):
                valid_steps = False
                continue
            pending.update(settled_reading=True, motion_raw=row.get("motion"))
            result["settled_steps"] += 1
            pending = None
        elif event == "visual_stop":
            samples = row["samples"]
            valid = (
                matching(samples)
                and row["matched"] is True
                and len(row["error"]) == 4
                and max(map(abs, row["error"][:3])) <= 3
                and abs(row["error"][3]) <= 6
            )
            result["stops"].append(
                {
                    "number": row["number"],
                    "reference": row["reference"],
                    "matched": valid,
                    "raw_error": row["error"],
                    "shift_cells": [[m["dx"], m["dy"]] for m in samples],
                    "lowest_correlation": min((m["score"] for m in samples), default=None),
                }
            )
        elif event == "visual_end":
            result["state"] = "complete" if row["passed"] else "stopped"
            result["reason"] = row["reason"]
            stops = result["stops"]
            result["both_returns_verified"] = bool(
                result["training"]
                and row["passed"] is True
                and row["stops"] == 4
                and valid_steps
                and not pending
                and row.get("steps", 0) == result["settled_steps"]
                and all(s["matched"] for s in stops)
                and [(s["number"], s["reference"]) for s in stops]
                == [(1, True), (2, True), (1, False), (2, False)]
            )
    return attempts
