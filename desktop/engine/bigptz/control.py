"""One event loop owns all state. No smoothing, queued moves or automatic restart."""

import math
import time
from dataclasses import dataclass

from .adapters import Atem, RavenEye, Simulator, Unavailable

CHANNELS = ("pan_tilt", "zoom", "focus")


@dataclass
class Jog:
    deadline: float
    command: tuple


class Coordinator:
    def __init__(self, cfg, mode, clock=time.monotonic):
        if mode not in {"simulation", "hardware"}:
            raise ValueError("mode")
        self.cfg, self.mode, self.clock = cfg, mode, clock
        self.raven = Simulator("raveneye") if mode == "simulation" else RavenEye()
        self.atem = Simulator("atem") if mode == "simulation" else Atem(cfg)
        self.armed = False
        self.active = {}
        self.owner = self.sony_seen = None
        self.interlock = set()
        self.reason = "Startup"
        self.generation = 0
        self.zoom_confirmed = False

    def adapter(self, channel):
        if channel not in CHANNELS:
            raise ValueError("Unknown channel")
        return self.atem if channel == "focus" else self.raven

    def blocked(self, key):
        adapter = self.adapter(key)
        if not adapter.ready:
            return adapter.reason or "Unavailable"
        if hasattr(adapter, "blocked"):
            return adapter.blocked(key)
        return None

    def arm(self):
        self.tick()
        if not any(not self.blocked(k) for k in CHANNELS):
            raise Unavailable("No verified hardware channel available")
        if not self.armed:
            self.reason, self.armed = "Armed", True

    def stop(self, channel=None, reason="Operator stop", sony_release=False):
        if channel is not None:
            self.adapter(channel)
        self.generation += 1
        errors = []
        for key in [channel] if channel else CHANNELS:
            if sony_release:
                self.interlock.discard(key)
            if key not in self.active:
                continue
            if self.owner == "sony" and not sony_release:
                self.interlock.add(key)
            del self.active[key]
            try:
                self.adapter(key).stop(key)
            except Exception as exc:  # noqa: BLE001 - finish stopping every other channel on any adapter error
                errors.append(str(exc))
        if not self.active:
            self.owner = None
        self.reason = reason
        if errors:
            self.armed = False
            if self.active:
                self.stop(reason="Stop failed")
            self.reason = "Stop delivery unconfirmed: " + ", ".join(errors)
            raise Unavailable(self.reason)

    def disarm(self, reason="Disarmed"):
        self.armed = False
        self.stop(reason=reason)

    def reconnect(self, reason="Session reset"):
        self.disarm(reason)
        self.sony_seen = None

    def tick(self):
        self._tick_at(self.clock())

    def _tick_at(self, now):
        if self.mode == "hardware":
            try:
                self.atem.health()
            except Unavailable as exc:
                self.disarm(str(exc))
        for key, jog in list(self.active.items()):
            if now >= jog.deadline:
                self.stop(key, "Jog expired")

    def focus_offset(self, value):
        # The SDK fixed-point value has 11 fractional bits.
        units = max(1, min(20, round(abs(value) * self.cfg["focus_step"] * 2048)))
        return math.copysign(units / 2048, value)

    def move(self, source, channel, *values, ms=None, generation=None, step=False):
        if source not in {"sony", "companion", "page", "cli"}:
            raise ValueError("Unknown source")
        adapter = self.adapter(channel)
        if len(values) != (2 if channel == "pan_tilt" else 1) or any(
            not math.isfinite(v) or abs(v) > 1 for v in values
        ):
            raise ValueError("Invalid normalized command")
        if not any(values):
            return self.stop(channel, "Release", source == "sony")
        duration = self.cfg["jog_ms"] if ms is None else ms
        if not 50 <= duration <= 350:
            raise ValueError("Jog must be 50 to 350 ms")
        self.tick()
        if generation is not None and generation != self.generation:
            raise Unavailable("Request predates stop")
        if not self.armed:
            raise Unavailable("Disarmed")
        if source == "sony" and channel in self.interlock:
            raise Unavailable("Waiting for Sony release")
        if self.owner and self.owner != source:
            self.stop(reason="Input owner changed")
        if reason := self.blocked(channel):
            raise Unavailable(reason)
        if channel == "pan_tilt" and values[1] and not self.tilt_available():
            raise Unavailable("Tilt has not been confirmed")
        if channel == "zoom" and self.mode == "hardware" and not self.zoom_confirmed:
            raise Unavailable("Current lens has no confirmed zoom range")
        if channel == "zoom" and self.mode == "hardware" and channel in self.active:
            raise Unavailable("Wait for the current zoom jog to end")
        if channel == "focus":
            if channel in self.active:
                raise Unavailable("One focus step per jog")
            values = (self.focus_offset(values[0]),)
        if channel in self.active:
            deadline = self.active[channel].deadline  # no renewal beyond first jog
        else:
            deadline = self.clock() + duration / 1000
        self.owner = source
        self.active[channel] = Jog(deadline, values)
        try:
            if channel == "zoom" and self.mode == "hardware":
                adapter.send(channel, values, deadline=deadline)
            else:
                adapter.send(channel, values)
        except Exception as exc:
            self.disarm(f"{adapter.target} delivery failed")
            raise Unavailable(str(exc)) from exc
        if step:
            self.stop(channel, "One step", sony_release=True)
        self.reason = f"{source} {channel}"

    def tilt_available(self):
        return self.mode == "simulation" or (
            self.raven.ready and "pan_tilt" in getattr(self.raven, "verified", set())
        )

    def status(self):
        self.tick()
        now = self.clock()
        return {
            "mode": self.mode,
            "armed": self.armed,
            "owner": self.owner,
            "reason": self.reason,
            "stop_generation": self.generation,
            "waiting_for_sony_release": sorted(self.interlock),
            "sony_last_seen_s": None if self.sony_seen is None else round(now - self.sony_seen, 3),
            "tilt_available": self.tilt_available(),
            "receiver_expiry_ms": None,
            "physical_feedback": None,
            "active": {
                k: {"command": j.command, "remaining_ms": max(0, round((j.deadline - now) * 1000))}
                for k, j in self.active.items()
            },
            "channels": {
                k: {
                    "target": self.adapter(k).target,
                    "available": not self.blocked(k),
                    "reason": self.blocked(k),
                }
                for k in CHANNELS
            },
            "disabled": [
                "autofocus",
                "iris",
                "presets",
                "absolute positions",
                "tracking",
                "calibration",
            ],
            "last_raveneye_command": self.raven.last if self.raven.target == "raveneye" else None,
            "last_ethernet_command": self.raven.last
            if self.raven.target == "middle_control_ethernet"
            else None,
            "last_atem_command": self.atem.last,
        }
