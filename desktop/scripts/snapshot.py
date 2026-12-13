"""Manual maintenance only. Take a reviewable, portable subset of the adjacent source tree."""
from pathlib import Path
import ast
import hashlib
import re
import sys

base = Path(__file__).resolve().parents[1]
dest = base / 'engine' / 'bigptz'
dest.mkdir(exist_ok=True)
dest.joinpath('__init__.py').write_text('')
manifest = []

def source(name):
    file = (Path(sys.argv[1]) if len(sys.argv) > 1 else base.parent) / 'bigptz' / (name + '.py')
    assert file.is_file() and not file.is_symlink()
    content = file.read_text(encoding='utf8')
    manifest.append(hashlib.sha256(content.encode()).hexdigest() + '  ' + file.name)
    return content

def write(name, content):
    ast.parse(content)
    if re.search(r'PRIVATE|from \.config|/Users/|(?:192\.168\.|10\.\d+\.|172\.\d+\.)\d+\.\d+', content):
        raise ValueError(name + ' requires manual review')
    dest.joinpath(name + '.py').write_text(content.rstrip() + '\n', encoding='utf8')

def section(text, start, end=None):
    return text[text.index(start):text.index(end) if end else None]

write('control', source('control'))
write('joystick', source('joystick').replace('camera 5 and', 'camera tally and')
      .replace('start = not self.active', 'start = "pan_tilt" not in self.active'))
raven = source('raveneye')
write('raveneye', raven[:raven.index('class Findings:')].rstrip().removesuffix('@dataclass').replace('import statistics\n','').replace('from collections import Counter, defaultdict\n','') + '\n\n' + section(raven,'@dataclass\nclass SessionModel'))
write('visca','import struct\nimport time\n\nfrom .adapters import Unavailable\nfrom .presets import memory_command\n\n' + section(source('visca'),'COMMAND, INQUIRY, REPLY, DEVICE, CONTROL, CONTROL_REPLY =','class Endpoint(').replace('Only the 01-05 Sony user interface is inverted.', 'Only the Sony user interface is inverted.'))
link = source('link')
write('link', '"""Supervised RavenEye transport. Local journal in integrated mode only."""\n\nimport secrets, json\nfrom .network import app_absent\n' + section(link,'import time','def app_absent').replace('from .config import PRIVATE\n','') + section(link,'def newer','    def log(') + '''    def log(self, event, **fields):
        if directory := self.cfg.get("storage"):
            with (directory / "raveneye.jsonl").open("a", encoding="utf8") as stream:
                print(json.dumps(dict(t=time.time(), event=event, session=self.sid, **fields)), file=stream)

''' + section(link,'    def send(self, data):','class ReceiveRecovery:') + section(link,'def send_zoom_target','def zoom_trial') + section(link,'def ramp(' if 'def ramp(' in link else 'class JogTransport:'))
# Carry over the measured motion planner without packet readers, raw data,
# HTML generation or any dependency on the site server.
for name in ('stick','transitions','zoom_stop','recall_motion','recall_tracking'):
    write(name, source(name))
write('presets', source('presets').replace('Select camera 5 and click Start','Select the configured camera and arm'))
bench=source('recall_bench').split('def benchmark(')[0]
write('recall_bench',bench.replace('import json\n','').replace('from pathlib import Path\n',''))
for name in ('axis_report','axis_run','session_report','recall','recall_report','return_evidence','lenses','snapshots','framing','zoom_run','visual_recall','sony_control'):
    write(name, source(name).replace('the registered BIGPTZ camera only','one configured camera').replace('Select camera 5','Select your camera'))
base.joinpath('engine-snapshot.sha256').write_text('\n'.join(manifest)+'\n')
