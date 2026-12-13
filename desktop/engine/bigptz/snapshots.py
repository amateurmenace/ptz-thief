"""Local preset thumbnails, bound to the exact stored camera and shot record."""

import hashlib
import json
import os
import tempfile
from pathlib import Path


def path_for(book, number):
    if type(number) is not int or not 1 <= number <= 100 or str(number) not in book.shots:
        raise ValueError("Unknown preset")
    tag = json.dumps([book.camera, book.shots[str(number)]], sort_keys=True)
    key = hashlib.sha256(tag.encode()).hexdigest()[:24]
    return book.path.parent / "snapshots" / f"{number}-{key}.jpg"


def save(book, number, data):
    path = path_for(book, number)
    if (
        not data
        or len(data) > 1048576
        or not data.startswith(b"\xff\xd8")
        or not data.endswith(b"\xff\xd9")
    ):
        raise ValueError("Invalid preset image")
    path.parent.mkdir(mode=0o700, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)
    return path


def versions(book):
    result = {}
    for key in book.shots:
        try:
            p = path_for(book, int(key))
            if not p.is_symlink():
                result[key] = str(p.stat().st_mtime_ns)
        except (OSError, ValueError):
            continue
    return result
