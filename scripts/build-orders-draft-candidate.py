"""Build the opt-in closed catalog draft candidate offline; never deploy."""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

def build(baseline, output):
    scripts = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as temp:
        base_candidate = Path(temp) / "legacy.zip"
        subprocess.run([sys.executable, str(scripts / "build-orders-cloud-candidate.py"), str(baseline), str(base_candidate)], check=True)
        with zipfile.ZipFile(base_candidate) as archive:
            names = [name for name in archive.namelist() if not name.endswith("/")]
            if len(names) != len(set(names)):
                raise SystemExit("Duplicate candidate archive entry.")
            files = {name: archive.read(name) for name in names}
        old = b"const {routeOrders}=await import('./orders-entry.mjs');"
        new = b"const {routeOrders}=await import('./orders-catalog-draft-entry.mjs');"
        if files["index.js"].count(old) != 1:
            raise SystemExit("Unexpected legacy entry point.")
        files["index.js"] = files["index.js"].replace(old, new)
        for name in ("orders-catalog-draft-entry.mjs", "catalog-draft-api.mjs", "catalog-draft-core.mjs", "catalog-edit-core.mjs", "ydb-catalog-drafts.mjs", "catalog-draft-page.mjs"):
            if name in files:
                raise SystemExit("Unexpected pre-existing draft module.")
            files[name] = (scripts / name).read_bytes()
        with zipfile.ZipFile(output, "x", zipfile.ZIP_DEFLATED) as archive:
            for name, content in files.items():
                archive.writestr(name, content)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.baseline, args.output)
