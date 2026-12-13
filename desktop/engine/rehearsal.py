"""In-memory endpoints for the multi-rig desk. No sockets, helper or device access."""

import time

from bigptz.link import RavenSession
from bigptz.visca import COMMAND, INQUIRY, TALLY_ON, TALLY_OFF, Receiver, pack


class VirtualLink(RavenSession):
    def __init__(self, cfg, lens):
        super().__init__(cfg)
        self.opened = True
        self.counts["heartbeat_reply"] = 1
        self.pan = self.tilt = 0
        self.zoom_raw = (lens["wide"] + lens["tele"]) // 2 if lens["confirmed_at"] else None
        self.next_pose = 0
        self.transport = None

    def command(self, data):
        # The real JogTransport builds commands, but there is no socket.
        self.counts["discarded"] += 1

    def cycle(self, *, defer_repair=False):
        now = time.monotonic()
        self.last_in = now
        if now - self.last_zoom >= 0.05:
            self.last_zoom = now
            dx, dy = self.transport.sent_stick
            self.pan += dx
            self.tilt += dy
            if self.zoom_raw is not None:
                self.zoom_raw = getattr(self.transport, "zoom_target", self.zoom_raw)
                self.zoom_history.append((now, self.zoom_raw))
        if now >= self.next_pose:
            self.axes.add(now, (self.pan, self.tilt, 0))
            self.next_pose = now + 0.75

    def close(self):
        self.opened = False


class VirtualFocus:
    target = "atem"
    ready = one_push_available = True
    last = reason = pending = None

    def health(self):
        pass

    def send(self, channel, values):
        self.last = {"input": 6, "commanded_offset": values[0]}

    def stop(self, channel):
        pass

    def one_push(self):
        self.last = {"input": 6, "one_push": True}

    def close(self):
        self.ready = False


# The same examples exercised by test/worker.py, routed through Receiver.
DRIVES = {
    "pan_tilt": ("8101060102020203ff", "8101060102020303ff"),
    "zoom": ("8101040722ff", "8101040700ff"),
    "focus": ("8101040832ff", "8101040800ff"),
}


class Rehearsal:
    def __init__(self, rig):
        self.rig = rig
        self.addr = (rig.cfg["sony_controller_ip"], 12345)
        self.seq = 0
        self.next_poll = 0
        self.releases = {}
        rig.rx = Receiver(rig.c, self.addr[0])
        if rig.focus:
            rig.c.atem = VirtualFocus()
        rig.link = VirtualLink(rig.cfg, rig.lens.status())
        rig.attach_transport()
        rig.link.transport = rig.transport

    def send(self, payload, kind=COMMAND):
        self.seq += 1
        self.rig.receive(pack(kind, self.seq, payload), self.addr)

    def tally(self, selected):
        self.send(TALLY_ON if selected else TALLY_OFF)

    def gesture(self, channel):
        self.send(bytes.fromhex(DRIVES[channel][0]))
        self.releases[channel] = time.monotonic() + 0.2

    def tick(self):
        now = time.monotonic()
        if now >= self.next_poll:
            self.send(bytes.fromhex("81090400ff"), INQUIRY)
            self.next_poll = now + 0.3
        for channel, due in list(self.releases.items()):
            if now >= due:
                self.send(bytes.fromhex(DRIVES[channel][1]))
                del self.releases[channel]
