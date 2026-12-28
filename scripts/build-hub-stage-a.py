"""Reconstruct ONLY the pinned #148 ZIP, without rerunning scenario suites."""
import hashlib
import runpy
import subprocess
import sys
from pathlib import Path

REVIEW = "daf44b7d33059cc77c3fd890404bb26bd1c7c4a9"
DIGEST = "edc7a8da82142866fb1dda1e9cab65cd9c21e8c686652ecb30ac0a853b2a5084"

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def build(work):
    review, historical, draft = (work / n for n in ("review", "hub-release", "order-review"))
    c = runpy.run_path(str(review / "scripts/check-hub-combined-candidate.py"))
    c["checked_head"](review, REVIEW)
    c["checked_head"](historical, c["HUB_HEAD"])
    c["checked_head"](draft, c["ORDER_HEAD"])
    baseline, editor, live, final = (work / n for n in ("baseline.zip", "editor.zip", "released-icon-baseline.zip", "combined-a.zip"))
    subprocess.run([sys.executable, str(historical / "scripts/build-hub-brand-cloud-candidate.py"), str(baseline)], cwd=historical, check=True)
    editor_builder = c["EDITOR"]
    editor_builder["build"](baseline, editor, sha(baseline))
    if sha(editor) != c["EDITOR_SHA"]:
        raise ValueError("Reviewed editor digest differs")
    runpy.run_path(str(review / "scripts/build-hub-icon-only-candidate.py"))["build"](baseline, live, sha(baseline))
    if sha(live) != c["LIVE_ICON_SHA"]:
        raise ValueError("Published icon baseline digest differs")
    entries = editor_builder["entries"]
    before = entries(editor.read_bytes())
    guard = runpy.run_path(str(draft / "scripts/check-order-transition-hub-package.py"))
    proposed = guard["overlay"](before, {name: (draft / "scripts" / name).read_bytes() for name in guard["EXPECTED"]})
    released = entries(live.read_bytes())
    added = editor_builder["ADDED"] - {"hub-icon-response.cjs", editor_builder["ICON"]}
    if (set(proposed) - set(released) != added or not set(released) <= set(proposed)
        or {name for name in released if released[name] != proposed[name]} != set(guard["EXPECTED"]) | {"index.js"}):
        raise ValueError("Unexpected combined overlay")
    c["write_archive"](final, proposed)
    if sha(final) != DIGEST or entries(final.read_bytes()) != proposed:
        raise ValueError("Exact approved archive digest differs")
    print("Pinned #148 archive SHA256 verified:", DIGEST, flush=True)

if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
