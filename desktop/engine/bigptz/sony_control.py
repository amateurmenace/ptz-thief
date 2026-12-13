"""Supervised operator session for one configured camera."""

import math
import time

from .adapters import Unavailable
from .control import CHANNELS, Coordinator, Jog
from .joystick import SILENCE
from .raveneye import SONY_AXIS_MAX
from .stick import STOP_LEVEL, QuickStop

FRAMING_CURVES = frozenset(STOP_LEVEL) | {"framing"}
SESSION_SECONDS = 1800
IDLE_SILENCE = 60.0
# The Sony is typically sending about seven updates per second. Each active
# axis needs its own forward-sequence refresh. No timer replays focus writes.
# A changing stick typically updates every 140 ms. A settled stick can
# leave a continuous sequence of status polls with no drive for 2.57 s.
# A tap and a slowing stick do not qualify for an extended hold.
STICK_HOLD_SECONDS = 8.0
STICK_QUIET_SECONDS = 0.24
# Three interleaved zoom drives separated real stick reports by 578 ms.
# Extra acceptance time is available only after neutral has already gone out.
QUIET_WITH_ZOOM = 0.75
LEASE_MS = 550
# The RM-IP500 sends a burst, then polls instead of repeating steady zoom.
# This absolute bound cannot be renewed by commands, queries or tally.
ZOOM_HOLD_SECONDS = 30.0
ZOOM_SILENCE = 1.25


def sony_axis(value, curve="responsive"):
    """Each nonzero VISCA speed code controls just its own RavenEye field.

    No estimated knob position. All 24 speed codes remain distinct. Give
    low speeds enough response to keep both components of a diagonal visible.
    """
    if not value:
        return 0.0
    level = min(24, max(1, round(24 * abs(value))))
    if curve in FRAMING_CURVES and level <= 8:
        # Keep the full top end. Reduce the large first two jumps from center.
        raw = (20, 26, 34, 42, 51, 61, 72, 83)[level - 1]
        return math.copysign(raw / SONY_AXIS_MAX, value)
    if curve in FRAMING_CURVES:
        curve = "responsive"
    base, power = {"responsive": (32, 0.5), "linear": (32, 1), "fine": (20, 1.35)}[curve]
    raw = base + round((SONY_AXIS_MAX - base) * ((level - 1) / 23) ** power)
    return math.copysign(raw / SONY_AXIS_MAX, value)


class SonyControl(Coordinator):
    supervised = True
    required_channels = CHANNELS

    def __init__(self, cfg, clock=time.monotonic):
        super().__init__(cfg, "hardware", clock)
        self.arm_ms = self.expires = None
        self.preview = None
        self.next_wb = 0.0
        self.held = set()
        self.steps = dict.fromkeys(CHANNELS, 0)
        self.next_focus = self.next_af = 0.0
        self.previous_focus = None
        self.trimmed_focus_steps = 0
        self.atem.sony_control = True
        self.zoom_start = self.zoom_previous = None
        self.zoom_packets = 0
        self.zoom_held = False
        self.af_requests = 0
        self.limit_direction = None
        self.last_motion = 0.0
        self.tuning = {
            "pan_curve": "responsive",
            "tilt_curve": "responsive",
            "rise_ms": 0,
            "fall_ms": 0,
        }
        self.presets = self.pictures = None
        self.zoom_stop = None
        self.run = None
        self.reports = {}
        self.recall_proof = None
        self.store_wait = None
        self.last_stop = {}
        self.speeds = (0, 0)
        self.quick_stop = QuickStop()
        self.early_stops = 0
        self.reset_stick()

    def reset_stick(self):
        self.pan_held = False
        self.pan_count = 0
        self.pan_sample = None
        self.pan_values = (0, 0)
        self.pan_quiet = False
        self.pan_brake = False

    def stick_input(self, values, now):
        # Only actual fresh drive packets can establish or extend a hold.
        # A reversal, an axis release or a speed drop cancels it immediately.
        last = self.pan_values
        brake = any(
            v and self.tuning[k] in FRAMING_CURVES
            for v, k in zip(values, ("pan_curve", "tilt_curve"), strict=True)
        )
        if (
            self.pan_sample is None
            or now - self.pan_sample > LEASE_MS / 1000
            or any(
                old and (old * new <= 0 or abs(new) < abs(old))
                for old, new in zip(last, values, strict=True)
            )
        ):
            self.reset_stick()
        if self.pan_sample is None or now - self.pan_sample >= 0.060:
            self.pan_count += 1
            self.pan_sample = now
            self.pan_held = self.pan_count >= 3 and values == last
        elif values != last:
            self.pan_held = False
        self.pan_brake = brake
        self.pan_values = values
        self.pan_quiet = False
        return min(self.expires, now + (STICK_HOLD_SECONDS if self.pan_held else LEASE_MS / 1000))

    def arm(self):
        raise Unavailable("Click Start on the Sony control page")

    @property
    def testing_zoom(self):
        return self.testing and self.run.kind == "zoom"

    @property
    def testing(self):
        return bool(self.run and self.run.running)

    def start_zoom_test(self, rx, expected):
        from .zoom_run import ZoomRun, plan

        self.tick()
        if (
            self.armed
            or self.active
            or self.testing
            or not self.presets
            or expected != plan(self)
            or not expected
        ):
            raise Unavailable("Check the lens, readings and test marks before starting")
        test = ZoomRun(self, expected)
        self.start_session(rx)
        self.run = self.reports["zoom"] = test
        self.expires = self.clock() + 32.0
        self.reason = "Zoom check only"
        return test.key

    def start_axis_test(self, rx, expected, *, short=False):
        from .axis_run import AxisRun, ShortAxes, context

        self.tick()
        if self.armed or self.active or self.testing or not expected or context(self) != expected:
            raise Unavailable("Check the session and mounted lens first")
        test = (ShortAxes if short else AxisRun)(self, expected)
        self.start_session(rx)
        self.run = self.reports["axes"] = test
        self.expires = self.clock() + test.maximum
        self.reason = "Pan and tilt check only"
        return test.key

    def close_pictures(self):
        if self.pictures:
            self.pictures.close()
            self.pictures = None
        self.reports.pop("visual", None)

    def reconnect(self, reason="Session reset"):
        self.close_pictures()
        self.reports.pop("axes", None)
        super().reconnect(reason)

    def start_pair_check(self, rx, expected):
        from .visual_recall import PairCheck

        self.tick()
        if self.armed or self.active or self.testing or self.held or self.interlock:
            raise Unavailable("Stop and release all controls")
        test = PairCheck(self, expected)
        self.start_session(rx)
        self.reports.pop("visual", None)
        self.run = self.reports["axes"] = test
        self.expires = test.start + test.maximum
        self.reason = "Checking short steps before presets 1 and 2"
        return test.key

    def start_visual(self, rx, expected, train):
        from .visual_recall import VisualRun

        self.tick()
        if self.armed or self.active or self.testing or self.held or self.interlock:
            raise Unavailable("Stop and release all controls")
        test = VisualRun(self, expected, train)
        self.start_session(rx)
        self.run = self.reports["visual"] = test
        self.expires = test.start + test.maximum
        self.reason = "Checking preset pictures" if train else "Waiting for Sony RECALL"
        return test.key

    def start_recall_test(self, rx, expected, *, sony=False):
        from .recall import RecallRun, SonyRecall

        self.tick()
        if self.armed or self.active or self.testing:
            raise Unavailable("Stop and wait for an idle camera")
        test = SonyRecall(self, expected) if sony else RecallRun(self, expected)
        self.start_session(rx)
        self.run = self.reports["recall"] = test
        self.expires = self.clock() + test.maximum
        self.reason = "Supervised two-shot test"
        return test.key

    def start_session(self, rx):
        self.tick()
        now = self.clock()
        if self.armed or self.active or self.interlock or self.held:
            raise Unavailable("Release all Sony controls and wait for idle")
        if rx.tally is not True or self.sony_seen is None or now - self.sony_seen > SILENCE:
            raise Unavailable("Select your camera and wait for fresh controller traffic")
        if rx.last_control and time.time() - rx.last_control["time"] < 0.5:
            raise Unavailable("Let the controls rest for a moment")
        if ("zoom" in self.required_channels and not self.zoom_confirmed) or not self.tilt_available():
            raise Unavailable("Verify the mounted lens range and pan/tilt first")
        for channel in self.required_channels:
            if error := self.blocked(channel):
                raise Unavailable(error)
        if getattr(self.atem, "pending", None) is not None:
            raise Unavailable("A focus step is still pending")
        super().arm()
        self.await_poll = False
        self.arm_ms = time.time_ns() // 1_000_000
        self.expires = now + SESSION_SECONDS
        self.steps = dict.fromkeys(CHANNELS, 0)
        self.early_stops = 0
        self.trimmed_focus_steps = 0
        self.previous_focus = None
        self.af_requests = 0
        self.last_stop.clear()
        self.speeds = (0, 0)
        self.reason = "Sony controls enabled"

    def maintain_session(self, selected):
        """Extend healthy operator ownership only. Never extend a drive or revive a stop."""
        now = self.clock()
        if (self.armed and not self.testing and selected and self.raven.ready
                and self.sony_seen is not None and 0 <= now - self.sony_seen <= 2
                and self.expires is not None and now < self.expires):
            self.expires = now + SESSION_SECONDS

    def waiting_for_speed(self, now):
        return bool(
            self.store_wait
            and now < self.store_wait[1]
            and not self.active
            and not self.interlock
            and not self.held
        )

    def received_sony(self, memory):
        # A missing speed packet after STORE is harmless at rest. A late
        # command must not start motion until a fresh inquiry has arrived.
        now = self.clock()
        if (
            self.armed
            and not self.active
            and not self.testing
            and self.sony_seen is not None
            and now - self.sony_seen > SILENCE
        ):
            self.await_poll = True
        self.store_wait = None

    def tick(self):
        now = self.clock()
        if self.armed:
            if self.store_wait and now >= self.store_wait[1] and not self.active:
                self.store_wait = None
                self.await_poll = True
            if self.expires is None or now >= self.expires:
                self.disarm("30-minute session ended. Check the rig and arm again")
            elif (
                self.sony_seen is None
                or now - self.sony_seen
                > (
                    ZOOM_SILENCE
                    if "zoom" in self.active
                    else SILENCE
                    if self.active or self.testing or self.held or self.interlock
                    else IDLE_SILENCE
                )
                and not self.waiting_for_speed(now)
            ):
                self.disarm("Controller silent")
        if self.armed and not self.testing and "pan_tilt" in self.active:
            if self.pan_held and now - self.sony_seen >= LEASE_MS / 1000:
                self.stop("pan_tilt", "Joystick traffic stopped")
            elif (
                not self.pan_held
                and self.pan_brake
                and not self.pan_quiet
                and self.pan_sample is not None
                and now - self.pan_sample >= STICK_QUIET_SECONDS
                and now < self.active["pan_tilt"].deadline
            ):
                # Stop the drive now, without extending the short input lease.
                # A fresh command may still arrive before its hard cutoff.
                try:
                    self.raven.stop("pan_tilt")
                except Exception:
                    self.disarm("Joystick stop delivery unconfirmed")
                    raise
                self.active["pan_tilt"].command = (0.0, 0.0)
                self.pan_quiet = True
        if self.testing and hasattr(self.run, "brake"):
            self.run.brake(self, now)
            # A scheduled brake and generic expiry must see the same instant.
            # Crossing a deadline between reads used to abort a valid pulse.
            super()._tick_at(now)
        else:
            super().tick()
        if self.testing:
            if reason := self.run.check(self):
                self.disarm(reason)
            return
        if "zoom" in self.active and self.raven.zoom_direction is None:
            self.stop("zoom", self.raven.zoom_pause or "Recorded zoom limit")
        if self.zoom_stop:
            self.zoom_stop.observe(now, self.raven.link)

    def stop(self, channel=None, reason="Operator stop", sony_release=False):
        if self.preview and channel in (None, self.preview[1]):
            self.preview = None
        completed = self.run if self.testing else None
        if completed:
            completed.finish(reason)
            if sony_release and channel:
                self.held.discard(channel)
            channel = None
            sony_release = False
        if channel is None:
            self.armed = False
            self.prior_ok = False
            if completed and completed.kind == "direct":
                self.presets.message = f"Preset {completed.number} stopped · {reason}"
            if self.arm_ms is not None and hasattr(self.raven, "link"):
                try:
                    self.raven.link.log("controls_stopped", reason=reason)
                except OSError:
                    pass
            self.expires = self.arm_ms = None
            self.store_wait = None
            self.zoom_stop = None
        elif sony_release and reason != "One step":
            self.held.discard(channel)
        if channel == "zoom" and self.zoom_stop and "zoom" in self.active:
            self.zoom_stop.finish(self.clock(), self.raven.zoom_target, reason)
        if channel in (None, "focus") and reason != "One step":
            self.previous_focus = None
        if channel in (None, "pan_tilt"):
            self.quick_stop = QuickStop()
            self.reset_stick()
        if channel in (None, "zoom"):
            self.limit_direction = (
                self.active["zoom"].command[0]
                if channel == "zoom"
                and "zoom" in self.active
                and not self.zoom_stop
                and not completed
                and reason == "Recorded zoom limit"
                and getattr(self.raven, "combined", False)
                else None
            )
            self.zoom_start = self.zoom_previous = None
            self.zoom_packets = 0
            self.zoom_held = False
        for key in self.active:
            if channel is None or channel == key:
                self.last_motion = self.clock()
                self.last_stop[key] = "Input expired" if reason == "Jog expired" else reason
        if channel and channel not in self.active and channel not in self.interlock:
            return
        super().stop(channel, reason, sony_release)
        if completed and completed.kind == "visual":
            try:
                self.raven.link.log(
                    "visual_end",
                    passed=completed.passed is True,
                    reason=reason,
                    stops=len(completed.stops),
                    steps=completed.index,
                )
            except OSError:
                self.reason = "Stopped. Could not log picture check"
        if completed and completed.kind == "axes" and self.pictures and completed.passed:
            self.pictures.invalid = False
        if completed and completed.kind in ("axes", "zoom") and self.presets:
            from .recall import journal_proof

            self.recall_proof = None
            if completed.status()["passed"]:
                self.recall_proof = journal_proof(self.presets, self.raven.profiles.status())
        if completed and completed.kind in ("recall", "sony_recall"):
            completed.stop_generation = self.generation
            completed.finished_at = self.clock()
            try:
                self.raven.link.log(
                    "recall_end",
                    reason=reason,
                    passed=completed.passed is True,
                    steps=completed.index,
                    stops=len(completed.stops),
                )
                if reason.startswith("Step outside"):
                    self.recall_proof = None
                if (
                    not completed.passed
                    and not completed.index
                    and reason in ("Zoom feedback delayed", "Delayed traffic during test motion")
                ):
                    from .recall import journal_proof

                    self.recall_proof = journal_proof(self.presets, self.raven.profiles.status())
            except OSError:
                self.reason = "Stopped. Could not write recall results"

    def focus_offset(self, value):
        # The usual level 2 is 0.25. With the default configuration this
        # maps to 64/2048. Preserve the sign and honor lower knob levels.
        units = max(1, min(128, round(2048 * self.cfg["focus_step"] * 32 * abs(value))))
        return math.copysign(units / 2048, value)

    def preview_release(self, token=None):
        gesture = self.preview
        if gesture and (token is None or gesture[0] == token):
            self.preview = None
            if self.owner == "page":
                self.stop(gesture[1], "Preview released")
            return True
        return False

    def preview_action(self, data, selected):
        """One captured pointer, a fresh lease for each sample, never a latched move."""
        token = data.get("id")
        if not isinstance(token, str) or len(token) != 36:
            raise Unavailable("Invalid gesture")
        if data.get("phase") == "end":
            self.preview_release(token)
            return
        self.tick()
        now = self.clock()
        # A disarmed inspection can only ask the SDK for its current values.
        if (not self.armed and data.get("channel") == "image_read"
                and data.get("phase") == "start" and data.get("generation") == self.generation
                and not self.active and not self.testing and not self.owner
                and self.atem.ready and hasattr(self.atem, "image")):
            self.atem.image(token)
            return
        if (not self.armed or self.testing or not selected or self.sony_seen is None
                or not 0 <= now - self.sony_seen < 2 or self.await_poll
                or self.held or self.interlock or self.store_wait or self.zoom_stop
                or self.expires - now < .25 or not self.raven.ready or not self.atem.ready
                or (self.pictures and self.pictures.pending)):
            self.preview_release(token)
            raise Unavailable("Check camera 5, arm and release the other controls")
        kind = data.get("channel")
        if data.get("phase") == "start":
            if (self.active or self.preview or self.owner or data.get("generation") != self.generation):
                raise Unavailable("Release and wait for current status")
        elif data.get("phase") != "hold" or self.preview != (token, kind) or self.owner != "page":
            raise Unavailable("Gesture ended. Press again.")
        if kind in ("image_read", "image_set"):
            if data.get("phase") != "start" or not hasattr(self.atem, "image"):
                raise Unavailable("HDMI 6 image controls unavailable")
            self.atem.image(token, data if kind == "image_set" else None)
            return
        if kind == "focus_step":
            # A wheel detent is a single signed ATEM offset. No timed hold, queue or repeat.
            x = data.get("x")
            if (data.get("phase") != "start" or data.get("y") != 0
                    or type(x) not in (int, float) or not 0 < abs(x) <= 1
                    or now < self.next_focus or getattr(self.atem, "pending", None) is not None):
                raise Unavailable("Wait for the previous focus adjustment")
            units = math.copysign(max(1, round(32 * abs(x))), x)
            self.atem.send("focus", (units / 2048,))
            self.next_focus = now + .075
            self.reason = "HDMI 6 focus step"
            return
        if kind == "af":
            self.one_push()
            return
        if kind == "kelvin":
            if now < self.next_wb or not getattr(self.atem, "card_available", False):
                raise Unavailable("Manual WB unavailable or busy")
            self.atem.set_kelvin(token, data.get("kelvin"))
            self.next_wb = now + 2
            self.reason = "Manual color temperature requested on HDMI 6"
            return
        if kind in ("meter", "card"):
            if (not self.pictures or not self.pictures.ready(self) or now < self.next_wb
                    or not getattr(self.atem, "card_available", False)):
                raise Unavailable("Check the HDMI 6 Thunderbolt picture and wait for idle")
            if kind == "meter":
                self.atem.white_card(token)
            else:
                self.atem.white_card(token, data.get("proposal", []))
                self.next_wb = now + 2
            return
        if kind == "awb":
            if (now < self.next_wb or self.atem.pending is not None
                    or not getattr(self.atem, "awb_available", False)):
                raise Unavailable("Auto white balance unavailable or busy")
            self.atem.auto_white_balance()
            self.next_wb = now + 2
            self.reason = "Auto white balance sent to HDMI 6. Check the picture."
            return
        x, y = data.get("x"), data.get("y")
        if (kind not in CHANNELS or not all(type(v) in (int, float) and math.isfinite(v)
                and abs(v) <= 1 for v in (x, y)) or (kind != "pan_tilt" and y)
                or not (x or y)):
            self.preview_release(token)
            raise Unavailable("Invalid preview drive")
        deadline = now + .22
        jog = self.active.get(kind)
        if kind == "focus":
            if now < self.next_focus or getattr(self.atem, "pending", None) is not None:
                if not jog:
                    raise Unavailable("Focus busy")
            else:
                value = self.focus_offset(x * .25)
                self.atem.send("focus", (value,))
                self.next_focus = now + .10
                self.active[kind] = Jog(deadline, (value,))
                self.owner = "page"
        elif kind == "zoom":
            speed = math.copysign((3 + round(17 * abs(x))) / 32, x)
            if jog:
                if not self.raven.renew_zoom(speed, deadline, repeated=True):
                    self.preview_release(token)
                    raise Unavailable("Let zoom settle before reversing")
                jog.command = (speed,)
            else:
                if self.raven.at_zoom_end(speed):
                    raise Unavailable("Zoom limit reached")
                Coordinator.move(self, "page", kind, speed, ms=220)
        else:
            gain = .68 / max(1, math.hypot(x,y))
            Coordinator.move(self, "page", kind, x * gain, y * gain, ms=220)
        self.preview = (token, kind)
        self.active[kind].deadline = deadline
        self.reason = "Preview control"

    def one_push(self):
        self.preview_release()
        if self.testing:
            self.disarm(
                "Sony input interrupted recall"
                if self.run.kind == "direct"
                else "Sony input during automated test"
            )
            raise Unavailable(self.reason)
        self.tick()
        now = self.clock()
        # The controller repeated this command four times, about 140 ms apart.
        # Extend the quiet period on every packet, even while disarmed.
        blocked = now < self.next_af
        self.next_af = now + 1
        if (
            blocked
            or not self.armed
            or self.expires - now < 0.1
            or "focus" in self.held
            or not getattr(self.atem, "one_push_available", False)
            or self.atem.pending is not None
            or not self.atem.ready
        ):
            raise Unavailable("One-push unavailable, repeated, or waiting for focus release")
        try:
            self.atem.one_push()
        except Exception as exc:
            self.disarm("ATEM autofocus delivery failed")
            raise Unavailable(self.reason) from exc
        self.af_requests += 1
        self.next_focus = now + 0.35
        self.reason = "One-push sent to ATEM HDMI 6"

    def move(self, source, channel, *values, ms=None, generation=None, step=False):
        self.tick()
        if source != "sony" or channel not in CHANNELS or (step and channel != "focus"):
            raise Unavailable("Only the RM-IP500 can drive this session")
        if (
            len(values) != (2 if channel == "pan_tilt" else 1)
            or not any(values)
            or any(not math.isfinite(x) or abs(x) > 1 for x in values)
        ):
            raise Unavailable("Invalid Sony input")
        self.preview_release()
        if self.testing:
            self.disarm("Sony input during automated test")
        if not step:
            self.held.add(channel)
        if (
            self.armed
            and channel == "zoom"
            and channel in self.interlock
            and self.limit_direction is not None
            and self.limit_direction * values[0] < 0
            and not self.blocked(channel)
            and self.raven.at_zoom_end(self.limit_direction)
        ):
            # A fresh command away from a measured end is unambiguous. Never
            # unlock a feedback fault, preset mark, expired lease or sequence gap.
            self.interlock.remove(channel)
            self.limit_direction = None
        if not self.armed or channel in self.interlock:
            raise Unavailable("Disarmed or waiting for release")
        now = self.clock()
        if self.expires - now < 0.025:
            self.disarm("Session ended")
            raise Unavailable(self.reason)
        deadline = min(self.expires, now + LEASE_MS / 1000)
        if channel == "focus":
            # One bounded electronic lens offset per fresh packet, only on HDMI 6.
            # The knob commonly sends 0.25. Preserve fine control at low speeds.
            if now < self.next_focus or getattr(self.atem, "pending", None) is not None:
                raise Unavailable("Focus busy")
            value = values[0]
            # Camera 6 accepts discrete offsets. The 124 measured knob drives
            # had just one magnitude. No release slope is available here.
            repeat = (
                self.tuning.get("focus_response") == "firm_stop"
                and not step
                and self.previous_focus is not None
                and 0 < now - self.previous_focus[0] <= 0.35
                and value * self.previous_focus[1] > 0
            )
            if repeat:
                # Apply half of the bounded request even at a high VISCA level.
                gain = self.cfg["focus_step"] * 32
                drive = self.focus_offset(value) / gain / 2
            else:
                drive = value
            super().move(source, channel, drive, step=True)
            self.previous_focus = None if step else (now, value)
            self.trimmed_focus_steps += int(repeat)
            self.next_focus = now + 0.1
        elif channel == "zoom":
            prior_zoom = self.zoom_previous
            self._zoom(values[0], deadline)
            if (
                self.pan_quiet
                and self.zoom_held
                and self.zoom_previous != prior_zoom
                and not self.zoom_stop
                and self.pan_sample is not None
                and "pan_tilt" in self.active
                and self.raven.stick is None
            ):
                # Permit a new drive after interleaved zoom messages. No
                # queued stick, extension of physical motion or timer restart.
                self.active["pan_tilt"].deadline = min(
                    self.expires, self.pan_sample + QUIET_WITH_ZOOM
                )
        else:
            curves = self.tuning["pan_curve"], self.tuning["tilt_curve"]
            live = getattr(self.raven, "combined", False) and not hasattr(
                self.raven, "burst_deadline"
            )
            drive = (
                self.quick_stop.apply(values, curves, now)
                if live and any(k in STOP_LEVEL for k in curves)
                else values
            )
            self.speeds = tuple(round(24 * abs(v)) for v in values)
            if any(drive):
                super().move(
                    source,
                    channel,
                    *(sony_axis(v, k) for v, k in zip(drive, curves, strict=True)),
                    ms=350,
                )
                self.active[channel].deadline = self.stick_input(values, now) if live else deadline
            elif channel in self.active:
                # This is commanded zero pressure, not a physical release. Keep
                # self.held until Sony center. No command or timer can coast on.
                sent = not self.pan_quiet
                if sent:
                    self.last_motion = now
                    self.last_stop[channel] = "Early stop"
                self.reset_stick()
                super().stop(channel, "Early stop", sony_release=True)
                if sent:
                    self.early_stops += 1
                    self.raven.link.log("early_stop", sony_levels=self.speeds)
            if not any(drive):
                # Remember the new pressure for deliberate, repeated slow holds.
                # A poll has no route into this branch. There is no active jog.
                self.stick_input(values, now)
                self.pan_held = False
        if channel in self.active and hasattr(self.raven, "burst_deadline") and channel != "focus":
            jog = self.active[channel]
            jog.deadline = min(jog.deadline, self.raven.burst_deadline(channel))
            if channel == "zoom":
                self.raven.zoom_deadline = jog.deadline
        self.steps[channel] += 1
        self.tick()

    def sequence_gap(self):
        # A missing packet could have been the release. Never infer it was a poll.
        self.preview_release()
        if self.testing:
            self.disarm("Sony sequence gap during automated test")
        if self.store_wait:
            self.store_wait = None
            self.await_poll = True
        self.limit_direction = None
        self.previous_focus = None
        if self.pan_held or self.pan_quiet:
            self.stop("pan_tilt", "Sony sequence gap")
        elif self.pan_count:
            self.pan_count = 0
        if "zoom" in self.active:
            self.stop("zoom", "Sony sequence gap")

    def _zoom(self, speed, deadline):
        # Reversal cancels the old direction. A new run needs stable reports.
        now = self.clock()
        speed = math.copysign((4 + round(16 * abs(speed))) / 32, speed)
        mark = self.zoom_stop
        if mark:
            speed = math.copysign(min(abs(speed), 12 / 32), speed)
        jog = self.active.get("zoom")
        if jog and jog.command[0] * speed < 0:
            self.stop("zoom", "Zoom reversed", sony_release=True)
            self.held.add("zoom")
            raise Unavailable("Let zoom settle before reversing")
        if not jog:
            if reason := self.blocked("zoom"):
                raise Unavailable(reason)
            if self.raven.at_zoom_end(speed):
                self.last_stop["zoom"] = "Recorded zoom limit"
                raise Unavailable("Recorded zoom limit")
            if mark:
                try:
                    mark.begin(self, speed)
                except Unavailable as exc:
                    self.last_stop["zoom"] = str(exc)
                    self.interlock.add("zoom")
                    raise
                self.raven.next_zoom_mark = mark.target
            try:
                super().move("sony", "zoom", speed, ms=350)
            finally:
                if mark:
                    self.raven.next_zoom_mark = None
            jog = self.active["zoom"]
            self.zoom_start = self.zoom_previous = now
            self.zoom_packets = 1
        else:
            # Require three real, spaced, same-direction movement updates.
            # Only an explicit release or stop can clear an ended hold.
            if now - self.zoom_previous >= 0.06:
                self.zoom_packets += 1
                self.zoom_previous = now
            if self.zoom_packets >= 3:
                self.zoom_held = True
                deadline = min(self.expires, self.zoom_start + (6.0 if mark else ZOOM_HOLD_SECONDS))
            if not self.raven.renew_zoom(
                speed, deadline, held=self.zoom_held, repeated=self.zoom_packets >= 2
            ):
                self.stop("zoom", "Zoom updates ended")
                raise Unavailable("Release the zoom control")
        jog.command = (speed,)
        self.raven.zoom_deadline = jog.deadline = deadline

    def status(self):
        state = super().status()
        can_af = self.atem.ready and getattr(self.atem, "one_push_available", False)
        if can_af:
            state["disabled"].remove("autofocus")
            state["disabled"].append("continuous autofocus")
        if self.presets is not None:
            from .axis_run import context, resting
            from .recall import at_second, available, partial_start, sony_ready
            from .zoom_run import plan

            state["presets"] = self.presets.status(self)
            state["pictures"] = self.pictures.status(self) if self.pictures else None
            state["visual_run"] = (
                self.reports["visual"].status() if "visual" in self.reports else None
            )
            state["zoom_test"] = {
                "plan": plan(self),
                "run": self.reports["zoom"].status() if "zoom" in self.reports else None,
            }
            pair = available(self)
            pose = resting(self) if pair and not self.armed else None
            restart = bool(pose and partial_start(self, pose))
            state["recall_test"] = {
                "partial": restart,
                "sony_ready": sony_ready(self),
                "plan": pair if pair and (at_second(self, pose) or restart) else None,
                "qualified": bool(pair),
                "run": self.reports["recall"].status() if "recall" in self.reports else None,
            }
            state["axis_test"] = {
                "plan": context(self),
                "run": self.reports["axes"].status() if "axes" in self.reports else None,
            }
            state["disabled"].remove("presets")
            if not (state["presets"]["recall_available"] or state["presets"]["direct_supported"]):
                state["disabled"].append("automatic preset recall")
        state["sony_control"] = {
            "tuning": self.tuning.copy() if self.presets is not None else None,
            "card_available": bool(self.atem.ready and getattr(self.atem, "card_available", False)),
            "image_sample": getattr(self.atem, "image_sample", None),
            "card_sample": getattr(self.atem, "card_sample", None),
            "one_push_available": can_af,
            "awb_available": bool(self.atem.ready and getattr(self.atem, "awb_available", False)),
            "one_push_requests": self.af_requests,
            "usual_focus_offset": self.focus_offset(0.25),
            "trimmed_focus_steps": self.trimmed_focus_steps,
            "seconds_left": max(0, math.ceil(self.expires - self.clock())) if self.armed else 0,
            "session_seconds": SESSION_SECONDS,
            "input_timeout_ms": LEASE_MS,
            "waiting_for_preset_speed": self.waiting_for_speed(self.clock()),
            "early_stops": self.early_stops,
            "pan_hold": self.pan_held,
            "pan_quiet": self.pan_quiet,
            "pan_hold_max_s": STICK_HOLD_SECONDS,
            "zoom_hold": self.zoom_held,
            "zoom_waiting_for_feedback": getattr(self.raven, "zoom_waiting", False),
            "zoom_hold_max_s": ZOOM_HOLD_SECONDS,
            "last_sony_speeds": self.speeds,
            "held": sorted(self.held),
            "updates": self.steps.copy(),
            "last_stop": self.last_stop.copy(),
        }
        return state
