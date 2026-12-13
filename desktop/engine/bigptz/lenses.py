"""Operator-selected lens profiles. No motor commands or inferred endpoints."""

import json
from datetime import UTC, datetime
from pathlib import Path


class Profiles:
    def __init__(self, path: Path, initial):
        self.path = path
        self.data = (
            json.loads(path.read_text())
            if path.exists()
            else {
                "selected": initial,
                "profiles": {initial: {"wide": None, "tele": None, "confirmed_at": None}},
            }
        )

    def status(self):
        name = self.data["selected"]
        return dict(lens=name, **self.data["profiles"][name])

    def save(self):
        stage = self.path.with_suffix(".new")
        stage.write_text(json.dumps(self.data, indent=2) + "\n")
        stage.replace(self.path)

    def select(self, name):
        if not name.strip() or not name.isprintable() or len(name) > 96:
            raise ValueError("Enter a lens name of 1 to 96 characters")
        self.data["selected"] = name
        entry = self.data["profiles"].setdefault(name, {"wide": None, "tele": None})
        entry["confirmed_at"] = None
        entry.pop("mount_range", None)
        entry.pop("ranges", None)
        self.save()

    def confirm(self, wide, tele, range_name=None):
        if (
            type(wide) is not int
            or type(tele) is not int
            or not (0 <= wide < 65536 and 0 <= tele < 65536)
            or wide == tele
        ):
            raise ValueError("Use two distinct independently verified raw zoom readings")
        entry = self.status()
        limits = entry.get("mount_range") or [wide, tele]
        if (limits[1] - limits[0]) * (tele - wide) <= 0 or not (
            min(limits) <= min(wide, tele) < max(wide, tele) <= max(limits)
        ):
            raise ValueError("Keep Wide and Tele in order within this mounting’s measured range")
        ranges = entry.get("ranges", {}).copy()
        if range_name is not None:
            if (
                not 1 <= len(range_name) <= 40
                or range_name != range_name.strip()
                or not range_name.isprintable()
            ):
                raise ValueError("Enter a range name up to 40 characters")
            if len(ranges) >= 50 and range_name not in ranges:
                raise ValueError("Maximum 50 working ranges per mount")
            ranges[range_name] = [wide, tele]
        self.data["profiles"][self.data["selected"]] = {
            "ranges": ranges,
            "mount_range": limits,
            "wide": wide,
            "tele": tele,
            "confirmed_at": datetime.now(UTC).isoformat(),
        }
        self.save()
