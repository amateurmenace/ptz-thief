"""Exercise the actual worker and shared client against the test-only loopback relay."""
import json
import socket
import sys
import time
import worker
from bigptz import network
from bigptz.adapters import Unavailable
from bigptz.raveneye import Outgoing, SessionModel

args = json.loads(input())
descriptor = args['relay']
real_socket = socket.socket


class OnlyTestSocket(real_socket):
    def __init__(self, family, kind, *rest):
        assert family == socket.AF_INET and kind == socket.SOCK_STREAM
        super().__init__(family, kind, *rest)

    def connect(self, address):
        assert address == ("127.0.0.1", descriptor["local"])
        super().connect(address)


socket.socket = OnlyTestSocket


class VirtualLink:
    def __init__(self, cfg=None):
        self.model = SessionModel(Outgoing(1,8,0,1),0)
        self.moved = False
        self.motion_generation = 0
        self.tx_gap_until = None
        self.last = None

    def connect(self):
        self.opened = True

    def close(self):
        self.opened = False

    def log(self, *args, **kwargs):
        pass

    def cycle(self, *, defer_repair=False):
        pass

    def summary(self):
        return {"established":self.opened,"zoom_report_stable":False,"counts":{}}

    def command(self, packet):
        self.last = packet[20+11:-2]
        if self.last != bytes.fromhex("000400040004000002"):
            self.moved = True


network.reserve = VirtualLink
network.verified = lambda cfg, name: {}
network.app_absent = lambda: True
worker.RavenSession = VirtualLink
s=worker.Session({"mode":"joystick","input":"companion","relay":descriptor,
                  "plan":args["plan"],"handoff":True})

try:
    if args.get('reject'):
        try:
            s.open()
        except Unavailable:
            print('rejected',flush=True)
            sys.exit(0)
        raise AssertionError('Invalid relay accepted')
    s.open()
    assert not s.c.armed and s.status()["sony"]["activity"]["relay_connected"]
    print('connected',flush=True)
    until=time.monotonic()+5
    armed=False
    moved=False
    stopped=False
    while time.monotonic()<until:
        try:
            s.tick()
        except Unavailable as exc:
            assert "Companion link lost" in str(exc) and moved
            if args['drop']:
                assert s.c.active and s.c.armed
            else:
                assert stopped
            break
        if not armed and s.rx.tally is True:
            s.command({"action":"arm","at":time.time()*1000,"generation":s.c.generation})
            armed=True
            print('armed', flush=True)
        if s.link.moved and not moved:
            assert s.c.active and s.c.armed
            print('moving', flush=True)
            moved=True
        if moved and s.c.reason=="Companion stop" and not stopped:
            assert not s.c.active and not s.c.armed
            print('stopped',flush=True)
            stopped=True
        time.sleep(.003)
    else:
        raise AssertionError("Relay did not stop")
finally:
    s.close()
assert not s.c.armed and not s.c.active
assert s.link.last==bytes.fromhex("000400040004000002")
print('closed',flush=True)
