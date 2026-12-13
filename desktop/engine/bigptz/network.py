"""Dedicated device leases. Only used after an explicit hardware handoff."""

import ipaddress
import os
import socket
import subprocess
import sys

from .adapters import Unavailable


def app_absent():
    if sys.platform == "darwin":
        return (
            subprocess.run(
                ["/usr/bin/pgrep", "-ix", "Ronin"], capture_output=True, timeout=1
            ).returncode
            == 1
        )
    if sys.platform == "win32":
        result = subprocess.run(
            [
                os.path.join(os.environ["SystemRoot"], "System32", "tasklist.exe"),
                "/fi",
                "imagename eq Ronin.exe",
                "/fo",
                "csv",
                "/nh",
            ],
            capture_output=True,
            timeout=1,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        return result.returncode == 0 and b"ronin.exe" not in result.stdout.lower()
    return False


def verified(cfg, name):
    path = cfg["routes"].get(name)
    if not path or not path["verified"] or not path["device"]:
        raise Unavailable("Select and verify the correct adapter in Rig setup.")
    peer, local = path["peer"], path["source"]
    if (
        peer
        != cfg[
            {
                "raveneye": "raveneye_peer",
                "atem": "atem_ip",
                "sony": "sony_controller_ip",
            }[name]
        ]
        or peer == local
        or (name == "sony" and local != cfg["visca_bind_ip"])
    ):
        raise Unavailable("The selected device path changed. Check Rig setup.")
    for address in (peer, local):
        ip = ipaddress.IPv4Address(address)
        if ip.is_loopback or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
            raise Unavailable("Use a unicast device address.")
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.connect((peer, 9))  # OS route selection only
        # A second Sony destination may be a local alias on the same LAN.
        # The host verified both addresses on the same physical device.
        expected = path.get("route_source", local) if name == "sony" else local
        if probe.getsockname()[0] != expected:
            raise Unavailable("The system changed adapters. Check routes in Rig setup.")
    if name == "sony" and expected != local:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as alias:
            alias.bind((local, 0))  # fail if the configured alias disappears
    return path


def exclusive(kind, ip, port):
    sock = socket.socket(socket.AF_INET, kind)
    try:
        if sys.platform == "win32":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind((ip, port))
        sock.setblocking(False)
        return sock
    except BaseException:
        sock.close()
        raise


def reserve():
    # Bind without listening. Never accept commands on any local HTTP endpoint.
    try:
        return exclusive(socket.SOCK_STREAM, "127.0.0.1", 8765)
    except OSError:
        raise Unavailable(
            "Bridge port busy. Use Local bridge or complete the operator handoff."
        )


def bind_udp(path, port):
    try:
        sock = exclusive(socket.SOCK_DGRAM, path["source"], port)
    except OSError:
        if port != 9005:
            raise Unavailable(
                f"UDP {port} is busy or unavailable. If Companion owns this port, enable the PTZ Thief relay. Otherwise check the selected adapter."
            )
        raise Unavailable(
            "RavenEye UDP 9005 unavailable. Check Wi-Fi and other camera apps."
        )
    try:
        if sys.platform == "darwin":
            sock.setsockopt(
                socket.IPPROTO_IP, 25, socket.if_nametoindex(path["device"])
            )
        return sock
    except BaseException:
        sock.close()
        raise
