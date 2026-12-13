"""Direct Sony destinations sharing one supervised desk and one process guard."""

import ipaddress
import math
from pathlib import Path
import queue
import threading
import time

from worker import LEASE, Session, input_loop, respond
from bigptz import network
from bigptz.adapters import Unavailable
from bigptz.joystick import SILENCE
from bigptz.lenses import Profiles
from bigptz.presets import Presets
from bigptz.sony_control import SonyControl
from rehearsal import Rehearsal


def validate(items, demo):
    if not 2 <= len(items) <= 4:
        raise Unavailable("Choose two to four rigs.")
    used = set()
    radio_networks = []
    other_routes = []

    def claim(kind, value):
        if not value or (kind, value) in used:
            raise Unavailable(f"Missing or duplicate {kind}. Check all selected rigs.")
        used.add((kind, value))

    for item in items:
        p = item["plan"]
        slot = (p["sony_group"], p["sony_slot"])
        claim("rig", item["rig"])
        claim("mount", item["identity"])
        claim("Sony slot", slot)
        claim("Sony destination", (p["visca_bind_ip"], p["visca_udp_port"]))
        claim("RavenEye address", p["raveneye_peer"])
        claim("RavenEye adapter", p["wifi_label"])
        if not p["sony_controller_ip"] or p["visca_udp_port"] == 9005 or p["raveneye_port"] != 9005:
            raise Unavailable("Check Sony input and dedicated RavenEye UDP 9005.")
        if p["atem_ip"]:
            claim("focus target", (p["atem_ip"], p["atem_input"]))
        if item["focus"] and (slot != (1, 5) or not p["atem_ip"] or p["atem_input"] != 6):
            raise Unavailable("Only the verified Pocket 6K on 01-05 may use HDMI 6.")
        if demo:
            continue
        claim("storage", Path(item["storage"]).resolve())
        paths = item["routes"]
        if set(paths) != ({"sony", "raveneye", "atem"} if item["focus"] else {"sony", "raveneye"}):
            raise Unavailable("Incomplete route set.")
        radio = paths["raveneye"]
        claim("RavenEye device", radio["device"])
        claim("RavenEye source", radio["source"])
        for name, path in paths.items():
            subnet = ipaddress.IPv4Network((path["source"], path["prefix"]), strict=False)
            peer = ipaddress.IPv4Address(path["peer"])
            if not 1 <= subnet.prefixlen <= 30 or peer not in subnet or peer in (
                subnet.network_address, subnet.broadcast_address
            ):
                raise Unavailable("Choose a directly attached, unambiguous device route.")
            if name == "raveneye":
                if any(subnet.overlaps(other) for other in radio_networks):
                    raise Unavailable("Overlapping RavenEye networks. Isolate each radio first.")
                radio_networks.append(subnet)
            else:
                other_routes.append((path["device"], subnet))
    for device, subnet in other_routes:
        if ("RavenEye device", device) in used or any(subnet.overlaps(s) for s in radio_networks):
            raise Unavailable("Keep RavenEye networks and adapters separate from Sony and ATEM.")


class DeskControl(SonyControl):
    def sequence_gap(self):
        self.disarm("Sony sequence gap. Release and re-arm.")


class RigSession(Session):
    integrated = True

    def __init__(self, desk, item):
        self.desk = desk
        self.key = item["rig"]
        self.focus = item["focus"]
        self.virtual = None
        super().__init__(dict(item, mode="joystick", input="direct", relay=None), virtual=desk.demo)
        self.c = c = DeskControl(self.cfg)
        c.required_channels = ["pan_tilt"]
        if item["marks"]:
            c.required_channels.append("zoom")
        if self.focus:
            c.required_channels.append("focus")
        else:
            c.atem.reason = "Focus disabled for this rig"
        c.tuning.update(pan_curve="firm_stop", tilt_curve="firm_stop", focus_response="firm_stop")
        folder = Path(item["storage"])
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        if folder.is_symlink():
            raise Unavailable("Use a private local folder per mounting.")
        if not desk.demo:
            self.cfg["storage"] = folder
        if item["marks"]:
            lens = self.lens.status()
            self.lens = Profiles(folder / "lenses.json", lens["lens"])
            if not self.lens.path.exists():
                self.lens.confirm(*lens["mount_range"])
                self.lens.confirm(lens["wide"], lens["tele"])
            if any(self.lens.status()[k] != lens[k] for k in ("mount_range", "wide", "tele", "lens")):
                raise Unavailable("Mounted lens or measured range changed. Check this rig.")
        c.presets = Presets(folder / "sony-presets.json", item["identity"])

    def receive(self, data, addr):
        previous = self.rx.tally
        armed = self.c.armed
        result = self.rx.handle(data, addr)
        if "delivery" in self.c.reason.lower():
            raise Unavailable(self.c.reason)
        if previous != self.rx.tally:
            self.desk.tally_changed()
        elif armed and not self.c.armed:
            self.desk.stop(self.c.reason)
        return result

    def tick(self):
        if self.virtual:
            self.virtual.tick()
        super().tick()
        if self.focus and not self.c.atem.ready:
            raise Unavailable("ATEM focus disconnected.")
        if (not self.virtual and not self.c.armed and self.c.zoom_confirmed
                and self.link.position_requested is None
                and self.link.counts["heartbeat_reply"] >= 3
                and self.link.counts["gimbal_reports"] >= 2
                and self.link.stationary_zoom(self.transport.last_zoom_target_time)):
            self.link.request_reports()

    def close(self):
        try:
            super().close()
        finally:
            self.c.atem.close()


class Desk:
    def __init__(self, data):
        self.demo = data.get("demo") is True
        if not self.demo and data.get("handoff") is not True:
            raise Unavailable("Confirm the multi-rig handoff first.")
        items = data["rigs"]
        validate(items, self.demo)
        self.guard = self.selected = None
        self.revision = 0
        self.message = "Select a Sony camera. All rigs disarmed."
        self.closed = False
        self.rigs = {}
        for item in items:
            # A demo never enters Session.open_devices or spawns the focus helper.
            self.rigs[item["rig"]] = RigSession(self, item)

    def open(self):
        if self.demo:
            for rig in self.rigs.values():
                rig.virtual = Rehearsal(rig)
                rig.transport.tuning = rig.c.tuning
            next(iter(self.rigs.values())).virtual.tally(True)
        else:
            self.guard = network.reserve()
            for rig in self.rigs.values():
                for name in rig.cfg["routes"]:
                    network.verified(rig.cfg, name)
            for rig in self.rigs.values():
                if rig.focus:
                    rig.c.atem.open()
            self.connect_all()
        self.last_tick = time.monotonic()
        self.tick()

    def connect_all(self):
        # Each handshake services its own link for ~1 s. Keep earlier links
        # serviced while waiting, then transfer all sockets to the single loop.
        ready = {key: threading.Event() for key in self.rigs}
        failed = threading.Event()
        errors = queue.SimpleQueue()

        def connect(rig):
            try:
                rig.open_devices()
                rig.transport.tuning = rig.c.tuning
                ready[rig.key].set()
                while not failed.is_set() and not all(event.is_set() for event in ready.values()):
                    rig.link.cycle()
                    time.sleep(0.003)
            except Exception as exc:
                errors.put((rig, exc))
                failed.set()

        threads = [threading.Thread(target=connect, args=(r,)) for r in self.rigs.values()]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        if not errors.empty():
            rig, exc = errors.get()
            raise Unavailable(f"{rig.cfg['site']} · {exc}") from exc

    def stop(self, reason):
        self.revision += 1
        self.message = reason
        errors = []
        for r in self.rigs.values():
            try:
                r.c.disarm(reason)
            except Exception as exc:
                errors.append(exc)
        if errors:
            raise Unavailable("Stop delivery unconfirmed. Check every rig in person.") from errors[0]

    def lit(self):
        return [r.key for r in self.rigs.values() if r.rx and r.rx.tally is True]

    def tally_changed(self):
        # Tally can also be driven by GPI. It selects only, never arms.
        lit = self.lit()
        self.stop("Sony selection changed. All rigs disarmed." if len(lit) <= 1 else
                  "Multiple Sony tallies. Select exactly one camera.")
        self.selected = lit[0] if len(lit) == 1 else None

    def tick(self):
        if time.monotonic() - self.last_tick > 0.25:
            self.stop("Delayed updates. Release and re-arm.")
        self.last_tick = time.monotonic()
        for r in self.rigs.values():
            armed = r.c.armed
            before = self.revision
            try:
                r.tick()
                if armed and not r.c.armed and self.revision == before:
                    self.stop(r.c.reason)
                if r.c.armed and (self.selected != r.key or self.lit() != [r.key]):
                    self.stop("Sony selection lost.")
            except Exception as exc:
                self.stop("Rig fault")
                raise Unavailable(f"{r.cfg['site']} · {exc}") from exc

    def blocked(self, r):
        c = r.c
        if self.selected != r.key or self.lit() != [r.key]:
            return "Match the selected rig to one Sony tally."
        # A release on another listener must never clear the old rig's hold.
        for origin in self.rigs.values():
            held = origin.c.held | origin.c.interlock
            if held:
                labels = ", ".join(sorted(held)).replace("pan_tilt", "pan and tilt")
                return f"Release {labels} on {origin.cfg['site']} before arming."
        if c.sony_seen is None or c.clock() - c.sony_seen > SILENCE:
            return "Waiting for fresh Sony traffic."
        if r.rx.last_control and time.time() - r.rx.last_control["time"] < 0.5:
            return "Wait for the controls to settle."
        if any(getattr(x.c.atem, "pending", None) is not None for x in self.rigs.values()):
            return "Waiting for ATEM."
        for key in c.required_channels:
            if reason := c.blocked(key):
                return reason
        return ""

    def dispatch(self, msg):
        action = msg["action"]
        if action == "stop":
            self.stop("All-stop requested. Check the rigs.")
            return
        if msg.get("revision") != self.revision or msg.get("rig") not in self.rigs:
            raise ValueError("Selection changed. Check the desk again.")
        r = self.rigs[msg["rig"]]
        if action == "select":
            self.stop("Desk selection changed. All rigs disarmed.")
            self.selected = r.key
        elif action == "tally" and self.demo:
            for other in self.rigs.values():
                if other.rx.tally and other != r:
                    other.virtual.tally(False)
            r.virtual.tally(True)
        elif self.selected != r.key:
            raise ValueError("Select this rig first.")
        elif action == "arm":
            if any(x.c.armed for x in self.rigs.values()):
                raise ValueError("Stop first.")
            if problem := self.blocked(r):
                raise ValueError(problem)
            r.c.start_session(r.rx)
            self.revision += 1
            self.message = "Sony owns " + r.cfg["site"]
        elif action in ("pan_tilt", "zoom", "focus") and self.demo and r.c.armed:
            if action not in r.c.required_channels:
                raise ValueError("Channel disabled.")
            r.virtual.gesture(action)
        elif action in ("store", "guide"):
            n = msg.get("number")
            if type(n) is not int or not 1 <= n <= 100:
                raise ValueError("Choose preset 1 to 100.")
            if action == "guide":
                r.c.presets.guide(n)
            else:
                if r.c.store_wait:
                    raise ValueError("Wait for STORE to finish.")
                r.c.presets.event(r.c, "store", n, None, selected=self.lit() == [r.key])
        else:
            raise ValueError("Command unavailable.")

    def row(self, r):
        c, link = r.c, r.link
        sample, issue = c.presets.capture(c)
        pose = link.axes.data[-1] if link.axes.data else None
        focus_status = ""
        if r.focus:
            if c.atem.pending is not None:
                focus_status = "Waiting for SDK"
            elif c.atem.last:
                focus_status = "Simulated" if self.demo else "SDK accepted" if c.atem.last.get("sdk_accepted") else "Unconfirmed"
        guide = c.presets.comparison(sample)
        return dict(
            rig=r.key, armed=c.armed, seconds=max(0, math.ceil(c.expires - c.clock())) if c.armed else 0,
            tally=r.rx.tally, sony=c.sony_seen is not None and c.clock() - c.sony_seen <= SILENCE,
            connected=link.opened, focus=c.atem.ready, af=c.atem.ready and c.atem.one_push_available,
            zoom=link.zoom_raw, zoomIssue=c.blocked("zoom") if c.zoom_confirmed else "No measured marks",
            focusStatus=focus_status,
            axes=list(pose[1][:2]) if pose and c.clock() - pose[0] <= 1.6 else None,
            active=list(c.active), held=sorted(c.held | c.interlock), updates=c.steps,
            blocked="" if c.armed else self.blocked(r), saved=sorted(map(int, c.presets.shots)),
            storeIssue=issue or ("Wait for STORE" if c.store_wait else ""),
            event=c.presets.message or "", guide=guide and (guide.get("reason") or
                " · ".join(f"{k.split('_')[0]} {v:+d}" for k, v in guide["delta"].items())),
        )

    def status(self):
        return dict(demo=self.demo, selected=self.selected, revision=self.revision,
                    message=self.message, rigs=[self.row(r) for r in self.rigs.values()])

    def close(self):
        if self.closed:
            return
        self.closed = True
        errors = []
        try:
            self.stop("Desk closed")
        except Exception as exc:
            errors.append(exc)
        for r in self.rigs.values():
            try:
                r.close()
            except Exception as exc:
                errors.append(exc)
        if self.guard:
            self.guard.close()
        if errors:
            raise Unavailable("Stop or close unconfirmed. Inspect all rigs.") from errors[0]


def serve():
    inbox, ended = queue.Queue(maxsize=12), threading.Event()
    threading.Thread(target=input_loop, args=(inbox, ended), daemon=True).start()
    _, request = inbox.get(timeout=5)
    if ended.is_set() or request["action"] != "open":
        return
    desk = Desk(request)
    try:
        desk.open()
        respond({"id": request["id"], "value": desk.status()})
        last = time.monotonic()
        while not ended.is_set():
            if time.monotonic() - last > LEASE:
                raise Unavailable("Desk heartbeat lost. Check every rig.")
            desk.tick()
            try:
                received, msg = inbox.get(timeout=0.005)
            except queue.Empty:
                continue
            if ended.is_set():
                break
            error = None
            if msg["action"] == "poll":
                last = received
                if desk.selected in desk.rigs:
                    selected = desk.rigs[desk.selected]
                    selected.c.maintain_session(
                        desk.lit() == [desk.selected] and selected.link.tx_gap_until is None
                    )
            elif msg["action"] != "stop" and (
                time.monotonic() - received > 0.25 or not -0.05 <= time.time() - msg["at"] / 1000 <= 0.35
            ):
                error = "Request expired."
            else:
                try:
                    desk.dispatch(msg)
                except (ValueError, Unavailable) as exc:
                    if "delivery" in str(exc).lower():
                        raise
                    error = str(exc)
            respond({"id": msg["id"], "value": dict(desk.status(), warning=error)})
    finally:
        desk.close()
    respond({"closed": True})


if __name__ == "__main__":
    try:
        serve()
    except Unavailable as exc:
        respond({"fatal": str(exc)[:300]})
    except Exception:
        respond({"fatal": "Multi-rig session ended. Check every rig before reconnecting."})
