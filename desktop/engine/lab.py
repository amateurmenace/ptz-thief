"""One offline request over a pipe. No bridge, packet reader or device transports."""

import json
import sys

from bigptz.recall_bench import Scenario, audition, make_move, trial, zoom_trials
from bigptz.transitions import seconds

# Synthetic reference response. No recordings or saved shots ship in the app.
FIT = {
    "gain": (0.48, 0.49),
    "report_period": 1.0,
    "apparent_lag": (0.65, 0.67),
    "lag_trace": [
        (0, 0.62, 0.63),
        (1.02, 0.68, 0.71),
        (2, 0.64, 0.66),
        (3, 0.66, 0.67),
    ],
}
PRESETS = {"Gentle": 0.12, "Standard": 0.28, "Brisk": 0.12}


def simulate(request):
    if set(request) != {"delta", "profile", "seconds", "overlap"}:
        raise ValueError("Unexpected request")
    delta = request["delta"]
    if (
        len(delta) != 3
        or any(type(v) is not int for v in delta)
        or any(abs(v) > limit for v, limit in zip(delta, (96, 100, 560), strict=True))
        or abs(delta[0]) + abs(delta[1]) > 154
        or not any(delta)
        or type(request["overlap"]) is not bool
    ):
        raise ValueError("Outside the modeled range")
    profile = request["profile"]
    visit = {"delta": delta, "axis_wait": 2.75, "zoom_wait": 2.0, "tail": 1.5}
    move = make_move(
        visit,
        FIT,
        236,
        profile,
        PRESETS[profile],
        seconds(request["seconds"]),
        request["overlap"],
    )
    has_axes = any(delta[:2])
    has_zoom = bool(delta[2])
    # The randomized batch never changes the chosen profile or speed.
    stress = audition(move, FIT, "holdout") if has_axes else None
    nominal = trial(move, FIT, Scenario(), True, trace=True) if has_axes else None
    zoom = (
        zoom_trials(
            move, [{"dt": [0.044, 0.047, 0.051, 0.046, 0.054, 0.045, 0.064, 0.043]}]
        )
        if has_zoom
        else None
    )
    a = (nominal["elapsed"] + visit["axis_wait"]) if nominal else 0
    z = (zoom["median"] + visit["zoom_wait"]) if zoom else 0
    staged = not request["overlap"]
    a0 = z if staged and delta[2] < 0 and has_axes else 0
    z0 = a if staged and delta[2] > 0 else 0
    axis = [] if not nominal else nominal["samples"]
    return {
        "profile": profile,
        "limited": move.limited,
        "minimum": move.minimum_seconds,
        "total": (a + z if staged else max(a, z)) + visit["tail"],
        "start": [a0, z0],
        "axis": [[t, x, y] for t, x, y in axis],
        "zoom": zoom,
        "curve": [
            move.zoom.curve.speed(i * move.zoom.curve.duration / 120)
            for i in range(121)
        ],
        "tests": stress,
        "nominal": nominal["ok"] if nominal else None,
    }


if __name__ == "__main__":
    print(
        json.dumps(
            simulate(json.loads(sys.stdin.buffer.readline(2048))), allow_nan=False
        )
    )
