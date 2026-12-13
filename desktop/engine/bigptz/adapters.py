import queue, math, subprocess, sys, time, threading
from pathlib import Path
from collections import deque


class Unavailable(RuntimeError):
    pass


class Simulator:
    def __init__(self, target):
        self.target = target
        self.ready = True
        self.reason = None
        self.events = deque(maxlen=128)
        self.last = None

    def send(self, channel, values):
        assert (channel == "focus") == (self.target == "atem")
        self.last = {"channel": channel, "command": values}
        self.events.append((channel, values))

    def stop(self, channel):
        self.events.append((channel, "stop"))


class RavenEye:
    """Disconnected device used unless an explicit handoff creates a JogTransport."""

    target = "raveneye"
    ready = False
    reason = "RavenEye disconnected."
    last = None
    receiver_expiry_ms = None

    def send(self, channel, values):
        raise Unavailable(self.reason)

    def stop(self, channel):
        raise Unavailable(self.reason)


class Atem:
    target = "atem"

    def __init__(self, cfg):
        self.cfg = cfg
        self.ready = self.one_push_available = False
        self.sony_control, self.visible_near_once = True, False
        self.reason = "Open Studio with an ATEM route for lens focus."
        self.proc = self.last = self.pending = None
        self.lines = queue.SimpleQueue()

    def open(self):
        from .network import verified

        if self.cfg.get("atem_input") != 6:
            raise Unavailable("Studio requires verified HDMI 6")
        verified(self.cfg, "atem")
        root = Path(__file__).resolve().parents[2]
        ip = self.cfg["atem_ip"]
        command = (
            [str(root / "atem-focus"), ip, "sony-focus", "6"]
            if sys.platform == "darwin"
            else [
                sys.executable,
                "-I",
                "-B",
                "-S",
                "-X",
                "utf8",
                str(Path(__file__).with_name("win_focus.py")),
                ip,
            ]
        )
        self.proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            bufsize=0,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

        def reader():
            for line in self.proc.stdout:
                self.lines.put(line.strip())
            self.lines.put(None)

        threading.Thread(target=reader, daemon=True).start()
        try:
            line = self.lines.get(timeout=8)
        except queue.Empty:
            line = None
        if line not in (b"READY 6", b"READY 6 AF"):
            self.close()
            if sys.platform == "darwin":
                failure = {
                    3: "ATEM SDK runtime missing. Open Setup check.",
                    4: "ATEM connection refused or timed out. Check the switcher address and macOS Local Network access for PTZ Thief.",
                    6: "A different switcher answered. Verify the Mini Extreme ISO G2 address.",
                    7: "ATEM camera control interface unavailable. Check ATEM Switchers.",
                    9: "The ATEM answered but HDMI 6 focus is unavailable. Check Camera 6 in ATEM Software Control.",
                }.get(self.proc.returncode)
                if failure:
                    raise Unavailable(failure)
            raise Unavailable(
                "Could not confirm ATEM HDMI 6 control. Open Guided setup and run the ATEM check."
            )
        self.one_push_available = line == b"READY 6 AF"
        self.ready, self.reason = True, None

    def health(self):
        if not self.ready:
            return
        if not self.lines.empty():
            if self.lines.get_nowait() == b"ACCEPTED" and self.pending is not None:
                self.last["sdk_accepted"] = True
                self.pending = None
            else:
                self.close()
                raise Unavailable("ATEM disconnected")
        if self.proc.poll() is not None or (
            self.pending is not None and time.monotonic() - self.pending > 0.5
        ):
            self.close()
            raise Unavailable("ATEM lost or SDK response timeout")

    def close(self):
        self.ready = False
        self.reason = "ATEM session closed"
        if self.proc:
            self.proc.stdin.close()
            try:
                self.proc.wait(timeout=0.3)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()

    def send(self, channel, values):
        self.health()
        if not self.ready or self.pending is not None or channel != "focus":
            raise Unavailable(self.reason or "ATEM step pending")
        (delta,) = values
        if not math.isfinite(delta) or not 0 < abs(delta) <= (
            0.0625 if self.sony_control else 0.01
        ):
            raise Unavailable("Invalid ATEM step")
        if self.visible_near_once:
            if delta >= 0 or self.last is not None:
                raise Unavailable("Only one large supervised NEAR step allowed")
            delta = -0.125
        self.pending = time.monotonic()
        self.last = {
            "input": self.cfg["atem_input"],
            "commanded_offset": delta,
            "sdk_accepted": False,
        }
        self.proc.stdin.write(f"{delta:.10f}\n".encode())

    def one_push(self):
        self.health()
        if (
            not self.sony_control
            or not self.one_push_available
            or not self.ready
            or self.cfg["atem_input"] != 6
            or self.pending is not None
        ):
            raise Unavailable("ATEM one-push autofocus unavailable or busy")
        self.pending = time.monotonic()
        self.last = {"input": 6, "one_push": True, "sdk_accepted": False}
        self.proc.stdin.write(b"ONE_PUSH\n")

    def stop(self, channel):
        # No continuous command is issued. An accepted offset cannot be unsent.
        assert channel == "focus"
