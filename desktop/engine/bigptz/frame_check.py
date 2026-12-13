"""Mac-only comparison of in-memory ATEM Thunderbolt frames, without camera movement."""

import socket
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import sys

ROOT = Path(__file__).resolve().parents[2]
cfg = {}
from .network import verified


@contextmanager
def opened():
    if sys.platform != "darwin" or cfg.get("atem_input") != 6:
        raise RuntimeError("Camera 6 Thunderbolt preview requires macOS")
    verified(cfg, "atem")
    if not Path("/Library/Frameworks/DeckLinkAPI.framework/DeckLinkAPI").is_file():
        raise RuntimeError("Install Desktop Video for Thunderbolt preview.")
    app = ROOT / "PTZ Thief Frame Check.app"
    if not (app / "Contents/MacOS/FrameCheck").is_file():
        raise RuntimeError("Frame helper unavailable")
    with (
        tempfile.TemporaryDirectory(prefix="ptz-frame-", dir="/tmp") as directory,
        socket.socket(socket.AF_UNIX) as listener,
    ):
        path = str(Path(directory) / "local")
        listener.bind(path)
        listener.listen(1)
        listener.settimeout(12)
        subprocess.run(
            ["/usr/bin/open", "-n", "-g", str(app), "--args", path, cfg["atem_ip"]],
            check=True,
        )
        sock, _ = listener.accept()
        with sock, sock.makefile("rb") as channel:
            sock.settimeout(100)

            def read():
                msg = channel.readline(512)
                if not msg:
                    raise RuntimeError(
                        "Thunderbolt check closed. Verify Camera 6 output and video access"
                    )
                return msg.decode().strip()

            line = read()
            if line.startswith("PERMISSION"):
                print(line, file=sys.stderr)
                line = read()
            if line != "READY":
                raise RuntimeError(line)
            sock.settimeout(4)

            def jpeg():
                header = read().split()
                if (
                    len(header) != 3
                    or header[0] != "JPEG"
                    or not 0 < int(header[2]) <= 1048576
                ):
                    raise RuntimeError("No fresh Thunderbolt preview")
                data = channel.read(int(header[2]))
                if (
                    len(data) != int(header[2])
                    or not data.startswith(b"\xff\xd8")
                    or not data.endswith(b"\xff\xd9")
                ):
                    raise RuntimeError("Incomplete Thunderbolt preview")
                return float(header[1]), data

            def send(cmd):
                if cmd == "J":
                    sock.sendall(b"J")
                    return jpeg()
                if (
                    isinstance(cmd, tuple)
                    and len(cmd) == 2
                    and cmd[0] in ("S", "M", "B")
                    and type(cmd[1]) is int
                    and 1 <= cmd[1] <= 100
                ):
                    sock.sendall(bytes((ord(cmd[0]), cmd[1])))
                    return jpeg() if cmd[0] == "B" else read()
                if cmd not in ("?", "1", "2", "F"):
                    raise ValueError("Use a known test frame")
                sock.sendall(cmd.encode())
                return read()

            try:
                for _ in range(35):
                    line = send("?")
                    if line.startswith("VIDEO"):
                        print("Thunderbolt Out · Camera 6", line, file=sys.stderr)
                        yield send
                        return
                    time.sleep(0.2)
                raise RuntimeError("No current DeckLink frames received")
            finally:
                try:
                    sock.sendall(b"Q")
                except OSError:
                    pass
