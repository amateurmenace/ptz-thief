import struct
import time

from .adapters import Unavailable
from .presets import memory_command

COMMAND, INQUIRY, REPLY, DEVICE, CONTROL, CONTROL_REPLY = 0x100, 0x110, 0x111, 0x120, 0x200, 0x201
HEADER = struct.Struct(">HHI")
B = bytes.fromhex
SYNTAX = B("90 60 02 ff")
BLOCKED = B("90 61 41 ff")
DONE = B("90 50 ff")
ACCEPTED = (B("90 41 ff"), B("90 51 ff"))
ONE_PUSH = B("81 01 04 18 01 ff")
TALLY_ON = B("81 01 7e 01 0a 00 02 ff")
TALLY_OFF = B("81 01 7e 01 0a 00 03 ff")


def pack(kind, seq, payload):
    if not 1 <= len(payload) <= 16:
        raise ValueError("Invalid payload length")
    return HEADER.pack(kind, len(payload), seq) + payload


def unpack(message):
    if not 9 <= len(message) <= 24:
        raise ValueError("Invalid size")
    kind, n, seq = HEADER.unpack_from(message)
    if n != len(message) - HEADER.size:
        raise ValueError("Length mismatch")
    return kind, seq, message[8:]


def motion(p):
    if len(p) == 9 and p[:4] == B("81 01 06 01") and p[-1] == 255:
        pan, tilt, x, y = p[4:8]
        if x == y == 3:
            return "pan_tilt", (0.0, 0.0), False
        if not (x in (1, 2, 3) and y in (1, 2, 3) and 1 <= pan <= 24 and 1 <= tilt <= 24):
            return None
        return "pan_tilt", ((0, -1, 1, 0)[x] * pan / 24, (0, 1, -1, 0)[y] * tilt / 24), False
    if len(p) == 6 and p[:3] == B("81 01 04") and p[-1] == 255 and p[3] in (7, 8):
        key = "zoom" if p[3] == 7 else "focus"
        v = p[4]
        if v in (0, 2, 3):
            return key, ({0: 0.0, 2: 0.25, 3: -0.25}[v],), False
        if v in (4, 5) and key == "focus":
            return key, (0.125 if v == 4 else -0.125,), True
        if (v >> 4) in (2, 3) and (v & 15) <= 7:
            return key, (((v & 15) + 1) / (8 if v < 48 else -8),), False
    return None


class Receiver:
    def __init__(self, coordinator, allowed):
        self.c, self.allowed = coordinator, allowed
        self.last = self.remote = None
        self.received = self.replies = self.invalid = 0
        self.last_message = None
        self.tally = None
        self.last_control = None
        self.unsupported = 0
        self.power_polls = self.idle_polls = 0
        self.last_power = None
        self.last_unsupported = None

    def handle(self, data, addr):
        if addr[0] != self.allowed:
            return []
        try:
            kind, seq, p = unpack(data)
        except ValueError:
            self.invalid += 1
            return []
        if kind in (REPLY, CONTROL_REPLY):
            return []
        self.received += 1
        self.last_message = {
            "type": f"{kind:04x}",
            "seq": seq,
            "payload": p.hex(),
            "time": time.time(),
        }
        if kind == CONTROL and p == b"\x01":
            self.c.reconnect("Sony sequence reset")
            self.tally = None
            self.last, self.remote = 0xFFFFFFFF, addr
            return [pack(CONTROL_REPLY, seq, b"\x01")]
        if kind not in (COMMAND, INQUIRY, DEVICE):
            return [pack(CONTROL, seq, b"\x0f\x02")]
        if addr != self.remote:
            self.tally = None
            if self.remote is not None:
                self.c.reconnect("Sony source port changed")
            self.remote, self.last = addr, None
        memory = memory_command(p) if kind == COMMAND else None
        cmd = motion(p) if kind == COMMAND else None
        if cmd and cmd[0] == "pan_tilt" and self.c.cfg.get("sony_reverse_tilt", False):
            # Only the Sony user interface is inverted. Keep raw decoder,
            # RavenEye, HTTP and Companion pan/tilt semantics unchanged.
            cmd = (cmd[0], (cmd[1][0], -cmd[1][1]), cmd[2])
        release = cmd and not any(cmd[1])
        clear = kind in (COMMAND, DEVICE) and p == B("81 01 00 01 ff")
        fresh = self.last is None or 0 < ((seq - self.last) & 0xFFFFFFFF) < 0x80000000
        # An old release must still stop motion, but cannot authorize a new hold.
        if release:
            self.c.stop(cmd[0], "Sony release", sony_release=fresh)
        if clear:
            self.c.stop(reason="VISCA IF_Clear", sony_release=fresh)
        if not fresh:
            return [pack(CONTROL, seq, b"\x0f\x01")]
        if (
            self.last is not None
            and (seq - self.last) & 0xFFFFFFFF != 1
            and hasattr(self.c, "sequence_gap")
        ):
            self.c.sequence_gap()
        if hasattr(self.c, "received_sony"):
            self.c.received_sony(memory)
        self.last = seq
        self.c.sony_seen = self.c.clock()
        # Never let an old jog authorize itself when a quiet panel comes back.
        if kind == INQUIRY and p in (
            B("81 09 04 00 ff"),
            B("81 09 00 02 ff"),
            B("81 09 04 38 ff"),
            B("81 09 04 7d ff"),
            B("81 09 06 45 ff"),
            B("81 09 7e 04 20 03 ff"),
        ):
            self.c.await_poll = False
        elif getattr(self.c, "await_poll", False) and (
            (cmd and not release) or memory or p == ONE_PUSH
        ):
            if cmd and not cmd[2]:
                self.c.interlock.add(cmd[0])
            self.c.reason = "Waiting for a fresh Sony poll. Release the controls and reselect 5."
            return [pack(REPLY, seq, BLOCKED)]
        if clear:
            result = [DONE]
        elif kind == COMMAND and p in (TALLY_ON, TALLY_OFF):
            # The virtual peripheral owns only its local indicator. GPI tally
            # can be independent of camera selection. Never use it to arm.
            self.tally = p == TALLY_ON
            if not self.tally and (self.c.owner == "sony" or getattr(self.c, "supervised", False)):
                self.c.stop(reason="Sony tally off")
            result = ACCEPTED
        elif kind == INQUIRY and p == B("81 09 7e 01 0a ff"):
            result = [B("90 50 02 ff") if self.tally else B("90 50 03 ff")]
        elif kind == INQUIRY and p == B("81 09 06 45 ff"):
            result = [B("90 50 08 ff")]  # Normal VISCA speed input range 1..24
        elif kind == INQUIRY and p == B("81 09 7e 04 20 03 ff"):
            result = [B("90 50 00 ff")]  # virtual peripheral has no running PTZ trace
        elif kind == INQUIRY and p == B("81 09 04 7d ff"):
            result = [B("90 50 03 ff")]  # no color bars generated by the bridge
        elif kind in (INQUIRY, DEVICE) and p == B("81 09 00 02 ff"):
            # Local experimental identity, not a claim to be a Sony model. One socket.
            result = [B("90 50 00 00 00 00 00 01 01 ff")]
        elif kind == INQUIRY and p == B("81 09 04 00 ff"):
            self.power_polls += 1
            self.idle_polls += int(self.tally is False)
            self.last_power = self.c.clock()
            if self.tally is False and getattr(self.c, "live_recall", False):
                try:
                    self.c.raven.link.log(
                        "sony_idle_power",
                        seq=seq,
                        response="on",
                        unsupported=self.unsupported,
                        last_unsupported=self.last_unsupported,
                    )
                except OSError:
                    pass
            result = [B("90 50 02 ff")]  # virtual peripheral is on
        elif kind == INQUIRY and p == B("81 09 04 38 ff") and self.c.atem.ready:
            result = [B("90 50 03 ff")]  # bridge has manual jog mode only
        elif kind == COMMAND and p in (B("81 21 ff"), B("81 22 ff")):
            result = [bytes([0x90, 0x60 + (p[1] & 15), 5, 255])]
        elif memory and getattr(self.c, "presets", None) is not None:
            try:
                self.c.presets.event(self.c, *memory, selected=self.tally is True)
                if memory[0] == "store":
                    self.c.store_wait = (memory[1], self.c.clock() + 6.5)
                result = ACCEPTED
            except Unavailable:
                result = [BLOCKED]
            self.last_control = {
                "time": self.last_message["time"],
                "seq": seq,
                "channel": "preset",
                "action": memory[0],
                "number": memory[1],
                "release": False,
                "accepted": result == ACCEPTED,
            }
        elif kind == COMMAND and p == ONE_PUSH and hasattr(self.c, "one_push"):
            try:
                self.c.one_push()
                result = ACCEPTED
            except Unavailable:
                result = [BLOCKED]
            self.last_control = {
                "time": self.last_message["time"],
                "seq": seq,
                "channel": "one_push",
                "values": (),
                "release": False,
                "accepted": result == ACCEPTED,
            }
        elif cmd:
            try:
                if not release:
                    self.c.move("sony", cmd[0], *cmd[1], step=cmd[2])
                result = ACCEPTED
            except Unavailable:
                result = [BLOCKED]
            self.last_control = {
                "time": self.last_message["time"],
                "seq": seq,
                "channel": cmd[0],
                "values": cmd[1],
                "release": release,
                "accepted": result == ACCEPTED,
            }
        else:
            self.unsupported += 1
            self.last_unsupported = p.hex()
            result = [SYNTAX]
        return [pack(REPLY, seq, r) for r in result]

    def status(self):
        return {
            "allowed": self.allowed,
            "valid_envelopes": self.received,
            "malformed": self.invalid,
            "replies_submitted": self.replies,
            "last": self.last_message,
            "virtual_tally": self.tally,
            "last_control": self.last_control,
            "unsupported": self.unsupported,
            "last_unsupported": self.last_unsupported,
            "power_polls": self.power_polls,
            "idle_polls": self.idle_polls,
            "power_age": None
            if self.last_power is None
            else round(self.c.clock() - self.last_power, 1),
            "await_poll": getattr(self.c, "await_poll", False),
        }
