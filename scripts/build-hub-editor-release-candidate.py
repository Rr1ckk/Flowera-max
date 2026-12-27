"""Reproducible, offline-only candidate: approved HUB + private editor + approved icon."""
import argparse
import hashlib
import io
from pathlib import Path, PurePosixPath
import runpy
import tempfile
import zipfile

SCRIPTS = Path(__file__).resolve().parent
ICON = "hub-assets/flowera-hub-icon-v1.png"
ICON_SHA256 = "2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d"
ADDED = {"orders-catalog-draft-entry.mjs", "catalog-draft-api.mjs", "catalog-draft-core.mjs",
         "catalog-edit-core.mjs", "ydb-catalog-drafts.mjs", "catalog-draft-page.mjs",
         "hub-icon-response.cjs", ICON}
SUFFIX = b"\n// Exact private HTML presentation overlay; no change to request routing.\nexports.handler=require('./hub-icon-response.cjs').wrapHubIcon(exports.handler);\n"

def entries(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = [n for n in z.namelist() if not n.endswith("/")]
        if len(names) != len(set(names)) or any(
            PurePosixPath(n).is_absolute() or ".." in PurePosixPath(n).parts or "\\" in n for n in names
        ):
            raise SystemExit("Invalid or duplicate archive entry.")
        return {name:z.read(name) for name in names}

def build(baseline, output, baseline_sha256):
    baseline, output = Path(baseline), Path(output)
    original = entries(baseline.read_bytes())
    if ADDED & original.keys():
        raise SystemExit("Expected the unmodified reviewed HUB package.")
    icon = (SCRIPTS / ICON).read_bytes()
    if len(icon) != 10675 or hashlib.sha256(icon).hexdigest() != ICON_SHA256:
        raise SystemExit("Approved HUB icon differs.")
    with tempfile.TemporaryDirectory() as tmp:
        draft = Path(tmp) / "draft.zip"
        old_builder = runpy.run_path(str(SCRIPTS / "build-orders-draft-candidate.py"))
        old_builder["build"](baseline, draft, baseline_sha256)
        proposed = entries(draft.read_bytes())
        # The established editor overlay is unchanged; only wrap the one existing
        # exported handler to decorate approved successful private HTML responses.
        index = proposed["index.js"]
        if index.count(b"exports.handler=async(event,context)=>") != 1 or SUFFIX in index:
            raise SystemExit("Reviewed cabinet handler anchor differs.")
        proposed["index.js"] = index + SUFFIX
        proposed["hub-icon-response.cjs"] = (SCRIPTS / "hub-icon-response.cjs").read_bytes()
        proposed[ICON] = icon
        if (set(proposed)-set(original) != ADDED or not set(original) <= proposed.keys()
            or {n for n in original if original[n] != proposed[n]} != {"index.js"}
            or proposed["index.js"] != original["index.js"].replace(
                old_builder["OLD"], old_builder["NEW"], 1) + SUFFIX):
            raise SystemExit("Unexpected final candidate delta.")
        # Canonical ZIP: stable names, timestamps, flags and compression.
        # Build twice in the trusted offline workflow and compare exact bytes.
        with zipfile.ZipFile(output,"x",zipfile.ZIP_DEFLATED,compresslevel=9) as z:
            for name in sorted(proposed):
                meta = zipfile.ZipInfo(name,(2026,12,27,0,0,0))
                meta.compress_type = zipfile.ZIP_DEFLATED
                meta.create_system = 3
                meta.external_attr = 0o100644 << 16
                z.writestr(meta,proposed[name],compresslevel=9)
        if entries(output.read_bytes()) != proposed:
            raise SystemExit("Final candidate archive verification failed.")
    print("Offline candidate verified: only index routing/wrapper and eight added files; all other contents unchanged.")
    print("Candidate SHA256:",hashlib.sha256(output.read_bytes()).hexdigest())

if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("baseline",type=Path)
    p.add_argument("output",type=Path)
    p.add_argument("--baseline-sha256",required=True)
    a=p.parse_args()
    build(a.baseline,a.output,a.baseline_sha256)
