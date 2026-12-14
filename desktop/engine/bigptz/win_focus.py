"""Win64 COM focus adapter. Derive interface IDs and vtable slots from the bundled SDK."""

import json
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


def run(address, *, inspect_only=False):
    import ctypes as c

    from bigptz.image_control import FIELDS, F, B, I as INT32_KIND, H, V, valid_read, valid_edit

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

        def read_pair():
            count, pair = U(2), (c.c_int16 * 2)()
            if (call(cc, camera, "GetInt16s", 6, 1, 2, c.byref(count), pair) == 0
                    and count.value == 2 and 2500 <= pair[0] <= 10000 and abs(pair[1]) <= 50):
                return pair
            return None

        types = {F: ("Floats", D), B: ("Int8s", c.c_int8), H: ("Int16s", c.c_int16), INT32_KIND: ("Int32s", I)}

        def picture_field(key):
            group, param, kind, bounds = FIELDS[key]
            if not supported(param, kind, len(bounds), group=group):
                return None
            if kind == V:
                return []
            method, scalar = types[kind]
            count = U(len(bounds))
            data = (scalar * count.value)()
            if (call(cc, camera, "Get" + method, 6, group, param, c.byref(count), data) == 0
                    and count.value == len(bounds) and valid_read(key, list(data))):
                return list(data)
            return None

        def adjust(line):
            try:
                _, name, index, old, value = line.split()
                index, old, value = int(index), float(old), float(value)
                current = picture_field(name)
                if not valid_edit(name, current, index, old, value):
                    return False
            except (KeyError, ValueError, OverflowError):
                return False
            group, param, kind, _ = FIELDS[name]
            if kind == V:
                return call(cc, camera, "SetFlags", 6, group, param, 0, None) == 0
            method, scalar = types[kind]
            current[index] = value if kind == F else int(value)
            data = (scalar * len(current))(*current)
            return call(cc, camera, "Set" + method, 6, group, param, len(current), data) == 0

        manual = supported(2, 0x63637331, 2, group=1) and read_pair() is not None
        print("READY 6" + (" AF" if af else "") + (" AWB" if wb else "")
              + (" CARD" if manual else ""), flush=True)
        if inspect_only:
            return
        for line in sys.stdin:
            if line.strip() == "IMAGE":
                values = {k: v for k in FIELDS if (v := picture_field(k)) is not None}
                print("IMAGE " + json.dumps(values), flush=True)
                continue
            if line.startswith("ADJUST "):
                print("ACCEPTED" if adjust(line) else "REFUSED", flush=True)
                continue
            if af and line.strip() == "ONE_PUSH":
                ok(call(cc, camera, "SetFlags", 6, 0, 1, 0, None))
            elif manual and line.startswith("KELVIN "):
                k = int(line[7:])
                pair = read_pair()
                if pair is None or not 3200 <= k <= 5600:
                    print("REFUSED", flush=True)
                    continue
                pair[0] = k
                if call(cc, camera, "SetInt16s", 6, 1, 2, 2, pair) != 0:
                    print("REFUSED", flush=True)
                    continue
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
    if len(sys.argv) == 2:
        run(sys.argv[1])
    elif len(sys.argv) == 3 and sys.argv[2] == "--inspect":
        run(sys.argv[1], inspect_only=True)
    else:
        raise SystemExit(2)
