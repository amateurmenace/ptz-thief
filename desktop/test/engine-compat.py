"""Optional maintainer test, only when the adjacent bridge source is present.
No service startup. Redirect both config paths before reading any settings.
"""
import json
import sys
import tempfile
from pathlib import Path

desktop = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(desktop.parent))
from bigptz import config, profile

data = json.load(sys.stdin)
with tempfile.TemporaryDirectory(dir=desktop / ".tmp") as area:
    folder = Path(area)
    for name in ["defaults.toml", "config.json", "rig.bigptz.json"]:
        (folder / name).write_text(data[name], encoding="utf8")
    config.ROOT = folder
    config.LOCAL = folder / "config.json"
    settings = config.settings()
    assert not settings["atem_baseline_verified"]
    assert not settings["raveneye_verified"]
    imported = profile.validate(json.loads(data["rig.bigptz.json"]))
    assert imported["lens"] == settings["hardware"]["lens"]
    result = profile.review(folder / "rig.bigptz.json", settings)
    assert not result["different_fields"], result
    print("Bridge config, portable profile and comparison passed. Hardware approvals off.")
