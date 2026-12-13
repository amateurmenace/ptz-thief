"""Local-only compatibility fixture. No real profile or device socket."""

import socket
import tempfile
import threading
import time
from pathlib import Path
from bigptz.shared import Legacy

with tempfile.TemporaryDirectory(dir="/tmp") as d:
    path = Path(d) / "sony-relay.sock"
    c = type("Stub", (), dict(presets=True, armed=False))()
    cfg = dict(
        sony_controller_ip="192.0.2.9", visca_udp_port=52381, relay=dict(folder=d)
    )
    session = Legacy(cfg, c)

    def companion():
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(2)
            time.sleep(0.1)
            sock.connect(str(path))
            sock.sendall(b"BIGPTZ/1\n")
            assert sock.recv(256) == b"BIGPTZ/1 LIVE\n"
            sock.sendall(b"READY LIVE\nPING\n")
            assert sock.recv(256) == b"PONG\n"
            done.set()

    done = threading.Event()
    threading.Thread(target=companion, daemon=True).start()
    try:
        calls = []
        session.join(lambda: calls.append(1))
        assert session.active and len(calls) >= 3
        while not done.wait(0.005):
            try:
                session.recvfrom(512)
            except BlockingIOError:
                pass
        assert done.is_set()
    finally:
        session.close()
    assert not path.exists()
