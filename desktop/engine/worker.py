"""Single-use desktop worker. No HTTP interface, file access, automatic handoff or retry."""

import json
import math
import os
import queue
import sys
import threading
import time

from bigptz import network
from bigptz.adapters import Unavailable
from bigptz.control import Coordinator
from bigptz.desktop_sony import DesktopSony
from bigptz.shared import Shared, Legacy
from bigptz.link import RavenSession, JogTransport, ReceiveInterruption
from bigptz.visca import Receiver

STEPS = {
    "left": ("pan_tilt", -0.5, 0),
    "right": ("pan_tilt", 0.5, 0),
    "up": ("pan_tilt", 0, 0.5),
    "down": ("pan_tilt", 0, -0.5),
    "wide": ("zoom", -0.25),
    "tele": ("zoom", 0.25),
}
LEASE = 1.25


class Lens:
    def __init__(self, lens, marks):
        self.values = {"lens": lens, "confirmed_at": None}
        if marks is None:
            return
        wide, tele, start, end = (marks[k] for k in ("wide", "tele", "start", "end"))
        if not (
            all(type(v) is int and 0 <= v <= 65535 for v in (wide, tele, start, end))
            and (end - start) * (tele - wide) > 0
            and min(start, end) <= min(wide, tele) < max(wide, tele) <= max(start, end)
        ):
            raise Unavailable("Check the measured endpoints for this mounting.")
        self.values.update(
            wide=wide,
            tele=tele,
            mount_range=[start, end],
            confirmed_at=str(time.time_ns()),
        )

    def status(self):
        return self.values.copy()


class Session:
    def __init__(self, data, *, virtual=False):
        self.mode = data["mode"]
        if self.mode not in ("bench", "manual", "joystick"):
            raise Unavailable("Choose a session type.")
        self.hardware = self.mode != "bench" and not virtual
        self.direct = self.mode == "joystick"
        self.shared = self.direct and data.get("input") == "companion"
        if self.direct and data.get("input") not in ("direct", "companion"):
            raise Unavailable("Select a Sony connection.")
        if self.shared != bool(data.get("relay")):
            raise Unavailable("Sony route changed. Review the connection.")
        self.link = self.transport = self.guard = self.udp = self.rx = None
        self.expiry = 0.0
        self.failed = threading.Event()
        self.closed = threading.Event()
        self.cfg = cfg = dict(
            data.get("plan") or {},
            focus_step=1 / 256,
            jog_ms=150,
            routes=data.get("routes", {}),
            relay=data.get("relay"),
        )
        self.lens = Lens(cfg.get("lens", "Virtual lens"), data.get("marks"))
        self.c = (
            DesktopSony(cfg)
            if self.direct
            else Coordinator(cfg, "hardware" if self.hardware else "simulation")
        )
        # Focus is disabled outside Studio.
        self.c.atem.ready = False
        self.c.atem.reason = "Focus and one-push AF require Studio."
        if self.hardware:
            if data.get("handoff") is not True or cfg.get("raveneye_port") != 9005:
                raise Unavailable("Check the handoff and RavenEye port 9005.")
            if data.get("marks") and data.get("zoomChecked") is not True:
                raise Unavailable("Verify this lens and mounting before enabling zoom.")

    def open(self):
        if not self.hardware:
            return
        if self.guard is None:
            self.guard = network.reserve()
        self.open_devices()

    def open_devices(self):
        """Called after the owning session or multi-rig desk acquires the guard."""
        if self.direct:
            path = network.verified(self.cfg, "sony")
            adapter = (
                Legacy
                if (
                    getattr(self, "integrated", False)
                    and (self.cfg.get("relay") or {}).get("version") == "BIGPTZ/1"
                )
                else Shared
            )
            self.udp = (
                adapter(self.cfg, self.c)
                if self.shared
                else network.bind_udp(path, self.cfg["visca_udp_port"])
            )
            self.rx = Receiver(self.c, self.cfg["sony_controller_ip"])
        self.cfg["raveneye_ports"] = [9005]
        self.link = RavenSession(self.cfg)
        self.link.connect()
        self.attach_transport()
        if self.shared:
            if isinstance(self.udp, Legacy):
                self.udp.join(self.link.cycle)
            else:
                self.udp.join()
        self.checked = time.monotonic()
        threading.Thread(target=self.watch_routes, daemon=True).start()

    def attach_transport(self):
        channels = ["pan_tilt"]
        if self.lens.status()["confirmed_at"]:
            channels.append("zoom")
            self.c.zoom_confirmed = True
        self.transport = JogTransport(
            self.link, self.lens, channels, combined=getattr(self, "integrated", False)
        )
        self.c.raven = self.transport

    def watch_routes(self):
        try:
            while not self.closed.wait(0.5):
                for name in self.cfg["routes"]:
                    network.verified(self.cfg, name)
                if not network.app_absent():
                    break
                self.checked = time.monotonic()
        except Exception:
            pass
        self.failed.set()

    def tick(self):
        if self.hardware and (
            self.failed.is_set() or time.monotonic() - self.checked > 2
        ):
            raise Unavailable(
                "Device route or Ronin ownership changed. Inspect the rig and reconnect."
            )
        if not self.direct and self.c.armed and time.monotonic() >= self.expiry:
            self.c.disarm("Arm window ended")
        # A backed-up Sony queue must never drive the rig on a stale link.
        if self.transport and self.transport.ready:
            self.link.cycle(defer_repair=True)
        self.c.tick()  # expire jogs before any new pulse
        if self.udp:
            for _ in range(16):
                try:
                    data, addr = self.udp.recvfrom(65535)
                except BlockingIOError:
                    break
                for reply in self.receive(data, addr):
                    self.udp.sendto(reply, addr)
                    self.rx.replies += 1
            else:
                if self.transport and self.transport.ready and self.link.tx_gap_until is not None:
                    raise ReceiveInterruption("Sony input backlog during a RavenEye gap")
        if self.transport:
            self.c.tick()
            if self.transport.ready and self.link.tx_gap_until is not None:
                self.link.repair(self.c)
            self.transport.advance()

    def receive(self, data, addr):
        return self.rx.handle(data, addr)

    def command(self, msg):
        action = msg["action"]
        if action == "poll":
            return
        if action == "stop":
            self.c.disarm("Operator stop")
            return
        if (
            msg.get("generation") != self.c.generation
            or not -0.05 <= time.time() - msg["at"] / 1000 <= 0.25
        ):
            raise Unavailable("Expired request. Check current status and try again.")
        if action == "arm":
            if self.c.armed or self.c.active:
                raise Unavailable("Stop first.")
            if self.direct:
                self.c.start_window(self.rx)
            else:
                self.c.arm()
                self.expiry = time.monotonic() + 30
        elif action in STEPS and not self.direct and not self.c.active:
            self.c.move("page", *STEPS[action], ms=150, generation=msg["generation"])
        else:
            raise Unavailable("Wait for idle before another step.")

    def status(self):
        status = self.c.status()
        cfg = self.cfg
        group, slot = cfg.get("sony_group", 1), cfg.get("sony_slot", 1)
        camera = f"{group:02d}-{slot:02d}"
        activity = self.rx.status() if self.rx else None
        if self.shared:
            activity.update(
                relay_connected=self.udp.active, relay_state="Connected via Companion"
            )
        status.update(
            desktop={
                "mode": self.mode,
                "seconds": max(
                    0,
                    math.ceil(
                        (self.c.expires if self.direct else self.expiry)
                        - time.monotonic()
                    ),
                )
                if self.c.armed
                else 0,
                "generation": self.c.generation,
            },
            zoom_profile=self.lens.status(),
            camera_id=camera,
            hardware={
                "controller": "Sony RM-IP500",
                "gimbal": "RavenEye" if self.hardware else "Simulation",
                "camera": "Unverified",
                "switcher": "Unavailable",
                "zoom": "DJI motor",
            },
            routes=cfg["routes"],
            ronin_running=False,
            raveneye_client_connected=bool(self.link and self.link.opened),
            session=self.link.summary() if self.link else None,
            atem_baseline_verified=False,
            atem_input=None,
            sony={
                "slot": camera,
                "destination": cfg.get("visca_bind_ip", ""),
                "port": cfg.get("visca_udp_port", 0),
                "listener": "Companion"
                if self.shared
                else "Direct VISCA"
                if self.rx
                else "off",
                "reverse_tilt": cfg.get("sony_reverse_tilt", False),
                "activity": activity,
            },
        )
        return status

    def close(self):
        self.closed.set()
        try:
            self.c.disarm("Session closed")
        finally:
            try:
                if self.transport:
                    self.transport.close("Session closed")
                elif self.link:
                    self.link.close()
            finally:
                if self.udp:
                    self.udp.close()
                if self.guard:
                    self.guard.close()


def input_loop(inbox, ended):
    try:
        buf = b""
        while chunk := os.read(0, 8192):
            buf += chunk
            if len(buf) > 32768:
                return
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                msg = json.loads(raw)
                if msg["action"] == "close":
                    return
                inbox.put_nowait((time.monotonic(), msg))
    except Exception:
        pass
    finally:
        ended.set()


def respond(data):
    print(json.dumps(data, allow_nan=False, separators=(",", ":")), flush=True)


def serve():
    inbox, ended = queue.Queue(maxsize=8), threading.Event()
    threading.Thread(target=input_loop, args=(inbox, ended), daemon=True).start()
    _, data = inbox.get(timeout=5)
    if ended.is_set() or data["action"] != "open":
        return
    session = Session(data)
    try:
        session.open()
        respond({"id": data["id"], "status": session.status()})
        last = time.monotonic()
        while not ended.is_set():
            if time.monotonic() - last > LEASE:
                raise Unavailable(
                    "Control window stopped responding. Check the rig before reconnecting."
                )
            session.tick()
            try:
                received, msg = inbox.get(timeout=0.005)
            except queue.Empty:
                continue
            if ended.is_set():
                break
            session.tick()
            if msg["action"] == "poll":
                last = received
            error = None
            try:
                session.command(msg)
            except Unavailable as exc:
                if msg["action"] == "stop" or "delivery" in session.c.reason.lower():
                    raise
                error = str(exc)
            respond({"id": msg["id"], "status": session.status(), "error": error})
    finally:
        session.close()
    respond({"closed": True})


def main():
    try:
        serve()
    except Unavailable as exc:
        respond({"fatal": str(exc)})
    except Exception:
        respond(
            {
                "fatal": "Engine disconnected. Inspect the rig and check the selected network adapters."
            }
        )
