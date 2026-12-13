"""Win64 COM focus adapter. Derive interface IDs and vtable slots from the bundled SDK."""

import math
import re
import sys
from pathlib import Path


def bindings():
    idl = (Path(__file__).resolve().parents[2] / "BMDSwitcherAPI.idl").read_text(
        encoding="utf-8-sig"
    )
    ids, slots = {}, {}
    for name in (
        "CBMDSwitcherDiscovery",
        "IBMDSwitcherDiscovery",
        "IBMDSwitcher",
        "IBMDSwitcherCameraControl",
        "IBMDSwitcherInputIterator",
        "IBMDSwitcherInput",
    ):
        section = re.search(
            r"\]\s+(?:interface|coclass) " + name + r"\s*(?:: IUnknown)?\s*\{(.*?)\};",
            idl,
            re.S,
        )
        start = idl.rindex("uuid(", 0, section.start()) + 5
        ids[name] = bytes.fromhex(idl[start : start + 36].replace("-", ""))
        methods = re.findall(r"^\s*HRESULT\s+(\w+)\s*\(", section[1], re.M)
        if len(methods) != section[1].count("HRESULT"):
            raise ValueError("Unsupported SDK")
        slots[name] = {m: i for i, m in enumerate(methods, 3)}
    return ids, slots


def run(address):
    import ctypes as c

    ids, slots = bindings()
    I, U, P, D = c.c_int32, c.c_uint32, c.c_void_p, c.c_double
    ole, strings = c.WinDLL("ole32"), c.WinDLL("oleaut32")
    strings.SysAllocString.restype = P
    strings.SysAllocString.argtypes = [c.c_wchar_p]
    strings.SysFreeString.argtypes = [P]

    def guid(name):
        b = ids[name]
        return c.create_string_buffer(
            b[:4][::-1] + b[4:6][::-1] + b[6:8][::-1] + b[8:], 16
        )

    def ok(code):
        if code != 0:
            raise RuntimeError("SDK request refused")

    def call(obj, name, method, *args):
        index = slots[name][method] if isinstance(method, str) else method
        address = c.cast(obj, c.POINTER(c.POINTER(P)))[0][index]
        # COM x64 uses pointer-width addresses and 32-bit enum/integer arguments.
        fn = c.WINFUNCTYPE(I, P, *(U if type(a) is int else P for a in args))(address)
        return fn(obj, *args)

    ok(ole.CoInitializeEx(None, 0))
    disc, sw, cc, it, item, product = (P() for _ in range(6))
    discovery, switcher, camera, iterator, inp = (
        "IBMDSwitcher" + s
        for s in ("Discovery", "", "CameraControl", "InputIterator", "Input")
    )
    try:
        ok(
            ole.CoCreateInstance(
                guid("CBMDSwitcherDiscovery"), None, 1, guid(discovery), c.byref(disc)
            )
        )
        ip = P(strings.SysAllocString(address))
        try:
            ok(call(disc, discovery, "ConnectTo", ip, c.byref(sw), c.byref(U())))
        finally:
            strings.SysFreeString(ip)
        ok(call(sw, switcher, "GetProductName", c.byref(product)))
        if not product or "Mini Extreme ISO G2" not in c.wstring_at(product):
            return
        ok(call(sw, switcher, 0, guid(camera), c.byref(cc)))
        ok(call(sw, switcher, "CreateIterator", guid(iterator), c.byref(it)))
        while True:
            ok(call(it, iterator, "Next", c.byref(item)))
            number, port, ext = c.c_int64(), U(), U()
            ok(call(item, inp, "GetInputId", c.byref(number)))
            if number.value == 6:
                ok(call(item, inp, "GetPortType", c.byref(port)))
                ok(call(item, inp, "GetCurrentExternalPortType", c.byref(ext)))
                if port.value != 0x6578746E or ext.value != 2:
                    return
                break
            call(item, inp, 2)
            item = P()

        def supported(param, kind, count, group=0):
            k, n = U(), U()
            return call(
                cc, camera, "GetParameterInfo", 6, group, param, c.byref(k), c.byref(n)
            ) == 0 and (k.value, n.value) == (kind, count)

        if not supported(0, 0x63636670, 1):
            return
        af = supported(1, 0x63637662, 0)
        wb = supported(3, 0x63637662, 0, group=1)
        print("READY 6" + (" AF" if af else "") + (" AWB" if wb else ""), flush=True)
        for line in sys.stdin:
            if af and line.strip() == "ONE_PUSH":
                ok(call(cc, camera, "SetFlags", 6, 0, 1, 0, None))
            elif wb and line.strip() == "AUTO_WB":
                ok(call(cc, camera, "SetFlags", 6, 1, 3, 0, None))
            else:
                delta = float(line)
                if not math.isfinite(delta) or not 0 < abs(delta) <= 0.0625:
                    return
                ok(call(cc, camera, "OffsetFloats", 6, 0, 0, 1, c.byref(D(delta))))
            print("ACCEPTED", flush=True)
    finally:
        if product:
            strings.SysFreeString(product)
        for obj in (item, it, cc, sw, disc):
            if obj:
                call(obj, "", 2)
        ole.CoUninitialize()


if __name__ == "__main__" and sys.platform == "win32":
    run(sys.argv[1])
