"""One manual Sony zoom gesture with a tighter outbound target bound."""

from dataclasses import asdict, dataclass

from .adapters import Unavailable


def zoom_marks(book, profile):
    """Only the same motor mounting and unchanged measured range can be reused."""
    if not profile.get("confirmed_at") or not profile.get("mount_range"):
        return {}
    low, high = sorted((profile["wide"], profile["tele"]))
    return {
        key: shot["zoom_raw"]
        for key, shot in book.shots.items()
        if shot.get("source") == "raveneye_raw"
        and shot.get("revision") == profile["confirmed_at"]
        and shot.get("lens") == profile["lens"]
        and type(shot.get("zoom_raw")) is int
        and low <= shot["zoom_raw"] <= high
    }


@dataclass
class ZoomStop:
    number: int
    target: int
    origin: int
    toward_tele: bool
    state: str = "waiting"
    ended: float | None = None
    last_target: int | None = None
    measured: int | None = None
    error: int | None = None
    reason: str | None = None

    @classmethod
    def select(cls, c, number, selected):
        c.tick()
        if (
            c.testing
            or not selected
            or not c.armed
            or c.held
            or c.active
            or c.interlock
            or c.store_wait
            or not c.presets
            or not c.zoom_confirmed
            or c.sony_seen is None
            or c.clock() - c.sony_seen > 1.25
            or getattr(c.atem, "pending", None) is not None
            or c.blocked("zoom")
            or (c.zoom_stop and c.zoom_stop.state == "settling")
        ):
            raise Unavailable("Start camera 5, release all controls and wait for steady zoom")
        profile = c.raven.profiles.status()
        target = zoom_marks(c.presets, profile).get(str(number))
        if target is None:
            raise Unavailable("No zoom mark for this mounting and range")
        raw = c.raven.link.zoom_raw
        if abs(raw - target) <= 3:
            raise Unavailable("Zoom is already within three counts")
        goal = cls(number, target, raw, (target > raw) == (profile["tele"] > profile["wide"]))
        c.raven.link.log("zoom_stop_selected", **goal.status())
        return goal

    def begin(self, c, speed):
        if self.state != "waiting":
            raise Unavailable("Select another zoom stop or click Stop to finish")
        profile = c.raven.profiles.status()
        if self.target != zoom_marks(c.presets, profile).get(str(self.number)):
            raise Unavailable("The preset or lens changed")
        raw = c.raven.link.zoom_raw
        if abs(raw - self.origin) > 3 or abs(raw - self.target) <= 3:
            raise Unavailable("Zoom moved since selection. Select the mark again.")
        if (speed > 0) != self.toward_tele:
            raise Unavailable("Use T for this mark" if self.toward_tele else "Use W for this mark")
        self.origin = raw
        self.state = "moving"

    def finish(self, now, commanded, reason):
        if self.state == "moving":
            self.ended = now
            self.state = "settling"
            self.last_target = commanded
            self.reason = reason

    def observe(self, now, link):
        if self.state != "settling":
            return
        # Observe after release without commanding any cleanup movement.
        if now - self.ended > 3:
            self.state = "unconfirmed"
        elif now - self.ended >= 0.6 and link.stationary_zoom(self.ended):
            recent = [
                (t, v) for t, v in link.zoom_history if self.ended < t <= now and now - t < 0.65
            ]
            if (
                len(recent) < 4
                or recent[-1][0] - recent[0][0] < 0.32
                or max(v for _, v in recent) - min(v for _, v in recent) > 2
            ):
                return
            self.measured = recent[-1][1]
            self.error = self.measured - self.target
            self.state = "measured"
        else:
            return
        link.log("zoom_stop_result", **self.status())

    def status(self):
        data = asdict(self)
        data.pop("ended")
        return data
