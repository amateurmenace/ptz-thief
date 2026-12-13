"""Earlier deceleration for the RM-IP500's stepped return toward center."""

from dataclasses import dataclass

# These thresholds are Sony speed codes, independent of speed scaling.
STOP_LEVEL = {"quick_stop": 3, "firm_stop": 5}


@dataclass
class Axis:
    level: int = 0
    output: int = 0
    samples: int = 0
    changed: float = 0.0

    def drive(self, level, now, threshold):
        """Signed speed codes. Never reverse or amplify an input."""
        old = self.level
        self.level = level
        if not level or level != old or now - self.changed > 0.55:
            self.changed = now
            self.samples = 1
        elif now - self.changed >= 0.06:
            self.changed = now
            self.samples += 1

        if level == old and self.samples < 3:
            # Don't bounce out of a brake on the next copy of the same code.
            return self.output

        drop = abs(old) - abs(level)
        if old * level > 0 and drop > 0:
            # After two successive reductions, or a large drop near center,
            # cut the closing tail. The first decrease already slows the drive.
            falling = old != self.output
            if abs(level) <= threshold and (falling or drop >= 2 or abs(level) == 1):
                self.output = 0
            else:
                self.output = (1 if level > 0 else -1) * max(1, abs(level) - 2)
        else:
            # Rise, reversal, center or a deliberately held slower speed.
            self.output = level
        return self.output


class QuickStop:
    def __init__(self):
        self.axes = (Axis(), Axis())

    def apply(self, values, curves, now):
        levels = tuple(round(v * 24) for v in values)
        prior = tuple(axis.level for axis in self.axes)
        effective = [
            axis.drive(n, now, STOP_LEVEL[curve]) if curve in STOP_LEVEL else n
            for axis, n, curve in zip(self.axes, levels, curves, strict=True)
        ]
        # The observed end of a tilt sometimes adds a one-packet pan at level 1.
        # Suppress only a NEW minimum-speed component during a braking tail.
        # Existing diagonal components remain independent.
        for i in (0, 1):
            other = 1 - i
            if (
                curves[i] in STOP_LEVEL
                and abs(levels[i]) == 1
                and not prior[i]
                and levels[other]
                and not effective[other]
            ):
                effective[i] = self.axes[i].output = 0
        return tuple(n / 24 for n in effective)
