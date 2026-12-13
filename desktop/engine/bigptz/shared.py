"""Companion mode uses only a local, authenticated relay. No Sony UDP bind."""

import hashlib
import hmac
import json
import secrets
import socket
import time

from .adapters import Unavailable
from .visca import COMMAND, CONTROL, DEVICE, INQUIRY, unpack

FAIL = (
    "Companion link lost. Check the Sony relay on this computer and reconnect disarmed."
)


class Shared:
    def __init__(self, cfg, coordinator):
        self.c = coordinator
        self.sock = None
        self.peer = cfg["sony_controller_ip"]
        self.partial = b""
        self.active = False
        self.last = 0.0
        relay = cfg.get("relay")
        if (
            not relay
            or relay["version"] != "PTZT1"
            or relay["peer"] != self.peer
            or relay["port"] != cfg["visca_udp_port"]
        ):
            raise Unavailable("Select the matching PTZ Thief relay in Companion.")
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            self.sock.settimeout(1)
            self.sock.connect(("127.0.0.1", relay["local"]))
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            intro = self.read()
            challenge = intro["challenge"]
            if intro["version"] != "PTZT1" or len(bytes.fromhex(challenge)) != 32:
                raise ValueError
            nonce = secrets.token_hex(32)
            context = "/".join(
                ["PTZT1", self.peer, str(relay["port"]), challenge, nonce]
            )

            def sign(role):
                return hmac.new(
                    bytes.fromhex(relay["key"]),
                    (role + "/" + context).encode(),
                    hashlib.sha256,
                ).hexdigest()

            self.send(dict(c=nonce, mac=sign("client")))
            if not hmac.compare_digest(self.read()["mac"], sign("module")):
                raise ValueError
        except Exception as exc:
            self.close()
            raise Unavailable(
                "Companion relay unavailable or in use. Check the connection and retry."
            ) from exc

    def join(self):
        try:
            self.send(dict(join=True))
            if self.read() != {"ready": True}:
                raise ValueError
            self.last = time.monotonic()
            self.sock.setblocking(False)
            self.active = True
        except Exception as exc:
            raise Unavailable(
                "Companion could not join the shared port. Check the relay settings."
            ) from exc

    def read(self):
        while b"\n" not in self.partial:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise Unavailable(FAIL)
            self.partial += chunk
            if len(self.partial) > 5120:
                raise Unavailable(FAIL)
        line, self.partial = self.partial.split(b"\n", 1)
        if len(line) > 256:
            raise Unavailable(FAIL)
        return json.loads(line)

    def send(self, msg):
        try:
            self.sock.sendall(json.dumps(msg, separators=(",", ":")).encode() + b"\n")
        except OSError as exc:
            raise Unavailable(FAIL) from exc

    def recvfrom(self, size):
        if not self.active or time.monotonic() - self.last > 0.8:
            raise Unavailable(FAIL)
        try:
            msg = self.read()
            now = time.time_ns() // 1_000_000
            if (
                set(msg) == {"ping"}
                and type(msg["ping"]) is int
                and 0 <= now - msg["ping"] <= 500
            ):
                self.last = time.monotonic()
                self.send(dict(pong=msg["ping"], armed=self.c.armed))
                raise BlockingIOError
            if msg == {"stop": True}:
                self.c.disarm("Companion stop")
                raise BlockingIOError
            if (
                set(msg) != {"t", "p", "d"}
                or type(msg["p"]) is not int
                or not 1 <= msg["p"] <= 65535
                or type(msg["t"]) is not int
                or not 0 <= now - msg["t"] <= (90 if self.c.armed else 200)
            ):
                raise ValueError
            packet = bytes.fromhex(msg["d"])
            kind = unpack(packet)[0]
            if kind not in (COMMAND, INQUIRY, DEVICE, CONTROL):
                raise ValueError
            if kind == COMMAND and self.c.armed and msg["t"] <= self.c.arm_ms:
                self.c.disarm("Controller input predates arm")
            return packet, (self.peer, msg["p"])
        except BlockingIOError:
            raise
        except (ValueError, TypeError, KeyError, OSError) as exc:
            raise Unavailable(FAIL) from exc

    def sendto(self, data, addr):
        if not self.active or addr[0] != self.peer:
            raise Unavailable(FAIL)
        self.send(dict(p=addr[1], d=data.hex()))

    def close(self):
        self.active = False
        if self.sock:
            self.sock.close()
            self.sock = None


class Legacy(Shared):
    """Earlier macOS Companion module. Local private directory and same-user socket."""

    def __init__(self, cfg, coordinator):
        import os
        from pathlib import Path

        self.c = coordinator
        self.peer = cfg["sony_controller_ip"]
        self.partial = b""
        self.sock = None
        self.active = False
        self.path = Path(cfg["relay"]["folder"]) / "sony-relay.sock"
        parent = self.path.parent.lstat()
        if (
            self.path.parent.is_symlink()
            or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077
            or cfg["visca_udp_port"] != 52381
            or not getattr(self.c, "presets", None)
        ):
            raise Unavailable("Check the permissions on the private relay folder.")
        self.inode = None

    def join(self, service=lambda: None):
        import os

        def waiting(fn, timeout):
            until = time.monotonic() + timeout
            while time.monotonic() < until:
                service()
                try:
                    return fn()
                except socket.timeout:
                    pass
            raise TimeoutError

        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
                server.bind(str(self.path))
                self.inode = self.path.stat().st_ino
                server.listen(1)
                server.settimeout(0.01)
                self.sock, _ = waiting(server.accept, 4)
            self.sock.settimeout(0.01)
            # LOCAL_PEERCRED on macOS returns an xucred with cr_uid after cr_version.
            cred = self.sock.getsockopt(0, 1, 128)
            if (
                int.from_bytes(cred[4:8], "little") != os.getuid()
                or waiting(self.read, 1) != "BIGPTZ/1"
            ):
                raise ValueError
            self.sock.sendall(b"BIGPTZ/1 LIVE\n")
            if waiting(self.read, 1) != "READY LIVE":
                raise ValueError
            self.last = time.monotonic()
            self.sock.setblocking(False)
            self.active = True
        except Exception as exc:
            self.close()
            raise Unavailable(
                "Check the local Companion relay. Close any running bridge before retrying."
            ) from exc

    def read(self):
        while b"\n" not in self.partial:
            chunk = self.sock.recv(4096)
            if not chunk or len(self.partial) + len(chunk) > 5120:
                raise Unavailable(FAIL)
            self.partial += chunk
        line, self.partial = self.partial.split(b"\n", 1)
        if line == b"PING":
            self.last = time.monotonic()
            self.sock.sendall(b"PONG\n")
            raise BlockingIOError
        if line in (b"BIGPTZ/1", b"READY LIVE"):
            return line.decode()
        if len(line) > 256:
            raise Unavailable(FAIL)
        obj = json.loads(line)
        if not isinstance(obj, dict) or set(obj) != {"p", "d", "t"}:
            raise Unavailable(FAIL)
        return obj

    def close(self):
        super().close()
        if (
            self.inode
            and self.path.is_socket()
            and self.path.lstat().st_ino == self.inode
        ):
            self.path.unlink()
        self.inode = None
