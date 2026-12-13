"""HDMI 6 picture controls. Single allowlist for both native SDK helpers."""
import math

# Camera Control Protocol, groups Lens, Video, Color Correction. Exclude
# format, media, transport, resets, motor zoom, routing and other destinations.
F, B, H, I, V = 0x63636670, 0x63637338, 0x63637331, 0x63637333, 0x63637662
FIELDS = {
    "iris": (0, 3, F, [(0, 1)]),
    "autoIris": (0, 5, V, []),
    "wb": (1, 2, H, [(2500, 10000), (-50, 50)]),
    "duration": (1, 5, I, [(1, 42000)]),
    "detail": (1, 8, B, [(0, 3)]),
    "ae": (1, 10, B, [(0, 4)]),
    "angle": (1, 11, I, [(100, 36000)]),
    "speed": (1, 12, I, [(60, 5000)]),
    "db": (1, 13, B, [(-12, 36)]),
    "iso": (1, 14, I, [(100, 25600)]),
    "lift": (8, 0, F, [(-2, 2)] * 4),
    "gamma": (8, 1, F, [(-4, 4)] * 4),
    "gain": (8, 2, F, [(0, 16)] * 4),
    "offset": (8, 3, F, [(-8, 8)] * 4),
    "contrast": (8, 4, F, [(0, 1), (0, 2)]),
    "mix": (8, 5, F, [(0, 1)]),
    "color": (8, 6, F, [(-1, 1), (0, 2)]),
}


def valid_read(key, values):
    if type(key) is not str or key not in FIELDS or type(values) is not list:
        return False
    _, _, kind, bounds = FIELDS[key]
    return len(values) == len(bounds) and all(
        type(v) in (int, float) and math.isfinite(v) and lo <= v <= hi
        and (kind == F or int(v) == v)
        for v, (lo, hi) in zip(values, bounds)
    )


def valid_edit(key, current, index, previous, value):
    if (not valid_read(key, current) or type(index) is not int
            or type(value) not in (int, float) or type(previous) not in (int, float)):
        return False
    if key == "autoIris":
        return index == previous == 0 and value == 1
    if not 0 <= index < len(current) or current[index] != previous:
        return False
    if key == "wb" and index == 0 and not 3200 <= value <= 5600:
        return False
    updated = current.copy()
    updated[index] = value
    return valid_read(key, updated)


if __name__ == "__main__":
    # Generate the same fixed bounds at compile time for the macOS helper.
    for name, (group, param, kind, bounds) in FIELDS.items():
        limits = ",".join("{%s,%s}" % pair for pair in bounds)
        print('{"%s",%d,%d,%d,%d,{%s}},' % (name, group, param, kind, len(bounds), limits))
