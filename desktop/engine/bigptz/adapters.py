import json
from .image_control import valid_read, valid_edit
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
        self.ready = self.one_push_available = self.awb_available = False
        self.image_sample = None
        self.card_available = False
        self.card_sample = None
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
        if line not in (b"READY 6", b"READY 6 AF", b"READY 6 AWB", b"READY 6 AF AWB", b"READY 6 CARD", b"READY 6 AF CARD", b"READY 6 AWB CARD", b"READY 6 AF AWB CARD"):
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
        self.one_push_available = b"AF" in line.split()
        self.awb_available = b"AWB" in line.split()
        self.card_available = b"CARD" in line.split()
        self.ready, self.reason = True, None

    def health(self):
        if not self.ready:
            return
        if not self.lines.empty():
            line = self.lines.get_nowait()
            if (line and self.pending is not None and self.last.get("image_read")
                    and line.startswith(b"IMAGE ")):
                values = json.loads(line[6:])
                if type(values) is not dict or not all(valid_read(k, v) for k,v in values.items()):
                    raise Unavailable("Invalid image settings")
                self.image_sample = (self.last["image_read"], values)
                self.pending = None
            elif line and self.pending is not None and self.last.get("meter") and line.startswith(b"PAIR "):
                k, t = map(int, line.split()[1:])
                if not (2500 <= k <= 10000 and -50 <= t <= 50):
                    raise Unavailable("Invalid white balance reading")
                self.card_sample = (self.last["meter"], k, t, time.monotonic())
                self.pending = None
            elif line == b"REFUSED" and self.pending is not None and (
                self.last.get("card") or self.last.get("meter") or self.last.get("image_set")
            ):
                self.last["refused"] = True
                self.pending = self.card_sample = None
            elif line == b"ACCEPTED" and self.pending is not None and not self.last.get("meter"):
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

    def image(self, token, edit=None):
        self.health()
        if (not self.ready or self.pending is not None or self.cfg.get("atem_input") != 6
                or not self.sony_control):
            raise Unavailable("Wait for HDMI 6 camera control")
        if edit is None:
            self.last = {"input": 6, "image_read": token}
            command = "IMAGE"
        else:
            key, index = edit.get("setting"), edit.get("component")
            old, value = edit.get("previous"), edit.get("value")
            if (not self.image_sample or self.image_sample[0] != edit.get("reading")
                    or type(key) is not str or not valid_edit(
                        key, self.image_sample[1].get(key), index, old, value)):
                raise Unavailable("Refresh HDMI 6 and check the adjustment range")
            self.last = {"input": 6, "image_set": token, "sdk_accepted": False}
            self.card_sample = None
            command = f"ADJUST {key} {index} {old} {value}"
        self.image_sample = None
        self.pending = time.monotonic()
        self.proc.stdin.write((command+"\n").encode())

    def set_kelvin(self, token, k):
        self.health()
        if (not self.card_available or not self.ready or self.pending is not None
                or self.cfg["atem_input"] != 6 or not self.sony_control
                or type(k) is not int or not 3200 <= k <= 5600):
            raise Unavailable("Check manual color control and enter 3200–5600 K")
        self.card_sample = None
        self.pending = time.monotonic()
        self.last = {"input": 6, "card": token, "kelvin": k, "sdk_accepted": False}
        self.proc.stdin.write(f"KELVIN {k}\n".encode())

    def white_card(self, token, proposal=None):
        self.health()
        if (not self.card_available or not self.ready or self.pending is not None
                or self.cfg["atem_input"] != 6 or not self.sony_control):
            raise Unavailable("White card unavailable or busy")
        if proposal is None:
            request = "READ_WB"
            self.last = {"input": 6, "meter": token}
        else:
            if (not self.card_sample or token != self.card_sample[0]
                    or time.monotonic() - self.card_sample[3] > 12
                    or type(proposal) is not list or len(proposal) != 2
                    or any(type(v) is not int for v in proposal)):
                raise Unavailable("Measure the white card again")
            _, k, tint, _ = self.card_sample
            a, b = proposal
            if not (2500 <= a <= 10000 and -50 <= b <= 50
                    and abs(a-k) <= 600 and abs(b-tint) <= 8):
                raise Unavailable("Color change outside white card bounds")
            request = f"CARD {k} {tint} {a} {b}"
            self.last = {"input": 6, "card": token, "sdk_accepted": False}
        self.card_sample = None
        self.pending = time.monotonic()
        self.proc.stdin.write((request + "\n").encode())

    def auto_white_balance(self):
        self.health()
        if (not self.awb_available or not self.ready or self.cfg["atem_input"] != 6
                or self.pending is not None or not self.sony_control):
            raise Unavailable("ATEM auto white balance unavailable or busy")
        self.pending = time.monotonic()
        self.last = {"input": 6, "auto_white_balance": True, "sdk_accepted": False}
        self.proc.stdin.write(b"AUTO_WB\n")

    def stop(self, channel):
        # No continuous command is issued. An accepted offset cannot be unsent.
        assert channel == "focus"
