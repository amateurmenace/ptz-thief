"""Supervised joystick gestures with optional single-step, release-gated zoom."""
from .adapters import Unavailable
from .control import Coordinator
from .joystick import JoystickCoordinator


class DesktopSony(JoystickCoordinator):
    def __init__(self, cfg):
        super().__init__(cfg)
        self.held = set()

    def blocked(self, key):
        if key == "zoom":
            if not self.zoom_confirmed:
                return "Verify lens marks and enable zoom before connecting."
            return Coordinator.blocked(self, key)
        if key == "focus":
            return self.atem.reason
        return super().blocked(key)

    def start_window(self, rx):
        if self.held:
            raise Unavailable("Release the joystick and zoom controls before arming.")
        super().start_window(rx)

    def sequence_gap(self):
        if self.armed:
            self.disarm("Sony sequence gap. Release all controls.")

    def stop(self, channel=None, reason="Operator stop", sony_release=False):
        if sony_release:
            if channel is None:
                self.held.clear()
            else:
                self.held.discard(channel)
        if channel == "zoom":
            if channel in self.active or channel in self.interlock:
                Coordinator.stop(self, channel, reason, sony_release)
            return
        super().stop(channel, reason, sony_release)

    def move(self, source, channel, *values, ms=None, generation=None, step=False):
        if source != "sony" or channel not in ("pan_tilt", "zoom"):
            raise Unavailable("Only Sony pan, tilt and verified zoom are enabled.")
        already = channel in self.held
        self.held.add(channel)
        if channel == "pan_tilt":
            return super().move(source, channel, *values, ms=ms, generation=generation, step=step)
        self.tick()
        if (not self.armed or already or self.interlock or step or len(values) != 1
                or not 0 < abs(values[0]) <= 1 or self.expires - self.clock() < 0.16):
            raise Unavailable("Center zoom and wait for a fresh gesture.")
        speed = max(-0.25, min(0.25, values[0]))
        Coordinator.move(self, source, channel, speed, ms=150)
