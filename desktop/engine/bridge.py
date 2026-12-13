"""App-owned Studio session. One operator and a private pipe, no HTTP server."""

import base64
import json
import math
import os
from pathlib import Path
import queue
import re
import sys
import threading
import time

from worker import Session, LEASE, input_loop, respond
from bigptz import frame_check, network
from bigptz.adapters import Unavailable
from bigptz.axis_run import context
from bigptz.lenses import Profiles
from bigptz.link import JogTransport, RavenSession, ReceiveInterruption, ReceiveRecovery
from bigptz.presets import Presets
from bigptz.sony_control import SonyControl, SESSION_SECONDS
from bigptz.snapshots import path_for, versions
from bigptz.visual_recall import Pictures
from bigptz.zoom_stop import ZoomStop


class Studio(Session):
    integrated = True

    def __init__(self, data):
        super().__init__(dict(data, mode="joystick"))
        cfg = self.cfg
        cfg["paired_udp"] = True
        if (
            (cfg.get("sony_group"), cfg.get("sony_slot"), cfg.get("atem_input")) != (1, 5, 6)
            or not data.get("marks")
            or data.get("baseline") is not True
            or set(cfg["routes"]) != {"sony", "raveneye", "atem"}
        ):
            raise Unavailable(
                "Verify the three routes, slot 01-05, measured lens and HDMI 6 first."
            )
        folder = cfg["storage"] = Path(data["storage"])
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        if folder.is_symlink():
            raise Unavailable("Choose a local profile folder.")
        lens = self.lens.status()
        self.lens = Profiles(folder / "lenses.json", lens["lens"])
        if not self.lens.path.exists():
            self.lens.confirm(*lens["mount_range"])
            self.lens.confirm(lens["wide"], lens["tele"])
        current = self.lens.status()
        if current["mount_range"] != lens["mount_range"] or current["lens"] != lens["lens"]:
            raise Unavailable("Lens mounting changed. Use a new rig profile.")
        self.recovery = self.reopen_at = self.opening = None
        self.recovery_message = None
        self.c = c = SonyControl(cfg)
        c.live_recall = True
        c.smooth_recall = True
        c.presets = Presets(folder / "sony-presets.json", data["identity"])
        c.tuning.update(pan_curve="firm_stop", tilt_curve="firm_stop", focus_response="firm_stop")
        self.drive = folder / "drive.json"
        if self.drive.exists():
            self.tune(json.loads(self.drive.read_text()), save=False)
        frame_check.cfg = cfg

    def tune(self, settings, save=True):
        curves = ("firm_stop", "quick_stop", "framing", "responsive", "linear", "fine")
        if (
            set(settings) != set(self.c.tuning)
            or not all(settings[k] in curves for k in ("pan_curve", "tilt_curve"))
            or settings["focus_response"] not in ("standard", "firm_stop")
            or not all(
                type(settings[k]) is int and 0 <= settings[k] <= 600 for k in ("rise_ms", "fall_ms")
            )
        ):
            raise Unavailable("Invalid control settings.")
        if save:
            temp = self.drive.with_suffix(".new")
            temp.write_text(json.dumps(settings))
            os.replace(temp, self.drive)
        self.c.tuning.update(settings)

    def open(self):
        self.guard = network.reserve()
        self.c.atem.open()
        super().open()
        self.transport.tuning = self.c.tuning

    def settled(self):
        c = self.c
        return bool(
            self.link
            and self.link.opened
            and self.transport.ready
            and self.link.tx_gap_until is None
            and not (c.active or c.held or c.interlock)
            and self.link.stationary_zoom(c.raven.last_zoom_target_time)
        )

    def offline(self, reason):
        self.recovery = None
        if self.opening:
            self.opening.close()
            self.opening = None
        self.recovery_message = (
            f"{reason}. Check that the rig stopped. Release the controls and reconnect RavenEye."
        )
        self.transport.close(self.recovery_message)
        self.reopen_at = time.monotonic() + 15.0

    def reopen(self):
        c = self.c
        if (
            self.reopen_at is None
            or time.monotonic() < self.reopen_at
            or self.opening
            or c.armed
            or c.active
            or c.held
            or c.interlock
            or c.testing
            or self.failed.is_set()
        ):
            raise Unavailable("Wait for the countdown and release the Sony controls first.")
        c.reconnect("Reconnecting RavenEye")
        c.reports.clear()
        c.run = c.recall_proof = None
        self.opening = RavenSession(self.cfg)
        self.opening.expected_path = self.link.path
        if self.opening.sid == self.link.sid:
            self.offline("Could not get a fresh session identifier")
            raise Unavailable(self.recovery_message)
        self.recovery_message = "Connecting RavenEye. Keep the controls released."
        try:
            self.opening.begin_open()
        except (OSError, Unavailable) as exc:
            self.offline(str(exc))
            raise Unavailable(self.recovery_message) from exc

    def check_receive(self):
        try:
            if self.opening:
                if not self.opening.finish_open():
                    return
                self.link, self.opening = self.opening, None
                self.reopen_at = None
                self.transport = self.c.raven = JogTransport(
                    self.link, self.lens, ("pan_tilt", "zoom"), combined=True
                )
                self.transport.tuning = self.c.tuning
            elif not self.recovery.check():
                return
        except (OSError, Unavailable) as exc:
            self.link.log("receive_failed", reason=str(exc))
            self.offline(str(exc))
            return
        self.recovery = None
        self.transport.ready, self.transport.reason = True, None
        self.c.sony_seen = None
        self.c.await_poll = True
        self.recovery_message = (
            "RavenEye restored. Release the controls, check the rig and arm again."
        )
        self.c.reason = self.recovery_message
        self.link.log("receive_restored")

    def tick(self):
        try:
            super().tick()
        except ReceiveInterruption as exc:
            # Stop before any further I/O. Keep the Sony socket alive for
            # releases. Do not open a new session or replay interrupted work.
            self.c.disarm(str(exc))
            self.c.sony_seen = None
            self.c.await_poll = True
            self.transport.ready = False
            self.transport.neutral_due = self.transport.next_zoom_mark = None
            self.recovery_message = self.transport.reason = (
                f"{exc}. Release the controls and check the rig. Checking for fresh readings…"
            )
            self.recovery = ReceiveRecovery(self.link)
            self.link.log(
                "receive_check",
                reason=str(exc),
                counts=dict(self.link.counts),
                timeout=self.link.timeout_detail,
            )
            self.link.timeout_detail = None
        c, link = self.c, self.link
        c.atem.health()
        if not c.atem.ready:
            raise Unavailable("ATEM session ended. Check the rig before reconnecting.")
        if self.recovery or self.opening:
            self.check_receive()
            return
        if self.reopen_at is not None or link.tx_gap_until is not None:
            return
        if (
            not c.testing
            and link.position_requested is None
            and link.counts["heartbeat_reply"] >= 3
            and link.counts["gimbal_reports"] >= 2
            and self.settled()
        ):
            link.request_reports()
        if c.testing:
            c.run.advance(c)
        elif c.pictures:
            c.pictures.update(c)

    def status(self):
        s = super().status()
        s.pop("desktop")
        images = versions(self.c.presets)
        s.update(
            snapshot_versions=images,
            shot_keys={
                key: path_for(self.c.presets, int(key)).stem for key in self.c.presets.shots
            },
            snapshot_slots=sorted(map(int, images)),
            atem_input=6,
            atem_baseline_verified=self.c.atem.ready,
            zoom_mark_ready=self.settled(),
        )
        if self.recovery_message and not self.c.armed and not self.c.testing:
            s["reason"] = self.recovery_message
        if self.recovery or self.reopen_at is not None:
            s["raveneye_recovery"] = dict(
                checking=bool(self.recovery),
                connecting=bool(self.opening),
                reopen_in_s=None
                if self.reopen_at is None
                else max(0, math.ceil(self.reopen_at - time.monotonic())),
            )
            s["raveneye_client_connected"] = False
            s["session"]["established"] = False
        s["hardware"].update(camera="Pocket Cinema Camera 6K", switcher="ATEM Mini Extreme ISO G2")
        s["sony"]["listener"] = "built-in-relay" if self.shared else "built-in-direct"
        return s

    def picture(self, path):
        c = self.c
        if path == "/sony/pictures/live.jpg":
            frame = c.pictures.feed.preview if c.pictures and c.pictures.ready(c) else None
            if frame and 0 <= time.time() - frame[0] < 0.45:
                return frame[1]
        elif m := re.fullmatch(r"/sony/pictures/snapshots/([0-9]{1,3})\.jpg", path):
            p = path_for(c.presets, int(m[1]))
            if p.is_file() and not p.is_symlink() and 4 <= p.stat().st_size <= 1048576:
                return p.read_bytes()
        raise Unavailable("No recent picture.")

    def dispatch(self, path, body):
        c = self.c
        if path == "/stop":
            c.disarm(str(body.get("reason") or "Operator stop")[:160])
            if self.opening:
                self.offline("Reconnect cancelled")
            return {"armed": False}
        if path == "/preview":
            if body.get("phase") != "end" and (
                self.recovery or self.reopen_at is not None or self.failed.is_set()
                or self.link.tx_gap_until is not None
                or type(body.get("at")) not in (int, float)
                or not abs(time.time() - body["at"] / 1000) < .155
            ):
                c.preview_release(body.get("id"))
                raise Unavailable("Preview request expired. Release and try again.")
            c.preview_action(body, self.rx.tally is True)
            return {"accepted": True}
        if path == "/status":
            # Only a healthy attended Studio session renews the arm window.
            # Never extend a jog, a verification run or a controller lease.
            now = c.clock()
            if (
                c.armed
                and not c.testing
                and self.transport.ready
                and not self.failed.is_set()
                and self.rx.tally is True
                and c.sony_seen is not None
                and now - c.sony_seen <= 2
                and c.expires is not None
                and now < c.expires
            ):
                c.expires = now + SESSION_SECONDS
            if c.testing and c.run.kind == "direct":
                c.run.keepalive(c, c.run.key)
            return self.status()
        if path.endswith(".jpg"):
            return {"image": base64.b64encode(self.picture(path)).decode("ascii")}
        if path == "/raveneye/reconnect":
            self.reopen()
            return {"connecting": True}
        if (
            self.recovery
            or self.link.tx_gap_until is not None
            or self.reopen_at is not None
            or (
                self.recovery_message
                and c.await_poll
                and (path == "/sony/start" or path.startswith("/self-test/"))
            )
        ):
            raise Unavailable(
                "Wait for fresh RavenEye and Sony traffic. Keep the controls released."
            )
        if path == "/self-test/pulse" and c.testing:
            c.run.keepalive(c, body["key"])
            return {}
        if c.testing:
            raise Unavailable("Stop the supervised check first.")
        if path == "/sony/start":
            c.start_session(self.rx)
            self.recovery_message = None
            c.prior_ok = body.get("same_mount") is True
            c.smooth_recall = body.get("smooth") is True
            return {"armed": c.armed}
        if m := re.fullmatch(
            r"/presets/([0-9]{1,3})/(guide|zoom-stop|store|transition|recall)", path
        ):
            n, action = int(m[1]), m[2]
            if not 1 <= n <= 100:
                raise Unavailable("Choose a preset from 1 to 100.")
            if action == "guide":
                c.presets.guide(n)
            elif action == "transition":
                c.presets.set_transition(n, body["seconds"], c)
            elif c.store_wait or not c.armed:
                raise Unavailable("Arm and wait for the previous store.")
            elif action == "zoom-stop":
                c.zoom_stop = ZoomStop.select(c, n, self.rx.tally is True)
            else:
                c.presets.event(c, action, n, None, selected=self.rx.tally is True)
            return c.presets.status(c)
        if c.armed or c.active or c.held or c.interlock:
            raise Unavailable("Stop and release all controls first.")
        if path == "/sony/tuning":
            self.tune(body)
            return c.tuning
        if path == "/sony/pictures/close":
            c.close_pictures()
            return {}
        if path == "/sony/pictures/open":
            if sys.platform != "darwin":
                raise Unavailable("Thunderbolt picture checks currently require macOS.")
            if not context(c) or (c.pictures and not c.pictures.feed.done.is_set()):
                raise Unavailable("Check the Camera 6 route and close any previous preview.")
            c.close_pictures()
            c.pictures = Pictures(c)
            return {}
        if not self.settled():
            raise Unavailable("Wait for steady readings.")
        if path == "/lens/limits":
            before = self.lens.status()
            wide, tele = body["wide"], body["tele"]
            if (
                before["lens"] != body["lens"]
                or before["confirmed_at"] != body["revision"]
                or not min(wide, tele) <= self.link.zoom_raw <= max(wide, tele)
            ):
                raise Unavailable("Check the mounted lens and current readings.")
            c.disarm("Changing zoom limits")
            self.lens.confirm(wide, tele, body.get("range_name"))
            return self.lens.status()
        if path == "/presets/reports" and self.link.position_requested is None:
            self.link.request_reports()
            return {"requested": True}
        if path.startswith("/self-test/") and body.pop("generation", None) == c.generation:
            check = path.split("/")[-1]
            if check == "verify-pair":
                key = c.start_pair_check(self.rx, body)
            elif check == "visual":
                key = c.start_visual(self.rx, body, body.pop("training"))
            elif check in ("recall", "sony-recall"):
                key = c.start_recall_test(self.rx, body, sony=check == "sony-recall")
            elif check in ("axes", "short-axes"):
                key = c.start_axis_test(self.rx, body, short=check == "short-axes")
            elif check == "zoom":
                key = c.start_zoom_test(self.rx, body)
            else:
                raise Unavailable("Unknown check.")
            return {"key": key}
        raise Unavailable("Session changed. Check status again.")

    def close(self):
        try:
            super().close()
        finally:
            if self.opening:
                self.opening.close()
            self.c.close_pictures()
            self.c.atem.close()


def serve():
    inbox, ended = queue.Queue(maxsize=16), threading.Event()
    threading.Thread(target=input_loop, args=(inbox, ended), daemon=True).start()
    _, request = inbox.get(timeout=5)
    if ended.is_set() or request["action"] != "open":
        return
    studio = Studio(request)
    try:
        studio.open()
        respond({"id": request["id"], "value": studio.status()})
        last = time.monotonic()
        while not ended.is_set():
            if time.monotonic() - last > LEASE:
                raise Unavailable("Operator window lost. Inspect the rig before reconnecting.")
            studio.tick()
            try:
                received, msg = inbox.get(timeout=0.005)
            except queue.Empty:
                continue
            if ended.is_set():
                break
            path = msg["path"]
            if path == "/status":
                last = received
            try:
                if path != "/stop" and not (path == "/preview" and msg["body"].get("phase") == "end") and (
                    time.monotonic() - received > 0.25 or abs(time.time() - msg["at"] / 1000) > 0.65
                ):
                    raise Unavailable("Request expired.")
                value = studio.dispatch(path, msg["body"])
            except (Unavailable, ValueError, OSError) as exc:
                if path == "/stop" or "delivery" in studio.c.reason.lower():
                    raise
                respond({"id": msg["id"], "error": str(exc)[:250]})
            else:
                respond({"id": msg["id"], "value": value})
    finally:
        studio.close()


if __name__ == "__main__":
    try:
        serve()
    except Unavailable as exc:
        respond({"fatal": str(exc)})
    except Exception:
        respond(
            {"fatal": "Studio closed. Check your routes, saved rig and Blackmagic installation."}
        )
