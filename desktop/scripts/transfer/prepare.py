"""Prepare local review kits from inspected release inputs. No user configuration."""
from pathlib import Path
import hashlib
import json
import plistlib
import shutil
import sys
import zipfile

here=Path(__file__).resolve().parent
base=here.parents[1]
version=json.loads((base/"package.json").read_text())["version"]
prefix="PTZ-Thief-"+version
release=base/"release"/("v"+version)
target=base/"release"/("transfer-v"+version)
source=base/"release"/(prefix+"-source.zip")

def digest(p):
    with p.open("rb") as f:
        h=hashlib.sha256()
        while data:=f.read(1<<20):
            h.update(data)
        return h.hexdigest()

def prepare(key):
    name=prefix+"-"+key+"-kit"
    root=target/name
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(parents=True)
    def add(file,relative=None):
        dst=root/(relative or file.name)
        dst.parent.mkdir(parents=True,exist_ok=True)
        if file.is_symlink():
            raise ValueError("Unexpected symlink")
        if file.is_dir():
            shutil.copytree(file,dst)
        else:
            shutil.copy2(file,dst)
    (root/"VERSION").write_text(version+"\n")
    add(base/"LICENSE","LICENSE.txt")
    add(here/(key+".txt"),"READ ME FIRST.txt")
    if key=="Mac":
        image=prefix+"-macOS-universal.dmg"
        add((release if release.exists() else base/"dist")/image)
        add(here/"Sign.command")
        (root/"Sign.command").chmod(0o755)
        for title,keys in {
            "main":["cs.allow-jit","device.camera"],
            "jit":["cs.allow-jit"],
            "atem":["cs.disable-library-validation"],
            "frame":["cs.disable-library-validation","device.camera"],
        }.items():
            (root/(title+".plist")).write_bytes(plistlib.dumps({"com.apple.security."+k:True for k in keys}))
    else:
        add(release/(prefix+"-Windows-x64-Setup.exe"))
        add(base/"dist/PTZ Thief-win32-x64","signing/dist/PTZ Thief-win32-x64")
        add(base/"LICENSE","signing/LICENSE")
        add(base/".tmp/uninstall.nsh","signing/.tmp/uninstall.nsh")
        add(base/"scripts/installer.nsi","signing/scripts/installer.nsi")
        add(base/"assets/lookout/PTZ Thief.ico","signing/assets/lookout/PTZ Thief.ico")
        add(base/".cache/nsis-bundle/windows","nsis")
        add(base/".cache/nsis-bundle/LICENSE","NSIS-LICENSE.txt")
        add(here/"Windows.ps1")
        for action,label in [("Offline","1 - Offline test"),("Hardware","2 - Check hardware"),("Sign","3 - Sign Windows")]:
            cmd='@echo off\r\ncd /d "%~dp0"\r\npowershell.exe -NoProfile -File ".\\Windows.ps1" -Action '+action+'\r\nif errorlevel 1 echo Check did not finish successfully.\r\npause\r\n'
            (root/(label+".cmd")).write_bytes(cmd.encode())
    if source.is_file():
        add(source)
    elif "--rehearse" not in sys.argv:
        raise RuntimeError("Missing source archive")
    files=sorted(f for f in root.rglob("*") if f.is_file())
    index=root/"SHA256SUMS.txt"
    index.write_text("".join(digest(f)+"  "+f.relative_to(root).as_posix()+"\n" for f in files))
    if "--rehearse" in sys.argv:
        return
    with zipfile.ZipFile(target/(name+".zip"),"w",zipfile.ZIP_DEFLATED,compresslevel=5) as z:
        for f in files+[index]:
            z.write(f,f.relative_to(target),compress_type=zipfile.ZIP_STORED if f.suffix in (".zip",".dmg") or f.name.endswith("Setup.exe") else zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(target/(name+".zip")) as z:
        if z.testzip() is not None:
            raise RuntimeError("Damaged transfer archive")
    print("Verified",name)

if __name__=="__main__":
    if "--rehearse" in sys.argv:
        prepare("Mac")
    else:
        for key in ("Mac","Windows"):
            prepare(key)
        (target/"SHA256SUMS.txt").write_text("".join(digest(f)+"  "+f.name+"\n" for f in sorted(target.glob("*.zip"))))
