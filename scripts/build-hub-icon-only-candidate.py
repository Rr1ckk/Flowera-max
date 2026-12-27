"""Offline presentation-only package; reuse the independently reviewed icon overlay.
No editor, orders, notices, schema, routes or deployment changes.
"""
import argparse
import hashlib
from pathlib import Path
import runpy
import zipfile

SCRIPTS=Path(__file__).resolve().parent
REVIEWED=runpy.run_path(str(SCRIPTS/"build-hub-editor-release-candidate.py"))
ICON=REVIEWED["ICON"]
SUFFIX=REVIEWED["SUFFIX"]
MODULE="hub-icon-response.cjs"

def build(baseline, output, baseline_sha256):
    baseline,output=Path(baseline),Path(output)
    raw=baseline.read_bytes()
    if hashlib.sha256(raw).hexdigest()!=baseline_sha256:
        raise ValueError("Reviewed HUB baseline differs")
    before=REVIEWED["entries"](raw)
    if REVIEWED["ADDED"] & before.keys():
        raise ValueError("Expected unchanged historic HUB package; never overlay an editor")
    index=before.get("index.js",b"")
    if index.count(b"exports.handler=async(event,context)=>")!=1 or SUFFIX in index:
        raise ValueError("Reviewed handler anchor differs")
    png=(SCRIPTS/ICON).read_bytes()
    if len(png)!=10675 or hashlib.sha256(png).hexdigest()!=REVIEWED["ICON_SHA256"]:
        raise ValueError("Approved asset differs")
    after={**before,"index.js":index+SUFFIX,MODULE:(SCRIPTS/MODULE).read_bytes(),ICON:png}
    if (set(after)-set(before)!={MODULE,ICON} or not set(before)<=set(after)
        or {name for name in before if before[name]!=after[name]}!={"index.js"}):
        raise ValueError("Unexpected icon-only delta")
    with zipfile.ZipFile(output,"x",zipfile.ZIP_DEFLATED,compresslevel=9) as z:
        for name in sorted(after):
            meta=zipfile.ZipInfo(name,(2026,12,27,0,0,0))
            meta.compress_type=zipfile.ZIP_DEFLATED
            meta.create_system=3
            meta.external_attr=0o100644<<16
            z.writestr(meta,after[name],compresslevel=9)
    if REVIEWED["entries"](output.read_bytes())!=after:
        raise ValueError("Archive read-back differs")
    print("Icon-only ZIP SHA256:",hashlib.sha256(output.read_bytes()).hexdigest())

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("baseline",type=Path)
    p.add_argument("output",type=Path)
    p.add_argument("--baseline-sha256",required=True)
    a=p.parse_args()
    build(a.baseline,a.output,a.baseline_sha256)
