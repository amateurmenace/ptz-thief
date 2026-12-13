"""Supervised RavenEye transport. Local journal in integrated mode only."""

import errno
import secrets, json
from dataclasses import dataclass
from .network import app_absent
import time
from collections import Counter, deque

from .adapters import Unavailable
from .network import bind_udp, verified
from .presets import Reports, raw_axes
from .raveneye import (
    SONY_AXIS_MAX,
    Outgoing,
    SessionModel,
    ack,
    inner_frames,
    opening,
    outer,
    u16,
)

# Ronin used a median 42.8 ms between zoom target groups on this rig.
ZOOM_PERIOD = 0.043
ZOOM_RATE_INTERVAL = 0.050  # speed codes retain their measured units per 50 ms
ZOOM_FRESH = 0.250
ZOOM_REPORT_TIMEOUT = 0.400
ZOOM_MAX_LEAD = 160
LINK_SILENCE = 0.450
GAP_LIMIT = 0.195
WINDOW_SIZE = 48


@dataclass(frozen=True)
class Slot:
    sent: float
    channel: str
    generation: int
    repair: bytes
    pressure: tuple = ()


def delivery_slot(data, now, generation):
    """Retain a read or stop only. Never retain a movement payload for retry."""
    sid, seq, kind = outer(data)
    (frame,) = inner_frames(data, kind)
    if kind != 5 or seq != u16(data, 10):
        raise Unavailable("Invalid outgoing sequence")
    if frame.family in ("02>c9 40 00/00", "02>e5 40 04/12"):
        return Slot(now, "read", generation, data)
    pressure = ()
    if frame.family == "00>04 00 04/01" and len(frame.body) == 9:
        pressure = (u16(frame.body, 4) - 1024, u16(frame.body, 0) - 1024)
        if not any(pressure):
            return Slot(now, "neutral", generation, data)
        channel = "pan_tilt"
    elif frame.family == "02>df 00 04/2f" and len(frame.body) == 5:
        channel = "zoom"
    else:
        raise Unavailable("Unrecognized outgoing command")
    # A replacement heartbeat occupies the missing slot without changing
    # either live counter. The peer can then release its subsequent replies.
    counter = Outgoing(sid, seq, u16(data, 8), data[16], data[17])
    return Slot(
        now, channel, generation, SessionModel(counter, frame.sequence).heartbeat(), pressure
    )


class ReceiveInterruption(Unavailable):
    """Only eligible for disarmed, same-socket verification."""


class RavenSilence(ReceiveInterruption):
    """A receive timeout with no evidence of an invalid transport sequence."""


def newer(a, b):
    return 0 < (a - b) & 0xFFFF < 0x8000


class RavenSession:
    def __init__(self, cfg):
        self.cfg = cfg
        self.sid = secrets.randbelow(65535) + 1
        self.seed = secrets.randbelow(8191) * 8
        self.received = self.confirmed = self.latest = self.seed
        self.model = SessionModel(Outgoing(self.sid, (self.seed + 8) & 65535, self.seed, 1), 0)
        self.counts = Counter()
        self.opened = False
        self.last_in = self.last_ack = self.last_ping = self.last_zoom = 0.0
        self.zoom_raw = None
        # Several reports can arrive together. Keep enough history to check
        # elapsed time even when the three newest arrivals share a timestamp.
        # Retain a full settle window even at 50 reports per second.
        self.zoom_history = deque(maxlen=64)
        self.axes = Reports()
        self.last_burst = None
        self.position_sequence = self.position_requested = None
        self.position_enabled = False
        self.zoom_trace = None
        self.ping_sequence = None
        self.last_invalid = None
        self.tx_gap_until = self.gap_at = None
        self.logged_gap = False
        self.missing = ()
        self.repairs = {}
        self.slots = {}
        self.motion_generation = 0
        self.send_fault = None
        self.last_ack_failure = None
        self.invalid_streak = 0
        self.last_datagram = self.timeout_detail = None
        self.heartbeat_ms = None
        self.socket = None
        self.path = self.expected_path = None

    def log(self, event, **fields):
        if directory := self.cfg.get("storage"):
            with (directory / "raveneye.jsonl").open("a", encoding="utf8") as stream:
                print(
                    json.dumps(dict(t=time.time(), event=event, session=self.sid, **fields)),
                    file=stream,
                )

    def send(self, data):
        try:
            sent = self.socket.send(data)
            if sent != len(data):
                raise OSError(errno.EIO, "Short UDP write")
        except OSError as exc:
            self.counts["send_errors"] += 1
            code = errno.errorcode.get(exc.errno, str(exc.errno))
            if self.counts["send_errors"] <= 3:
                self.log("send_error", code=code, kind=data[6])
            raise ReceiveInterruption(f"RavenEye UDP send failed ({code})") from exc
        self.counts["submitted"] += 1

    def connect(self):
        self.begin_open()
        while not self.finish_open():
            time.sleep(0.003)

    def begin_open(self):
        if 9005 not in self.cfg.get("raveneye_ports", []) or not self.cfg.get("raveneye_peer"):
            raise Unavailable("No observed RavenEye control flow")
        self.path = verified(self.cfg, "raveneye")
        if self.expected_path and any(
            self.path[k] != self.expected_path[k] for k in ("source", "device", "peer")
        ):
            raise Unavailable("Original RavenEye Wi-Fi route changed")
        if not app_absent():
            raise Unavailable("Quit Ronin for the supervised handoff. Session not opened")
        self.socket = bind_udp(self.path, 9005)
        self.socket.connect((self.path["peer"], 9005))
        self.send(opening(self.sid, self.seed))
        self.log("open_submitted", path=self.path)
        self.open_until = time.monotonic() + 0.8

    def finish_open(self):
        """One handshake tick. A manual retry must not block the Sony relay."""
        if not self.opened:
            if time.monotonic() >= self.open_until:
                raise Unavailable("No matching open reply. No retry")
            self.poll()
            if not self.opened:
                return False
            self.log("open_reply", seed=self.seed)
            self.last_ping = time.monotonic() - 0.15
            self.verify_until = time.monotonic() + 0.98
        self.cycle()
        if time.monotonic() < self.verify_until:
            return False
        if not self.counts["heartbeat_reply"]:
            raise Unavailable("No correlated heartbeat reply")
        self.log("established", counts=dict(self.counts), zoom_raw=self.zoom_raw)
        return True

    def poll(self):
        for _ in range(128):
            try:
                data = self.socket.recv(65535)
            except BlockingIOError:
                return
            except OSError as exc:
                # macOS can retire an approved socket when it refreshes
                # the application identity. Keep the normal disarmed recovery.
                code = errno.errorcode.get(exc.errno, str(exc.errno))
                self.log("receive_error", code=code)
                raise ReceiveInterruption(f"RavenEye socket interrupted ({code})") from exc
            self.last_datagram = time.monotonic()
            try:
                self.ingest(data, self.last_datagram)
            except ValueError as exc:
                self.counts["invalid"] += 1
                self.last_invalid = {"time": time.time(), "reason": str(exc), "size": len(data)}
                self.invalid_streak += 1
                if str(exc) == "Truncated bundle" and len(data) >= 34:
                    self.last_invalid.update(
                        mask_slots=u16(data, 28),
                        mask_mode=u16(data, 30),
                        ack_span=(u16(data, 26) - u16(data, 24)) & 65535,
                    )
                if self.counts["invalid"] <= 5 or self.invalid_streak in (1, 3):
                    self.log("invalid_frame", **self.last_invalid)

    def ingest(self, data, now):
        sid, seq, kind = outer(data)
        if sid != self.sid:
            self.counts["other_session"] += 1
            return
        if not self.opened:
            if kind == 0 and seq == 0 and data[8:] == b"\x01":
                self.opened = True
                self.last_in = now
            return
        if kind not in (1, 3) or len(data) < (34 if kind == 1 else 20):
            return
        # Decode the entire bundle (including all CRCs) before changing ANY
        # ACK, liveness, or feedback state.
        frames = list(inner_frames(data, kind))
        if kind == 1 and self.tx_gap_until is not None:
            mark = u16(data, 24)
            if newer(mark, self.confirmed) and (
                ((mark - self.confirmed) & 65535) % 8 or newer(mark, self.latest)
            ):
                raise ValueError("Invalid cumulative ACK during repair")
        if kind == 1 and u16(data, 28):
            base, end = u16(data, 24), u16(data, 26)
            if newer(self.confirmed, base):
                self.counts["stale_ack_mask"] += 1
                return
            pending = (self.latest - base) & 65535
            if pending >= 32768 or pending % 8 or ((end - base) & 65535) > pending:
                raise ValueError("ACK mask outside submitted window")
            self.counts["extended_bundles"] += 1
            if self.tx_gap_until is not None and newer(self.tx_gap_until, end):
                self.counts["stale_ack_mask"] += 1
                return
            if self.tx_gap_until is None:
                self.gap_at = now
                self.logged_gap = False
                self.repairs.clear()
            self.tx_gap_until = end
            self.missing = tuple(
                (base + 8 * (i + 1)) & 65535
                for i in range(u16(data, 28))
                if (data[32 + i // 4] >> (2 * (i % 4))) & 3 == 0
            )
        if kind == 3:
            if newer(seq, self.received):
                if (seq - self.received) & 65535 != 8:
                    self.counts["rx_gap"] += 1
                    return
                self.received = seq
        elif newer(u16(data, 24), self.confirmed) and not newer(u16(data, 24), self.latest):
            self.confirmed = u16(data, 24)
            self.model.channel.ack = self.confirmed
            if self.tx_gap_until is not None and not newer(self.tx_gap_until, self.confirmed):
                self.counts["tx_gap_cleared"] += 1
                self.log(
                    "gap_cleared",
                    slots=len(self.repairs),
                    elapsed_ms=round((now - self.gap_at) * 1000),
                )
                self.tx_gap_until = self.gap_at = None
                self.repairs.clear()
                self.missing = ()
            for key in tuple(self.slots):
                if not newer(key, self.confirmed):
                    del self.slots[key]
        if self.last_in and now - self.last_in > 0.140:
            self.last_burst = now
        self.invalid_streak = 0
        self.last_in = now
        self.counts[f"rx_{kind}"] += 1
        for f in frames:
            if kind == 1 and f.family == "e5>02 00 04/66":
                self.counts["gimbal_reports"] += 1
                pose = raw_axes(f.body)
                if pose is not None:
                    self.axes.add(now, pose)
                    self.counts["axis_reports"] += 1
            if kind == 3 and f.family == "e5>02 80 04/12" and f.sequence == self.position_sequence:
                self.position_sequence = None
                self.position_enabled = f.body == b"\x00"
                self.counts["report_ack" if self.position_enabled else "report_rejected"] += 1
            if f.family == "c9>02 c0 00/00" and f.sequence == self.ping_sequence:
                self.counts["heartbeat_reply"] += 1
                self.heartbeat_ms = round(1000 * (now - self.last_ping), 1)
                self.ping_sequence = None
            if f.family == "df>02 00 04/2f" and len(f.body) == 15 and f.body[:3] == b"\x09\x00\x03":
                self.zoom_raw = u16(f.body, 3)
                self.zoom_history.append((now, self.zoom_raw))
                self.last_zoom = now
                self.counts["zoom_reports"] += 1
                if self.zoom_trace is not None:
                    self.zoom_trace.append((now, self.zoom_raw))

    def command(self, data):
        if not self.opened:
            raise Unavailable("Session not established")
        sent_at = time.monotonic()
        paired = self.cfg.get("paired_udp")
        slot = delivery_slot(data, sent_at, self.motion_generation) if paired else None
        try:
            self.send(data)
        except ReceiveInterruption as exc:
            if not paired or time.monotonic() - sent_at >= 0.002:
                self.send_fault = str(exc)
                raise
            # Same logical submission, no delayed movement retry.
            try:
                self.send(data)
            except ReceiveInterruption:
                self.send_fault = str(exc)
                raise
            self.counts["first_copy_failed"] += 1
            paired = False
        self.latest = u16(data, 4)
        if slot:
            if len(self.slots) >= WINDOW_SIZE:
                del self.slots[next(iter(self.slots))]
            self.slots[self.latest] = slot
        if paired and time.monotonic() - sent_at < 0.002:
            try:
                self.send(data)
                self.counts["paired_submissions"] += 1
            except ReceiveInterruption:
                self.counts["backup_failed"] += 1

    def repair(self, c=None):
        """Only after processing queued Sony releases. Never fill an unsafe window."""
        if self.tx_gap_until is None:
            return
        now = time.monotonic()
        width = (self.latest - self.confirmed) & 65535
        if (
            not self.missing
            or not self.cfg.get("paired_udp")
            or not width
            or width % 8
            or width > WINDOW_SIZE * 8
            or now - self.gap_at >= GAP_LIMIT
            or self.send_fault
        ):
            raise ReceiveInterruption("RavenEye reported missing commands")
        direct_zoom = bool(
            c
            and c.testing
            and c.run.kind == "direct"
            and c.run.zoom
            and c.run.zoom.state == "moving"
            and c.owner == "zoom-test"
            and c.run.until - now > 0.20
            and not c.run.check(c)
        )
        if c and c.testing and not direct_zoom:
            raise ReceiveInterruption("RavenEye gap during automatic movement")
        # After a confirmed read-only repair wait for the peer's next ACK.
        # Do not re-send a repair without checking the operator again.
        candidates = [
            seq
            for seq in self.missing
            if seq not in self.repairs
            or (self.repairs[seq][0] < 2 and now - self.repairs[seq][1] >= 0.024)
        ]
        if not candidates:
            return
        # Even a read can release newer frames buffered at the receiver.
        # Check every outstanding slot, including those newer than its mask.
        for offset in range(8, width + 1, 8):
            seq = (self.confirmed + offset) & 65535
            slot = self.slots.get(seq)
            if slot is None or not 0 <= now - slot.sent < LINK_SILENCE:
                raise ReceiveInterruption("RavenEye command window expired")
            if slot.channel in ("read", "neutral"):
                continue
            if (
                not c
                or not c.armed
                or (not direct_zoom and c.owner != "sony")
                or (direct_zoom and slot.channel != "zoom")
                or slot.generation != self.motion_generation
                or slot.channel not in c.active
                or (not direct_zoom and slot.channel not in c.held)
                or c.interlock
                or now >= c.active[slot.channel].deadline
                or now - slot.sent >= 0.215
            ):
                raise ReceiveInterruption("RavenEye gap after motion changed")
            if slot.channel == "zoom":
                if (
                    c.raven.zoom_direction is None
                    or now >= c.raven.zoom_deadline
                    or (
                        not direct_zoom
                        and (c.zoom_previous is None or now - c.zoom_previous > 0.25)
                    )
                    or now - self.last_zoom > ZOOM_FRESH
                ):
                    raise ReceiveInterruption("Zoom stopped during RavenEye gap")
            elif (
                not c.raven.stick
                or c.pan_quiet
                or c.pan_sample is None
                or now - c.pan_sample > 0.25
                or any(
                    x and (x * y <= 0 or abs(x) > abs(y))
                    for x, y in zip(slot.pressure, c.raven.stick)
                )
            ):
                raise ReceiveInterruption("Joystick changed during RavenEye gap")
        for seq in candidates:
            count, _ = self.repairs.get(seq, (0, None))
            if time.monotonic() - now > 0.005:
                raise ReceiveInterruption("RavenEye repair delayed")
            self.send(self.slots[seq].repair)
            self.repairs[seq] = (count + 1, now)
            self.counts["gap_reads_or_stops"] += 1
        if self.repairs and not self.logged_gap:
            self.logged_gap = True
            self.log(
                "gap_repair",
                missing=len(self.missing),
                pending=width // 8,
                channels=[self.slots[k].channel for k in self.missing],
            )

    def request_reports(self):
        if not self.opened or self.position_sequence is not None:
            raise Unavailable("Position report request unavailable")
        self.position_requested = time.monotonic()
        self.position_sequence = self.model.next_inner
        self.command(self.model.position_reports())
        self.counts["report_requests"] += 1

    def cycle(self, *, defer_repair=False):
        previous = self.last_in
        rejected = self.invalid_streak
        self.poll()
        now = time.monotonic()
        if not self.opened:
            raise Unavailable("RavenEye session closed")
        if self.counts["rx_gap"]:
            raise Unavailable("RavenEye reply sequence gap")
        if self.send_fault:
            raise ReceiveInterruption(self.send_fault)
        if now - previous > LINK_SILENCE:
            age = round(1000 * (now - previous))
            rejected = max(rejected, self.invalid_streak)
            self.timeout_detail = dict(
                valid_age_ms=age,
                rejected=rejected,
                packet_age_ms=round(1000 * (now - self.last_datagram))
                if self.last_datagram
                else None,
                last_invalid=self.last_invalid if rejected else None,
            )
            cause = f", {rejected} rejected" if rejected else ""
            raise RavenSilence(f"RavenEye receive timeout ({age} ms{cause})")
        if now - self.last_ack >= 0.010:
            try:
                self.send(ack(self.sid, self.seed, self.received, self.confirmed, self.latest))
                self.last_ack_failure = None
            except ReceiveInterruption:
                if self.last_ack_failure is None:
                    self.last_ack_failure = now
                if not self.cfg.get("paired_udp") or now - self.last_ack_failure >= 0.040:
                    raise
            self.last_ack = now
        if self.tx_gap_until is not None:
            if not defer_repair:
                self.repair()
            return
        if now - self.last_ping >= 0.50:
            if self.ping_sequence is not None:
                raise ReceiveInterruption("RavenEye heartbeat overdue")
            self.ping_sequence = self.model.next_inner
            self.command(self.model.heartbeat())
            self.last_ping = now
        if self.position_enabled and now - self.position_requested >= 1.0:
            if self.position_sequence is not None or (
                self.counts["report_requests"] >= 3
                and (not self.axes.data or now - self.axes.data[-1][0] > 2.5)
            ):
                self.position_enabled = False
            else:
                self.request_reports()

    def service(self, seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            self.cycle()
            time.sleep(0.002)

    def stationary_zoom(self, after=0.0):
        """Three recent samples spanning time, all after the previous request."""
        if len(self.zoom_history) < 3:
            return False
        now = time.monotonic()
        latest, low = self.zoom_history[-1]
        if now - latest > ZOOM_FRESH:
            return False
        high = low
        for count, (stamp, raw) in enumerate(reversed(self.zoom_history), 1):
            if stamp <= after or now - stamp > 0.5:
                return False
            low, high = min(low, raw), max(high, raw)
            if high - low > 2:
                return False
            if count >= 3 and latest - stamp >= 0.08:
                return True
        return False

    def stable_zoom(self, timeout=3.0):
        """Require three fresh, distinct samples before a supervised target."""
        end = time.monotonic() + timeout
        previous = self.last_zoom
        samples = []
        while time.monotonic() < end:
            self.service(0.02)
            if self.last_zoom > previous and self.zoom_raw is not None:
                previous = self.last_zoom
                now = time.monotonic()
                samples = [(t, v) for t, v in samples if now - t < 0.5]
                samples.append((previous, self.zoom_raw))
                if len(samples) >= 3 and now - previous < 0.25:
                    last = [v for _, v in samples[-3:]]
                    if max(last) - min(last) <= 2:
                        return self.zoom_raw
        raise Unavailable("No stable recent zoom reports. No target sent.")

    def close(self):
        self.slots.clear()
        if self.socket:
            self.socket.close()
            self.socket = None
            self.opened = False
            self.log("socket_closed", counts=dict(self.counts), zoom_raw=self.zoom_raw)

    def summary(self):
        return {
            "established": self.opened and bool(self.counts["heartbeat_reply"]),
            "counts": dict(self.counts),
            "last_invalid": self.last_invalid,
            "heartbeat_ms": self.heartbeat_ms,
            "traffic_age_ms": round((time.monotonic() - self.last_in) * 1000)
            if self.last_in
            else None,
            "position_report_requested": self.position_requested is not None,
            "position_report_enabled": self.position_enabled,
            "zoom_raw": self.zoom_raw,
            "zoom_report_stable": self.stationary_zoom(),
            "axis_report_raw": self.axes.data[-1][1] if self.axes.data else None,
            "axis_report_age": round(time.monotonic() - self.axes.data[-1][0], 3)
            if self.axes.data
            else None,
            "feedback_age": None if not self.last_zoom else time.monotonic() - self.last_zoom,
            "receiver_expiry_ms": None,
            "physical_result": "unverified",
        }


class ReceiveRecovery:
    """Revalidate a disarmed session in place. No movement, opening or replay."""

    def __init__(self, link):
        self.link = link
        self.started = time.monotonic()
        self.baseline = None
        self.other = link.counts["other_session"]
        link.position_enabled = False
        link.position_sequence = link.position_requested = None
        link.zoom_history.clear()
        link.last_zoom = 0.0
        link.zoom_raw = None
        link.axes.data.clear()
        link.heartbeat_ms = None

    def check(self):
        link = self.link
        if not link.opened or time.monotonic() - self.started >= 2.0:
            raise Unavailable("RavenEye did not recover within two seconds")
        if self.baseline is None:
            # Drain old replies. A queued reply can never validate the link.
            link.poll()
            self.validate()
            if (
                link.last_in <= self.started
                or link.ping_sequence is not None
                or link.tx_gap_until is not None
            ):
                return False
            self.baseline = link.counts["heartbeat_reply"]
        link.cycle()
        self.validate()
        return link.counts["heartbeat_reply"] > self.baseline and link.stationary_zoom(self.started)

    def validate(self):
        if self.link.counts["rx_gap"] or self.link.counts["other_session"] != self.other:
            raise Unavailable("RavenEye reply sequence or session changed")


def send_zoom_target(link, target):
    # The three frames use sequential transport and inner counters.
    for _ in range(3):
        link.command(link.model.zoom(target))


def ramp(old, goal, tuning):
    # Never coast through a neutral or a direction reversal. Rate limiting
    # applies to joystick pressure only, never to release or emergency stop.
    if not goal:
        return 0
    if old * goal < 0:
        old = 0
    duration = tuning.get("rise_ms" if abs(goal) > abs(old) else "fall_ms", 0)
    if not duration:
        return goal
    step = max(1, round(SONY_AXIS_MAX * 66 / duration))
    return max(old - step, min(old + step, goal))


class JogTransport:
    """Bounded jog implementation. Only commissioned channels may be activated."""

    target = "raveneye"

    def __init__(self, link, profiles, verified_channels, *, combined=False):
        self.combined = combined
        self.zoom_pause = None
        self.zoom_schedule = None
        self.next_zoom_mark = None
        self.zoom_mark = None
        self.link = link
        self.profiles = profiles
        self.verified = set(verified_channels)
        self.ready = link.opened
        self.reason = None
        self.last = None
        self.stick = None
        self.sent_stick = (0, 0)
        self.stick_deadline = None
        self.neutral_due = None
        self.tuning = {}
        self.next_send = 0.0
        self.last_zoom_target_time = 0.0
        self.zoom_direction = None
        self.zoom_feedback_hold = False
        self.zoom_waiting = False
        self.next_zoom = self.zoom_deadline = 0.0

    def blocked(self, channel):
        if not self.ready:
            return self.reason or "RavenEye closed"
        if channel == "pan_tilt" and "pan" in self.verified:
            return None
        if channel not in self.verified:
            return "No confirmed movement and stop on this channel"
        if channel == "zoom":
            if not self.profiles.status()["confirmed_at"]:
                return "Current lens range unconfirmed"
            if self.zoom_direction is not None:
                return "Zoom jog active"
            if not self.link.stationary_zoom(self.last_zoom_target_time):
                return "Waiting for three stable zoom readings"
            bounds = self.profiles.status()
            lo, hi = sorted((bounds["wide"], bounds["tele"]))
            margin = 2 if self.combined else 0
            if not lo - margin <= self.link.zoom_raw <= hi + margin:
                return "Reading outside the recorded interval. Check the mounted lens."
        return None

    def send(self, channel, values, *, deadline=None):
        error = self.blocked(channel)
        if error:
            raise Unavailable(error)
        if channel == "pan_tilt":
            if values[1] and "pan_tilt" not in self.verified:
                raise Unavailable("Tilt has not been confirmed")
            self.neutral_due = None
            self.stick_deadline = deadline
            if self.stick is None:
                self.link.command(self.link.model.neutral())
            limit = SONY_AXIS_MAX if self.combined else 32
            self.stick = tuple(
                0 if x == 0 else (1 if x > 0 else -1) * max(1, round(limit * abs(x)))
                for x in values
            )
            if (
                self.combined
                and deadline is None
                and any(
                    old
                    and (old * goal <= 0 or abs(goal) < abs(old) and not self.tuning.get("fall_ms"))
                    for old, goal in zip(self.sent_stick, self.stick, strict=True)
                )
            ):
                # Don't retransmit the faster pressure while waiting for the next tick.
                self.next_send = 0
            self.pulse()
            self.last = {"channel": "pan_tilt", "requested": values, "raw_delta": self.stick}
        elif channel == "zoom":
            limits = self.profiles.status()
            self.zoom_bounds = sorted((limits["wide"], limits["tele"]))
            self.zoom_mark = self.next_zoom_mark
            if self.zoom_mark is not None:
                lo, hi = self.zoom_bounds
                toward_higher = (limits["tele"] > limits["wide"]) == (values[0] > 0)
                if (
                    not self.combined
                    or not lo <= self.zoom_mark <= hi
                    or (self.zoom_mark - self.link.zoom_raw) * (1 if toward_higher else -1) <= 0
                ):
                    raise Unavailable("Invalid preset zoom direction or range")
                self.zoom_bounds = [lo, self.zoom_mark] if toward_higher else [self.zoom_mark, hi]
            delta = max(1, round(abs(values[0]) * 32))
            self.zoom_pause = self.zoom_throttled_at = None
            self.zoom_feedback_hold = False
            self.zoom_waiting = self.zoom_repeated = False
            self.zoom_fraction = 0.0
            self.zoom_checked = self.link.last_zoom
            self.zoom_origin = self.zoom_target = self.link.zoom_raw
            self.zoom_direction = (
                delta if (limits["tele"] > limits["wide"]) == (values[0] > 0) else -delta
            )
            now = time.monotonic()
            self.zoom_started_at = now
            self.zoom_deadline = min(deadline, now + 0.35) if deadline is not None else now + 0.05
            self.next_zoom = now
            self._advance_zoom(now)
        else:
            raise Unavailable("Unsupported RavenEye channel")
        if channel == "zoom" and self.zoom_schedule is not None:
            self.link.log("scheduled_zoom", goal=self.zoom_mark)
        else:
            self.link.log("jog_submitted", **self.last)

    def snapshot(self, now, after):
        axes = getattr(self.link, "axes", None)
        pose = axes.sample(now, after) if axes else None
        if pose is None:
            return None, "Waiting for three steady pan and tilt reports"
        if not self.link.stationary_zoom(max(after, self.last_zoom_target_time)):
            return None, "Waiting for steady zoom readings"
        profile = self.profiles.status()
        if self.blocked("zoom"):
            return None, "Check the mounted lens and zoom range"
        return {
            "source": "raveneye_raw",
            "pan_raw": pose[0],
            "tilt_raw": pose[1],
            "roll_raw": pose[2],
            "zoom_raw": self.link.zoom_raw,
            "lens": profile["lens"],
            "revision": profile["confirmed_at"],
            "session": self.link.sid,
        }, None

    def at_zoom_end(self, speed):
        limits = self.profiles.status()
        endpoint = limits["tele" if speed > 0 else "wide"]
        increasing = (limits["tele"] > limits["wide"]) == (speed > 0)
        remaining = (endpoint - self.link.zoom_raw) * (1 if increasing else -1)
        return remaining <= 2

    def renew_zoom(self, speed, deadline, *, held=False, repeated=False):
        """Extend a current target train only on a fresh matching zoom command."""
        now = time.monotonic()
        if (
            not self.ready
            or self.zoom_direction is None
            or not now < self.zoom_deadline
            or not now < deadline <= now + (30 if self.combined and held else 0.550)
            or not 0 < abs(speed) <= 1.0
        ):
            return False
        limits = self.profiles.status()
        sign = 1 if (limits["tele"] > limits["wide"]) == (speed > 0) else -1
        if sign * self.zoom_direction < 0 or not limits["confirmed_at"]:
            return False
        self.zoom_direction = sign * max(1, round(32 * abs(speed)))
        self.zoom_repeated = repeated or held
        self.zoom_deadline = deadline
        return True

    def _end_zoom(self, reason, now):
        self.zoom_direction = None
        self.zoom_waiting = False
        self.zoom_pause = reason
        self.link.log(
            "zoom_paused",
            reason=reason,
            reading=self.link.zoom_raw,
            target=self.zoom_target,
            age_ms=round(1000 * (now - self.link.last_zoom)),
            gap_ms=round(1000 * (now - self.zoom_checked)),
        )

    def _advance_zoom(self, now):
        if self.zoom_direction is None or self.link.tx_gap_until is not None:
            return
        if now >= self.zoom_deadline:
            self.zoom_direction = None
            self.zoom_waiting = False
            return
        age = now - self.link.last_zoom
        if self.combined:
            # Check the previous sample BEFORE accepting a fresh batch. A long
            # gap cannot be hidden by the first report after a scheduler stall.
            if now - self.zoom_checked >= ZOOM_REPORT_TIMEOUT:
                self._end_zoom("Zoom feedback delayed", now)
                return
            self.zoom_checked = self.link.last_zoom
        if now < self.next_zoom:
            return
        direction = self.zoom_direction
        progress = (self.link.zoom_raw - self.zoom_origin) * (1 if direction > 0 else -1)
        tolerance = 4 if self.combined else 2
        valid = -tolerance <= progress <= abs(self.zoom_target - self.zoom_origin) + tolerance
        # A continuously leased preset leg may wait for a new report just
        # like a repeated Sony hold. Never extend the lease or the leg timeout.
        continuous = self.zoom_repeated or self.zoom_feedback_hold
        if age > ZOOM_FRESH or not valid:
            if not self.combined:
                self.zoom_direction = None
                raise Unavailable("Unexpected or stale zoom reading. Ending updates")
            if valid and (continuous or now - self.zoom_started_at < 0.20):
                # Wait for the next fresh sample without extending either
                # deadline, sending targets or accumulating missed steps.
                if not self.zoom_waiting:
                    self.zoom_waiting = True
                    self.link.log("zoom_wait", age_ms=round(age * 1000))
                return
            self._end_zoom("Zoom feedback delayed" if valid else "Unexpected zoom reading", now)
            return
        if self.zoom_waiting and not continuous:
            # At the start of a move the next Sony update is typically 140 ms
            # away. Do not resume an isolated tap after a feedback wait.
            if now - self.zoom_started_at < 0.20:
                return
            self._end_zoom("Zoom feedback delayed", now)
            return
        if self.zoom_waiting and self.zoom_feedback_hold:
            self.link.log("recall_zoom_fresh", age_ms=round(age * 1000))
        self.zoom_waiting = False
        first = self.zoom_origin == self.zoom_target
        dt = now - self.last_zoom_target_time
        fraction = 0.0
        if self.combined and not first:
            # Keep a constant requested rate across scheduler jitter. Round
            # only the output, discard lost time and never send a catch-up burst.
            units = abs(direction) * min(1.0, dt / ZOOM_RATE_INTERVAL) + self.zoom_fraction
            step = max(1, min(abs(direction), round(units)))
            fraction = max(-0.5, min(0.5, units - step))
            direction = step if direction > 0 else -step
        lo, hi = self.zoom_bounds
        target = min(hi, max(lo, self.zoom_target + direction))
        if self.zoom_schedule is not None:
            # Follow the timed path within the normal step, lens and lead
            # limits. A quiet tick at a ramp edge is not an end stop.
            start, curve = self.zoom_schedule
            scheduled = self.zoom_origin + round(
                (self.zoom_mark - self.zoom_origin) * curve.fraction(now - start + ZOOM_RATE_INTERVAL)
            )
            target = min(target, scheduled) if direction > 0 else max(target, scheduled)
            if (target - self.zoom_target) * direction <= 0:
                self.next_zoom = now + ZOOM_PERIOD
                return
        if target == self.zoom_target:
            self.zoom_direction = None
            if target == self.zoom_origin:
                raise Unavailable("End of the recorded zoom interval")
            return
        # In combined mode, throttle the outbound ramp if telemetry lags.
        # The observed Sony WIDE burst covered 160 raw units. A 32-unit
        # total cap produced no report change. Keep the individual steps
        # small, and cap the outstanding distance at one proven burst.
        if self.combined and abs(target - self.link.zoom_raw) > ZOOM_MAX_LEAD:
            # Pacing only, no new target while waiting. Stop after sustained
            # lag. Expiry, release, fresh telemetry and link checks still apply.
            if self.zoom_throttled_at is None:
                self.zoom_throttled_at = now
            if now - self.zoom_throttled_at < 0.55:
                return
            self._end_zoom("Waiting for zoom feedback", now)
            return
        self.zoom_throttled_at = None
        self.zoom_fraction = fraction
        self.zoom_target = target
        self.last_zoom_target_time = now
        self.next_zoom = now + (ZOOM_PERIOD if self.combined else 0.075)
        send_zoom_target(self.link, target)
        if self.zoom_mark is not None and target == self.zoom_mark:
            self.zoom_direction = None
            self.zoom_pause = "Preset zoom target sent"
        self.last = {"channel": "zoom", "commanded_raw": target}
        self.link.log(
            "zoom_target",
            initial_raw=self.zoom_origin,
            target_raw=target,
            reading_raw=self.link.zoom_raw,
            feedback_age_ms=round(age * 1000),
            interval_ms=None if first else round(dt * 1000, 2),
        )

    def pulse(self):
        if self.link.tx_gap_until is not None:
            return
        if self.neutral_due is not None and time.monotonic() >= self.neutral_due:
            due, self.neutral_due = self.neutral_due, None
            if self.ready and self.stick is None and time.monotonic() - due < 0.1:
                self.link.command(self.link.model.neutral())
                self.link.log("neutral_repeat")
        if self.stick is not None and time.monotonic() >= self.next_send:
            if self.stick_deadline is not None and time.monotonic() >= self.stick_deadline:
                return
            self.sent_stick = tuple(
                ramp(old, goal, self.tuning if self.stick_deadline is None else {})
                for old, goal in zip(self.sent_stick, self.stick, strict=True)
            )
            self.link.command(self.link.model.stick(*self.sent_stick, combined=self.combined))
            self.next_send = time.monotonic() + 0.066

    def stop(self, channel):
        self.link.motion_generation += 1
        if channel == "pan_tilt" and self.stick is not None:
            manual = self.combined and self.stick_deadline is None
            self.stick = None
            self.stick_deadline = None
            self.sent_stick = (0, 0)
            self.next_send = 0
            self.link.command(self.link.model.neutral())
            if self.ready and manual:
                self.neutral_due = time.monotonic() + 0.066
            self.link.log("neutral_submitted")
        elif channel == "zoom":
            self.zoom_direction = None
            self.zoom_schedule = None
            self.zoom_waiting = self.zoom_feedback_hold = False
            # No additional target. A delivered step can still finish.
            self.link.log("zoom_updates_ended")

    def advance(self):
        if self.ready:
            self.pulse()
            self._advance_zoom(time.monotonic())

    def close(self, reason):
        self.ready = False
        self.reason = reason
        self.zoom_direction = None
        self.zoom_waiting = False
        try:
            self.stop("pan_tilt")
        finally:
            self.link.close()
