"""Run under the bundled interpreter. No real sockets, captures, subprocesses or equipment."""
import socket
import struct
import time


def forbidden(*args, **kwargs):
    raise AssertionError("Unmocked I/O")


socket.socket = forbidden
import subprocess
subprocess.run = forbidden

# This isolated child drives packet traces in simulated time. Real scheduler
# stalls must not turn a 46 ms packet spacing into a missed 250 ms lease.
# test/runtime.test.ts also exercises the real process watchdog in wall time.
class TraceClock:
    now = 10000.0

    def read(self):
        return self.now

    def advance(self, dt):
        assert 0 < dt <= 1
        self.now += dt


trace_clock = TraceClock()
time.monotonic = trace_clock.read
time.sleep = trace_clock.advance

from bigptz import network, link
from bigptz.adapters import Unavailable
from bigptz.raveneye import outer, envelope, inner_frames, Frame
from bigptz.visca import COMMAND, TALLY_ON, TALLY_OFF, pack
from worker import Session, Lens


def blocked(fn, message):
    try:
        fn()
    except Unavailable as exc:
        assert message.lower() in str(exc).lower(), exc
        return
    raise AssertionError("Expected " + message)


class Handle:
    closed = False

    def close(self):
        self.closed = True


class FakePeer(Handle):
    def __init__(self):
        self.replies = []
        self.commands = []

    def connect(self, addr):
        assert addr == ("198.51.100.20", 9005)

    def recv(self, size):
        if not self.replies:
            raise BlockingIOError
        return self.replies.pop(0)

    def send(self, data):
        sid, seq, kind = outer(data)
        if kind == 0:
            self.replies.append(envelope(sid, 0, b"\x01"))
        elif kind == 5:
            frame, = inner_frames(data, kind)
            if frame.recipient == 0xC9:
                reply = Frame(0xC9, 2, frame.sequence, 0xC0, 0, 0, b"\x00").encode()
                self.replies.append(envelope(sid, 1, bytes(24) + struct.pack('<H',len(reply)) + reply))
            else:
                self.commands.append(frame)
        else:
            assert kind == 4
            self.replies.append(envelope(sid, 1, bytes(26)))
        return len(data)

    def zoom(self, sid, raw):
        msg = Frame(0xDF, 2, 1, 0, 4, 0x2F, b"\x09\x00\x03"+struct.pack("<H",raw)+bytes(10))
        self.replies.append(envelope(sid, 1, bytes(24) + struct.pack('<H',len(msg.encode())) + msg.encode()))


class FakeSony(Handle):
    def __init__(self):
        self.inbound = []
        self.sent = []

    def push(self, seq, payload, peer="192.0.2.20"):
        self.inbound.append((pack(COMMAND, seq, payload), (peer, 12345)))

    def recvfrom(self,size):
        if self.inbound:
            return self.inbound.pop(0)
        raise BlockingIOError

    def sendto(self,data,addr):
        assert addr[0] == "192.0.2.20"
        self.sent.append(data)


def send(s, action):
    s.command({"action":action,"generation":s.c.generation,"at":time.time()*1000})


plan = {"lens":"Test lens", "raveneye_peer":"198.51.100.20","raveneye_port":9005,
        "sony_controller_ip":"192.0.2.20","visca_bind_ip":"192.0.2.2","visca_udp_port":52381}
marks = dict(start=4000,end=0,wide=3800,tele=20)
data = dict(mode="manual",plan=plan,handoff=True)
blocked(lambda: Session(dict(data,handoff=False)), "handoff")
blocked(lambda: Session(dict(data,marks=marks)), "verify")
blocked(lambda: Lens("",dict(marks,tele=4001)), "endpoints")
s = Session({"mode":"bench"})
s.open()
send(s,"arm")
send(s,"left")
s.expiry = 0
s.tick()
assert not s.c.active and not s.c.armed
s.close()
print("PASS · session verification, mounting range, simulation isolation and arm expiry")

def occupied(*args):
    raise OSError("occupied")

network.exclusive = occupied
blocked(lambda: Session(data).open(), "bridge port busy")
network.reserve = Handle
network.verified = link.verified = lambda cfg, name: {"peer":cfg["raveneye_peer"]}
link.app_absent = lambda: False
s = Session(data)
blocked(s.open,"quit ronin")
s.close()
assert s.guard.closed
print("PASS · existing bridge exclusion and Ronin exclusion before handshake")

peer = FakePeer()
link.bind_udp = lambda p, port: peer
link.app_absent = network.app_absent = lambda: True
s = Session(dict(data,marks=marks,zoomChecked=True))
s.open()
assert s.status()["session"]["established"] and not s.c.armed and not peer.commands
assert not s.status()["channels"]["focus"]["available"]
blocked(lambda: send(s,"up"),"disarmed")
send(s,"arm")
send(s,"right")
assert len(peer.commands)==2 and peer.commands[0].body!=peer.commands[-1].body
s.c.active["pan_tilt"].deadline=0
s.tick()
assert len(peer.commands)==3 and peer.commands[0].body==peer.commands[-1].body
blocked(lambda: send(s,"tele"),"stable")
for _ in range(3):
    peer.zoom(s.link.sid,24)
    s.tick()
    time.sleep(0.047)
assert s.status()["session"]["zoom_report_stable"]
send(s,"tele")
targets = [struct.unpack_from("<H",f.body,3)[0] for f in peer.commands if f.recipient==0xDF]
assert targets == [20]*3, targets
send(s,"stop")
assert not s.c.armed and not s.c.active
s.link.last_in -= 1
blocked(s.tick, "timeout")
s.close()
assert peer.closed and s.guard.closed
print("PASS · in-memory handshake, heartbeat, neutral, real frame CRC, stable reports, reversed zoom clamp and receive timeout")

peer, sony = FakePeer(), FakeSony()
network.bind_udp = lambda path,port: sony
s = Session(dict(data,mode="joystick",input="direct",marks=marks,zoomChecked=True))
s.open()
blocked(lambda: send(s,"arm"), "tally")
sony.push(1,TALLY_ON,"192.0.2.21")
s.tick()
assert s.rx.tally is None and not sony.sent
sony.push(1,TALLY_ON)
s.tick()
assert not s.c.armed and not peer.commands
send(s,"arm")
motion = bytes.fromhex("81 01 06 01 02 02 02 03 ff")
sony.push(2,motion)
s.tick()
assert s.c.active and s.c.owner=="sony"
sony.push(2,motion)
s.tick()
assert s.c.updates==1
for _ in range(3):
    peer.zoom(s.link.sid,120)
    s.tick()
    time.sleep(0.046)
sony.push(3,bytes.fromhex("81 01 04 07 22 ff"))
s.tick()
assert "zoom" in s.c.active
# Release just the stick and start a second gesture during a rocker step.
sony.push(4,bytes.fromhex("81 01 06 01 02 02 03 03 ff"))
s.tick()
assert set(s.c.active)=={"zoom"} and s.c.limit is None
sony.push(5,motion)
s.tick()
assert set(s.c.active)=={"zoom","pan_tilt"} and s.c.gestures==2
assert time.monotonic() < s.c.limit <= time.monotonic()+0.93
s.c.active["zoom"].deadline = 0
s.tick()
assert "zoom" in s.c.interlock
sony.push(6,bytes.fromhex("81 01 04 07 22 ff"))
s.tick()
assert "zoom" not in s.c.active
sony.push(7,bytes.fromhex("81 01 04 07 00 ff"))
s.tick()
assert "zoom" not in s.c.interlock
sony.push(8,TALLY_OFF)
s.tick()
assert not s.c.active and not s.c.armed and peer.commands[0].body==peer.commands[-1].body
s.failed.set()
blocked(s.tick,"route")
s.close()
assert sony.closed and peer.closed and s.guard.closed
print("PASS · direct VISCA source, tally gate, stale sequence, gesture, tally loss and route loss")

# The integrated path uses the real message parser and a synthetic RavenEye peer.
import json
import tempfile
from bridge import Studio
from bigptz.win_focus import bindings
from bigptz.visca import ONE_PUSH
ids,slots=bindings()
assert ids["CBMDSwitcherDiscovery"].hex()=="a9cdc7653787409da1e529f4f034a599"
assert all(len(uid)==16 for uid in ids.values())
for name,methods in {"IBMDSwitcherCameraControl":["GetParameterInfo","OffsetFloats","SetFlags"],
                      "IBMDSwitcher":["GetProductName","CreateIterator"],
                      "IBMDSwitcherInput":["GetInputId","GetPortType","GetCurrentExternalPortType"]}.items():
    assert all(slots[name][key]>=3 for key in methods)

class Focus:
    target="atem"
    one_push_available=True
    pending=last=None
    ready=False
    reason=None
    def __init__(self): self.commands=[]
    def open(self): self.ready=True
    def health(self): assert self.ready
    def close(self): self.ready=False
    def send(self,key,values):
        assert key=="focus"
        self.commands.append(values)
    def one_push(self): self.commands.append("af")
    def stop(self,key): assert key=="focus"

with tempfile.TemporaryDirectory() as folder:
    peer,sony=FakePeer(),FakeSony()
    cfg=dict(plan,sony_group=1,sony_slot=5,atem_input=6,atem_ip="203.0.113.4")
    routes={k:dict(label=k,peer=cfg[field],device="demo",verified=True,source="192.0.2.2")
            for k,field in [("atem","atem_ip"),("raveneye","raveneye_peer"),("sony","sony_controller_ip")]}
    args=dict(data,plan=cfg,input="direct",marks=marks,zoomChecked=True,identity="test",
              routes=routes,baseline=True,storage=folder)
    blocked(lambda: Studio(dict(args,baseline=False)), "verify")
    s=Studio(args)
    s.c.atem=focus=Focus()
    s.open()
    try:
        print("STUDIO "+json.dumps(s.status()))
        assert not s.c.armed
        sony.push(1,TALLY_ON)
        for _ in range(4):
            peer.zoom(s.link.sid,1500)
            s.tick()
            time.sleep(.046)
        s.dispatch("/sony/start",{})
        sony.push(2,bytes.fromhex("81 01 04 07 22 ff"))
        s.tick()
        assert any(f.recipient==0xDF for f in peer.commands) and not focus.commands
        sony.push(3,bytes.fromhex("81 01 04 07 00 ff"))
        s.tick()
        count=len(peer.commands)
        sony.push(4,bytes.fromhex("81 01 04 08 32 ff"))
        s.tick()
        assert len(focus.commands)==1 and len(peer.commands)==count
        sony.push(5,bytes.fromhex("81 01 04 08 00 ff"))
        s.tick()
        s.dispatch("/stop",{})
        assert not s.c.armed and not s.c.active
        s.c.presets.save(1,{"pan_raw":0,"tilt_raw":0,"roll_raw":0,"zoom_raw":1500})
        s.dispatch("/presets/1/transition",{"seconds":3.5})
        assert Studio(args).c.presets.timing_status()["transition_seconds"]["1"]==3.5
    finally:
        s.close()
    assert not focus.ready and peer.closed and sony.closed

# Confirm that the Win64 embed can load COM dependencies without creating a switcher.
import sys
if sys.platform=="win32":
    import ctypes
    assert ctypes.sizeof(ctypes.c_void_p)==8
    assert ctypes.WinDLL('ole32').CoCreateInstance
time.time = trace_clock.read
# Same bridge, status watchdog and packet encoder. Only the physical response
# is simulated. Test both request origins, a long zoom span and each axis.
from bigptz.visca import INQUIRY, TALLY_OFF, unpack
with tempfile.TemporaryDirectory() as folder:
    peer, sony = FakePeer(), FakeSony()
    s=Studio(dict(args, storage=folder, marks=dict(start=0,end=4000,wide=430,tele=3800)))
    s.c.atem=focus=Focus()
    s.open()
    c=s.c
    seq=0
    raw=430
    angles=[10,15,0]
    index=0
    pulse=None
    def packet(payload, kind=COMMAND):
        global seq
        seq+=1
        return s.rx.handle(pack(kind,seq,bytes.fromhex(payload) if isinstance(payload,str) else payload),("192.0.2.20",12345))

    def advance(count, *, polls=True, page=True, wrong=False):
        global raw, index, pulse
        for _ in range(count):
            index+=1
            s.checked=time.monotonic()
            if polls and index%12==0:
                assert unpack(packet('81090400ff', INQUIRY)[0])[2]==bytes.fromhex("905002ff")
            if index%45==0:
                s.link.axes.add(time.monotonic(),tuple(angles))
            peer.zoom(s.link.sid,raw)
            s.tick()
            if page and index%6==0:
                s.dispatch('/status',{})
            if getattr(s.transport,"zoom_target",None) is not None:
                raw=s.transport.zoom_target
            if c.testing and c.run.state=="moving" and pulse!=c.run.sent:
                pulse=c.run.sent
                _,axis,sign=c.run.direction
                angles[axis]+=(-1 if wrong else 1)*sign*6
            time.sleep(.02)

    try:
        packet(TALLY_ON)
        advance(160)
        s.dispatch('/sony/start',{})
        advance(190,polls=False)
        assert c.armed and not c.active
        assert len(packet('8101040722ff'))==1 and not c.active
        advance(15)
        assert not s.rx.status()['await_poll']
        assert "zoom" in c.interlock
        packet('8101040700ff')
        assert not c.interlock
        s.dispatch('/presets/1/store',{})
        angles[:2]=[22,21]
        raw=2057
        advance(180)
        s.dispatch('/presets/2/store',{})
        assert c.presets.shots["2"]["zoom_raw"]==2057
        blocked(lambda:s.dispatch('/presets/3/recall',{}),'empty')
        s.dispatch('/presets/1/recall',{})
        assert c.testing and c.run.number==1
        advance(1750)
        assert c.run.passed and c.armed and not c.active, (c.reason,c.run.state,raw,angles)
        assert raw==430 and angles==[10,15,0]
        assert len(packet("8101043f0201ff"))==2
        assert c.testing and c.run.number==2
        packet("8101043f0201ff")
        advance(1750)
        assert c.run.passed and c.armed and not c.active, (c.reason,c.run.state,raw,angles)
        assert raw==2057 and angles==[22,21,0] and not focus.commands
        packet('8101043f0200ff')
        advance(45)
        assert c.testing and c.active
        s.dispatch('/stop',{})
        assert not c.armed and not c.active and not c.testing
        advance(170)
        s.dispatch('/sony/start',{})
        s.dispatch('/presets/1/recall',{})
        advance(45)
        advance(55,page=False)
        assert not c.armed and not c.active and not c.testing
        advance(170)
        s.dispatch('/sony/start',{})
        s.dispatch('/presets/1/recall',{})
        packet(TALLY_OFF)
        advance(20)
        assert not c.armed and not c.testing and s.rx.status()['idle_polls']>0
        packet(TALLY_ON)
        advance(170)
        s.dispatch('/sony/start',{})
        old=c.presets.shots['1']
        old['session']=-1
        blocked(lambda:s.dispatch('/presets/1/recall',{}),'reference')
        s.dispatch('/stop',{})
        s.dispatch('/sony/start',{'same_mount':True})
        s.dispatch('/presets/1/recall',{})
        advance(1450,wrong=True)
        assert not c.armed and not c.testing and 'response' in c.reason, c.reason
        old['revision']='changed'
        advance(185)
        s.dispatch('/sony/start',{})
        blocked(lambda:s.dispatch('/presets/1/recall',{}),'lens')
        advance(3050,polls=False)
        assert not c.armed and c.reason=='Controller silent'
        print("PASS · app and VISCA recall with simulated feedback, long zoom, idle and interruption")
    finally:
        s.close()
