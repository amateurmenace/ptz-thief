"""Summarize local application journals without opening a controller or hardware socket."""

import json
from bisect import bisect_left
from collections import Counter
from datetime import datetime
from statistics import median

from .visca import ACCEPTED, COMMAND, ONE_PUSH, REPLY, motion, unpack


def rows(path):
    with path.open() as stream:
        for line in stream:
            if not line.endswith("\n"):
                # The logger may be appending its final line.
                break
            data = json.loads(line)
            if isinstance(data, dict):
                yield data


def latest(directory, cfg):
    start, end, sid = None, None, None
    counts = Counter()
    targets = []
    stops = Counter()
    intervals = []
    lead, ages = [], []
    neutrals = []
    response_ms = []
    waiting = False
    last_target = None
    for row in rows(directory / "raveneye.jsonl"):
        kind = row.get("event")
        if kind == "established":
            start, end, sid = row["t"], None, row["session"]
            counts.clear()
            targets.clear()
            stops.clear()
            intervals.clear()
            neutrals.clear()
            ages.clear()
            lead.clear()
            waiting = False
            last_target = None
        if start is None or end is not None or sid != row.get("session"):
            continue
        if kind == "socket_closed":
            end = row["t"]
            if invalid := row.get("counts", {}).get("invalid"):
                counts["invalid_frames"] = invalid
        elif kind == "jog_submitted" and row.get("channel") == "pan_tilt":
            counts["pan_tilt_updates"] += 1
            if all(row["raw_delta"]):
                counts["diagonal_updates"] += 1
        elif kind in ("receive_timeout", "receive_restored", "link_failed", "early_stop"):
            counts[kind] += 1
        elif kind == "zoom_target":
            targets.append(row["target_raw"])
            if waiting:
                counts["zoom_wait_recovered"] += 1
                waiting = False
            # Older traces only had a wall-clock stamp, which includes log I/O.
            if "interval_ms" in row:
                if row["interval_ms"] is not None:
                    intervals.append(row["interval_ms"])
            elif last_target is not None and row["t"] >= last_target:
                intervals.append(round((row["t"] - last_target) * 1000, 2))
            last_target = row["t"]
            if "feedback_age_ms" in row:
                ages.append(row["feedback_age_ms"])
            if "reading_raw" in row:
                lead.append(abs(row["target_raw"] - row["reading_raw"]))
        elif kind == "zoom_wait":
            waiting = True
            counts["zoom_waits"] += 1
        elif kind == "zoom_paused":
            stops[row["reason"]] += 1
            waiting = False
        elif kind in ("neutral_submitted", "zoom_updates_ended", "neutral_repeat"):
            if kind == "neutral_submitted":
                neutrals.append(row["t"])
            counts[kind] += 1
            if kind == "zoom_updates_ended":
                waiting = False
                last_target = None
    if start is None:
        raise ValueError("No established RavenEye session in the local journal")
    neutrals.sort()
    pending = {}
    levels = [set(), set()]
    for row in rows(directory / "sony.jsonl"):
        t = row.get("time", 0)
        peer = row.get("peer")
        if (
            t < start
            or (end is not None and t > end)
            or not isinstance(peer, list)
            or len(peer) != 2
            or peer[0] != cfg["sony_controller_ip"]
        ):
            continue
        replies = [unpack(bytes.fromhex(tx)) for tx in row.get("tx", [])]
        if "sdk_accepted" in row:
            for kind, seq, body in replies:
                sent, category = pending.pop((peer[1], seq), (None, None))
                if (
                    kind == REPLY
                    and sent is not None
                    and 0 <= t - sent <= 1
                    and row["sdk_accepted"] is True
                    and body == ACCEPTED[1]
                ):
                    counts[category + "_sdk_accepted"] += 1
            continue
        if row.get("mode") != "hardware" or not row.get("rx"):
            continue
        kind, seq, body = unpack(bytes.fromhex(row["rx"]))
        if kind == COMMAND and body == ONE_PUSH:
            if (REPLY, seq, ACCEPTED[0]) in replies:
                counts["one_push_ack"] += 1
                pending[(peer[1], seq)] = (t, "one_push")
            else:
                counts["one_push_refused"] += 1
            continue
        move = motion(body) if kind == COMMAND else None
        if move is None:
            continue
        channel, values, _ = move
        if not any(values):
            counts[channel + "_releases"] += 1
            begin, end_ns, relay = (
                row.get(k) for k in ("handler_start_ns", "handler_end_ns", "relay_ms")
            )
            if channel == "pan_tilt" and all(type(x) is int for x in (begin, end_ns, relay)):
                # Exclude subsequent center repeats, stale leases and old journal rows.
                n = bisect_left(neutrals, begin / 1e9)
                if n < len(neutrals) and neutrals[n] <= end_ns / 1e9:
                    latency = neutrals[n] * 1000 - relay
                    if 0 <= latency <= 1000:
                        response_ms.append(round(latency, 2))
        elif (REPLY, seq, ACCEPTED[0]) not in replies:
            counts[channel + "_refused"] += 1
        else:
            counts[channel + "_ack"] += 1
            if channel == "focus":
                pending[(peer[1], seq)] = (t, "focus")
            if channel == "pan_tilt":
                for axis, v in zip(levels, values, strict=True):
                    if v:
                        axis.add(round(abs(v) * 24))
    return {
        "session": sid,
        "start": datetime.fromtimestamp(start).astimezone().isoformat(timespec="seconds"),
        "close_recorded": end is not None,
        "counts": dict(counts),
        "relay_to_neutral_ms": {
            "count": len(response_ms),
            "median": round(median(response_ms), 2) if response_ms else None,
            "max": max(response_ms, default=None),
            "scope": "Companion receipt to local neutral submission. Excludes the controller, Wi-Fi delivery, mechanics and video delay.",
        },
        "pan_levels": sorted(levels[0]),
        "tilt_levels": sorted(levels[1]),
        "zoom_targets": len(targets),
        "zoom_target_span_raw": [min(targets), max(targets)] if targets else None,
        "zoom_pauses": dict(stops),
        "zoom_timing": {
            "median_interval_ms": round(median(intervals), 2) if intervals else None,
            "max_interval_ms": max(intervals, default=None),
            "intervals_over_75_ms": sum(i > 75 for i in intervals),
            "max_feedback_age_at_send_ms": max(ages, default=None),
            "max_target_lead_raw": max(lead, default=None),
        },
        "limits": "Latest established RavenEye connection, possibly several Start windows. Application logs only. Physical motion, lens response, knob position and stop delivery are unmeasured.",
    }


def zoom_checks(events):
    """Keep incomplete selections separate from measured stops, per connection."""
    session = None
    results = []
    automatic = []
    batch = leg = None
    attempt = None
    for row in events:
        kind = row.get("event")
        if kind == "established":
            session = row["session"]
            batch = leg = None
            attempt = None
        if session is None or row.get("session") != session:
            continue
        if kind == "socket_closed":
            session = attempt = None
        elif kind == "auto_zoom_leg":
            attempt = None
            if row["leg"] == 1:
                batch = {
                    "session": session,
                    "time": datetime.fromtimestamp(row["t"])
                    .astimezone()
                    .isoformat(timespec="seconds"),
                    "results": [],
                    "status": "incomplete",
                    "pass": None,
                }
                automatic.append(batch)
            if not batch or row["leg"] != len(batch["results"]) + 1:
                batch = leg = None
                continue
            leg = row
        elif kind == "auto_zoom_result" and batch and leg:
            if (
                row["leg"] != leg["leg"]
                or row["target"] != leg["target"]
                or row["error"] != row["measured"] - row["target"]
            ):
                batch = leg = None
                continue
            measurements = batch["results"]
            measurements.append(
                {k: row[k] for k in ["leg", "target", "early", "measured", "error", "settle_ms"]}
            )
            leg = None
            if abs(row["error"]) > 6:
                batch.update(status="outside tolerance", **{"pass": False})
                batch = None
            elif len(measurements) == 4:
                if measurements[0]["target"] != measurements[1]["target"] and all(
                    measurements[n]["target"] == measurements[n - 2]["target"] for n in (2, 3)
                ):
                    spread = max(
                        abs(measurements[n]["measured"] - measurements[n - 2]["measured"])
                        for n in (2, 3)
                    )
                    batch.update(
                        {"repeat_spread": spread, "status": "complete", "pass": spread <= 6}
                    )
                batch = None
        elif kind == "zoom_stop_selected":
            batch = leg = None
            attempt = {
                "session": session,
                "time": datetime.fromtimestamp(row["t"]).astimezone().isoformat(timespec="seconds"),
                "number": row["number"],
                "target": row["target"],
                "origin": row["origin"],
                "direction": "tele" if row["toward_tele"] else "wide",
                "state": "no result",
                "targets_sent": 0,
                "last_sent": None,
                "measured": None,
                "error": None,
            }
            results.append(attempt)
        elif attempt is not None and kind == "zoom_target":
            attempt["targets_sent"] += 1
            attempt["last_sent"] = row["target_raw"]
        elif attempt is not None and kind == "zoom_stop_result":
            if (
                row["number"] != attempt["number"]
                or row["target"] != attempt["target"]
                or row["last_target"] != attempt["last_sent"]
                or not attempt["targets_sent"]
            ):
                attempt["state"] = "incomplete journal"
            else:
                attempt["reason"] = row["reason"]
                if row["state"] == "measured" and type(row["measured"]) is int:
                    attempt["measured"] = row["measured"]
                    attempt["error"] = row["measured"] - row["target"]
                    attempt["state"] = (
                        "measured" if row["last_target"] == row["target"] else "ended early"
                    )
                else:
                    attempt["state"] = "no settled reading"
            attempt = None
    errors = [r["error"] for r in results if r["state"] == "measured"]
    return {
        "automatic_runs": automatic,
        "attempts": results,
        "measured_after_final_target": len(errors),
        "worst_absolute_error_raw": max(map(abs, errors), default=None),
        "scope": "Motor reports across local sessions. Review individual targets and mounting changes. No physical framing or autofocus claim.",
    }
