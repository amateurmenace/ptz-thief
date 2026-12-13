"""Observed RavenEye framing. No socket I/O, replay or session constants."""

import struct
from dataclasses import dataclass
from functools import reduce
from operator import xor

# Only the explicit combined Sony mode uses the wider, independent axis range.
SONY_AXIS_MAX = 128


def crc8(data):
    value = 0x77
    for byte in data:
        value ^= byte
        for _ in range(8):
            value = (value >> 1) ^ (0x8C if value & 1 else 0)
    return value


def crc16(data):
    value = 0x3692
    for byte in data:
        value ^= byte
        for _ in range(8):
            value = (value >> 1) ^ (0x8408 if value & 1 else 0)
    return value


@dataclass(frozen=True)
class Frame:
    sender: int
    recipient: int
    sequence: int
    flags: int
    group: int
    command: int
    body: bytes

    def encode(self):
        n = 13 + len(self.body)
        if n > 1023:
            raise ValueError("Inner frame too long")
        header = struct.pack("<BH", 0x55, n | 0x400)
        packet = (
            header
            + struct.pack(
                "<BBBHBBB",
                crc8(header),
                self.sender,
                self.recipient,
                self.sequence,
                self.flags,
                self.group,
                self.command,
            )
            + self.body
        )
        return packet + struct.pack("<H", crc16(packet))

    @property
    def family(self):
        return f"{self.sender:02x}>{self.recipient:02x} {self.flags:02x} {self.group:02x}/{self.command:02x}"

    @classmethod
    def decode(cls, data):
        if (
            len(data) < 13
            or data[0] != 0x55
            or u16(data, 1) != len(data) | 0x400
            or data[3] != crc8(data[:3])
        ):
            raise ValueError("Inner frame header")
        if crc16(data[:-2]) != u16(data, len(data) - 2):
            raise ValueError("Inner CRC16")
        return cls(*struct.unpack_from("<BBHBBB", data, 4), data[11:-2])


def u16(b, i):
    return struct.unpack_from("<H", b, i)[0]


def outer(data):
    if len(data) < 8 or u16(data, 0) != 0x8000 | len(data) or reduce(xor, data[:8]):
        raise ValueError("Outer length or XOR")
    return u16(data, 2), u16(data, 4), data[6]


def bundle_start(data):
    """Validate the observed third ACK window before locating kind-1 telemetry."""
    if len(data) < 34:
        raise ValueError("Truncated bundle")
    if u16(data, 12) or u16(data, 14) or u16(data, 20) or u16(data, 22):
        raise ValueError("Unknown ACK window")
    count, mode = u16(data, 28), u16(data, 30)
    start = 34
    if count or mode:
        # Read-only reordering checks demonstrated one and two bytes.
        # Four two-bit entries per byte. The first and final slots are
        # missing, with received slots and padding set to binary 11.
        span = (u16(data, 26) - u16(data, 24)) & 65535
        if mode != 1 or not 1 <= count <= 5 or span % 8 or span <= count * 8:
            raise ValueError("Unknown ACK mask")
        start += (count + 3) // 4
        if len(data) < start:
            raise ValueError("Truncated ACK mask")
        mask = int.from_bytes(data[32 : start - 2], "little")
        for i in range((start - 34) * 4):
            bits = (mask >> (2 * i)) & 3
            if (
                bits not in (0, 3)
                or (i in (0, count - 1) and bits != 0)
                or (i >= count and bits != 3)
            ):
                raise ValueError("Invalid ACK mask")
    if u16(data, start - 2) != len(data) - start:
        raise ValueError("Truncated bundle")
    return start


def inner_frames(data, kind):
    if kind in (3, 5):
        start = 20
    elif kind == 1:
        start = bundle_start(data)
    else:
        return
    if start == len(data) and kind == 1:
        return
    if start >= len(data):
        raise ValueError("Empty frame container")
    while start < len(data):
        if start + 3 > len(data):
            raise ValueError("Truncated inner length")
        size = u16(data, start + 1) & 1023
        if size < 13 or start + size > len(data):
            raise ValueError("Bad inner size")
        yield Frame.decode(data[start : start + size])
        start += size


@dataclass
class Outgoing:
    """Offline reconstruction of kind 5. Caller supplies observed transport state."""

    session: int
    sequence: int
    ack: int
    channel_sequence: int
    stream: int = 1

    def wrap(self, frame):
        body = frame.encode()
        header = struct.pack("<HHHB", 0x8000 | (20 + len(body)), self.session, self.sequence, 5)
        return (
            header
            + bytes([reduce(xor, header)])
            + struct.pack(
                "<HHIBBH", self.ack, self.sequence, 0, self.channel_sequence, self.stream, 0
            )
            + body
        )

    def advance(self):
        self.sequence = (self.sequence + 8) & 0xFFFF
        self.channel_sequence = (self.channel_sequence + 1) & 0xFF


@dataclass
class SessionModel:
    """Offline encoder for the captured session family. It cannot acquire a live session."""

    channel: Outgoing
    next_inner: int

    def _encode(self, sender, recipient, cmd, body, flags=0, group=4):
        frame = Frame(sender, recipient, self.next_inner, flags, group, cmd, body)
        data = self.channel.wrap(frame)
        self.next_inner = (self.next_inner + 1) & 0xFFFF
        self.channel.advance()
        return data

    def heartbeat(self):
        return self._encode(2, 0xC9, 0, bytes((1, 0, 0)), flags=0x40, group=0)

    def position_reports(self):
        # The app's long 04/66 field mask, observed during idle and motion.
        # The mask stays fixed. Both counters and the peer ACK must be live.
        mask = bytes.fromhex(
            "66 24 c0 1d 00 00 1c 10 7a 01 00 0e 00 0c 00 00 50 00 f1 03 00 00 00 20 04"
        )
        return self._encode(2, 0xE5, 0x12, mask, flags=0x40)

    def stick(self, pan_delta, tilt_delta, *, combined=False):
        # Candidate deltas only. Values in the capture are raw counts, not velocities.
        limit = SONY_AXIS_MAX if combined is True else 32
        if any(type(n) is not int or abs(n) > limit for n in (pan_delta, tilt_delta)):
            raise ValueError("Stick offset outside the active range")
        return self._encode(
            0, 4, 1, struct.pack("<HHHHB", 1024 + tilt_delta, 1024, 1024 + pan_delta, 0, 2)
        )

    def neutral(self):
        return self.stick(0, 0)

    def zoom(self, raw_target):
        # Encodes an observed field, not a physical limit or a safe live target.
        if type(raw_target) is not int or not 0 <= raw_target <= 65535:
            raise ValueError("Expected an unsigned 16-bit field")
        return self._encode(2, 0xDF, 0x2F, struct.pack("<BBBH", 1, 0, 2, raw_target))

    def zoom_stop(self):
        raise NotImplementedError("No distinct zoom-stop frame identified")


def envelope(session, kind, body):
    first = struct.pack("<HHHB", (len(body) + 8) | 0x8000, session, 0, kind)
    return first + bytes([reduce(xor, first)]) + body


def opening(session, seed):
    if not 0 < session <= 65535 or not 0 <= seed <= 65535 or seed % 8:
        raise ValueError("Invalid session or initial sequence")
    # Three parameter blocks observed in the startup trace. Meanings are tentative.
    blocks = b"".join(
        struct.pack("<HHHHBH", window, 100, 1472, 20, 0, 100) for window in (100, 100, 20)
    )
    return envelope(session, 0, struct.pack("<H", seed) + blocks + bytes((1, 1, 4, 10, 1)))


def ack(session, seed, rx, ack_tx, latest_tx):
    return envelope(
        session, 4, struct.pack("<HHIHHIHHIH", seed, seed, 0, rx, rx, 0, ack_tx, latest_tx, 0, 0)
    )
