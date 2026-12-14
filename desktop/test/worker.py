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
        self.previous = None
        self.pairs = 0
        self.omit_next = False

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
            if self.omit_next:
                self.omit_next = False
                return len(data)
            if data == self.previous:
                self.pairs += 1
                return len(data)
            self.previous = data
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
network.verified = link.verified = lambda cfg, name: {"peer":cfg["raveneye_peer"], "source":"198.51.100.1","device":"test"}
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
for name,methods in {"IBMDSwitcherCameraControl":["GetParameterInfo","OffsetFloats","SetFlags",
           "GetFloats","SetFloats","GetInt8s","SetInt8s","GetInt16s","SetInt16s","GetInt32s","SetInt32s"],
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
    awb_available=True
    def auto_white_balance(self): self.commands.append("awb")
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

# A kind-1 datagram can pass the outer XOR yet fail the length check.
# Simulate the three observed sizes and the last-good-to-fault interval.
with tempfile.TemporaryDirectory() as folder:
    peer, sony = FakePeer(), FakeSony()
    s = Studio(dict(args, storage=folder))
    s.c.atem = focus = Focus()
    s.open()
    c, seq = s.c, 0
    raw = 1500
    try:
        packet(TALLY_ON)
        advance(35)
        s.dispatch('/sony/start', {})
        assert peer.pairs == s.link.counts['paired_submissions'] > 0
        peer.omit_next = True
        packet('8101040722ff')
        assert sum(f.recipient == 0xDF for f in peer.commands) == 3
        packet(motion)
        assert peer.pairs + 1 == s.link.counts['paired_submissions']
        assert set(c.active) == {"pan_tilt", "zoom"}
        peer.replies.clear()
        stamp = s.link.last_in
        for length in (266, 107, 95):
            time.sleep(.098)
            peer.replies[:] = [envelope(s.link.sid, 1, bytes(length-8))]
            s.tick()
            assert s.link.last_in == stamp
        assert s.link.invalid_streak == 3 and s.link.last_invalid["size"] == 95
        packet(motion)
        time.sleep(.453 - (time.monotonic() - stamp))
        peer.replies.clear()
        sony.push(seq+1, bytes.fromhex('8101040832ff'))
        s.tick()
        state = s.dispatch('/status', {})
        assert state["raveneye_recovery"]["checking"] and "453 ms" in state["reason"]
        assert not state["raveneye_client_connected"] and not state["session"]["established"]
        assert state["session"]["zoom_raw"] is None and not state["zoom_mark_ready"]
        assert not c.armed and not c.active and not c.testing and not focus.commands
        assert not peer.closed and not sony.closed and focus.ready
        assert not s.transport.zoom_direction and not s.transport.stick
        assert peer.commands[-1].body == struct.pack("<HHHHB",1024,1024,1024,0,2)
        stopped = len(peer.commands)
        blocked(lambda:s.dispatch('/sony/start',{}), 'fresh')
        # A blocked Sony command and a new pulse alone cannot restart a lease.
        time.sleep(.02)
        peer.zoom(s.link.sid, raw)
        if s.link.ping_sequence is not None:
            previous = Frame(0xC9,2,s.link.ping_sequence,0xC0,0,0,b"\x00").encode()
            peer.replies.append(envelope(s.link.sid,1,bytes(24)+struct.pack("<H",len(previous))+previous))
        s.tick()
        seq += 1
        assert not focus.commands and s.recovery and s.rx.last == seq
        assert s.recovery.baseline is not None
        advance(7, polls=False)
        assert s.recovery and not c.armed
        advance(28, polls=False)
        assert not s.recovery and not c.armed and not c.active
        assert s.status()['raveneye_client_connected'] and "restored" in s.status()["reason"]
        assert c.await_poll
        assert len(peer.commands)==stopped and not focus.commands
        blocked(lambda:s.dispatch('/sony/start',{}), 'fresh')
        packet('81090400ff', INQUIRY)
        blocked(lambda:s.dispatch('/sony/start',{}), 'release')
        packet('8101060102020303ff')
        packet('8101040700ff')
        packet('8101040800ff')
        advance(30)
        s.dispatch('/sony/start', {})
        assert c.armed and not c.active and len(peer.commands)==stopped
        packet(motion)
        assert 'pan_tilt' in c.active and len(peer.commands)>stopped
        # Even valid data queued during a scheduler stall cannot hide the gap.
        time.sleep(.46)
        peer.zoom(s.link.sid, raw)
        s.tick()
        assert s.recovery and not c.armed and not s.link.zoom_history
        for _ in range(4):
            s.checked = time.monotonic()
            peer.replies.clear()
            time.sleep(.51)
        s.checked = time.monotonic()
        s.tick()
        assert not c.armed and not c.active
        assert s.status()["raveneye_recovery"]["reopen_in_s"]==15 and peer.closed
        assert not sony.closed and focus.ready and not s.opening
        blocked(lambda:s.dispatch("/raveneye/reconnect",{}),"countdown")
        packet("8101060102020303ff")
        old_sid = s.link.sid
        for _ in range(16):
            time.sleep(1)
            s.checked=time.monotonic()
            s.tick()
        assert not s.opening and s.status()["raveneye_recovery"]["reopen_in_s"]==0
        peer=FakePeer()
        s.dispatch("/raveneye/reconnect",{})
        assert s.status()["raveneye_recovery"]["connecting"]
        blocked(lambda:s.dispatch("/sony/start",{}),"fresh")
        s.dispatch("/stop",{})
        assert peer.closed and not s.opening and not c.armed
        time.sleep(.2)
        s.reopen_at = time.monotonic()
        peer=FakePeer()
        s.dispatch("/raveneye/reconnect",{})
        for _ in range(60):
            time.sleep(.02)
            s.checked=time.monotonic()
            s.tick()
        assert s.link.sid != old_sid and s.status()["raveneye_client_connected"]
        assert not c.armed and c.await_poll and not peer.commands and not focus.commands
        assert not sony.closed and focus.ready and c.raven.link is s.link
        print("PASS · 453 ms receive fault, neutral, stale input rejection, disarmed recovery and persistent loss")
    finally:
        s.close()

# Delayed read requests on the transmitter produced these mask shapes.
# Build new messages, including wrapped sequence numbers, without rig data.
def masked(base, end, slots, bitmap, body, mode=1):
    return envelope(wire.sid, 1, bytes(16)+struct.pack("<4H",base,end,slots,mode)
                    +bitmap+struct.pack("<H",len(body))+body)

z = Frame(0xDF,2,9,0,4,0x2F,b"\x09\x00\x03"+struct.pack("<H",1200)+bytes(10)).encode()
for slots,bitmap in [(1,b"\xfc"),(3,b"\xc0"),(3,b"\xcc"),(4,b"\x0c"),(5,b"\x00\xfc"),(5,b"\x0c\xfc")]:
    wire=link.RavenSession({})
    wire.opened=True
    wire.socket=FakePeer()
    wire.confirmed=65528
    wire.latest=48
    wire.last_in=time.monotonic()
    frame=masked(65528,48,slots,bitmap,z)
    wire.socket.replies=[frame]
    blocked(wire.cycle,"missing commands")
    assert wire.zoom_raw==1200 and wire.counts["extended_bundles"]==1
    assert wire.tx_gap_until==48
    # A fresh telemetry report alone cannot clear a gap.
    wire.ingest(masked(0,0,0,b"",z,0),time.monotonic())
    assert wire.tx_gap_until==48
    wire.ingest(masked(48,48,0,b"",z,0),time.monotonic())
    assert wire.tx_gap_until is None
    stamp=wire.last_in
    wire.ingest(frame,stamp+.1)
    assert wire.last_in==stamp and wire.counts["stale_ack_mask"]==1
for bad in [masked(48,72,1,b"\xfc",z),masked(48,64,1,b"\xfd",z),
            masked(48,64,1,b"\xfc",z,2),masked(48,64,1,b"\xfc",z+z[:-1]+bytes([z[-1]^1])),
            masked(48,64,1,b"\x00",z),masked(48,64,2,b"\xf0",z)]:
    wire.latest=64
    previous=wire.counts["zoom_reports"]
    wire.socket.replies=[bad]
    invalid=wire.counts['invalid']
    wire.poll()
    assert wire.counts['invalid']==invalid+1
    assert wire.last_in==stamp and wire.tx_gap_until is None and wire.counts["zoom_reports"]==previous
print("PASS · observed mask widths, stale, malformed, CRC, wrap, interrupted and restored commands")
# Simulated raw data, 1Hz axes and 10Hz zoom. Both release engines run
# this identical trial on a virtual clock, with no sockets available.
with tempfile.TemporaryDirectory() as folder:
    peer, sony = FakePeer(), FakeSony()
    s=Studio(dict(args, storage=folder, marks=dict(start=0,end=4000,wide=430,tele=3800)))
    s.c.atem=focus=Focus()
    s.open()
    c=s.c
    seq=0
    raw=2959
    angles=[5,-1,0]
    index=0
    pulse=None
    times=[]
    def travel(count):
        global raw, index, pulse
        for _ in range(count):
            index+=1
            s.checked=time.monotonic()
            if index%22==0:
                packet('81090400ff', INQUIRY)
            if index%100==0:
                s.link.axes.add(time.monotonic(),tuple(angles))
            if index%10==0:
                peer.zoom(s.link.sid,raw)
            s.tick()
            if index%12==0:
                s.dispatch('/status',{})
            if getattr(s.transport,"zoom_target",None) is not None and raw!=s.transport.zoom_target:
                raw=s.transport.zoom_target
                times.append(time.monotonic())
            if c.testing and c.run.state=="moving" and pulse!=c.run.sent:
                pulse=c.run.sent
                _,axis,sign=c.run.direction
                angles[axis]+=sign*(10 if c.run.duration>.3 else 5)
            time.sleep(.01)
    try:
        packet(TALLY_ON)
        travel(340)
        s.dispatch('/sony/start',{})
        s.dispatch('/presets/1/store',{})
        angles[:2]=[93,22]
        raw=430
        travel(360)
        s.dispatch('/presets/2/store',{})
        for number in (1,2):
            times.clear()
            start=time.monotonic()
            if number==1:
                s.dispatch('/presets/1/recall',{})
            else:
                packet('8101043f0201ff')
            assert c.testing
            for _ in range(1600):
                travel(10)
                if not c.testing:
                    break
            elapsed=time.monotonic()-start
            gaps=[b-a for a,b in zip(times,times[1:])]
            print('TRAVEL',number,round(elapsed,2),'seconds',c.run.leg,'axis steps',c.run.segments,
                  'zoom runs, peak zoom interval',round(max(gaps,default=0),3),'seconds',c.reason)
            assert c.armed and c.run.passed and not c.active
            assert c.run.segments == 1 and max(gaps) < .065 and elapsed < 30
            assert not focus.commands
            travel(120)
    finally:
        s.close()

# The installed bridge and controller use these same paths. No packets leave
# FakePeer. Exercise both a held gesture and preemption by a queued release.
for mode in ('zoom','stick','release','stale','stop','timeout','reverse','direct'):
    with tempfile.TemporaryDirectory() as folder:
        peer,sony=FakePeer(),FakeSony()
        s=Studio(dict(args,storage=folder,marks=dict(start=0,end=4000,wide=430,tele=3800)))
        s.c.atem=focus=Focus()
        s.open()
        c=s.c
        seq=index=0
        raw=1400
        angles=[0,0,0]
        pulse=None
        wire=s.link
        try:
            packet(TALLY_ON)
            advance(165)
            s.dispatch('/sony/start',{})
            c.expires=time.monotonic()+.01
            s.dispatch('/status',{})
            assert c.expires>time.monotonic()+1790
            if mode=='direct':
                s.dispatch('/presets/1/store',{})
                raw=2600
                advance(170)
                s.dispatch('/presets/1/recall',{})
                advance(40)
                assert c.testing and c.run.zoom and c.owner=='zoom-test'
            elif mode in ('stick','reverse'):
                packet(motion)
                advance(5)
            else:
                packet('8101040722ff')
            end=wire.latest
            base=wire.confirmed=(end-16)&65535
            missing=(base+8)&65535
            slot=wire.slots[missing]
            repair=slot.repair
            assert outer(repair)==(wire.sid,missing,5)
            assert next(inner_frames(repair,5)).family=='02>c9 40 00/00'
            z=Frame(0xdf,2,1,0,4,0x2f,b"\x09\x00\x03"+struct.pack("<H",raw)+bytes(10)).encode()
            wire.socket.replies[:] = [masked(base,end,1,b'\xfc',z)]
            if mode=='release':
                sony.push(seq+1, bytes.fromhex("8101040700ff"))
            if mode=='reverse':
                sony.push(seq+1, bytes.fromhex("8101060102020103ff"))
            if mode=='stop':
                s.dispatch('/stop',{})
            if mode=='stale':
                time.sleep(.22)
            sent=len(peer.commands)
            s.tick()
            if mode in ('release','stale','stop','reverse'):
                assert not c.armed and not c.active and not wire.repairs, (mode,c.reason)
                continue
            assert c.armed and wire.repairs[missing][0]==1, (mode,c.reason)
            assert wire.latest==end and len(peer.commands)==sent
            if mode=='timeout':
                time.sleep(.2)
                s.tick()
                assert not c.armed and not c.active
                continue
            wire.socket.replies[:] = [masked(end,end,0,b"",z,0)]
            s.tick()
            assert c.armed and wire.tx_gap_until is None and wire.counts['tx_gap_cleared']==1
            assert c.active and not focus.commands
            if mode=='direct':
                packet('8101043f0201ff')
                assert c.armed and not c.active and not c.testing
        finally:
            s.close()
print("PASS · current zoom, stick and recall gaps, queued release, stop, reversal, deadline and no movement replay")

# A missed transport ACK and a failed backup can be isolated. Sustained
# errors must still fail closed. Test with no transmitter present.
wire=link.RavenSession(dict(paired_udp=True))
wire.socket=FakePeer()
wire.opened=True
wire.last_in=wire.last_ping=time.monotonic()
send_ok=wire.socket.send
def reject(data):
    raise OSError(65, "virtual send failure")
wire.socket.send=reject
wire.cycle()
time.sleep(.02)
wire.socket.send=send_ok
wire.cycle()
assert wire.last_ack_failure is None and wire.counts['send_errors']==1
def reject_backup(data):
    wire.socket.send=reject
    return send_ok(data)
wire.socket.send=reject_backup
wire.command(wire.model.heartbeat())
assert wire.counts['backup_failed']==1 and not wire.send_fault
time.sleep(.02)
wire.cycle()
time.sleep(.05)
blocked(wire.cycle, "send failed")
print("PASS · transient and persistent UDP send failures")

import errno
def retired_socket(size):
    raise OSError(errno.EPIPE, "socket retired")
wire.socket.recv=retired_socket
blocked(wire.poll, "socket interrupted")
# Feed delayed, sampled plant positions back to the actual coordinated driver.
from bigptz.recall_tracking import History
from bigptz.raveneye import SONY_AXIS_MAX
import math
def coordinated(number, seconds=None, interrupt=None, scale=1.0, report_phase=70, long=False, via_page=False):
    global s, c, peer, sony, focus, index, seq, raw, angles, pulse
    with tempfile.TemporaryDirectory() as folder:
        peer,sony=FakePeer(),FakeSony()
        s=Studio(dict(args, storage=folder, marks=dict(start=0,end=4000,wide=430,tele=3800)))
        s.c.atem=focus=Focus()
        s.open()
        c=s.c
        seq=index=0
        pulse=None
        a,b=(93,22,0,430),(5,-1,0,2959)
        if long: a=(216,66,0,1345)
        src,dst=(a,b) if number==2 else (b,a)
        raw=dst[3]
        angles=list(dst[:3])
        try:
            packet(TALLY_ON)
            advance(160)
            s.dispatch('/sony/start',{'smooth':True})
            s.dispatch(f'/presets/{number}/store',{})
            if seconds:
                s.dispatch('/stop',{})
                s.dispatch(f'/presets/{number}/transition',dict(seconds=seconds))
                advance(170)
                s.dispatch('/sony/start',{'smooth':True})
            angles[:]=src[:3]
            raw=src[3]
            advance(170)
            h=History()
            before=time.monotonic()
            if number==2 and not via_page:
                packet('8101043f0201ff')
            else:
                s.dispatch(f'/presets/{number}/recall',{})
            assert c.testing, (c.reason,c.presets.message)
            assert c.run.windows==(3 if long else 1)
            assert tuple(c.presets.last_recall["target"]) == dst
            expected=c.run.curve.duration if long else (seconds or 4.92)
            overlap=0
            targets=[]
            for i in range(3500):
                now=time.monotonic()
                s.checked=now
                if i%22==0: packet('81090400ff',INQUIRY)
                if i%100==report_phase:
                    observed=tuple(src[k]+round(h.at(now-lag)[k]) for k,lag in enumerate((.642,.674)))
                    s.link.axes.add(now,(*observed,0))
                if i%10==0: peer.zoom(s.link.sid,raw)
                if i==170 and interrupt:
                    if interrupt=='stop': s.dispatch('/stop',{})
                    elif interrupt=='tally': packet(TALLY_OFF)
                    elif interrupt=='reverse': packet('8101043f0200ff')
                    elif interrupt=='drift': s.link.axes.add(now,(src[0]+50,src[1],0))
                s.tick()
                if i%12==0 and (interrupt!='page' or i<100):
                    s.dispatch('/status',{})
                stick=s.transport.sent_stick
                assert math.hypot(*stick)<=56.01
                h.hold(now,(stick[0]*.483*scale,stick[1]*.489*scale))
                if all(stick) and s.transport.zoom_direction: overlap+=1
                if hasattr(s.transport,'zoom_target') and raw!=s.transport.zoom_target:
                    assert abs(s.transport.zoom_target-raw)<=32
                    raw=s.transport.zoom_target
                    targets.append(now)
                if not c.testing: break
                time.sleep(.01)
            assert not c.active and not s.transport.stick and not s.transport.zoom_direction
            assert s.transport.zoom_schedule is None and not focus.commands
            if interrupt:
                assert c.presets.last_recall.get('error') and 'measured' not in c.presets.last_recall
                assert not c.run.passed and (not c.armed or interrupt=='reverse'), c.reason
                return
            assert c.run.passed and c.armed,(c.reason, c.run.state, c.run.after, h.at(now),raw)
            receipt = c.presets.last_recall
            assert tuple(receipt['measured']) == c.run.after
            assert receipt['seconds'] >= receipt['glide_seconds'] > 0
            moving=c.run.ended-c.run.sent
            assert overlap>200 and targets and c.run.segments==1
            assert abs(moving-expected)<.2,(moving,seconds)
            assert max((b-a) for a,b in zip(targets[5:-6],targets[6:-5]))<.11
            print("GLIDE",number,round(moving,2),"motion",round(now-before,2),"verified",overlap,"overlap ticks",c.run.after)
        finally:
            s.close()

for number in (1,2): coordinated(number)
coordinated(2,7.5)
from bigptz.live_recall import recall_windows
for via_page in (True,False): coordinated(2,long=True,via_page=via_page)
coordinated(3,long=True)
if '--long-recalls' in sys.argv:
    for direction in (2, 3):
        for gain in (.95, 1., 1.05):
            for phase in (10, 30, 50, 70, 90):
                coordinated(direction, long=True, scale=gain, report_phase=phase, via_page=phase in (10, 50))
    print("PASS · 30 longer recalls across feedback timing and motor response variations")
for fault in ('drift','tally','stop','page'): coordinated(2,long=True,interrupt=fault)
for target,reason in [((5,0,5,1100),'Roll'),((32752,0,0,1100),'boundary'),((400,0,0,1100),'four')]:
    blocked(lambda:recall_windows((0,0,0,1200),target),reason)
print('PASS · long preset 3 ↔ 2, app and Sony, rejection of roll, wrap, unsafe span and interruption')
for fault in ('stop','tally','reverse','page','drift'): coordinated(2,interrupt=fault)

with tempfile.TemporaryDirectory() as folder:
    peer,sony=FakePeer(),FakeSony()
    s=Studio(dict(args, storage=folder, marks=dict(start=0,end=4000,wide=430,tele=3800)))
    s.c.atem=focus=Focus()
    s.open()
    c=s.c
    seq=index=0
    pulse=None
    raw=1520
    angles=[4,5,0]
    def preview(ch, phase="start", x=.8, y=0, id="a", age=0):
        return s.dispatch("/preview",dict(channel=ch,phase=phase,x=x,y=y,id=id*36,
            generation=c.generation,at=time.time()*1000-age))
    try:
        packet(TALLY_ON)
        advance(170)
        blocked(lambda:preview("focus"),"camera 5")
        focus.image=lambda token:focus.commands.append(('read',token))
        preview('image_read')
        assert focus.commands.pop()==('read','a'*36)
        blocked(lambda:preview('image_set'),'camera 5')
        s.dispatch('/sony/start',dict(smooth=True))
        blocked(lambda:preview("zoom",age=180),"expired")
        preview("pan_tilt",y=.5)
        advance(4)
        assert all(c.raven.stick)
        preview("pan_tilt","hold",x=-.4,y=-.3)
        assert all(x<0 for x in c.raven.stick)
        preview("pan_tilt","end")
        assert not c.active and c.armed and not c.raven.stick
        blocked(lambda:preview("pan_tilt","hold"),"ended")
        preview("zoom")
        for _ in range(6):
            advance(4)
            preview("zoom","hold")
        assert c.raven.zoom_target>1520 and not focus.commands
        preview("zoom","end")
        target=c.raven.zoom_target
        advance(28)
        preview("focus",x=-1)
        advance(7)
        preview("focus","hold",x=-.5)
        assert len(focus.commands)==2 and focus.commands[0][0]<focus.commands[1][0]<0
        advance(16)
        assert not c.active and c.armed and not c.preview and c.raven.zoom_target==target
        preview("focus_step", x=-1/32)
        assert focus.commands[-1][0]==-1/2048 and not c.active and not c.preview
        blocked(lambda:preview("focus_step", x=1),"previous")
        advance(14)
        preview("focus_step", x=1)
        assert focus.commands[-1][0]==32/2048 and c.raven.zoom_target==target
        advance(14)
        preview("af")
        focus.awb_available=False
        blocked(lambda:preview("awb"),"unavailable")
        focus.awb_available=True
        preview("awb")
        blocked(lambda:preview("awb"),"busy")
        assert focus.commands[-2:]==["af","awb"] and c.raven.zoom_target==target
        preview("pan_tilt")
        advance(4)
        packet(motion)
        assert c.owner=="sony" and c.armed and c.raven.stick and not c.preview
        preview("pan_tilt","end")
        assert c.owner=="sony"
        packet("8101060102020303ff")
        assert not c.active
        preview("pan_tilt")
        advance(15)
        assert not c.active and not c.preview and c.armed
        preview("pan_tilt")
        s.dispatch("/stop",{})
        blocked(lambda:preview("pan_tilt","hold"),"camera 5")
        assert not c.armed and not c.active and not c.raven.stick
    finally:
        s.close()
print("PASS · drag, reversal, preview zoom and focus routing, AF and AWB, loss, stop and Sony takeover")

# An SDK return value must authorize the camera-specific path. Use an in-memory pipe.
from bigptz.adapters import Atem
from types import SimpleNamespace
from io import BytesIO
a=Atem({"atem_input":6})
a.proc=SimpleNamespace(stdin=BytesIO(), poll=lambda:None)
a.ready=True
blocked(lambda:a.white_card('x'),'unavailable')
a.card_available=True
a.white_card('x')
a.lines.put(b'PAIR 3960 0')
a.health()
assert a.card_sample[:3]==('x',3960,0)
blocked(lambda:a.white_card('other',[3900,1]),'again')
blocked(lambda:a.white_card('x',[4600,0]),'bounds')
blocked(lambda:a.white_card('x',[3960,9]),'bounds')
a.white_card('x',[3900,1])
assert a.proc.stdin.getvalue().splitlines()==[b'READ_WB',b'CARD 3960 0 3900 1']
a.lines.put(b'REFUSED')
a.health()
assert a.last['refused'] and a.ready and not a.card_sample
a.white_card('y')
a.lines.put(b'PAIR 3840 3')
a.health()
time.sleep(1)
a.white_card('y',[3980,1])
a.lines.put(b'ACCEPTED')
a.health()
assert a.last['sdk_accepted'] and a.pending is None
for invalid in [3199,5601,3200.0,True]:
    blocked(lambda:a.set_kelvin('bad',invalid),'3200')
for k in (3200,5600):
    a.set_kelvin('manual', k)
    assert a.proc.stdin.getvalue().endswith(f'KELVIN {k}\n'.encode())
    a.lines.put(b'ACCEPTED')
    a.health()
    assert a.last['sdk_accepted']
print('PASS · card reading, mismatched id, bounded proposal, stale settings, SDK refusal and receipt')

from bigptz.image_control import valid_edit, valid_read
a.image('r')
a.lines.put(b'IMAGE {"color":[0.125,1.25],"iris":[0.5],"wb":[3960,0]}')
a.health()
assert a.image_sample[1]["color"]==[.125,1.25]
edit=dict(reading='r',setting='color',component=1,previous=1.25,value=1.5)
for invalid in [dict(component=3),dict(reading='other'),dict(setting='iso'),dict(previous=1),
                dict(value=float('nan')),dict(value=True),dict(value=2.1),dict(setting='reset')]:
    blocked(lambda:a.image('bad', {**edit,**invalid}),'Refresh')
assert not valid_read('iso',[3200.5]) and not valid_read('gain',[0])
assert valid_edit('autoIris',[],0,0,1)
assert not valid_edit('wb',[3960,0],0,3960,6200)
assert valid_edit('wb',[3960,0],1,0,-10)
a.image('w',edit)
assert a.proc.stdin.getvalue().endswith(b'ADJUST color 1 1.25 1.5\n')
a.lines.put(b'REFUSED')
a.health()
assert a.last['refused'] and not a.image_sample and a.ready
blocked(lambda:a.image('w',edit),'Refresh')
print('PASS · HDMI 6 picture metadata, strict components, bounds, stale readings and SDK refusal')

with tempfile.TemporaryDirectory() as folder:
    peer,sony=FakePeer(),FakeSony()
    s=Studio(dict(args, storage=folder, marks=dict(start=0,end=4000,wide=430,tele=3800)))
    s.c.atem=focus=Focus()
    s.open()
    c=s.c
    seq=index=0
    pulse=None
    raw=1520
    angles=[4,5,0]
    try:
        packet(TALLY_ON)
        advance(170)
        s.dispatch('/sony/start',{})
        count=len(peer.commands)
        for i in range(8*3600*4):
            time.sleep(.25)
            s.checked=time.monotonic()
            if i%2==0: packet('81090400ff',INQUIRY)
            peer.zoom(s.link.sid,raw)
            s.tick()
            if i%4==0: s.dispatch('/status',{})
            assert c.armed and not c.active,(i,c.reason)
        assert not focus.commands and len(peer.commands)==count
        s.dispatch('/stop',{})
        advance(15)
        assert not c.armed
        print('PASS · 8 simulated hours of healthy selected Sony idle, explicit stop persists')
    finally:
        s.close()
