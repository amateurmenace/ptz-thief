"""Exercise actual parallel RavenEye handshakes and direct socket routing offline."""

import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time


def forbidden(*args, **kwargs):
    raise AssertionError("Unexpected real I/O")


socket.socket = subprocess.Popen = subprocess.run = forbidden
real = time.monotonic
frozen = None
time.monotonic = lambda: real() if frozen is None else frozen
time.time = time.monotonic

from multi import Desk
from bigptz import network, link
from bigptz.adapters import Unavailable
from bigptz.visca import TALLY_ON, TALLY_OFF, ONE_PUSH

sys.path.append(str(Path(__file__).parent))
from peers import Handle, FakePeer, FakeSony, Focus


def item(root, i):
    name = "AB"[i]
    radio = "198.51.100." + ("12" if not i else "140")
    local = "192.0.2." + str(i + 5)
    plan = dict(site=name, lens="Lens " + name, raveneye_peer=radio, raveneye_port=9005,
                wifi_label=name, sony_group=1, sony_slot=5+i, atem_input=6,
                atem_ip="" if i else "203.0.113.4", sony_controller_ip="192.0.2.20",
                visca_bind_ip=local, visca_udp_port=52381)
    routes = dict(
        sony=dict(peer=plan["sony_controller_ip"], device="LAN", prefix=24, source=local),
        raveneye=dict(peer=radio, device=name, prefix=25, source="198.51.100."+("11" if not i else "139")),
    )
    if not i:
        routes["atem"] = dict(peer=plan["atem_ip"], device="Switcher", prefix=24, source="203.0.113.2")
    marks = (dict(start=0, end=4000, wide=100, tele=3900) if not i else
             dict(start=4000, end=0, wide=3800, tele=20))
    return dict(plan=plan, routes=routes, marks=marks, identity=name+"-mount",
                focus=not i, rig=name, storage=str(Path(root)/name), handoff=True, zoomChecked=True)


PAN, CENTER, ZOOM, ZOOM_OFF, FOCUS, FOCUS_OFF = map(bytes.fromhex, (
    "8101060102020203ff", "8101060102020303ff", "8101040722ff", "8101040700ff",
    "8101040832ff", "8101040800ff"
))


def rejects(call, expected):
    try:
        call()
    except (Unavailable, ValueError) as exc:
        assert expected in str(exc), (expected, str(exc))
        return
    raise AssertionError("Expected rejection: " + expected)


with tempfile.TemporaryDirectory() as root:
    configs = [item(root, i) for i in range(2)]
    config = dict(rigs=configs, handoff=True)
    rejects(lambda: Desk(dict(config, handoff=False)), "handoff")
    bad = json.loads(json.dumps(config))
    bad["rigs"][1]["routes"]["raveneye"]["prefix"] = 24
    rejects(lambda: Desk(bad), "Overlapping")
    bad = json.loads(json.dumps(config))
    bad["rigs"][1]["focus"] = True
    rejects(lambda: Desk(bad), "Pocket")
    guard = Handle()
    reserved = []
    def reserve():
        assert not reserved
        reserved.append(True)
        return guard
    network.reserve = reserve
    network.verified = link.verified = lambda cfg, name: cfg["routes"][name]
    network.app_absent = link.app_absent = lambda: True
    peers = {k: FakePeer(cfg["plan"]["raveneye_peer"]) for k, cfg in zip("AB", configs)}
    inputs = {cfg["plan"]["visca_bind_ip"]: FakeSony() for cfg in configs}
    network.bind_udp = lambda path, port: inputs[path["source"]] if port == 52381 else forbidden()
    link.bind_udp = lambda path, port: peers[path["device"]] if port == 9005 else forbidden()
    desk = Desk(config)
    a, b = desk.rigs.values()
    a.c.atem = focus = Focus()

    def tick(seconds=.05):
        global frozen
        frozen += seconds
        for r, raw in [(a, 1050), (b, 2120)]:
            r.checked = frozen  # advance healthy route monitors with the trace clock
            peers[r.key].zoom(r.link.sid, raw)
        desk.tick()

    def command(action, r, **args):
        return desk.dispatch(dict(action=action, rig=r.key, revision=desk.revision, **args))

    def send(r, payload, seq=None):
        r.udp.push(seq if seq is not None else (r.rx.last or 0)+1, payload)
        tick(.01)

    def settle():
        for _ in range(12):
            tick()

    def idle():
        assert all(not r.c.active and not r.c.armed and r.transport.stick is None and
                   r.transport.zoom_direction is None for r in [a, b])

    try:
        desk.open()
        frozen = real()
        assert len(reserved) == 1 and a.link.socket != b.link.socket and a.rx != b.rx
        assert a.udp is inputs["192.0.2.5"] and b.udp is inputs["192.0.2.6"]
        assert all(r.link.summary()["established"] for r in (a,b))
        assert not peers["A"].commands and not peers["B"].commands
        idle()
        print("PASS · two real RavenSession handshakes with independent synthetic Sony and DJI endpoints")
        a.udp.push(1,TALLY_ON,"192.0.2.21")
        tick()
        assert desk.selected is None and not a.udp.sent
        send(a, TALLY_ON)
        settle()
        assert desk.selected=="A"
        command("arm",a)
        send(a, PAN)
        send(a, ZOOM)
        send(a, FOCUS)
        send(a, FOCUS_OFF)
        send(a, ONE_PUSH)
        assert len(focus.commands)==2 and focus.commands[-1]=="af"
        assert set(a.c.active)=={"pan_tilt","zoom"}
        assert a.transport.zoom_target > a.link.zoom_raw
        send(b,PAN)
        send(b,CENTER)
        assert not peers["B"].commands
        stale = dict(action="arm",rig="A",revision=desk.revision)
        command("select",b)
        idle()
        assert peers["A"].commands[-1].body == peers["A"].commands[0].body
        rejects(lambda:desk.dispatch(stale),"Selection changed")
        send(b,TALLY_ON)
        assert desk.selected is None
        send(a,TALLY_OFF)
        assert desk.selected=="B"
        rejects(lambda:command("arm",b),"Release")
        send(b,CENTER)
        send(b,ZOOM_OFF)
        rejects(lambda:command("arm",b),"Release")  # wrong listener cannot unlock
        send(a,CENTER,a.rx.last)  # duplicate may stop but never unlock
        rejects(lambda:command("arm",b),"Release")
        send(a,CENTER)
        send(a,ZOOM_OFF)
        settle()
        stop_count=len(peers["A"].commands)
        command("arm",b)
        send(b,FOCUS)
        send(b,FOCUS_OFF)
        send(b,ONE_PUSH)
        assert not b.rx.last_control["accepted"] and len(focus.commands)==2
        send(b,ZOOM)
        assert b.transport.zoom_target < b.link.zoom_raw
        send(b,ZOOM_OFF)
        send(b,PAN)
        send(b,TALLY_OFF)
        idle()
        assert peers["B"].commands[-1].body==next(f.body for f in peers["B"].commands if f.recipient!=0xDF)
        send(a,TALLY_ON)
        send(b,PAN,b.rx.last)  # stale motion after switch
        send(b,CENTER)
        settle()
        assert len(peers["A"].commands)==stop_count and not a.c.active
        print("PASS · owner isolation, opposite lens ranges, HDMI 6 only, UI and Sony stop before switch, ambiguous tally and stale releases")
        command("arm",a)
        send(a,PAN)
        send(a,PAN,a.rx.last+2)
        idle()
        send(a,CENTER)
        settle()
        command("arm",a)
        send(a,PAN)
        command("stop",a)
        idle()
        send(a,PAN)
        idle()
        send(a,CENTER)
        settle()
        for r,raw in [(a,1050),(b,2120)]:
            if r==b:
                send(a,TALLY_OFF)
                send(b,TALLY_ON)
            command("arm",r)
            for _ in range(3):
                settle()
                tick(.15)
                r.link.axes.add(frozen,(raw,2,3))
                send(r,TALLY_ON)
            command("store",r,number=1)
            command("guide",r,number=1)
            assert r.c.presets.shots["1"]["zoom_raw"]==raw
            command("stop",r)
        assert a.lens.path != b.lens.path and a.c.presets.path != b.c.presets.path
        books = Desk(config)
        assert [r.c.presets.shots["1"]["zoom_raw"] for r in books.rigs.values()]==[1050,2120]
        books.close()
        print("PASS · sequence gap, all-stop, no replay, saved same-number positions and separate persistent lens records")
        command("arm",b)
        send(b,PAN)
        a.failed.set()
        rejects(desk.tick,"route")
        idle()
        a.failed.clear()
        send(b,CENTER)
        settle()
        command("arm",b)
        send(b,PAN)
        a.link.last_in -= 1
        rejects(desk.tick,"timeout")
        idle()
        send(b,CENTER)
        settle()
        command("arm",b)
        send(b,PAN)
    finally:
        desk.close()
        desk.close()
    idle()
    assert all(x.closed for x in [guard,*peers.values(),*inputs.values()]) and not focus.ready
    print("PASS · standby route and receive faults brake active rig, close from motion frees both links, both listeners, focus and guard")
    # A second bind fails midway. Every acquired resource must still be closed.
    guard = Handle()
    reserved.clear()
    inputs = {key:FakeSony() for key in inputs}
    peers["A"]=FakePeer("198.51.100.12")
    failed=Desk(config)
    failed.rigs["A"].c.atem=Focus()
    def bind(path,port):
        if path["source"]=="192.0.2.6":
            raise Unavailable("UDP busy")
        return inputs[path["source"]]
    network.bind_udp=bind
    frozen=None
    try:
        rejects(failed.open,"UDP busy")
    finally:
        failed.close()
    assert guard.closed and peers["A"].closed and inputs["192.0.2.5"].closed
    print("PASS · partial startup failure rolls back resources")

# Exercise the failure path at the neutral write. Even if this write fails,
# the other channels must still be stopped and the new owner must be refused.
with tempfile.TemporaryDirectory() as root:
    frozen = real()
    demo = Desk(dict(demo=True, rigs=[item(root, 0), item(root, 1)]))
    a, b = demo.rigs.values()
    try:
        demo.open()
        for _ in range(4):
            frozen += 0.06
            demo.tick()
        demo.dispatch(dict(action="arm", rig="A", revision=demo.revision))
        a.virtual.gesture("pan_tilt")
        a.virtual.gesture("zoom")
        assert len(a.c.active) == 2
        def broken_send(data):
            raise OSError("synthetic send failure")
        a.link.command = broken_send
        rejects(lambda: demo.dispatch(dict(action="select", rig="B", revision=demo.revision)),
                "Stop delivery unconfirmed")
        assert demo.selected == "A" and not a.c.armed and not b.c.armed
        assert not a.c.active and a.transport.zoom_direction is None
    finally:
        demo.close()
    assert not a.link.opened and not b.link.opened
    print("PASS · failed neutral prevents handoff and cancels the remaining zoom drive")
